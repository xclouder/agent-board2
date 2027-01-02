import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { teamTools, localSkillTool } from "@agentboard2/protocol";

const {AB2_TEAM_TOKEN,AB2_TEAM_PORT,AB2_TEAM_TOOLS}=process.env;
if (!AB2_TEAM_TOKEN || !AB2_TEAM_PORT || !/^\d+$/.test(AB2_TEAM_PORT) || !AB2_TEAM_TOOLS)
  throw Error("团队工具需要主机派发");
const server=new McpServer({name:AB2_TEAM_TOOLS===localSkillTool.name?"agentboard2_library":"agentboard2_team",version:"1.0.0"});
for(const name of AB2_TEAM_TOOLS.split(",")) {
  if (name !== localSkillTool.name && !Object.hasOwn(teamTools,name)) continue;
  const tool=name===localSkillTool.name ? localSkillTool : teamTools[name];
  server.registerTool(name,{description:tool.description,inputSchema:tool.input},async (args:unknown,{signal}:{signal:AbortSignal})=>{
    const response=await fetch("http://127.0.0.1:"+AB2_TEAM_PORT+"/call",{
      method:"POST",headers:{authorization:"Bearer "+AB2_TEAM_TOKEN},body:JSON.stringify({name,args}),
      redirect:"error",signal,
    });
    return {isError:!response.ok,content:[{type:"text" as const,text:await response.text()}]};
  });
}
server.connect(new StdioServerTransport()).catch(e=>{ console.error(e);process.exitCode=1; });
