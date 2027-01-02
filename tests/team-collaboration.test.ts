import { expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { splitTeamPlan, teamToolSpecs, type Team, type TeamNode } from "@agentboard2/protocol";
import { teamBridge } from "../packages/providers/src/team-mcp.js";
import { checkWaits, queueReason } from "../packages/daemon/src/team-scheduler.js";
import { designTeam, fixedSteps } from "../packages/app/src/teamPlanning.js";

const lead:TeamNode={title:"分析",role:"协调者",providerId:"codex",needs:[],instruction:"分析性能",write:false};
const trace:TeamNode={...lead,role:"Trace",title:"定位",standby:true};
test("ACP MCP restricts tools, validates fields and expires with the turn",async()=>{
  const name="agent_teams_create";
  let active=true;
  const calls:unknown[]=[];
  const call=async (tool:string,args:unknown)=>{calls.push({tool,args});return "ok";};
  const bridge=await teamBridge(teamToolSpecs.filter(t=>t.name===name),()=>active?call:undefined);
  const client=new Client({name:"test",version:"1"});
  try {
    const {command,args,env}=bridge.config;
    await client.connect(new StdioClientTransport({command,args,env:Object.fromEntries(env.map(v=>[v.name,v.value]))}));
    expect((await client.listTools()).tools.map(t=>t.name)).toEqual([name]);
    const req={name,arguments:{members:[lead]}};
    expect((await client.callTool({...req,arguments:{...req.arguments,team:"fake"}})).isError).toBe(true);
    expect((await client.callTool(req)).isError).toBeFalsy();
    active=false;
    expect((await client.callTool(req)).isError).toBe(true);
    expect(calls).toEqual([{tool:name,args:req.arguments}]);
  } finally {await client.close();bridge.close();}
});

test("standby, capacity, wait cycles and fixed replay",()=>{
  expect(splitTeamPlan("autonomous",[lead,trace]).steps).toEqual([lead]);
  expect(()=>splitTeamPlan("fixed",[lead,trace,lead])).toThrow();
  expect(()=>splitTeamPlan("autonomous",[lead,{...trace,write:true}])).toThrow();
  expect(()=>splitTeamPlan("autonomous",[lead,trace,trace])).toThrow();
  const team={members:[lead,{...trace,requestedBy:[0],taskId:"gone"},lead]} as Team;
  expect(queueReason(team,trace,[trace])).toBe("角色忙碌");
  const parallel={...trace,capacity:2};
  expect(queueReason(team,parallel,[parallel])).toBeUndefined();
  expect(queueReason({...team,maxParallel:1},parallel,[parallel])).toBe("团队并发已满");
  expect(()=>checkWaits([lead,{...trace,requestedBy:[0],needs:[0]}])).toThrow(/循环/);
  expect(()=>checkWaits([lead,...[0,1,2,3].map(i=>({...trace,requestedBy:[i]}))])).toThrow(/三层/);
  const steps=fixedSteps(team);
  expect(steps.map(s=>s.needs)).toEqual([[],[0]]);
  expect(steps[0]).not.toHaveProperty("taskId");
  expect(steps[0]).not.toHaveProperty("requestedBy");
});

test("repair plans before editing and reuse exact project profiles",async()=>{
  const input={mode:"fixed" as const,goal:"test",projectId:"p",providerId:"codex",feedback:"",
    members:[],enabled:["codex"],choices:[{...lead,persona:"project role"}]};
  let attempts=0;
  const steps=await designTeam(input,async()=>JSON.stringify([{...lead,needs:attempts++===0?[0]:[]}]));
  expect(attempts).toBe(2);
  expect(steps[0].persona).toBe("project role");
  await expect(designTeam(input,async()=>"invalid")).rejects.toThrow(/补充目标/);
});
