import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { BoardClient, ProtocolUpgradeError } from "@agentboard2/client";
import { readCodexTokenHistory } from "@agentboard2/providers";
import { startDaemon } from "@agentboard2/daemon";
import { logicalProjectId, negotiateRpc, type Connection, type Conversation, type ConversationPage, type ServerFrame,
  type Snapshot, type Stage } from "@agentboard2/protocol";
import { WebSocket } from "ws";
import { withVerifiedBranch } from "../packages/daemon/src/workspace-inspection.js";

const fixture = resolve("tests/fixtures/agent.mjs");
const temp: string[] = [];
const daemons: Array<Awaited<ReturnType<typeof startDaemon>>> = [];
const clients: BoardClient[] = [];

test("workflow designer settings are host scoped and independent from the execution captain", async () => {
  const client = await connect((await start()).connection.direct);
  const path = scratch();
  const {id:projectId} = await client.call("project.add", {path});
  const providerId = "codex";
  await client.call("provider.set", {providerId,config:{command:process.execPath,args:[fixture,providerId]}});
  const settings = {providerId,model:"fixture-alternate",effort:"low",prompt:"必须单独列出验收环节"};
  await expect(client.call("team.configureDesigner",{...settings,model:undefined})).rejects.toThrow();
  await client.call("team.configureDesigner",settings);
  expect(await client.call("team.designer",{})).toEqual(settings);
  const task = await client.call("team.plan",{projectId,goal:"Submit designer",mode:"fixed",
    providerId,model:"fixture-model",effort:"medium"});
  await waitTask(client,task.id,"running");
  const turn = JSON.parse(readFileSync(join(path,".designer-turn"),"utf8"));
  expect(turn).toMatchObject({model:settings.model,effort:settings.effort});
  expect(turn.prompt).toContain(settings.prompt);
  expect(turn.teamToolNames.sort()).toEqual(["agent_teams_create","agent_teams_edit_plan","agent_teams_status"]);
  const draft = (await client.call("team.list",{}))[0];
  expect(draft.designerTaskId).toBe(task.id);
  expect(draft.captainTaskId).toBeUndefined();
  expect(draft.members.at(-1)).toMatchObject({model:"fixture-model",effort:"medium"});
  expect(draft.members[0].model).toBeUndefined();
});

test("team planner binds tool identity and requires a current human approval", async () => {
  const client = await connect((await start()).connection.direct);
  const path = scratch();
  const project = await client.call("project.add", { path });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  await client.call("provider.defaults", { approval: "full-access" });
  await client.call("provider.environment", { providerId, name: "FIXTURE_RECORD_PERMISSIONS", value: "1" });
  const permissions = () => JSON.parse(readFileSync(join(path, ".agentboard-fixture-permissions.json"), "utf8"));
  const planner = await client.call("team.plan", { projectId: project.id, goal: "Submit staged" });
  const current = async () => (await client.call("team.list", {}))[0];
  const chat = await waitTask(client, planner.id, "running");
  expect(chat.messages.some(m => m.text.includes("Draft ready"))).toBe(true);
  expect(chat.task.teamNode).toBeUndefined();
  expect(chat.task.chatApproval).toBeUndefined();
  expect(permissions()).toEqual({ policy: "never", sandbox: "danger-full-access" });
  const draft = await current();
  expect(draft.staged).toBe(true);
  expect(draft.members[0].title).toBe("项目检查");
  expect((await client.call("board.get", {})).tasks).toHaveLength(0);
  await expect(client.call("team.control", { id: draft.id, action: "resume" })).rejects.toThrow();
  const approval = { stagedId: draft.id, goal: draft.goal, projectId: project.id,
    captain: { providerId }, members: draft.members.slice(0, -1), revision: draft.revision };
  await expect(client.call("team.start", { ...approval, revision: 0 })).rejects.toThrow();
  await client.call("team.start", approval);
  await expect(client.call("team.start", approval)).rejects.toThrow();
  await expect.poll(async () => (await current()).members[1].submitted, { timeout: 15000 }).toBe(true);
  const team = await current();
  const board = await client.call("board.get", {});
  expect(permissions()).toEqual({ policy: "never", sandbox: "danger-full-access" });
  for (const [i, member] of team.members.entries()) {
    const task = board.tasks.find(task => task.id === member.taskId);
    expect(member.write).toBe(false);
    expect(task?.chatApproval).toBeUndefined();
    expect(task?.description).toContain("只读任务，不得修改任何项目文件");
    expect(task?.teamNode).toMatchObject({
      goal: draft.goal, number: i + 1, summary: i === 1, historical: false,
    });
  }
  expect(team.members[0].tokens).toEqual({ total: 1200, input: 1000, output: 200, cached: 800 });
  expect(JSON.parse(readFileSync(join(path, ".member-tools"), "utf8")).sort()).toEqual([
    "agent_teams_claim_task", "agent_teams_context", "agent_teams_send_message", "agent_teams_status", "agent_teams_update_task",
  ]);
  await client.call("team.control", { id: team.id, action: "archive" });
  expect((await current()).archived).toBe(true);
  await expect(client.call("team.control", { id: team.id, action: "retry", index: 0 })).rejects.toThrow();
});

test("autonomous expert discovery, single-slot queue, context and automatic return", async () => {
  const client = await connect((await start()).connection.direct);
  const {id:projectId}=await client.call("project.add",{path:scratch()});
  const providerId="codex";
  await client.call("provider.set",{providerId,config:{command:process.execPath,args:[fixture,providerId]}});
  const member={providerId,title:"协调",role:"负责人",instruction:"召唤专家",write:false,needs:[]};
  const expert={...member,role:"Trace",title:"Trace",instruction:"分析主线程耗时",group:"性能"};
  const input={projectId,goal:"Submit summon",mode:"autonomous" as const,maxParallel:1,captain:{providerId},
    members:[member,expert,{...expert,title:"TAPD",role:"TAPD"}]};
  await expect(client.call("team.start",{...input,members:[member,{...expert,write:true}]})).rejects.toThrow();
  const team=await client.call("team.start",input);
  expect(team.members).toHaveLength(2);
  const current=async ()=>(await client.call("team.list",{})).find(t=>t.id===team.id)!;
  await expect.poll(async ()=>(await current()).members.at(-1)?.submitted,{timeout:25000}).toBe(true);
  const run=await current();
  expect(run.members).toHaveLength(3);
  expect(run.members[1]).toMatchObject({role:"Trace",requestedBy:[0],submitted:true,write:false});
  expect(run.members[2].needs).toEqual([0,1]);
  expect(run.memory?.[0].text).toContain("场景加载");
  expect(run.notes?.filter(n=>n.delivered && n.from===1 && n.to===0)).toHaveLength(1);
  expect((await client.call("team.library",{projectId})).projectRoles?.map(m=>m.role)).toContain("Trace");
  const other=await client.call("project.add",{path:scratch()});
  expect((await client.call("team.library",{projectId:other.id})).projectRoles).toEqual([]);
},35000);

test("team quality gates replace rejected attempts, run bounded repair and require fresh review", async () => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const writer = { providerId, title: "Build", instruction: "Implement", write: true, needs: [], kind: "implementation" as const,
    acceptance: "works", scope: "src", verify: "npm test" };
  const reader = { ...writer, kind: "review" as const, title: "Review", write: false, needs: [0] };
  const verifier = { ...reader, kind: "verification" as const, title: "Verify" };
  const plan = { projectId, goal: "Quality", captain: { providerId },
    members: [writer, verifier, { ...reader, needs: [1] }], maxRepairs: 1 };
  await expect(client.call("team.start", { ...plan, members: [{ ...writer, scope: "" }] })).rejects.toThrow();
  await client.call("team.start", plan);
  const current = async () => (await client.call("team.list", {}))[0];
  await expect.poll(async () => (await current()).members.length, { timeout: 12000 }).toBe(6);
  await expect.poll(async () => !!(await current()).members[5].taskId, { timeout: 20000 }).toBe(true);
  const { members } = await current();
  expect(members[2]).toMatchObject({ round: 1, verdict: "pass", needs: [4, 3] });
  expect(members[2].attempts).toHaveLength(1);
  expect(members[3]).toMatchObject({ kind: "repair", verdict: "pass" });
  expect(members[4]).toMatchObject({ kind: "verification", needs: [3], verdict: "pass" });
});

test.each([
  { resume: true, limit: 2, repeat: false },
  { resume: false, limit: 1, repeat: true },
  { resume: true, limit: 5, repeat: true },
])("cross review resumes=$resume and enforces repair budget $limit", async ({ resume, limit, repeat }) => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  for (const providerId of ["codex","gemini"])
    await client.call("provider.set", { providerId, config: { enabled: true, command: process.execPath, args: [fixture, providerId] } });
  const writer = { providerId:"codex", title:"Build", instruction:"Implement", write:true, needs:[], kind:"implementation" as const,
    acceptance:"works", scope:"src", verify:"npm test" };
  const verify = { ...writer, title:"Test", kind:"verification" as const, write:false, needs:[0] };
  const review = { ...verify, title:"Review", providerId:"gemini", kind:"review" as const, needs:[1] };
  const plan = { projectId, goal:"Submit cross" + (repeat ? " repeat" : ""), captain:{providerId:"codex"},
    workflow:{kind:"mr-review" as const, threshold:"P1" as const, resume, trackMR:false}, maxRepairs:limit,
    members:[writer, verify, review] };
  await expect(client.call("team.start", {...plan,members:[writer,review]})).rejects.toThrow("交叉评审");
  await client.call("team.start",plan);
  const current = async () => (await client.call("team.list",{}))[0];
  await expect.poll(async () => {
    const t = await current();
    return t.members.find(n=>n.error)?.error ?? (t.members[3].submitted ? "submitted" : "running");
  }, {timeout:20000}).toMatch(!repeat ? /submitted/ : limit === 1 ? /已达自动修复上限/ : /连续两轮未解决/);
  const {members,reviewRounds} = await current();
  const repairs = repeat && limit > 1 ? 2 : 1;
  expect(reviewRounds).toHaveLength(repairs + 1);
  expect(reviewRounds![0].verdict).toBe("needs_revision");
  expect(members[1].attempts).toHaveLength(repairs);
  expect(members[2].round).toBe(repairs);
  expect(members[0].attempts?.length ?? 0).toBe(resume ? 0 : 1);
  const messages = (await client.call("task.get",{taskId:members[0].taskId!})).messages.filter(m=>m.role==="user");
  expect(messages).toHaveLength(resume ? repairs + 1 : 1);
  expect(messages.at(-1)?.text).toContain("blocking bug");
  expect(messages.at(-1)?.text).not.toContain("minor suggestion");
  if (repeat) expect(members[3].taskId).toBeUndefined();
  else {
    expect(reviewRounds![1]).toMatchObject({verdict:"pass",resolved:["R1"],findings:[{id:"R2"}]});
    await client.call("task.finish",{taskId:members[3].taskId!});
    await expect.poll(async ()=>(await current()).status).toBe("completed");
  }
},30000);

test("MR workflow verifies GitLab refs through Git and refuses stale human acceptance", async () => {
  const client = await connect((await start()).connection.direct);
  const cwd = scratch();
  const git = (...args:string[]) => execFileSync("git", args,{cwd,encoding:"utf8",windowsHide:true}).trim();
  git("init","-b","feature");
  git("-c","user.name=Fixture","-c","user.email=fixture@example.test","-c","commit.gpgsign=false","commit","--allow-empty","-m","feature");
  const sha = git("rev-parse","HEAD");
  let head = sha;
  const server = createServer((req,res)=>{
    res.setHeader("Content-Type","text/plain");
    if(req.url?.includes("info/refs"))res.end(sha+"\trefs/heads/feature\n"+head+"\trefs/merge-requests/7/head\n");
    else res.end("ref: refs/heads/feature\n");
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const address = server.address();
    if(!address || typeof address==="string")throw Error("no port");
    const origin = "http://127.0.0.1:"+address.port+"/group/app";
    git("remote","add","origin",origin+".git");
    const version = {url:origin+"/-/merge_requests/7",branch:"feature",sha};
    writeFileSync(join(cwd,".fixture-version"),JSON.stringify(version));
    const {id:projectId} = await client.call("project.add",{path:cwd});
    const providerId = "codex";
    await client.call("provider.set",{providerId,config:{command:process.execPath,args:[fixture,providerId]}});
    const base = {providerId,title:"Build",instruction:"Implement",acceptance:"works"};
    await client.call("team.start",{projectId,goal:"Submit cross remote",captain:{providerId},
      workflow:{kind:"mr-review",trackMR:true,resume:true,threshold:"P0"},
      members:[{...base,write:true,needs:[],kind:"implementation",scope:"src",verify:"npm test"},
        {...base,write:false,needs:[0],kind:"verification"},{...base,write:false,needs:[1],kind:"review"}]});
    const current = async ()=>(await client.call("team.list",{}))[0];
    await expect.poll(async()=>{
      const t = await current();
      return t.members.find(n=>n.error)?.error ?? (t.members.at(-1)?.submitted ? "submitted":JSON.stringify(t.events?.slice(-3)));
    },{timeout:45000}).toBe("submitted");
    const team = await current();
    expect(team.reviewVersion).toEqual(version);
    expect(team.reviewRounds?.[0]).toMatchObject({version,verdict:"pass"});
    const taskId = team.members.at(-1)!.taskId!;
    head = "b".repeat(40);
    await expect(client.call("task.finish",{taskId})).rejects.toThrow("版本不一致");
    expect((await current()).status).toBe("running");
    head = sha;
    await client.call("task.finish",{taskId});
    await expect.poll(async()=>(await current()).status).toBe("completed");
  } finally {server.closeAllConnections();server.close();}
},75000);

test("team halt, reassignment and member edits retain old attempts and reject stale mutations", async () => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const m = { providerId, title: "Read", instruction: "Read", write: false, needs: [] };
  const { id } = await client.call("team.start", { projectId, goal: "Hold writer", captain: { providerId }, members: [m] });
  const current = async () => (await client.call("team.list", {}))[0];
  await expect.poll(async () => !!(await current()).members[0].taskId).toBe(true);
  const old = (await current()).members[0].taskId!;
  await client.call("team.control", { id, action: "pause" });
  const assigned = await client.call("team.control", { id, action: "assign", index: 0, member: { ...m, role: "new" } });
  expect(assigned.members[0].attempts?.[0].taskId).toBe(old);
  expect((await client.call("task.get", { taskId: old })).task.teamNode).toMatchObject({
    historical: true, number: 1, goal: "Hold writer",
  });
  await expect(client.call("team.control", { id, revision: 0, action: "resume" })).rejects.toThrow();
  await client.call("team.control", { id, action: "add", member: { ...m, needs: [0] } });
  await expect(client.call("team.control", { id, action: "remove", index: 0 })).rejects.toThrow();
  const pooled = await client.call("team.control", { id, action: "release", index: 0 });
  expect(pooled.members[0]).toMatchObject({ pool: true, released: true });
  expect(pooled.members[1].needs).toEqual([0]);
  await client.call("team.control", { id, action: "assign", index: 0, member: m });
  await client.call("team.control", { id, action: "remove", index: 1 });
  await client.call("team.control", { id, action: "halt" });
  await expect(client.call("team.control", { id, action: "resume" })).rejects.toThrow();
  await client.call("team.control", { id, action: "resume", text: "resume after edit" });
  await expect.poll(async () => !!(await current()).members[0].taskId).toBe(true);
  expect((await current()).members[0].taskId).not.toBe(old);
  await client.call("team.control", { id, action: "cancel" });
});

test("fixed steps stay mandatory while a named resource is held by another team", async () => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const device = { providerId, title: "Collect", instruction: "Collect", write: false, needs: [], resource: "Phone" };
  const plan = { projectId, captain:{providerId}, mode:"fixed" as const, members:[device] };
  const first = await client.call("team.start",{...plan,goal:"Hold writer"});
  const current = async (id:string) => (await client.call("team.list", {})).find(t=>t.id===id)!;
  await expect.poll(async () => (await current(first.id)).members[0].taskId).toBeTruthy();
  const second = await client.call("team.start",{...plan,goal:"Submit second"});
  await expect(client.call("team.control",{id:second.id,action:"remove",index:0})).rejects.toThrow(/固定流程/);
  const waiting = (await current(second.id)).members[0];
  expect(waiting.taskId).toBeUndefined();
  expect(waiting.waitingFor).toContain("Phone");
  await client.call("team.control",{id:first.id,action:"cancel"});
  await expect.poll(async () => (await current(second.id)).members[0].submitted,{timeout:10000}).toBe(true);
});

test("team scheduling serializes writers while allowing independent reads", async () => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const writer = { providerId, title: "Edit", instruction: "Edit files", write: true, needs: [] };
  const { id } = await client.call("team.start", { projectId, goal: "Hold writer", captain: { providerId },
    members: [writer, writer, { ...writer, write: false }] });
  const current = async () => (await client.call("team.list", {}))[0];
  await expect.poll(async () => !!(await current()).members[2].taskId).toBe(true);
  const { members } = await current();
  expect(members[1].taskId).toBeUndefined();
  await client.call("task.cancel", { taskId: members[0].taskId! });
  await expect.poll(async () => !!(await current()).members[1].taskId, { timeout: 10000 }).toBe(true);
  await client.call("team.control", { id, action: "cancel" });
});

test("teams deliver a direct note once to a waiting parallel member", async () => {
  const client = await connect((await start()).connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const member = { providerId, title: "Read", instruction: "Read", write: false, needs: [] };
  await client.call("team.start", { projectId: project.id, goal: "Mailbox", captain: { providerId }, members: [member, member] });
  const current = async () => (await client.call("team.list", {}))[0];
  await expect.poll(async () => !!(await current()).members[2].taskId, { timeout: 15000 }).toBe(true);
  const team = await current();
  expect(team.notes).toEqual([expect.objectContaining({ from: 1, to: 0, delivered: true, text: "test note" })]);
  const { messages } = await client.call("task.get", { taskId: team.members[0].taskId! });
  expect(messages.filter(m => m.role === "user" && m.text.includes("test note"))).toHaveLength(1);
}, 20000);

test("manually completing a stopped team keeps its card without accepting unfinished work", async () => {
  const server = await start({ home: scratch() });
  const client = await connect(server.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const { id } = await client.call("team.start", { projectId: project.id, goal: "Stop early", captain: { providerId },
    members: [{ providerId, title: "Inspect", instruction: "Inspect files", write: false, needs: [] }] });
  await expect.poll(async () => (await client.call("team.list", {}))[0].members[0].taskId).toBeTruthy();
  await client.call("team.control", { id, action: "halt" });
  const result = await client.call("team.control", { id, action: "complete" });
  expect(result).toMatchObject({ status: "completed", manuallyCompleted: true, frozen: false });
  expect(result.members.at(-1)?.taskId).toBeUndefined();
  const card = (await client.call("board.get", {})).teamTasks?.find(t => t.teamId === id);
  expect(card).toMatchObject({ stage: "done", active: false, teamMain: { done: 0, total: 2 } });
  expect(card?.teamMain?.issue).toBeUndefined();
  await expect(client.call("team.control", { id, action: "resume" })).rejects.toThrow();
});

test("teams preserve paused dependencies across restart and can resume, retry and cancel", async () => {
  const home = scratch();
  const first = await start({ home });
  const client = await connect(first.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const member = { providerId, title: "Inspect", instruction: "Inspect files", write: true, needs: [] };
  const { id } = await client.call("team.start", { projectId: project.id, goal: "Inspect", captain: { providerId },
    members: [member, { ...member, needs: [0] }] });
  await expect.poll(async () => (await client.call("team.list", {}))[0].members[0].taskId).toBeTruthy();
  const taskId = (await client.call("team.list", {}))[0].members[0].taskId!;
  await waitTask(client, taskId, "running");
  await client.call("team.control", { id, action: "retry", index: 0 });
  expect((await waitTask(client, taskId, "running")).messages.filter(m => m.role === "user")).toHaveLength(2);
  await client.call("team.control", { id, action: "pause" });
  await client.call("task.message", { taskId, text: "Submit findings" });
  await waitTask(client, taskId, "review");
  client.close();
  await first.close();
  const restored = await connect((await start({ home })).connection.direct);
  const current = async () => (await restored.call("team.list", {}))[0];
  expect((await current()).status).toBe("paused");
  expect((await current()).members[1].taskId).toBeUndefined();
  await restored.call("team.control", { id, action: "resume" });
  await expect.poll(async () => (await current()).members[1].taskId).toBeTruthy();
  await restored.call("team.control", { id, action: "cancel" });
  expect((await current()).status).toBe("cancelled");
  expect((await current()).members[2].taskId).toBeUndefined();
}, 30000);

test("teams dispatch independent workers, pass submissions downstream and wait for human acceptance", async () => {
  const client = await connect((await start()).connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  for (const providerId of ["codex", "antigravity"]) {
    await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  }
  const member = { providerId: "codex", title: "Investigate", instruction: "Review files", write: false, needs: [] };
  await client.call("provider.defaults", { approval: "full-access" });
  const plan = { projectId: project.id, goal: "Submit analysis", captain: { providerId: "codex" },
    members: [{ ...member, policy: "manual" as const }, { ...member, providerId: "antigravity" }, { ...member, needs: [0, 1] }] };
  await expect(client.call("team.start", { ...plan, members: [{ ...member, needs: [0] }] })).rejects.toThrow();
  expect((await client.call("board.get", {})).tasks).toHaveLength(0);
  const { id } = await client.call("team.start", plan);
  const current = async () => (await client.call("team.list", {}))[0];
  await expect.poll(async () => (await current()).members.map(m => m.submitted), { timeout: 15000 })
    .toEqual([true, true, true, true]);
  const { members } = await current();
  const task = (i: number) => client.call("task.get", { taskId: members[i].taskId! });
  expect((await task(0)).task.chatApproval).toBe("manual");
  expect((await task(2)).task.chatApproval).toBeUndefined();
  expect((await task(3)).task.chatApproval).toBeUndefined();
  expect((await task(1)).task.providerId).toBe("antigravity");
  expect((await task(2)).task.description.match(/fixture session/g)).toHaveLength(2);
  expect((await task(3)).task.stage).toBe("review");
  await client.call("task.finish", { taskId: members[3].taskId! });
  await expect.poll(async () => (await current()).status).toBe("completed");
  expect((await client.call("board.get", {})).tasks).toHaveLength(4);
  await expect(client.call("team.control", { id, action: "resume" })).rejects.toThrow();
}, 25000);

test("quick ask uses the chosen model without a project or board task", async () => {
  const client = await connect((await start()).connection.direct);
  expect((await client.call("board.get", {})).capabilities?.quickAsk).toBe(true);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [resolve("tests/fixtures/quick-ask.mjs")],
  } });
  await expect(client.call("quick.ask", { providerId: "codex", question: " " })).rejects.toThrow();
  await expect(client.call("quick.ask", { providerId: "codex", model: "small", question: " Hello " })).resolves.toBe("small/Hello");
  await expect(client.call("quick.ask", { providerId: "codex", question: "Next" })).resolves.toBe("default/Next");
  expect((await client.call("board.get", {})).tasks).toEqual([]);
});

test("creates projects only inside the selected host parent and persists it across restarts", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const other = await connect((await start()).connection.direct);
  const original = (await other.call("board.get", {})).projectParent;
  expect(original).toBe(join(homedir(), "AgentBoardProjects"));
  await expect(client.call("project.setParent", { path: "../relative" })).rejects.toThrow("绝对路径");
  const parent = await client.call("project.setParent", { path: scratch() });
  expect((await other.call("board.get", {})).projectParent).toBe(original);
  client.close();
  await daemon.close();
  const restored = await connect((await start({ home })).connection.direct);
  expect((await restored.call("board.get", {})).projectParent).toBe(parent);
  for (const name of [".", "..", "../escape", "a\\b", "D:folder", "NUL.txt", "folder."]) {
    await expect(restored.call("project.create", { name, parent })).rejects.toThrow("项目名");
  }
  await expect(restored.call("project.create", { name: "stale", parent: scratch() })).rejects.toThrow("已更改");
  const name = "新项目 demo";
  const project = await restored.call("project.create", { name, parent });
  expect(project.path).toBe(join(parent, name));
  expect(readdirSync(project.path)).toEqual([]);
  writeFileSync(join(project.path, "keep.txt"), "keep");
  await expect(restored.call("project.create", { name, parent })).rejects.toThrow("同名目录已存在");
  expect(readFileSync(join(project.path, "keep.txt"), "utf8")).toBe("keep");
  expect((await restored.call("board.get", {})).projects).toEqual([project]);
});

test("todo attachments survive restart and edits, stay off snapshots and reach the first turn once", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], env: { FIXTURE_TASK_OPTIONS: "1" },
  } });
  const image = { kind: "image", name: "paste.png", mimeType: "image/png", data: "aW1hZ2U=" } as const;
  const file = { kind: "text", name: "notes.txt", text: "attachment contents" } as const;
  const params = { description: "Check files", projectId: project.id };
  await expect(client.call("task.create", { ...params, attachments: [image, file, file, file] })).rejects.toThrow();
  const { id: taskId } = await client.call("task.create", { ...params, attachments: [image, file] });
  const snapshot = await client.call("board.get", {});
  expect(snapshot.tasks[0].draftAttachmentCount).toBe(2);
  expect(JSON.stringify(snapshot)).not.toContain(image.data);
  client.close();
  await daemon.close();
  const next = await connect((await start({ home })).connection.direct);
  const draft = () => next.call("task.get", { taskId });
  await next.call("task.update", { taskId, description: "Updated" });
  expect((await draft()).draftAttachments).toEqual([image, file]);
  await next.call("task.update", { taskId, description: "Updated", attachments: [] });
  expect((await draft()).draftAttachments).toBeUndefined();
  await next.call("task.update", { taskId, description: "Updated", attachments: [file, image] });
  await next.call("task.start", { taskId, providerId: "codex" });
  const first = await waitTask(next, taskId, "running");
  expect(first.messages[0].attachments).toEqual([file, image]);
  expect(first.task.draftAttachmentCount).toBeUndefined();
  const inputs = () => JSON.parse(readFileSync(join(project.path, ".task-options"), "utf8")).input;
  expect(inputs().slice(1)).toEqual([
    { type: "text", text: "Attachment: notes.txt\nattachment contents", text_elements: [] },
    { type: "image", url: "data:image/png;base64,aW1hZ2U=" },
  ]);
  await next.call("task.message", { taskId, text: "Continue" });
  await waitTask(next, taskId, "running");
  expect(inputs()).toHaveLength(1);
  await expect(next.call("task.update", { taskId, description: "Updated", attachments: [file] })).rejects.toThrow("仅待办");
  const disposable = await next.call("task.create", { ...params, attachments: [file] });
  await next.call("task.delete", { taskId: disposable.id });
  const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try { expect(db.prepare("SELECT * FROM task_attachments").all()).toEqual([]); }
  finally { db.close(); }
});

test("generates the task mark from the latest brief and sends the saved model, effort and speed", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_TASK_OPTIONS: "1" },
  } });
  const catalog = await client.call("provider.models", { providerId });
  expect(catalog.settings?.["fixture-model"]).toMatchObject({ efforts: ["high"], fast: false });
  expect(catalog.settings?.["fixture-alternate"]).toMatchObject({ efforts: ["low"], fast: true });
  const task = await client.call("task.create", { projectId: project.id, description: "Draft",
    execution: { providerId, options: { model: "fixture-alternate", effort: "low", speed: "priority" } } });
  expect(task.title).toBe("");
  await client.call("task.update", { taskId: task.id, title: "", description: "生成日报\n列出详情" });
  const started = await client.call("task.start", { taskId: task.id, providerId });
  expect(started.title).toBe("生成日报");
  await waitTask(client, task.id, "running");
  expect(JSON.parse(readFileSync(join(project.path, ".task-options"), "utf8"))).toMatchObject({
    model: "fixture-alternate", effort: "low", serviceTier: "priority",
  });
});

async function agyProject() {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "antigravity";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_AGY_MODELS: "1" },
  } });
  return { home, daemon, client, projectId: project.id, providerId, marker: join(project.path, ".agy-options") };
}

test("Antigravity accepts direct and queued steering during one streaming reply", async () => {
  const { client, projectId, providerId } = await agyProject();
  const { id: taskId } = await client.call("chat.create", { projectId, providerId });
  const page = () => client.call("chat.page", { taskId });
  await client.call("chat.send", { taskId, messageId: "initial", draft: { text: "Start streaming" } });
  await expect.poll(async () => (await page()).messages.at(-1)?.text).toBe("Start streaming!");
  expect((await page()).task.controls?.steer).toBe(true);
  await client.call("chat.send", { taskId, messageId: "extra", draft: { text: "More" }, intent: "steer", expectedTurn: "initial" });
  expect((await page()).task.activeChatTurn).toBe("initial");
  await client.call("chat.send", { taskId, messageId: "last", draft: { text: "Reject steer" } });
  await expect(client.call("chat.queue.send", { taskId, messageId: "last", expectedTurn: "initial" })).rejects.toThrow("Steering rejected");
  expect((await page()).queued?.map(row => row.id)).toEqual(["last"]);
  await client.call("chat.queue.edit", { taskId, messageId: "last", draft: { text: "Finish" } });
  await client.call("chat.queue.send", { taskId, messageId: "last", expectedTurn: "initial" });
  const { messages } = await waitTask(client, taskId, "running");
  expect(messages.filter(row => row.role === "user").map(row => row.id)).toEqual(["initial", "extra", "last"]);
  expect(messages.filter(row => row.role === "assistant").map(row => row.text)).toEqual(["Start streaming!More!Finish!"]);
  expect((await page()).queued ?? []).toEqual([]);
});

test("Antigravity tasks restore catalog presets as ACP model and thinking level across restarts", async () => {
  const { home, daemon, client, projectId, providerId, marker } = await agyProject();
  const catalog = await client.call("provider.models", { providerId });
  expect(catalog.choices[0].id).toBe("gemini-4-neon-high");
  const { id: taskId } = await client.call("task.create", { projectId, description: "Ask a question",
    execution: { providerId, options: { model: catalog.choices[0].id } } });
  await client.call("task.start", { taskId });
  const first = await waitTask(client, taskId, "running");
  const expected = { model: "gemini-4-neon", thought_level: "high" };
  expect(first.task.error).toBeUndefined();
  expect(first.task.selectedOptions).toEqual(expected);
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual(expected);
  await client.call("chat.option", { taskId, option: "thought_level", value: "medium" });
  client.close();
  await daemon.close();
  const reopened = await connect((await start({ home })).connection.direct);
  await reopened.call("task.message", { taskId, text: "Continue" });
  expect((await waitTask(reopened, taskId, "running")).messages.at(-1)?.role).toBe("assistant");
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ ...expected, thought_level: "medium" });
});

test("Antigravity retries a previously failed task with its original combined model ID", async () => {
  const { client, projectId, providerId, marker } = await agyProject();
  await client.call("provider.set", { providerId, config: { env: {} } });
  const { id: taskId } = await client.call("task.create", { projectId, description: "Retry after reconnect",
    execution: { providerId, options: { model: "gemini-4-neon-high" } } });
  await client.call("task.start", { taskId });
  const failed = await waitTask(client, taskId, "running");
  expect(failed.task.error).toContain("已选模型");
  expect(failed.task.selectedOptions?.model).toBe("gemini-4-neon-high");
  expect(existsSync(marker)).toBe(false);
  await client.call("provider.set", { providerId, config: { env: { FIXTURE_AGY_MODELS: "1" } } });
  await client.call("task.message", { taskId, text: "Try again" });
  const retried = await waitTask(client, taskId, "running");
  expect(retried.task.error).toBeUndefined();
  expect(retried.messages.at(-1)?.role).toBe("assistant");
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ model: "gemini-4-neon", thought_level: "high" });
});

test("Antigravity switches model before applying its levels and preserves exact model IDs", async () => {
  const { client, projectId, providerId, marker } = await agyProject();
  const { id: taskId } = await client.call("chat.create", { projectId, providerId: "codex" });
  const switched = await client.call("chat.switchProvider", { taskId, providerId, model: "gemini-4-neon-xhigh" });
  expect(switched.selectedOptions).toEqual({ model: "gemini-4-neon", thought_level: "xhigh" });
  await client.call("chat.option", { taskId, option: "model", value: "gemini-4-neon-high" });
  await client.call("task.message", { taskId, text: "Check the model" });
  await waitTask(client, taskId, "running");
  expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({ model: "gemini-4-neon", thought_level: "high" });
  await client.call("chat.option", { taskId, option: "model", value: "native-high" });
  expect((await client.call("task.get", { taskId })).task.selectedOptions).toEqual({ model: "native-high" });
});

test("Antigravity does not send to a fallback when a preset is unavailable", async () => {
  const { client, projectId, providerId, marker } = await agyProject();
  for (const [model, error] of [["unknown-high", "已选模型"], ["gemini-4-carbon-xhigh", "推理强度"]]) {
    const { id: taskId } = await client.call("task.create", { projectId, description: "Do not send",
      execution: { providerId, options: { model } } });
    await client.call("task.start", { taskId });
    expect((await waitTask(client, taskId, "running")).task.error).toContain(error);
    expect(existsSync(marker)).toBe(false);
  }
});

test("Codex persistent effort uses native turn settings and resets on model change", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_TASK_OPTIONS: "1", FIXTURE_PERSISTENT: "1" },
  } });
  const model = "fixture-alternate";
  const choice = { id: "persistent", label: "∞ 持续" };
  const catalog = await client.call("task.options", { providerId, model });
  expect(catalog.effort?.choices).toContainEqual(choice);
  const { id: taskId } = await client.call("task.create", { projectId: project.id, description: "Long task",
    execution: { providerId, options: { model, effort: "persistent" } } });
  await client.call("task.start", { taskId });
  const result = await waitTask(client, taskId, "running");
  expect(result.task.error).toBeUndefined();
  const params = () => JSON.parse(readFileSync(join(project.path, ".task-options"), "utf8"));
  expect(params()).toMatchObject({ model, effort: "persistent", collaborationMode: { settings: { reasoning_effort: "persistent" } } });
  const controls = await client.call("chat.controls", { taskId });
  expect(controls.goal).toBeNull();
  expect(controls.options.find(o => o.id === "effort")?.choices).toContainEqual(choice);
  await client.call("chat.option", { taskId, option: "effort", value: "low" });
  await client.call("task.message", { taskId, text: "Normal task" });
  await waitTask(client, taskId, "running");
  expect(params().effort).toBe("low");
  await client.call("chat.option", { taskId, option: "effort", value: "persistent" });
  const changed = await client.call("chat.option", { taskId, option: "model", value: "fixture-model" });
  expect(changed.options.find(o => o.id === "effort")?.choices).not.toContainEqual(choice);
  await expect(client.call("chat.option", { taskId, option: "effort", value: "persistent" })).rejects.toThrow();
});

test("moves an unassigned draft between workspaces and starts with saved settings", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_TASK_OPTIONS: "1" },
  } });
  const project = await client.call("project.add", { path: scratch() });
  const draft = await client.call("task.create", { description: "Quick note" });
  const taskId = draft.id;
  expect(draft.cwd).toBe(join(home, "task-workspace"));
  await expect(client.call("project.remove", { projectId: draft.projectId })).rejects.toThrow("项目不存在");
  expect((await client.call("board.get", {})).projects).toEqual([project]);
  await expect(client.call("task.start", { taskId })).rejects.toThrow("请先完成执行设置");
  const details = { taskId, description: "Submit a configured task" };
  const assigned = await client.call("task.update", { ...details, projectId: project.id });
  expect(assigned.cwd).toBe(project.path);
  await expect(client.call("task.update", { ...details, projectId: null, cwd: project.path })).rejects.toThrow("选择项目");
  const catalog = await client.call("task.options", { providerId, model: "fixture-alternate" });
  expect(catalog.effort?.choices).toEqual([{ id: "low", label: "low" }]);
  await client.call("task.update", { ...details, execution: { providerId, model: "fixture-alternate", effort: "high" } });
  await expect(client.call("task.start", { taskId })).rejects.toThrow("推理强度不可用");
  const updated = await client.call("task.update", { ...details, projectId: null,
    execution: { providerId, model: "fixture-alternate", effort: "low" } });
  expect(updated.cwd).toBe(draft.cwd);
  const started = await client.call("task.start", { taskId });
  expect(started.title).toBe(details.description);
  await waitTask(client, taskId, "review");
  expect(JSON.parse(readFileSync(join(draft.cwd, ".task-options"), "utf8"))).toMatchObject({
    model: "fixture-alternate", effort: "low",
  });
  await expect(client.call("task.update", { ...details, projectId: project.id })).rejects.toThrow("仅待办任务");
  await client.call("task.delete", { taskId });
  expect((await client.call("board.get", {})).tasks).toEqual([]);
});

test("edits and deletes board tasks while protecting live execution and standalone chats", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const task = await client.call("task.create", { projectId: project.id, title: "Draft", description: "Original brief" });
  const edited = await client.call("task.update", { taskId: task.id, title: "Revised", description: "Submit updated brief" });
  expect(edited).toMatchObject({ title: "Revised", description: "Submit updated brief", stage: "todo" });
  await client.call("task.start", { taskId: task.id, providerId: "codex" });
  await expect(client.call("task.delete", { taskId: task.id })).rejects.toThrow("请先结束当前执行");
  const finished = await waitTask(client, task.id, "review");
  expect(finished.messages[0].text).toBe("Submit updated brief");
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await expect(client.call("task.delete", { taskId: chat.id })).rejects.toThrow("此操作仅支持看板任务");
  expect(await client.call("task.delete", { taskId: task.id })).toBe(true);
  expect(await client.call("task.delete", { taskId: task.id })).toBe(true);
  expect(await client.call("board.get", {})).toMatchObject({ tasks: [], chats: [expect.objectContaining({ id: chat.id })] });
  await expect(client.call("task.get", { taskId: task.id })).rejects.toThrow("任务不存在");
  const db = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try { expect(db.prepare("SELECT count(*) AS count FROM messages WHERE task_id = ?").get(task.id)?.count).toBe(0); }
  finally { db.close(); }
});

test("removes a project from the board and restores its original records when re-added", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const file = join(cwd, "keep.txt");
  writeFileSync(file, "keep");
  const project = await client.call("project.add", { path: cwd, name: "Removable project" });
  const task = await client.call("task.create", { projectId: project.id, title: "Saved task", description: "Preserve this" });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "blank-terminal" });
  expect(await client.call("project.remove", { projectId: project.id })).toBe(true);
  expect(await client.call("project.remove", { projectId: project.id })).toBe(true);
  expect(await client.call("board.get", {})).toMatchObject({ projects: [], tasks: [], chats: [] });
  await expect(client.call("task.create", { projectId: project.id, title: "Another", description: "Another" }))
    .rejects.toThrow("项目已移除");
  expect(readFileSync(file, "utf8")).toBe("keep");
  client.close();
  await daemon.close();
  const restoredClient = await connect((await start({ home })).connection.direct);
  expect((await restoredClient.call("board.get", {})).projects).toEqual([]);
  expect(await restoredClient.call("project.add", { path: cwd })).toEqual(project);
  expect(await restoredClient.call("board.get", {})).toMatchObject({ projects: [project], tasks: [task], chats: [chat] });
});

test("preserves the original journal when clearing a fork, rewinding its new first turn, and restarting", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const source = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const send = (taskId: string, text: string) =>
    client.call("chat.send", { taskId, messageId: randomUUID(), draft: { text } });
  await send(source.id, "Archived parser source");
  await waitTask(client, source.id, "running");
  await client.call("chat.controls", { taskId: source.id });
  const fork = await client.call("chat.fork", { taskId: source.id });
  const original = await client.call("chat.page", { taskId: fork.id });
  expect(original.messages).toHaveLength(2);
  const inheritedNative = (await client.call("chat.session.info", { taskId: fork.id })).id;
  const boundaryId = randomUUID();
  const clear = { taskId: fork.id, messageId: boundaryId, draft: { text: "/clear" }, command: "clear" as const };
  const attachments = [{ kind: "text" as const, name: "ignored.txt", text: "Do not send this draft" }];
  await expect(client.call("chat.send", { ...clear, draft: { ...clear.draft, attachments } })).rejects.toThrow("请先移除附件");
  await expect(client.call("chat.send", { ...clear, draft: { text: "/compact", attachments }, command: "compact" })).rejects.toThrow("请先移除附件");
  await client.call("chat.send", clear);
  const cleared = await client.call("chat.page", { taskId: fork.id });
  expect(cleared.task.forkedFrom).toMatchObject({
    taskId: source.id, inheritedMessages: 0, throughMessageId: fork.forkedFrom?.throughMessageId,
  });
  expect(cleared.messages.map(({ id }) => id)).toEqual([boundaryId]);
  expect((await client.call("chat.session.info", { taskId: fork.id })).id).toBeUndefined();
  const controls = await client.call("chat.controls", { taskId: fork.id });
  const selected = controls.options.find(({ id }) => id === "model")?.choices.at(-1)?.id;
  expect(selected).toBeTruthy();
  expect((await client.call("chat.option", { taskId: fork.id, option: "model", value: selected! })).options)
    .toEqual(expect.arrayContaining([expect.objectContaining({ id: "model", current: selected })]));
  expect((await client.call("chat.session.info", { taskId: fork.id })).id).toBeUndefined();
  await send(fork.id, "Fresh parser turn");
  await waitTask(client, fork.id, "running");
  const resumed = await client.call("chat.page", { taskId: fork.id });
  expect(resumed.task.controls?.options.find(({ id }) => id === "model")?.current).toBe(selected);
  expect((await client.call("chat.session.info", { taskId: fork.id })).id).not.toBe(inheritedNative);
  const firstNewMessage = resumed.messages.find(({ role }) => role === "user")!;
  await client.call("chat.rewind", { taskId: fork.id, messageId: firstNewMessage.id, expectedEpoch: resumed.epoch,
    expectedTotal: resumed.total, requestId: randomUUID() });
  await client.call("chat.send", clear);
  const reverted = await client.call("chat.page", { taskId: fork.id });
  expect(reverted.epoch).toBe(cleared.epoch + 1);
  expect(reverted.messages.map(({ id }) => id)).toEqual([boundaryId]);
  client.close();
  await daemon.close();

  const database = new DatabaseSync(join(home, "board.db"), { readOnly: true });
  try {
    const rows = database.prepare("SELECT data FROM messages WHERE task_id = ? ORDER BY sequence").all(fork.id);
    expect(rows.map(({ data }) => JSON.parse(String(data)).id))
      .toEqual([...original.messages.map(({ id }) => id), boundaryId]);
  } finally { database.close(); }
  const restarted = await start({ home });
  const reader = await connect(restarted.connection.direct);
  const reloaded = await reader.call("chat.page", { taskId: fork.id });
  expect(reloaded.messages.map(({ id }) => id)).toEqual([boundaryId]);
});

test("sending a pre-clear held card leaves later paused messages in the queue", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const page = () => client.call("chat.page", { taskId });
  const send = (text: string, messageId = randomUUID()) =>
    client.call("chat.send", { taskId, messageId, draft: { text } });
  const waitForActiveTurn = async () => {
    await send("Wait forever before submitting the queue card");
    await expect.poll(async () => Boolean((await page()).messages.at(-1)?.nativeTurnId)).toBe(true);
  };
  const stop = async () => {
    await client.call("task.cancel", { taskId });
    await waitTask(client, taskId, "running");
  };
  const beforeClear = randomUUID();
  await waitForActiveTurn();
  await send("Held by clear", beforeClear);
  await stop();
  await client.call("chat.send", { taskId, messageId: randomUUID(), draft: { text: "/clear" }, command: "clear" });

  const afterClear = randomUUID();
  await waitForActiveTurn();
  await send("Paused by stopping", afterClear);
  await stop();
  expect((await page()).queuePaused).toBe(true);
  await client.call("chat.queue.send", { taskId, messageId: beforeClear });
  await waitTask(client, taskId, "running");
  const settled = await page();
  expect(settled.queuePaused).toBe(true);
  expect(settled.queued?.map(({ id }) => id)).toEqual([afterClear]);
  expect(settled.messages.some(({ id }) => id === afterClear)).toBe(false);
});

test("switches local branches only from a clean, idle checkout and preserves occupied worktrees", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const root = scratch();
  const busyRoot = join(scratch(), "busy");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "start");
  git("config", "user.name", "Branch fixture");
  git("config", "user.email", "fixture@example.invalid");
  const nested = join(root, "docs");
  mkdirSync(nested);
  const file = join(nested, "message.txt");
  writeFileSync(file, "on start\n");
  writeFileSync(join(root, ".gitignore"), "ignored.txt\n");
  git("add", ".");
  git("commit", "-qm", "start");
  git("switch", "-qc", "test/switch-target");
  writeFileSync(file, "on target\n");
  writeFileSync(join(root, "ignored.txt"), "tracked on target\n");
  git("add", "-u");
  git("add", "-f", "--", "ignored.txt");
  git("commit", "-qm", "target");
  git("switch", "-q", "start");
  git("switch", "-qc", "filtered");
  writeFileSync(join(root, ".gitattributes"), "docs/message.txt filter=parity\n");
  git("add", ".gitattributes");
  git("commit", "-qm", "enable filtering");
  git("switch", "-q", "start");
  git("config", "filter.parity.smudge", "cat");
  git("worktree", "add", "-qb", "occupied", "--", busyRoot, "start");
  const project = await client.call("project.add", { path: root });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const taskId = chat.id;
  const choices = await client.call("chat.workspace.branches", { taskId });
  expect(choices.current).toMatchObject({ branch: "start", head: git("rev-parse", "HEAD") });
  expect(choices.branches.map(({ name }) => name)).toEqual(["filtered", "occupied", "start", "test/switch-target"]);
  const input = (branch: string) => ({
    taskId, branch, targetHead: choices.branches.find(({ name }) => name === branch)!.head, current: choices.current,
  });
  const target = input("test/switch-target");
  await expect(client.call("chat.workspace.switchBranch", input("occupied"))).rejects.toThrow("另一个工作树");
  await expect(client.call("chat.workspace.switchBranch", input("filtered"))).rejects.toThrow("文件依赖 Git 转换过滤器");
  expect(git("branch", "--show-current")).toBe("start");
  await expect(client.call("chat.workspace.switchBranch", { ...target, targetHead: "0".repeat(40) })).rejects.toThrow("目标分支已变化");

  const sub = await client.call("project.add", { path: nested });
  const subChat = await client.call("chat.create", { projectId: sub.id, providerId: "codex" });
  expect((await client.call("chat.workspace.branches", { taskId: subChat.id })).blocked).toContain("仓库根目录");
  await expect(client.call("chat.workspace.switchBranch", { ...target, taskId: subChat.id })).rejects.toThrow("仓库根目录");
  writeFileSync(file, "keep these local changes\n");
  await expect(client.call("chat.workspace.switchBranch", target)).rejects.toThrow("未提交的改动");
  expect(readFileSync(file, "utf8")).toBe("keep these local changes\n");
  git("restore", "--", "docs/message.txt");
  writeFileSync(join(root, "ignored.txt"), "keep untracked\n");
  await expect(client.call("chat.workspace.switchBranch", target)).rejects.toThrow("本地文件会被覆盖");
  expect(readFileSync(join(root, "ignored.txt"), "utf8")).toBe("keep untracked\n");
  rmSync(join(root, "ignored.txt"));

  await client.call("chat.send", { taskId: subChat.id, messageId: "block-switch", draft: { text: "Wait forever" } });
  await expect(client.call("chat.workspace.switchBranch", target)).rejects.toThrow("Agent 正在");
  await client.call("task.cancel", { taskId: subChat.id });
  await waitTask(client, subChat.id, "running");
  for (const name of readdirSync(nested)) {
    if (name.startsWith(".agentboard-fixture-")) rmSync(join(nested, name));
  }

  await expect(client.call("chat.workspace.switchBranch", target)).resolves.toEqual({ branch: target.branch, head: target.targetHead });
  await expect(client.call("chat.workspace.switchBranch", target)).resolves.toEqual({ branch: target.branch, head: target.targetHead });
  expect(readFileSync(file, "utf8").trim()).toBe("on target");
  expect((await client.call("chat.workspace.status", { taskId })).branch).toBe(target.branch);
  await expect(client.call("chat.workspace.switchBranch", input("start"))).rejects.toThrow("当前分支已变化");
  await expect(client.call("chat.workspace.switchBranch", { ...input("start"), current: { branch: target.branch, head: target.targetHead } }))
    .resolves.toMatchObject({ branch: "start" });
}, 120_000);

test("identifies the chat checkout and supports creating or tracking branches without discarding changes", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const root = scratch();
  const linkedPath = join(scratch(), "linked");
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Branch fixture");
  git("config", "user.email", "fixture@example.invalid");
  const file = join(root, "source.txt");
  writeFileSync(file, "base\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const head = git("rev-parse", "HEAD");
  await withVerifiedBranch(root, "refs/heads/main", head, async () => {
    expect(() => git("update-ref", "refs/heads/main", head, head)).toThrow(/cannot lock ref/u);
  });
  git("update-ref", "refs/heads/main", head, head);
  git("worktree", "add", "-qb", "busy", "--", linkedPath);
  git("remote", "add", "origin", scratch());
  git("update-ref", "refs/remotes/origin/topic/remotely", head);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/topic/remotely");
  const main = await client.call("project.add", { path: root });
  const linked = await client.call("project.add", { path: linkedPath });
  const plain = await client.call("project.add", { path: scratch() });
  const mainChat = await client.call("chat.create", { projectId: main.id, providerId: "codex" });
  const linkedChat = await client.call("chat.create", { projectId: linked.id, providerId: "codex" });
  const plainChat = await client.call("chat.create", { projectId: plain.id, providerId: "codex" });
  const taskId = mainChat.id;
  expect((await client.call("board.get", {})).capabilities?.workspaceComposer).toBe(true);
  expect(await client.call("chat.workspace.identity", { taskId })).toMatchObject({ kind: "main", path: main.path, branch: "main", head });
  expect(await client.call("chat.workspace.identity", { taskId: linkedChat.id })).toMatchObject({ kind: "worktree", path: linked.path, branch: "busy" });
  expect(await client.call("chat.workspace.identity", { taskId: plainChat.id })).toMatchObject({ kind: "folder", path: plain.path });

  const choices = await client.call("chat.workspace.branches", { taskId, details: true });
  expect(choices.branches.find(({ name }) => name === "busy")).toMatchObject({ head, occupiedPath: expect.stringMatching(/linked$/u) });
  expect(choices.details?.remotes).toEqual([{ name: "origin/topic/remotely", localName: "topic/remotely", head }]);
  const newBranch = { taskId, branch: "work/with-edits", targetHead: head, current: choices.current, source: { kind: "new" as const } };
  const remoteBranch = { taskId, branch: "topic/remotely", targetHead: head, current: choices.current,
    source: { kind: "remote" as const, name: "origin/topic/remotely" } };
  writeFileSync(file, "preserve my unsaved changes\n");
  expect((await client.call("chat.workspace.branches", { taskId, details: true })).details?.dirty).toBe(true);
  await expect(client.call("chat.workspace.switchBranch", remoteBranch)).rejects.toThrow("未提交的改动");
  await expect(client.call("chat.workspace.switchBranch", { ...newBranch, branch: "-invalid" })).rejects.toThrow("命名规则");
  await expect(client.call("chat.workspace.switchBranch", newBranch)).resolves.toMatchObject({ branch: newBranch.branch, head });
  expect(readFileSync(file, "utf8")).toBe("preserve my unsaved changes\n");
  expect(git("branch", "--show-current")).toBe(newBranch.branch);
  git("restore", "--", "source.txt");
  const remote = { ...remoteBranch, current: { branch: newBranch.branch, head } };
  await expect(client.call("chat.workspace.switchBranch", { ...remote, targetHead: "1".repeat(40) })).rejects.toThrow("目标分支已变化");
  await expect(client.call("chat.workspace.switchBranch", remote)).resolves.toMatchObject({ branch: remote.branch, head });
  expect(git("rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/topic/remotely");

  git("switch", "--detach", "--quiet", head);
  expect(await client.call("chat.workspace.identity", { taskId })).toMatchObject({ kind: "main", head });
  expect((await client.call("chat.workspace.identity", { taskId })).branch).toBeUndefined();
}, 120_000);

test("workspace review notes persist and reach one Agent conversation per delivery", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const phone = await connect(daemon.connection.direct);
  const computer = await connect(daemon.connection.direct);
  await phone.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await phone.call("project.add", { path: scratch() });
  const otherProject = await phone.call("project.add", { path: scratch() });
  const session = await phone.call("chat.create", { projectId: project.id, providerId: "codex" });
  const foreign = await phone.call("chat.create", { projectId: otherProject.id, providerId: "codex" });
  const taskId = session.id;
  const input = { taskId, noteId: randomUUID(), draft: {
    path: "src/a.ts", scope: "branch" as const, diff: "a".repeat(64), range: { start: 10, end: 12 }, body: 'Check "queue"\nthen explain.',
  } };
  await expect(phone.call("chat.workspace.review.save", { ...input, draft: { ...input.draft, path: "../outside" } })).rejects.toThrow();
  const first = await phone.call("chat.workspace.review.save", input);
  expect(await computer.call("chat.workspace.review.save", input)).toEqual(first);
  expect((await computer.call("chat.workspace.review.get", { taskId })).notes).toEqual([first]);
  expect((await computer.call("chat.workspace.review.get", { taskId: foreign.id })).notes).toEqual([]);
  const version = { id: first.id, revision: first.revision };
  const existing = { taskId, notes: [version], target: { kind: "existing" as const, taskId } };
  await expect(phone.call("chat.workspace.review.send", { ...existing, target: { kind: "existing", taskId: foreign.id } })).rejects.toThrow();
  await phone.call("chat.send", { taskId, messageId: "blocking-turn", draft: { text: "Wait forever" } });
  const [sent, replay] = await Promise.all([phone.call("chat.workspace.review.send", existing), computer.call("chat.workspace.review.send", existing)]);
  expect(sent).toEqual(replay);
  const queued = (await computer.call("chat.page", { taskId })).queued;
  expect(queued).toEqual([{ id: sent.notes[0].delivery?.messageId, text: 'File: src/a.ts\nLines: 10-12\nUser comment: "Check \\"queue\\"\\nthen explain."' }]);
  await phone.call("task.cancel", { taskId });
  await waitTask(phone, taskId, "running");
  await phone.call("chat.queue.resume", { taskId });
  const received = await waitTask(phone, taskId, "running");
  expect(received.messages.filter(({ id }) => id === queued?.[0].id)).toHaveLength(1);
  const edit = { ...input, revision: first.revision, draft: { ...input.draft, body: "Updated note" } };
  await expect(computer.call("chat.workspace.review.save", edit)).rejects.toThrow();
  const revised = await computer.call("chat.workspace.review.save", { ...edit, revision: sent.notes[0].revision });
  expect(revised.delivery).toBeUndefined();
  await expect(phone.call("chat.workspace.review.remove", { taskId, notes: [version] })).rejects.toThrow();
  const next = { taskId, notes: [{ id: revised.id, revision: revised.revision }], target: { kind: "new" as const, providerId: "codex" } };
  const [created, duplicate] = await Promise.all([phone.call("chat.workspace.review.send", next), computer.call("chat.workspace.review.send", next)]);
  expect(created).toEqual(duplicate);
  expect(created.taskId).not.toBe(taskId);
  const createdConversation = await waitTask(phone, created.taskId, "running");
  expect(createdConversation.messages.filter(({ role }) => role === "user")).toHaveLength(1);
  expect(createdConversation.messages[0].text).toContain("Updated note");
  phone.close();
  computer.close();
  await daemon.close();
  const restarted = await start({ home });
  const client = await connect(restarted.connection.direct);
  expect((await client.call("chat.workspace.review.get", { taskId })).notes).toEqual(created.notes);
  expect(await client.call("chat.workspace.review.send", next)).toEqual(created);
  expect((await client.call("chat.page", { taskId: created.taskId })).messages.filter(({ role }) => role === "user")).toHaveLength(1);
  const remove = { taskId, notes: created.notes.map(({ id, revision }) => ({ id, revision })) };
  expect(await client.call("chat.workspace.review.remove", remove)).toBe(true);
  expect(await client.call("chat.workspace.review.remove", remove)).toBe(true);
  await expect(client.call("chat.workspace.review.save", input)).rejects.toThrow();
}, 60_000);

test("workspace Git commits the reviewed staged tree and publishes exactly the selected branch", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const remote = scratch();
  const git = (args: string[], root = cwd) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git(["init", "-q", "-b", "mobile-commit"]);
  git(["init", "--bare", "-q"], remote);
  git(["config", "user.name", "Android Git fixture"]);
  git(["config", "user.email", "android-git@example.invalid"]);
  git(["remote", "add", "origin", remote]);
  const active = join(cwd, "active");
  mkdirSync(active);
  writeFileSync(join(active, "note.txt"), "Initial note\n");
  writeFileSync(join(cwd, "outside.txt"), "Initial outside\n");
  git(["add", "."]);
  git(["commit", "-qm", "Seed for Android Git"]);
  git(["branch", "main"]);

  const project = await client.call("project.add", { path: active });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const remoteRef = "refs/heads/mobile-commit";
  writeFileSync(join(active, "note.txt"), "Android note\n");
  await client.call("chat.workspace.stage", { taskId, action: "stage" });
  const inspected = await client.call("chat.workspace.gitActions", { taskId });
  expect(inspected).toMatchObject({ branch: "mobile-commit", stagedCount: 1, destination: { remote: "origin", tracking: false } });
  const commit = { taskId, branch: inspected.branch!, head: inspected.head, tree: inspected.stagedTree!, message: "Update note from Android" };

  writeFileSync(join(cwd, "outside.txt"), "Unrelated PC change\n");
  git(["add", "outside.txt"]);
  await expect(client.call("chat.workspace.commit", commit)).rejects.toThrow("暂存内容已变化");
  expect((await client.call("chat.workspace.gitActions", { taskId })).blocked).toContain("其他目录");
  git(["reset", "-q", "--", "outside.txt"]);
  const saved = await client.call("chat.workspace.commit", commit);
  expect(git(["show", "--format=", "--name-only", saved.id])).toBe("active/note.txt");
  expect(git(["status", "--short"]).trim()).toBe("M outside.txt");
  await expect(client.call("chat.workspace.commit", commit)).rejects.toThrow("分支已变化");

  const target = (await client.call("chat.workspace.gitActions", { taskId })).destination!;
  const push = { taskId, branch: "mobile-commit", head: saved.id, destination: target.token };
  await expect(client.call("chat.workspace.push", { ...push, destination: "0".repeat(64) })).rejects.toThrow("推送目标已变化");
  expect(await client.call("chat.workspace.push", push)).toEqual({ tracking: true });
  expect(git(["rev-parse", remoteRef], remote)).toBe(saved.id);
  expect(await client.call("chat.workspace.gitActions", { taskId })).toMatchObject({ ahead: 0, behind: 0, destination: { tracking: true } });
  expect((await client.call("chat.workspace.history", { taskId })).slice(0, 2)).toMatchObject([
    { id: saved.id, subject: "Update note from Android" }, { subject: "Seed for Android Git" },
  ]);
  const comparison = await client.call("chat.workspace.branchCompare", { taskId });
  expect(comparison).toMatchObject({ base: "main", head: saved.id, total: 1,
    files: [{ path: "note.txt", status: "M", added: 1, removed: 1 }] });
  const diff = { taskId, path: "note.txt", mergeBase: comparison!.mergeBase, head: comparison!.head };
  expect((await client.call("chat.workspace.branchDiff", diff)).text).toContain("+Android note");
  await expect(client.call("chat.workspace.branchDiff", { ...diff, path: "../outside.txt" })).rejects.toThrow();
  const fork = scratch();
  git(["init", "--bare", "-q"], fork);
  git(["remote", "add", "fork", fork]);
  git(["config", "branch.mobile-commit.pushRemote", "fork"]);
  const forkTarget = (await client.call("chat.workspace.gitActions", { taskId })).destination!;
  expect(forkTarget).toMatchObject({ remote: "fork", tracking: false });
  await client.call("chat.workspace.push", { ...push, destination: forkTarget.token });
  expect(git(["rev-parse", remoteRef], fork)).toBe(saved.id);
  expect(git(["config", "branch.mobile-commit.remote"])).toBe("origin");
  expect((await client.call("chat.workspace.gitActions", { taskId })).destination).toMatchObject({ remote: "fork", tracking: true });
  git(["config", "--add", "remote.fork.pushurl", fork]);
  git(["config", "--add", "remote.fork.pushurl", remote]);
  expect((await client.call("chat.workspace.gitActions", { taskId })).remoteIssue).toContain("多个推送地址");

  git(["mv", "active/note.txt", "active/renamed note.txt"]);
  git(["add", "outside.txt"]);
  git(["commit", "-qm", "Rename and update outside the workspace"]);
  await expect(client.call("chat.workspace.branchDiff", diff)).rejects.toThrow("分支已变化");
  git(["branch", "-f", "main", saved.id]);
  const current = await client.call("chat.workspace.branchCompare", { taskId });
  expect(current).toMatchObject({ total: 1,
    files: [{ path: "renamed note.txt", previousPath: "note.txt", status: "R", added: 0, removed: 0 }] });
}, 90_000);

test("chat reads outside the workspace are enabled by default and the restriction persists", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const root = scratch();
  const workspace = join(root, "project");
  mkdirSync(workspace);
  const path = join(root, "outside.md");
  writeFileSync(path, "external");
  const project = await client.call("project.add", { path: workspace });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  expect((await client.call("board.get", {})).chatReadRestricted).toBe(false);
  await expect(client.call("chat.workspace.open", { taskId, path })).resolves.toMatchObject({ text: "external" });
  await client.call("chat.readRestriction.configure", { enabled: true });
  await expect(client.call("chat.workspace.open", { taskId, path })).rejects.toThrow("Agent");
  client.close();
  await daemon.close();

  const reopened = await connect((await start({ home })).connection.direct);
  expect((await reopened.call("board.get", {})).chatReadRestricted).toBe(true);
  await expect(reopened.call("chat.workspace.download", { taskId, path, offset: 0 })).rejects.toThrow("Agent");
  await reopened.call("chat.readRestriction.configure", { enabled: false });
  await expect(reopened.call("chat.workspace.open", { taskId, path })).resolves.toMatchObject({ text: "external" });
});

test("workspace text preview and editing enforce a 2 MB byte limit", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const root = scratch();
  const path = "DefaultEngine.ini";
  const fullPath = join(root, path);
  writeFileSync(fullPath, "a".repeat(105_108));
  const project = await client.call("project.add", { path: root });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const input = { taskId, path };
  const opened = await client.call("chat.workspace.open", input);
  if (opened.kind !== "text") throw new Error("Expected an editable text file");
  const text = "a".repeat(2_000_000);
  const saved = await client.call("chat.workspace.save", { ...input, revision: opened.revision, text });
  expect(saved.outcome).toBe("saved");
  for (const method of ["chat.file", "chat.workspace.open"] as const) {
    const file = await client.call(method, input);
    expect(file.kind === "text" && file.text === text).toBe(true);
  }
  for (const draft of [text + "a", text.slice(2) + "中"]) {
    await expect(client.call("chat.workspace.save", { ...input, revision: saved.file.revision, text: draft }))
      .rejects.toThrow("2,000,001 字节，超过编辑上限 2 MB");
  }
  expect(readFileSync(fullPath, "utf8") === text).toBe(true);
  writeFileSync(fullPath, text + "a");
  for (const method of ["chat.file", "chat.workspace.open"] as const) {
    await expect(client.call(method, input)).rejects.toThrow("2,000,001 字节，超过预览上限 2 MB");
  }
});

test("workspace documents search nested folders and detect conflicting edits without overwriting them", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const root = scratch();
  const active = join(root, "document-workspace");
  mkdirSync(join(active, "docs"), { recursive: true });
  writeFileSync(join(root, "outside.md"), "中文 Deploy Notes\n");
  const path = "docs/guide.md";
  const fullPath = join(active, path);
  writeFileSync(fullPath, "\uFEFF第1行\r\n中文 Deploy Notes\r\n");
  writeFileSync(join(active, "docs", "deploy notes.md"), "File name match only\n");
  writeFileSync(join(active, "docs", "long.txt"), "a".repeat(940) + "long-needle" + "z".repeat(500));
  const project = await client.call("project.add", { path: active });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });

  const result = await client.call("chat.workspace.search", { taskId, query: "deploy notes" });
  expect(result.paths).toEqual(["docs/deploy notes.md"]);
  expect(result.files).toEqual([{ path, hits: [{ line: 2, column: 3, length: 12, text: "中文 Deploy Notes" }] }]);
  const long = await client.call("chat.workspace.search", { taskId, query: "long-needle" });
  expect(long.files[0]?.hits[0]).toMatchObject({ column: 940, snippetStart: 892, text: "a".repeat(48) + "long-needle" + "z".repeat(241) });
  mkdirSync(join(active, ".git"));
  writeFileSync(join(active, ".git", "config"), "fixture");
  const sibling = join(root, "unrelated");
  mkdirSync(sibling);
  writeFileSync(join(sibling, "secret.txt"), "outside the workspace");
  symlinkSync(sibling, join(active, "linked"), process.platform === "win32" ? "junction" : "dir");
  expect(await client.call("chat.workspace.fileLinks", {
    taskId, paths: [path, "docs/deploy notes.md", "docs", "docs/missing.md", "linked/secret.txt",
      "docs/../../outside.md", "../outside.md", join(root, "outside.md"), ".git/config"],
  })).toEqual({ files: [path, "docs/deploy notes.md"] });
  writeFileSync(join(active, "docs", "generated.md"), "Created while the agent was replying.");
  expect(await client.call("chat.workspace.fileLinks", { taskId, paths: ["docs/generated.md"], fresh: true }))
    .toEqual({ files: ["docs/generated.md"] });
  await expect(client.call("chat.workspace.open", { taskId, path: "../outside.md" })).rejects.toThrow();
  const opened = await client.call("chat.workspace.open", { taskId, path });
  if (opened.kind !== "text") throw new Error("Expected an editable text file");

  writeFileSync(fullPath, "\uFEFFPC edit\r\n中文 Deploy Notes\r\n");
  const rejected = await client.call("chat.workspace.save", { taskId, path, text: "Android draft\n", revision: opened.revision });
  expect(rejected).toMatchObject({ outcome: "conflict", file: { text: "PC edit\r\n中文 Deploy Notes\r\n" } });
  expect(readFileSync(fullPath, "utf8")).toBe("\uFEFFPC edit\r\n中文 Deploy Notes\r\n");
  const saved = await client.call("chat.workspace.save", { taskId, path, text: "Android draft\n", revision: rejected.file.revision });
  expect(saved.outcome).toBe("saved");
  expect(readFileSync(fullPath, "utf8")).toBe("\uFEFFAndroid draft\r\n");
  const alias = process.platform === "win32" ? "docs/GUIDE.MD" : "docs/./guide.md";
  const races = await Promise.all([
    client.call("chat.workspace.save", { taskId, path, text: "First edit", revision: saved.file.revision }),
    client.call("chat.workspace.save", { taskId, path: alias, text: "Second edit", revision: saved.file.revision }),
  ]);
  expect(races.map(({ outcome }) => outcome).sort()).toEqual(["conflict", "saved"]);
});

test("PC dictation isolates recording handles across peers and drops cancelled audio", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const android = await connect(daemon.connection.direct);
  const otherPeer = await connect(daemon.connection.direct);
  const id = "voice-test";
  expect(await android.call("speech.record.start", { id })).toEqual({ ready: false });

  // The silent clip must never be sent to the recognizer, even when a model is selected.
  const directory = join(home, "speech-models");
  mkdirSync(directory);
  const file = join(directory, "whisper-tiny.gguf");
  writeFileSync(file, "");
  truncateSync(file, 45_981_088);
  await android.call("speech.configure", { modelId: "whisper-tiny" });

  expect(await android.call("speech.record.start", { id })).toEqual({ ready: true });
  const pcm = Buffer.alloc(8000).toString("base64");
  await expect(otherPeer.call("speech.record.append", { id, pcm })).rejects.toThrow("录音已结束");
  expect(await otherPeer.call("speech.record.cancel", { id })).toBe(false);
  await android.call("speech.record.append", { id, pcm });
  expect(await android.call("speech.record.cancel", { id })).toBe(true);
  await expect(android.call("speech.record.finish", { id })).rejects.toThrow("录音已结束");

  expect(await android.call("speech.record.start", { id })).toEqual({ ready: true });
  await android.call("speech.record.append", { id, pcm });
  expect(await android.call("speech.record.finish", { id })).toEqual({ text: "" });
});

test("chat workspace inspection lists real files and separates staged and unstaged changes", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  execFileSync("git", ["init", "-q", "-b", "inspection", cwd]);
  mkdirSync(join(cwd, "docs"));
  writeFileSync(join(cwd, ".gitattributes"), "*.md filter=inspection-probe\n");
  writeFileSync(join(cwd, "docs", "Notes with spaces.md"), "original\n");
  execFileSync("git", ["-C", cwd, "add", "."]);
  execFileSync("git", ["-C", cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "Original"]);
  writeFileSync(join(cwd, "docs", "Notes with spaces.md"), "staged\n");
  execFileSync("git", ["-C", cwd, "add", "."]);
  writeFileSync(join(cwd, "docs", "Notes with spaces.md"), "local\n");
  writeFileSync(join(cwd, "new.txt"), "local new file\n");
  execFileSync("git", ["-C", cwd, "config", "filter.inspection-probe.clean", "echo invoked > filter-was-called; cat"]);
  const project = await client.call("project.add", { path: cwd });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const root = await client.call("chat.workspace.entries", { taskId, folder: "" });
  expect(root.entries.map(({ name }) => name)).toEqual(["docs", ".gitattributes", "new.txt"]);
  await expect(client.call("chat.workspace.entries", { taskId, folder: ".." })).rejects.toThrow();
  await expect(client.call("chat.workspace.entries", { taskId, folder: ".git" })).rejects.toThrow();
  const path = "docs/Notes with spaces.md";
  expect(await client.call("chat.workspace.entries", { taskId, folder: "docs" })).toMatchObject({ entries: [{ path, kind: "file" }] });
  expect(await client.call("chat.workspace.status", { taskId })).toMatchObject({ branch: "inspection", changes: [
    { path, index: "M", worktree: "M" }, { path: "new.txt", index: "?", worktree: "?" },
  ] });
  expect((await client.call("chat.workspace.diff", { taskId, path, staged: true })).text).toContain("+staged");
  expect((await client.call("chat.workspace.diff", { taskId, path, staged: false })).text).toContain("+local");
  expect((await client.call("chat.workspace.entries", { taskId, folder: "" })).entries.map(({ name }) => name)).not.toContain("filter-was-called");
});

test("chat workspace stage and create only touch the active directory", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const root = scratch();
  execFileSync("git", ["init", "-q", root]);
  const active = join(root, "active");
  mkdirSync(active);
  writeFileSync(join(root, "outside.txt"), "outside\n");
  const project = await client.call("project.add", { path: active });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.workspace.createEntry", { taskId, folder: "", name: "docs", kind: "directory" });
  const create = { taskId, folder: "docs", name: "notes with spaces.md", kind: "file" as const };
  const note = await client.call("chat.workspace.createEntry", create);
  expect(note.path).toBe("docs/notes with spaces.md");
  writeFileSync(join(active, note.path), "draft\n");
  await expect(client.call("chat.workspace.createEntry", create)).rejects.toThrow("同名");
  await expect(client.call("chat.workspace.createEntry", { ...create, folder: ".." })).rejects.toThrow();
  expect(await client.call("chat.workspace.stage", { taskId, action: "stage" })).toEqual({ updated: true });
  expect(await client.call("chat.workspace.status", { taskId })).toMatchObject({ changes: [{ path: note.path, index: "A" }] });
  expect(execFileSync("git", ["-C", root, "diff", "--cached", "--name-only"], { encoding: "utf8" }).trim()).toBe(`active/${note.path}`);
  expect(await client.call("chat.workspace.stage", { taskId, action: "unstage", path: note.path })).toEqual({ updated: true });
  expect(await client.call("chat.workspace.status", { taskId })).toMatchObject({ changes: [{ path: note.path, index: "?" }] });
  expect(readFileSync(join(active, note.path), "utf8")).toBe("draft\n");
  expect(readFileSync(join(root, "outside.txt"), "utf8")).toBe("outside\n");
});

function scratch(): string {
  const path = mkdtempSync(join(tmpdir(), "agentboard2-test-"));
  temp.push(path);
  return path;
}

async function start(options = {} as Parameters<typeof startDaemon>[0]) {
  const daemon = await startDaemon({ port: 0, home: scratch(), ...options });
  daemons.push(daemon);
  return daemon;
}

function socket(url: string): globalThis.WebSocket {
  return new WebSocket(url) as unknown as globalThis.WebSocket;
}

async function connect(connection: Connection) {
  const client = new BoardClient(connection, {}, socket);
  clients.push(client);
  await client.connect();
  return client;
}

async function waitTask(client: BoardClient, taskId: string, stage: Stage): Promise<Conversation> {
  await expect.poll(async () => {
    const { task } = await client.call("task.get", { taskId });
    return [task.stage, task.active];
  }, { timeout: 15_000 }).toEqual([stage, false]);
  return client.call("task.get", { taskId });
}

afterEach(async () => {
  clients.splice(0).forEach((client) => client.close());
  for (const daemon of daemons.splice(0)) await daemon.close();
  for (const path of temp.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});

test("key marks sync in both directions and stale local stars cannot undo a clear", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const { connection } = daemon;
  const a = await connect(connection.direct);
  const { id: projectId } = await a.call("project.add", { path: scratch() });
  const task = await a.call("task.create", { projectId, description: "Shared" });
  let board: Snapshot;
  const b = new BoardClient(connection.direct, { board: next => { board = next; } }, socket);
  clients.push(b);
  board = await b.connect();
  const taskId = task.id;
  await a.call("task.setKey", { taskId, keyTask: true, ifUnset: true });
  await expect.poll(() => board.tasks[0]?.keyTask).toBe(true);
  expect(board.tasks[0].updatedAt).toBe(task.updatedAt);
  await b.call("task.setKey", { taskId, keyTask: false });
  await expect(a.call("task.setKey", { taskId, keyTask: true, ifUnset: true })).resolves.toBe(false);
  expect((await a.call("board.get", {})).tasks[0].keyTask).toBe(false);
  await a.call("task.setKey", { taskId, keyTask: true });
  expect((await b.call("task.get", { taskId })).task.keyTask).toBe(true);
  a.close();
  b.close();
  await daemon.close();
  const restarted = await connect((await start({ home })).connection.direct);
  expect((await restarted.call("board.get", {})).tasks[0].keyTask).toBe(true);
});

test("chooses the highest shared RPC version and identifies the endpoint that must update", async () => {
  const daemon = await start();
  const old = new BoardClient(daemon.connection.direct, {}, socket, { min: 1, max: 1 });
  const latest = new BoardClient(daemon.connection.direct, {}, socket, { min: 1, max: 4 });
  const future = new BoardClient(daemon.connection.direct, {}, socket, { min: 3, max: 4 });
  clients.push(old, latest, future);
  expect((await old.connect()).rpc?.version).toBe(1);
  expect((await latest.connect()).rpc?.version).toBe(2);
  expect((await old.call("board.get", {})).projects).toEqual([]);
  await expect(old.call("chat.page", { taskId: "missing" })).rejects.toMatchObject({ side: "daemon" });
  await expect(future.connect()).rejects.toBeInstanceOf(ProtocolUpgradeError);
  expect(negotiateRpc({ min: 1, max: 2 }, { min: 3, max: 4 })).toBe("client");
  expect(negotiateRpc({ min: 3, max: 4 }, { min: 1, max: 2 })).toBe("daemon");
});

test("confirms a saved send before streaming updates, with opt-in board deltas", async () => {
  const daemon = await start();
  const frames: ServerFrame[] = [];
  const boards: Snapshot[] = [];
  const client = new BoardClient(daemon.connection.direct, { board: (snapshot) => boards.push(snapshot) }, (url) => {
    const connection = socket(url);
    connection.addEventListener("message", (event) => frames.push(JSON.parse(event.data) as ServerFrame));
    return connection;
  });
  const legacyFrames: ServerFrame[] = [];
  const legacy = new BoardClient(daemon.connection.direct, {}, (url) => {
    const connection = socket(url);
    const send = connection.send.bind(connection);
    connection.send = (data) => {
      const request = JSON.parse(String(data));
      if (request.method === "auth") delete request.params.boardDelta;
      send(JSON.stringify(request));
    };
    connection.addEventListener("message", (event) => legacyFrames.push(JSON.parse(event.data) as ServerFrame));
    return connection;
  });
  clients.push(client, legacy);
  expect((await client.connect()).chatSendStatus).toBe(true);
  expect((await legacy.connect()).rpc?.version).toBe(2);
  const project = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const controls = await client.call("chat.controls", { taskId });
  expect((await client.call("chat.page", { taskId })).task.controls).toEqual(controls);
  frames.length = 0;
  legacyFrames.length = 0;
  const send = { taskId, messageId: "first", draft: { text: "Wait forever" } };
  const acknowledged = await client.call("chat.send", send);
  expect(frames[0]).toMatchObject({ id: expect.any(Number), result: acknowledged });
  await expect.poll(() => frames.find((frame) => "event" in frame && frame.event === "board.delta"))
    .toMatchObject({ data: { chats: { upserts: [expect.objectContaining({ id: taskId, active: true })] } } });
  await expect.poll(() => frames.some((frame) => "event" in frame && frame.event === "chat.page")).toBe(true);
  await expect.poll(() => legacyFrames.find((frame) => "event" in frame && frame.event === "board" &&
    frame.data.chats?.some(({ id, active }) => id === taskId && active)))
    .toMatchObject({ data: { projects: [project], chats: [expect.objectContaining({ id: taskId, active: true, controls })] } });
  expect(legacyFrames.some((frame) => "event" in frame && frame.event === "board.delta")).toBe(false);
  expect(boards.at(-1)).toMatchObject({ projects: [project], providers: expect.any(Array), rpc: { version: 2 } });
  expect(boards.at(-1)?.chats?.[0]).not.toHaveProperty("controls");

  frames.length = 0;
  const next = { taskId, messageId: "queued", draft: { text: "Next message" } };
  await client.call("chat.send", next);
  const acknowledgement = frames.findIndex((frame) => "result" in frame);
  expect(acknowledgement).toBeGreaterThanOrEqual(0);
  await expect.poll(() => frames.findIndex((frame) => "event" in frame && frame.event === "chat.page" &&
    frame.data.queued?.some(({ id }) => id === next.messageId))).toBeGreaterThan(acknowledgement);
  await client.call("task.cancel", { taskId });
  await waitTask(client, taskId, "running");
  await client.call("project.remove", { projectId: project.id });
  await expect.poll(() => boards.at(-1)).toMatchObject({ projects: [], tasks: [], chats: [] });
});

test("persists a paused queue, de-duplicates retries, and sends edited messages in queue order", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const events: ConversationPage[] = [];
  const client = new BoardClient(daemon.connection.direct, { chatPage: (page) => events.push(page) }, socket);
  clients.push(client);
  await client.connect();
  const other = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"],
  } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.page", { taskId: task.id });
  const submit = (messageId: string, text: string) => ({ taskId: task.id, messageId, draft: { text } });
  await client.call("chat.send", submit("initial", "Wait forever"));
  const second = submit("second", "queued second");
  await Promise.all([client.call("chat.send", second), other.call("chat.send", second)]);
  await client.call("chat.send", submit("third", "queued third"));
  await other.call("chat.queue.move", { taskId: task.id, messageId: "third", direction: "up" });
  await other.call("chat.queue.edit", submit("third", "edited and sent first"));
  await expect.poll(() => events.at(-1)?.queued?.map(({ id }) => id)).toEqual(["third", "second"]);
  await client.call("task.cancel", { taskId: task.id });
  await waitTask(client, task.id, "running");
  expect((await other.call("chat.page", { taskId: task.id })).queuePaused).toBe(true);
  client.close();
  other.close();
  await daemon.close();
  const restart = await start({ home });
  const reconnected = await connect(restart.connection.direct);
  for (const messageId of ["initial", "second", "third"]) {
    await expect(reconnected.call("chat.send.status", { taskId: task.id, messageId })).resolves.toBe(true);
  }
  await expect(reconnected.call("chat.send.status", { taskId: task.id, messageId: "missing" })).resolves.toBe(false);
  await reconnected.call("chat.send", second);
  expect((await reconnected.call("chat.page", { taskId: task.id })).queued?.map(({ id }) => id)).toEqual(["third", "second"]);
  await reconnected.call("chat.queue.resume", { taskId: task.id });
  await expect.poll(async () => {
    const page = await reconnected.call("chat.page", { taskId: task.id });
    return [page.task.active, page.queued?.length, page.messages.filter(({ role }) => role === "user").map(({ id }) => id)];
  }, { timeout: 12_000 }).toEqual([false, 0, ["initial", "third", "second"]]);
  const found = await reconnected.call("chat.find", { taskId: task.id, query: "edited and sent first" });
  expect(found.matches.some(({ id }) => id === "third")).toBe(true);
});

test("holds an edited queued message across turn completion and safely reorders and clears selected messages", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const other = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const page = () => client.call("chat.page", { taskId });
  const send = (messageId: string, text: string) => client.call("chat.send", { taskId, messageId, draft: { text } });
  await send("question", "Ask several questions");
  await expect.poll(async () => (await page()).task.permission?.questions?.length, { timeout: 15_000 }).toBe(2);
  const expectedTurn = (await page()).task.activeChatTurn;
  expect(expectedTurn).toBe("question");
  for (const id of ["first", "second", "third", "fourth"]) await send(id, id);
  await other.call("chat.queue.move", { taskId, messageId: "fourth", direction: "before", relativeTo: "first" });
  await other.call("chat.queue.move", { taskId, messageId: "first", direction: "after", relativeTo: "third" });
  const lease = { taskId, messageId: "fourth", leaseId: "android-edit" };
  await expect(client.call("chat.queue.editLease", { ...lease, action: "acquire" })).resolves.toMatchObject({ text: "fourth" });
  await send("new", "newly queued on the PC");
  await other.call("chat.queue.remove", { taskId, messageIds: ["second", "third"] });
  await expect(other.call("chat.queue.remove", { taskId, messageIds: ["first", "fourth"] })).rejects.toThrow("编辑");
  await expect(other.call("chat.queue.editLease", { ...lease, leaseId: "other-edit", action: "acquire" })).rejects.toThrow("编辑");
  const permissionId = (await page()).task.permission!.id;
  await client.call("chat.question", { taskId, permissionId, answers: { choice: "One", text: "done" } });
  await expect.poll(async () => (await page()).task.active).toBe(false);
  await expect(other.call("chat.send", { taskId, messageId: "late-steer", draft: { text: "late steer" },
    intent: "steer", expectedTurn })).rejects.toThrow("原回合已结束");
  expect((await page()).queued?.map(({ id }) => id)).toEqual(["fourth", "first", "new"]);
  await expect(other.call("chat.queue.send", { taskId, messageId: "fourth" })).rejects.toThrow("编辑");
  await client.call("chat.queue.edit", { ...lease, draft: { text: "edited fourth" } });
  await client.call("chat.queue.editLease", { ...lease, action: "release" });
  await expect.poll(async () => {
    const result = await page();
    return [result.task.active, result.messages.filter(({ role }) => role === "user").map(({ text }) => text)];
  }, { timeout: 12_000 }).toEqual([false, ["Ask several questions", "edited fourth", "first", "newly queued on the PC"]]);
});

test("persists leased queue edit receipts and never reapplies a confirmed edit", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const lease = { taskId, messageId: "queued", leaseId: "original-edit" };
  const edit = { ...lease, draft: { text: "Saved edit" } };
  await client.call("chat.send", { taskId, messageId: "running", draft: { text: "Wait forever" } });
  await client.call("chat.send", { taskId, messageId: lease.messageId, draft: { text: "Queued original" } });
  await client.call("chat.queue.editLease", { ...lease, action: "acquire" });
  expect(await client.call("chat.queue.editStatus", lease)).toBe(false);
  await client.call("chat.queue.edit", edit);
  expect(await client.call("chat.queue.editStatus", lease)).toBe(true);
  expect(await client.call("chat.queue.editStatus", { ...lease, messageId: "running" })).toBe(false);
  await client.call("task.cancel", { taskId });
  await waitTask(client, taskId, "running");
  client.close();
  await daemon.close();

  const restarted = await start({ home });
  const reconnected = await connect(restarted.connection.direct);
  expect(await reconnected.call("chat.queue.editStatus", lease)).toBe(true);
  await expect(reconnected.call("chat.queue.editLease", { ...lease, action: "acquire" })).rejects.toThrow("这次编辑已保存");
  const subsequent = { ...lease, leaseId: "another-editor" };
  await reconnected.call("chat.queue.editLease", { ...subsequent, action: "acquire" });
  await reconnected.call("chat.queue.edit", { ...subsequent, draft: { text: "Later edit" } });
  await reconnected.call("chat.queue.edit", edit);
  await expect(reconnected.call("chat.queue.edit", { ...edit, draft: { text: "Different payload" } })).rejects.toThrow("其他内容");
  expect((await reconnected.call("chat.page", { taskId })).queued).toEqual([{ id: "queued", text: "Later edit" }]);
  await reconnected.call("chat.queue.resume", { taskId });
  await waitTask(reconnected, taskId, "running");
  await reconnected.call("chat.queue.edit", edit);
  expect(await reconnected.call("chat.queue.editStatus", lease)).toBe(true);
  expect((await reconnected.call("chat.page", { taskId })).messages.filter(({ id, role }) => role === "user" && id === "queued"))
    .toMatchObject([{ id: "queued", text: "Later edit" }]);
});

test("Codex reply mode is per chat, independent of plan mode and never changes the user message", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const phone = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], env: { AGENTBOARD2_A2UI: "1", FIXTURE_TASK_OPTIONS: "1" },
  } });
  const project = await client.call("project.add", { path: scratch() });
  const create = () => client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const { id: taskId } = await create();
  const current = async (id: string) => (await phone.call("chat.controls", { taskId: id }))
    .options.find(option => option.id === "replyMode")?.current;
  expect(await current(taskId)).toBe("auto");
  const send = async (text: string, messageId: string) => {
    await client.call("chat.send", { taskId, messageId, draft: { text } });
    const result = await waitTask(client, taskId, "running");
    const params = JSON.parse(readFileSync(join(project.path, ".task-options"), "utf8"));
    expect(params.input).toEqual([{ type: "text", text, text_elements: [] }]);
    expect(result.messages.findLast(m => m.role === "user")?.text).toBe(text);
    return { result, params };
  };
  const automatic = (await send("Hello", "automatic")).params.additionalContext.agentboard2_reply_mode.value;
  expect(automatic).toContain("For every supported chart or diagram, use agentboard2_ui show_ui");
  expect(automatic).toContain("StateDiagram");
  expect(automatic).toContain("FlowChart for workflows, decisions, architecture diagrams");
  expect(automatic).toContain("Avoid ASCII art");
  expect(automatic).toContain("Use Mermaid only if");
  await client.call("chat.option", { taskId, option: "replyMode", value: "plain" });
  expect(await current(taskId)).toBe("plain");
  const plain = await send("Ask UI form", "plain");
  expect(plain.result.messages.some(m => m.ui)).toBe(false);
  expect(plain.result.messages.at(-1)?.text).toContain("Text only");
  await phone.call("chat.option", { taskId, option: "replyMode", value: "interactive" });
  await client.call("chat.option", { taskId, option: "interactionMode", value: "plan" });
  const interactive = await send("Compare the timings", "interactive");
  expect(interactive.params.additionalContext.agentboard2_reply_mode.value).toContain("show_ui");
  expect(interactive.params.additionalContext.agentboard2_reply_mode.value).toContain("StateDiagram");
  expect(interactive.params.additionalContext.agentboard2_reply_mode.value).toContain("architecture diagrams");
  expect(interactive.params.additionalContext.agentboard2_reply_mode.value).toContain("Avoid ASCII art");
  expect(interactive.params.collaborationMode).toMatchObject({ mode: "plan", settings: { developer_instructions: null } });
  expect(interactive.result.task.selectedOptions?.replyMode).toBe("interactive");
  expect(await current((await create()).id)).toBe("auto");
});

test("answers an MCP form across clients and rejects invalid or stale submissions", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const phone = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const taskId = task.id;
  await client.call("chat.send", { taskId, messageId: "ui", draft: { text: "Ask UI form" } });
  const prompt = async () => (await client.call("chat.page", { taskId })).task.permission;
  await expect.poll(async () => (await prompt())?.questions?.[0]?.formTitle, { timeout: 15000 }).toBe("Build");
  const active = (await phone.call("chat.page", { taskId })).messages.filter(m => m.ui);
  expect(active).toHaveLength(1);
  expect(active[0].text).toContain("25%");
  const permissionId = (await prompt())!.id;
  const answers = { platform: "unknown", branch: "main", cache: "是" };
  await expect(client.call("chat.question", { taskId, permissionId, answers })).rejects.toThrow();
  await phone.call("task.permission", { taskId, permissionId, optionId: "PC" });
  expect((await prompt())?.questions?.map(q => q.id)).toEqual(["branch", "cache"]);
  await expect(client.call("chat.question", { taskId, permissionId, answers: { ...answers, platform: "Android" } })).rejects.toThrow();
  await client.call("chat.question", { taskId, permissionId: (await prompt())!.id, answers: { branch: "main", cache: "是" } });
  expect((await waitTask(client, taskId, "running")).messages.at(-1)?.text).toContain('{"platform":"PC","branch":"main","cache":"是"}');
  await client.call("chat.send", { taskId, messageId: "follow-up", draft: { text: "Explain the native path" } });
  await waitTask(client, taskId, "running");
  const reconnected = await connect(daemon.connection.direct);
  const saved = (await reconnected.call("chat.page", { taskId })).messages;
  expect(saved.filter(m => m.ui).map(m => m.id)).toEqual([active[0].id]);
  expect(saved.find(m => m.ui)?.text).toContain("100%");
  const dashboard = saved.find(m => m.ui)!;
  expect(dashboard.text).toContain("Native Renderer → UE RHI");
  expect(dashboard.ui?.components).toContainEqual(expect.objectContaining({
    component: "FlowChart", label: "Web Game 到 GPU 的两条路径",
    edges: expect.arrayContaining([{ from: "blink", to: "rhi" }, { from: "native", to: "rhi" }]),
  }));
  expect(saved.some(m => m.text.includes("已关闭"))).toBe(true);
});

test("answers multiple Codex questions atomically and rejects stale decisions", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"],
  } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.send", { taskId: task.id, messageId: "question-message", draft: { text: "Ask several questions" } });
  const page = () => client.call("chat.page", { taskId: task.id });
  await expect.poll(async () => (await page()).task.permission?.questions?.length, { timeout: 15_000 }).toBe(2);
  const permissionId = (await page()).task.permission!.id;
  await expect(client.call("chat.question", { taskId: task.id, permissionId, answers: { choice: "One" } })).rejects.toThrow();
  const decision = { taskId: task.id, permissionId, answers: { choice: "One", text: "typed answer" } };
  await client.call("chat.question", decision);
  await expect(client.call("chat.question", decision)).rejects.toThrow();
  expect((await waitTask(client, task.id, "running")).messages.at(-1)?.text).toContain("One / typed answer");
});

test("records each mobile answer once and exposes the approval choices offered by Codex", async () => {
  const daemon = await start();
  const phone = await connect(daemon.connection.direct);
  const pc = await connect(daemon.connection.direct);
  await pc.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await pc.call("project.add", { path: scratch() });
  const { id: taskId } = await phone.call("chat.create", { projectId: project.id, providerId: "codex" });
  const page = () => pc.call("chat.page", { taskId });
  const send = (text: string) => phone.call("chat.send", { taskId, messageId: text, draft: { text } });
  await send("Ask several questions");
  await expect.poll(async () => (await page()).task.permission?.title, { timeout: 15_000 }).toBe("Choose one");
  const first = (await page()).task.permission!;
  const decision = { taskId, permissionId: first.id, optionId: "One" };
  await phone.call("task.permission", decision);
  await expect(pc.call("task.permission", decision)).rejects.toThrow();
  const afterFirst = await page();
  expect(afterFirst.task.permission?.title).toBe("Explain the choice");
  expect(afterFirst.task.permission?.questions?.map(({ id }) => id)).toEqual(["text"]);
  expect(afterFirst.messages.flatMap(({ timeline }) => timeline?.kind === "input" ? [timeline.text] : [])).toEqual(["One"]);
  await pc.call("chat.question", { taskId, permissionId: afterFirst.task.permission!.id, answers: { choice: "Two", text: "a typed answer" } });
  const finished = await waitTask(pc, taskId, "running");
  expect(finished.messages.at(-1)?.text).toContain("One / a typed answer");
  expect(finished.messages.flatMap(({ timeline }) => timeline?.kind === "input" ? [timeline.text] : [])).toEqual(["One", "a typed answer"]);
  const find = { taskId, query: "Explain the choice" };
  expect((await pc.call("chat.find", find)).matches).toHaveLength(0);
  expect((await phone.call("chat.find", { ...find, includePromptReplies: true })).matches).toHaveLength(1);

  await send("Permission scoped options");
  await expect.poll(async () => (await page()).task.permission?.context?.detail).toBe("fixture command");
  const approval = (await page()).task.permission!;
  expect(approval.context).toMatchObject({ action: "command", reason: "Fixture approval reason" });
  expect(approval.options.map(({ id }) => id)).toEqual(["acceptForSession", "decline"]);
  await expect(phone.call("task.permission", { taskId, permissionId: approval.id, optionId: "accept" })).rejects.toThrow();
  await phone.call("task.permission", { taskId, permissionId: approval.id, optionId: "acceptForSession" });
  const approved = await waitTask(pc, taskId, "running");
  expect(approved.messages.at(-1)?.text).toContain("Allowed for this session");
  expect(approved.messages.at(-2)?.timeline).toMatchObject({ kind: "input", status: "permission", text: "在此会话中允许" });

  await send("Permission to stop");
  await expect.poll(async () => (await page()).task.permission?.options.find(({ id }) => id === "cancel")?.interruptsTurn).toBe(true);
  await send("Remain queued after stopping");
  const expectedTurn = (await page()).task.activeChatTurn!;
  await expect(pc.call("chat.queue.send", { taskId, expectedTurn: null,
    messageId: (await page()).queued![0].id })).rejects.toThrow("已有回合在执行");
  await phone.call("task.permission", { taskId, permissionId: (await page()).task.permission!.id, optionId: "cancel" });
  await expect.poll(async () => {
    const state = await page();
    return [state.task.active, state.queuePaused, state.queued?.map(({ text }) => text)];
  }).toEqual([false, true, ["Remain queued after stopping"]]);
  await expect(pc.call("chat.queue.send", { taskId, expectedTurn,
    messageId: (await page()).queued![0].id })).rejects.toThrow("消息仍在队列中");
  expect((await page()).queued?.map(({ text }) => text)).toEqual(["Remain queued after stopping"]);
});

test("reads only verified historical Codex counts from the matching project and profile", async () => {
  const cwd = scratch();
  const home = scratch();
  const id = randomUUID();
  const dir = join(home, "sessions");
  mkdirSync(dir);
  const path = join(dir, "rollout-test-" + id + ".jsonl");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([{ cwd, id, path }]));
  writeFileSync(path, [
    { type: "session_meta", payload: { id, cwd } },
    { type: "event_msg", payload: { type: "token_count", info: {
      total_token_usage: { input_tokens: 145, output_tokens: 30, cached_input_tokens: 40, total_tokens: 175 },
    } } },
    { type: "event_msg", payload: { type: "token_count", info: null } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const launch = { command: process.execPath, args: [fixture, "codex"], cwd, env: { CODEX_HOME: home } };
  const read = (cwd: string) => readCodexTokenHistory(launch, [{ id, cwd }], AbortSignal.timeout(10000));
  expect((await read(cwd)).get(id)).toEqual({ input: 145, output: 30, cached: 40, total: 175 });
  expect((await read(scratch())).size).toBe(0);
});

test("meters regular tasks, restarted Codex sessions and ACP chats, and reads plan quota without a thread", async () => {
  const home = scratch();
  const server = await start({ home });
  const client = await connect(server.connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  for (const providerId of ["codex", "cursor"]) {
    await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  }
  expect(await client.call("provider.usage", { providerId: "codex" })).toMatchObject({
    plan: "pro", windows: [{ label: "5 小时", usedPercent: 17 }, { label: "每周", usedPercent: 85, resetsAt: 2000000000 }],
  });
  expect((await client.call("board.get", {})).chats).toHaveLength(0);
  const { id: taskId } = await client.call("task.create", { projectId, description: "Metered first",
    execution: { providerId: "codex" } });
  await client.call("task.start", { taskId });
  expect((await waitTask(client, taskId, "running")).task.tokens?.total).toBe(1234);
  client.close();
  await server.close();
  const reopened = await connect((await start({ home })).connection.direct);
  await reopened.call("task.message", { taskId, text: "Metered second" });
  const { task } = await waitTask(reopened, taskId, "running");
  expect(task.tokens).toEqual({ total: 2468, input: 2200, output: 268, cached: 1200 });
  expect(task.controls?.context?.used).toBe(1234);
  expect(task.tokenBuckets).toMatchObject([{ providerId: "codex", total: 2468 }]);
  const fork = await reopened.call("chat.fork", { taskId });
  expect(fork.tokens).toBeUndefined();
  expect(fork.tokenBuckets).toBeUndefined();
  const { id } = await reopened.call("chat.create", { projectId, providerId: "cursor" });
  for (const text of ["Metered one", "Metered two"]) {
    await reopened.call("chat.send", { taskId: id, messageId: text, draft: { text } });
    await waitTask(reopened, id, "running");
  }
  const board = await reopened.call("board.get", {});
  expect(board.chats?.find(t => t.id === id)?.tokens).toEqual({ total: 480, input: 400, output: 80, cached: 200 });
});

test("preserves the source on fork and persists a provider-confirmed rewind", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const seen: ConversationPage[] = [];
  const client = new BoardClient(daemon.connection.direct, { chatPage: (page) => seen.push(page) }, socket);
  clients.push(client);
  await client.connect();
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.page", { taskId: task.id });
  const controls = await client.call("chat.controls", { taskId: task.id });
  expect(controls.goal).toBeNull();
  expect(controls.usage?.at(0)?.usedPercent).toBe(17);
  expect((await client.call("chat.goal", { taskId: task.id, action: "set", objective: "Test goal" })).goal?.objective).toBe("Test goal");
  await client.call("chat.goal", { taskId: task.id, action: "clear" });
  for (const text of ["Keep this prompt", "Discard this prompt"]) {
    await client.call("chat.send", { taskId: task.id, messageId: text, draft: { text } });
    await waitTask(client, task.id, "running");
  }
  await expect.poll(() => seen.some((page) => page.messages.some((row) => row.id === "Discard this prompt" && row.nativeTurnId))).toBe(true);
  const source = await client.call("chat.session.info", { taskId: task.id });
  const fork = await client.call("chat.fork", { taskId: task.id, messageId: "Keep this prompt" });
  expect(fork.forkedFrom).toMatchObject({ taskId: task.id, title: "Keep this prompt", throughMessageId: expect.any(String) });
  expect((await client.call("chat.session.info", { taskId: fork.id })).id).not.toBe(source.id);
  expect((await client.call("chat.page", { taskId: fork.id })).messages.filter(({ role }) => role === "user").map(({ id }) => id))
    .toEqual(["Keep this prompt"]);
  expect((await client.call("chat.page", { taskId: task.id })).messages.filter(({ role }) => role === "user")).toHaveLength(2);
  const current = await client.call("chat.page", { taskId: task.id });
  const rewind = { taskId: task.id, messageId: "Discard this prompt", expectedEpoch: current.epoch, expectedTotal: current.total, requestId: "phone-rewind" };
  await expect(client.call("chat.rewind", { ...rewind, recoveryOnly: true })).rejects.toThrow("待确认的回退已更新");
  await expect(client.call("chat.rewind", { ...rewind, expectedTotal: current.total - 1 })).rejects.toThrow();
  await client.call("chat.rewind", rewind);
  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const reopened = await connect(restarted.connection.direct);
  await reopened.call("chat.rewind", rewind);
  await expect(reopened.call("chat.rewind", { ...rewind, messageId: "Keep this prompt" })).rejects.toThrow();
  await expect(reopened.call("chat.rewind", { ...rewind, requestId: "stale-phone-rewind", messageId: "Keep this prompt" })).rejects.toThrow();
  const page = await reopened.call("chat.page", { taskId: task.id });
  expect(page.epoch).toBe(1);
  expect(page.messages.filter(({ role }) => role === "user").map(({ id }) => id)).toEqual(["Keep this prompt"]);
  await reopened.call("chat.rewind", { taskId: task.id, messageId: "Keep this prompt" });
  await reopened.call("chat.rewind", rewind);
  expect((await reopened.call("chat.page", { taskId: task.id })).epoch).toBe(2);
});

test("recovers a previously started command rewind from a fresh client", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const messageId = randomUUID();
  await client.call("chat.send", { taskId: task.id, messageId, draft: { text: "/compact" } });
  await waitTask(client, task.id, "running");
  const original = await client.call("chat.page", { taskId: task.id });
  const target = original.messages.find(({ id }) => id === messageId)?.nativeTurnId;
  expect(target).toBeTruthy();
  client.close();
  await daemon.close();

  // Reproduce a journal from before command rows were excluded, with the rewind still in doubt.
  const database = new DatabaseSync(join(home, "board.db"));
  try {
    database.prepare(`UPDATE messages SET data = json_set(data, '$.command', 'compact')
      WHERE task_id = ? AND json_extract(data, '$.id') = ?`).run(task.id, messageId);
    database.prepare("UPDATE board SET data = json_set(data, '$.tasks[0].pendingRewind', json(?))")
      .run(JSON.stringify({ target, originalTail: target, retainedTail: null }));
  } finally {
    database.close();
  }

  const restarted = await start({ home });
  const freshClient = await connect(restarted.connection.direct);
  const pending = await freshClient.call("chat.page", { taskId: task.id, aroundMessageId: messageId });
  expect(pending.task.pendingRewindMessageId).toBe(messageId);
  await freshClient.call("chat.rewind", {
    taskId: task.id, messageId, expectedEpoch: pending.epoch, expectedTotal: pending.total, requestId: randomUUID(), recoveryOnly: true,
  });
  const settled = await freshClient.call("chat.page", { taskId: task.id });
  expect(settled.task.pendingRewindMessageId).toBeUndefined();
  expect(settled.epoch).toBe(original.epoch + 1);
  expect(settled.messages).toEqual([]);
});

test("indexes scoped conversation bodies after opt-in and removes rewound text", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const other = await client.call("project.add", { path: scratch() });
  expect(await client.call("chat.resume.workspaces", { scope: "all" })).toEqual([
    { projectId: project.id, cwd: project.path }, { projectId: other.id, cwd: other.path },
  ]);
  await expect(client.call("chat.resume.workspaces", { scope: "project" })).rejects.toThrow(/requires a task/);
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex", title: "Search origin" });
  const foreign = await client.call("chat.create", { projectId: other.id, providerId: "codex", title: "Other project" });
  const body = "bluebird tokenizer 青蓝";
  const prompt = "Visible preview " + "Background line. ".repeat(32) + body;
  await client.call("chat.send", { taskId: task.id, messageId: "indexed-body", draft: { text: prompt } });
  await waitTask(client, task.id, "running");
  const search = (query: string, scope: "workspace" | "project" | "all" = "workspace") =>
    client.call("chat.resume.search", { taskId: task.id, providerId: "codex", scope, query });
  expect((await client.call("board.get", {})).resumeSearch).toMatchObject({ enabled: false });
  const preview = await client.call("chat.resume.preview", { source: "saved", taskId: task.id });
  expect(preview.firstPrompt).toBe(prompt);
  expect(preview.recent.map(({ role }) => role)).toEqual(["user", "assistant"]);
  expect(await search("Visible preview")).toMatchObject([{ taskId: task.id }]);
  expect(await search(body)).toEqual([]);

  await client.call("chat.resume.search.configure", { enabled: true });
  expect(await search("BLUEBIRD 青蓝")).toMatchObject([{ taskId: task.id, excerpt: expect.stringContaining(body) }]);
  expect(await search("青蓝")).toMatchObject([{ taskId: task.id }]);
  await client.call("chat.send", { taskId: foreign.id, messageId: "other-body", draft: { text: prompt } });
  await waitTask(client, foreign.id, "running");
  expect((await search(body, "project")).map(({ taskId }) => taskId)).toEqual([task.id]);
  expect(new Set((await search(body, "all")).map(({ taskId }) => taskId))).toEqual(new Set([task.id, foreign.id]));
  expect(await client.call("chat.resume.search", { taskId: task.id, scope: "all", providerId: "cursor", query: body })).toEqual([]);
  const scopedInput = { taskId: task.id, scope: "project" as const, query: body };
  await expect(client.call("chat.resume.search", { scope: "workspace", query: body })).rejects.toThrow(/require a task/);
  expect(await client.call("chat.resume.search", { ...scopedInput, providerIds: ["cursor", "antigravity"] })).toEqual([]);
  expect(await client.call("chat.resume.search", { ...scopedInput, providerIds: ["cursor", "codex"] }))
    .toMatchObject([{ taskId: task.id }]);
  const { host } = await client.call("board.get", {});
  const logicalId = logicalProjectId(project, host.id);
  const previous = logicalProjectId(other, host.id);
  await expect(client.call("chat.resume.workspaces", {
    scope: "project", projectIds: [other.id], logicalId,
  })).rejects.toThrow(/项目关联已更新/);
  await client.call("project.associate", { projectId: other.id, logicalId, expectedLogicalId: previous });
  await expect(client.call("project.associate", {
    projectId: other.id, logicalId: null, expectedLogicalId: previous,
  })).rejects.toThrow(/项目关联已更新/);
  expect(new Set((await search(body, "project")).map(({ taskId }) => taskId))).toEqual(new Set([task.id, foreign.id]));
  expect((await search(body, "workspace")).map(({ taskId }) => taskId)).toEqual([task.id]);
  expect(await client.call("chat.resume.workspaces", { scope: "project", projectIds: [other.id], logicalId })).toEqual([
    { projectId: other.id, cwd: other.path },
  ]);
  expect((await client.call("chat.resume.search", { scope: "project", projectIds: [other.id], logicalId, query: body }))
    .map(({ taskId }) => taskId)).toEqual([foreign.id]);

  await client.call("chat.rewind", { taskId: task.id, messageId: "indexed-body" });
  expect(await search(body)).toEqual([]);
  client.close();
  await daemon.close();
  const reopened = await connect((await start({ home })).connection.direct);
  expect((await reopened.call("board.get", {})).projects.find(({ id }) => id === other.id)?.logicalId).toBe(logicalId);
  await reopened.call("project.associate", { projectId: other.id, logicalId: null, expectedLogicalId: logicalId });
  await expect(reopened.call("chat.resume.search", { scope: "project", projectIds: [other.id], logicalId, query: body }))
    .rejects.toThrow(/项目关联已更新/);
  expect((await reopened.call("board.get", {})).resumeSearch).toMatchObject({ enabled: true });
  const input = { taskId: task.id, scope: "all" as const, query: body };
  expect((await reopened.call("chat.resume.search", input)).map(({ taskId }) => taskId)).toEqual([foreign.id]);
  await reopened.call("chat.resume.search.configure", { enabled: false });
  expect(await reopened.call("chat.resume.search", input)).toEqual([]);
  await reopened.call("chat.resume.search.configure", { enabled: true });
  expect((await reopened.call("chat.resume.search", input)).map(({ taskId }) => taskId)).toEqual([foreign.id]);
}, 40_000);

test("forks a completed reply while chat controls are reopening the saved Codex session", async () => {
  const client = await connect((await start()).connection.direct);
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const project = await client.call("project.add", { path: scratch() });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId });
  await client.call("chat.send", { taskId, messageId: "first", draft: { text: "Original question" } });
  const completed = await waitTask(client, taskId, "running");
  const answer = completed.messages.findLast(row => row.role === "assistant")!;
  const original = await client.call("chat.session.info", { taskId });
  // Drop the live session, keeping the persisted reply and its native turn.
  await client.call("provider.set", { providerId, config: { enabled: true } });
  const [, child] = await Promise.all([
    client.call("chat.controls", { taskId }),
    client.call("chat.fork", { taskId, messageId: answer.id }),
  ]);
  expect(child.forkedFrom).toMatchObject({ taskId, throughMessageId: answer.id });
  expect((await client.call("chat.session.info", { taskId })).id).toBe(original.id);
  expect((await client.call("chat.session.info", { taskId: child.id })).id).not.toBe(original.id);
  expect((await client.call("chat.page", { taskId: child.id })).messages.map(row => row.id))
    .toEqual(completed.messages.map(row => row.id));
});

test("forks a completed Codex reply during another turn without sharing the active turn", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const project = await client.call("project.add", { path: scratch() });
  const parent = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  const taskId = parent.id;
  await client.call("chat.send", { taskId, messageId: "finished", draft: { text: "Finish the first answer" } });
  const completed = await waitTask(client, taskId, "running");
  const answer = completed.messages.findLast(({ role }) => role === "assistant")!;
  expect(answer.nativeTurnId).toBeTruthy();
  await client.call("chat.send", { taskId, messageId: "live", draft: { text: "Wait forever" } });
  await expect.poll(async () => {
    const page = await client.call("chat.page", { taskId });
    return [page.task.active, !!page.messages.find(({ id }) => id === "live")?.nativeTurnId];
  }).toEqual([true, true]);
  await expect(client.call("chat.fork", { taskId })).rejects.toThrow();
  await expect(client.call("chat.fork", { taskId, messageId: "live" })).rejects.toThrow();
  const child = await client.call("chat.fork", { taskId, messageId: answer.id });
  expect(child.forkedFrom).toMatchObject({ taskId, throughMessageId: answer.id, inheritedMessages: completed.messages.length });
  const inherited = await client.call("chat.page", { taskId: child.id });
  expect(inherited.messages.map(({ id }) => id)).toEqual(completed.messages.map(({ id }) => id));
  await client.call("chat.send", { taskId: child.id, messageId: "side", draft: { text: "A branch-only follow-up" } });
  const followed = await waitTask(client, child.id, "running");
  expect(followed.messages.some(({ id }) => id === "side")).toBe(true);
  const untouched = await client.call("chat.page", { taskId });
  expect(untouched.task.activeChatTurn).toBe("live");
  expect(untouched.messages.some(({ id }) => id === "side")).toBe(false);
  await client.call("task.cancel", { taskId, expectedTurn: "live" });
  await waitTask(client, taskId, "running");
});

test("Antigravity separates Chat credentials from host CLI settings and shares the OAuth URL only with the starter", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const observer = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "antigravity", config: {
    command: process.execPath, args: [fixture, "antigravity"], env: { AGY_ADC_AUTH: "true" },
  } });
  const begin = await client.call("provider.antigravity.login", {});
  const flowId = begin.flow!.id!;
  await expect.poll(async () => (await client.call("provider.antigravity.auth", {})).flow?.phase, { timeout: 10_000 })
    .toBe("waiting");
  expect((await client.call("provider.antigravity.auth", {})).flow?.url).toMatch(/^https:\/\/accounts.google.com\//u);
  expect((await observer.call("provider.antigravity.auth", {})).flow).toEqual({ phase: "waiting" });
  await expect(observer.call("provider.antigravity.answer", { flowId, answer: "fixture-login-code" })).rejects.toThrow();
  await expect(client.call("provider.antigravity.answer", { flowId, answer: "https://example.org/?code=wrong" })).rejects.toThrow();
  await client.call("provider.antigravity.answer", { flowId, answer: "fixture-login-code" });
  await expect.poll(async () => (await client.call("provider.antigravity.auth", {})).flow?.phase, { timeout: 10_000 })
    .toBe("signedIn");
  const status = await client.call("provider.antigravity.configure", {
    auth: { method: "gemini-api-key" }, apiKey: "fixture-api-key",
  });
  expect(status.savedKey).toBe(true);
  expect(JSON.stringify(status)).not.toContain("fixture-api-key");
  expect(JSON.stringify(await client.call("board.get", {}))).not.toContain("fixture-api-key");
  expect(readFileSync(join(home, "board.db-wal")).includes(Buffer.from("fixture-api-key"))).toBe(false);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  const conversation = await client.call("chat.create", { projectId: project.id, providerId: "antigravity" });
  await client.call("chat.controls", { taskId: conversation.id });
  const launchRecord = () => JSON.parse(readFileSync(join(cwd, ".agentboard-acp-auth.json"), "utf8"));
  expect(launchRecord()).toMatchObject({ method: "gemini-api-key", testKey: true, inheritedSelector: false });
  await client.call("provider.antigravity.configure", {
    auth: { method: "agent-platform", gcpProject: "fixture-cloud", gcpLocation: "global" }, apiKey: null,
  });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({
    method: "agent-platform", testKey: false, inheritedSelector: false, project: "fixture-cloud", location: "global",
  });
  await client.call("provider.antigravity.configure", {
    auth: { method: "oauth-business", gcpProject: "enterprise-fixture", gcpLocation: "us-central1" },
  });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({
    method: "oauth-business", testKey: false, inheritedSelector: false,
    project: "enterprise-fixture", location: "us-central1",
  });
  await client.call("provider.antigravity.configure", { auth: { method: "oauth-personal" } });
  await client.call("chat.controls", { taskId: conversation.id });
  expect(launchRecord()).toMatchObject({ method: "oauth-personal", testKey: false, inheritedSelector: false });
});

test.each(["codebuddy", "claude"])("searches and imports %s transcripts within their recorded workspace", async (providerId) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const providerHome = scratch();
  const bucket = providerId === "claude" ? cwd.replace(/[^a-zA-Z0-9-]/gu, "-")
    : cwd.replace(/[/\\:]+/gu, "-").replace(/-+/gu, "-").replace(/^-|-$/gu, "");
  const folder = join(providerHome, "projects", bucket);
  mkdirSync(folder, { recursive: true });
  const sessionId = "d3dbf4d0-1da2-4844-9ed7-a857f2ed84ae";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(folder, sessionId + ".jsonl"), [
    { type: "message", sessionId, cwd, role: "user", content: "First CodeBuddy question" },
    { type: "message", sessionId, cwd, role: "assistant", content: [{ type: "output_text", text: "CodeBuddy answered" }] },
  ].map((row) => JSON.stringify(row)).join("\n"));
  const mismatched = "764ff196-0557-4729-bc7b-6c761084467a";
  writeFileSync(join(folder, mismatched + ".jsonl"), JSON.stringify({
    type: "message", sessionId: mismatched, cwd: scratch(), role: "user", content: "Other project message",
  }));
  const homeVariable = providerId === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEBUDDY_CONFIG_DIR";
  await client.call("provider.set", { providerId, config: {
    enabled: true, command: process.execPath, args: [fixture, providerId], env: { [homeVariable]: providerHome },
  } });
  const project = await client.call("project.add", { path: cwd });
  const view = await client.call("chat.history", { projectId: project.id, providerId });
  expect(view.map(({ id }) => id)).toEqual([sessionId]);
  const chat = await client.call("chat.adopt", { projectId: project.id, providerId, sessionId });
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text))
    .toEqual(["First CodeBuddy question", "CodeBuddy answered"]);

  const large = "88e1faac-be12-4ba0-a04f-b0dc26112f11";
  writeFileSync(join(cwd, `.agentboard-fixture-${large}`), "created");
  const first = JSON.stringify({ type: "message", sessionId: large, cwd, role: "user", content: "Head prompt" });
  const tail = JSON.stringify({ type: "message", sessionId: large, cwd, role: "assistant", content: "Newest CLI response" });
  const padding = JSON.stringify({ type: "metadata", padding: "x".repeat(720 * 1024) }) + "\n";
  const ancient = JSON.stringify({ type: "message", sessionId: large, cwd, role: "assistant", content: "Original transcript marker 丹青" });
  writeFileSync(join(folder, large + ".jsonl"), `${first}\n${ancient}\n${padding.repeat(19)}${tail}\n`);
  const origin = await client.call("chat.create", { projectId: project.id, providerId });
  const location = { projectId: project.id, scopeTaskId: origin.id, providerId };
  const choices = await client.call("chat.history", { ...location, unopenedOnly: true });
  expect(choices.map(({ id }) => id)).toEqual([large]);
  const search = { ...location, sessions: [{ id: large, resumeKey: choices[0].resumeKey! }], query: "marker 丹青" };
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  await client.call("chat.resume.search.configure", { enabled: true });
  expect((await client.call("chat.resume.nativeSearch", search)).matches).toEqual([
    { id: large, role: "assistant", excerpt: "Original transcript marker 丹青" },
  ]);
  expect(readFileSync(join(cwd, `.agentboard-fixture-${large}`), "utf8")).toBe("created");
  const longChat = await client.call("chat.adopt", { projectId: project.id, providerId, sessionId: large });
  expect((await client.call("task.get", { taskId: longChat.id })).messages.at(-1)?.text).toBe("Newest CLI response");
});

test("a CLI-first tab adopts a native conversation without replacing the board tab", async () => {
  const home = scratch();
  const providerModule = pathToFileURL(resolve("packages/providers/dist/index.js")).href;
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["terminal-agent.mjs"] }));
  writeFileSync(join(home, "terminal-agent.mjs"), `
    import { builtInProviders } from ${JSON.stringify(providerModule)};
    export default {
      ...builtInProviders.find(({ id }) => id === "codex"), id: "terminal-fixture",
      command: ${JSON.stringify(process.execPath)}, args: ${JSON.stringify([fixture, "codex"])},
      terminal: { command: ${JSON.stringify(process.execPath)} },
    };
  `);
  const client = await connect((await start({ home })).connection.direct);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  const providerId = "terminal-fixture";
  const chat = await client.call("chat.create", { projectId: project.id, providerId });
  const started = await client.call("chat.terminal.open", { taskId: chat.id });
  expect(started.terminal?.active).toBe(true);
  expect(started.nativeConversationPending).toBe(true);
  await client.call("chat.terminal.close", { taskId: chat.id });
  await expect(client.call("task.message", { taskId: chat.id, text: "Should not fork silently" })).rejects.toThrow();
  const sessionId = "b379bdad-5220-4a2c-9470-7fb3de129b8e";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([
    { id: sessionId, cwd, name: "Started in CLI", updatedAt: 1_778_000_000, prompt: "CLI input", reply: "CLI output" },
  ]));
  const adopted = await client.call("chat.adopt", { projectId: project.id, providerId, taskId: chat.id, sessionId });
  expect(adopted.id).toBe(chat.id);
  expect(adopted.nativeConversationPending).toBeUndefined();
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text)).toEqual(["CLI input", "CLI output"]);
});

test.each(["codex", "antigravity", "pi"])("%s imports project CLI history and continues its native conversation", async (providerId) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const other = scratch();
  const project = await client.call("project.add", { path: cwd });
  const sessionId = "4db84f5d-fcd7-4cd1-852b-fd8c286b1ae1";
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([
    { id: sessionId, cwd, name: "CLI from this project", updatedAt: 1_778_000_000, prompt: "Prior question", reply: "Prior answer" },
    { id: "another-session", name: "A different project", cwd: other, updatedAt: 1_778_000_001 },
  ]));
  await client.call("provider.set", { providerId, config: { enabled: true, command: process.execPath, args: [fixture, providerId] } });
  expect(await client.call("chat.history", { projectId: project.id, providerId })).toEqual([
    { id: sessionId, title: "CLI from this project", updatedAt: new Date(1_778_000_000_000).toISOString() },
  ]);
  const scope = await client.call("chat.create", { projectId: project.id, providerId });
  const anotherScope = await client.call("chat.create", { projectId: project.id, providerId });
  const otherProject = await client.call("project.add", { path: other });
  const history = { projectId: project.id, providerId, scopeTaskId: scope.id, unopenedOnly: true };
  const rows = await client.call("chat.history", history);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: sessionId, resumeKey: expect.stringMatching(/^[\da-f]{64}$/u) });
  const resume = { projectId: project.id, providerId, scopeTaskId: scope.id, sessionId, resumeKey: rows[0].resumeKey };
  if (providerId === "codex") {
    const preview = { ...resume, source: "native" as const, resumeKey: rows[0].resumeKey! };
    expect(await client.call("chat.resume.preview", preview)).toEqual({
      firstPrompt: "Prior question",
      recent: [{ role: "user", excerpt: "Prior question" }, { role: "assistant", excerpt: "Prior answer" }],
    });
    expect(await client.call("chat.resume.preview", { ...preview, scopeTaskId: anotherScope.id })).toEqual({ recent: [] });
    expect(readFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "utf8")).toBe("created");
    const search = { projectId: project.id, providerId, scopeTaskId: scope.id,
      sessions: [{ id: sessionId, resumeKey: rows[0].resumeKey! }], query: "prior answer" };
    expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
    await client.call("chat.resume.search.configure", { enabled: true });
    expect((await client.call("chat.resume.nativeSearch", search)).matches).toEqual([
      { id: sessionId, role: "assistant", excerpt: "Prior answer" },
    ]);
    expect(readFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "utf8")).toBe("created");
    expect(await client.call("chat.resume.nativeSearch", { ...search, scopeTaskId: anotherScope.id })).toEqual({ matches: [] });
    const path = join(cwd, ".agentboard-native-history.json");
    const listed = readFileSync(path, "utf8");
    writeFileSync(path, "[]");
    expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
    writeFileSync(path, listed);
    const pending = client.call("chat.resume.nativeSearch", { ...search, requestId: "cancel-cli-search" });
    expect(await client.call("chat.resume.nativeSearch.cancel", { requestId: "cancel-cli-search" })).toBe(true);
    expect(await pending).toEqual({ matches: [] });
    await client.call("chat.resume.search.configure", { enabled: false });
    expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  }
  await expect(client.call("chat.history", { ...history, projectId: otherProject.id })).rejects.toThrow("不属于当前工作区");
  await expect(client.call("chat.adopt", { ...resume, scopeTaskId: anotherScope.id })).rejects.toThrow("工作区或账号已变化");
  await expect(client.call("chat.adopt", { projectId: project.id, providerId, sessionId: "another-session" })).rejects.toThrow();
  const chat = await client.call("chat.adopt", resume);
  if (providerId === "pi") expect(chat.controls?.options.map(({ id }) => id)).toEqual(["thought_level"]);
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text)).toEqual(["Prior question", "Prior answer"]);
  expect((await client.call("chat.adopt", { projectId: project.id, providerId, sessionId })).id).toBe(chat.id);
  expect(await client.call("chat.history", history)).toEqual([]);
  expect((await client.call("chat.adopt", resume)).id).toBe(chat.id);
  await client.call("task.message", { taskId: chat.id, text: "Continue imported CLI" });
  const continued = await waitTask(client, chat.id, "running");
  expect(continued.messages.at(-1)?.text).toContain(`fixture session ${sessionId}: Continue imported CLI [restored]`);
});

test("indexes prompts outside the latest page and opens a window containing the selected prompt", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const sessionId = randomUUID();
  const title = "Rail test";
  const turns = Array.from({ length: 28 }, (_, index) => ({ id: `rail-turn-${index}`, items: [
    { type: "userMessage", content: [{ type: "text", text: `Parser prompt ${index + 1}` }] },
    { type: "agentMessage", text: `### Parser reply ${index + 1}\n\n` + "```powershell\nOutput example; OUTPUT example\n```\n\nReady for **review**." },
  ] }));
  writeFileSync(join(cwd, `.agentboard-fixture-${sessionId}`), "created");
  writeFileSync(join(cwd, ".agentboard-native-history.json"), JSON.stringify([
    { id: sessionId, cwd, name: title, updatedAt: 1_785_000_008, prompt: "Parser prompt 1", turns },
  ]));
  await client.call("provider.set", { providerId: "codex", config: {
    enabled: true, command: process.execPath, args: [fixture, "codex"],
  } });
  const project = await client.call("project.add", { path: cwd });
  const chat = await client.call("chat.adopt", { projectId: project.id, providerId: "codex", sessionId });
  const latest = await client.call("chat.page", { taskId: chat.id });
  const outline = await client.call("chat.outline", { taskId: chat.id });
  expect(outline).toMatchObject({ total: 56, epoch: latest.epoch, omitted: 0 });
  expect(outline.rows).toHaveLength(28);
  expect(outline.rows[0]).toMatchObject({ index: 0, preview: "Parser prompt 1", reply: "Parser reply 1 Ready for review." });
  expect(outline.rows.at(-1)).toMatchObject({ index: 54, preview: "Parser prompt 28", reply: "Parser reply 28 Ready for review." });
  expect(latest.start).toBeGreaterThan(outline.rows[0].index);
  const early = await client.call("chat.page", { taskId: chat.id, around: outline.rows[25].index, aroundMessageId: outline.rows[0].id });
  expect(early.messages[0].id).toBe(outline.rows[0].id);
  expect(early.messages[12].id).toBe(outline.rows[6].id);
  const range = { taskId: chat.id, from: latest.start, to: latest.start + latest.messages.length };
  const hits = await client.call("chat.find.occurrences", { ...range, query: "Output example", ordinal: 1 });
  expect(hits).toMatchObject({ total: 56, before: 16, hit: { index: 1, occurrence: 1 } });
  expect(hits.covered).toHaveLength(20);
  expect(hits.covered.every(({ count }) => count === 2)).toBe(true);
  expect(await client.call("chat.find.occurrences", { ...range, query: "ready for review.", ordinal: 27 }))
    .toMatchObject({ total: 28, before: 8, hit: { index: 55, occurrence: 0 } });
  expect(await client.call("chat.find.occurrences", { ...range, query: "Output .+" }))
    .toEqual({ total: 0, before: 0, covered: [] });
  const context = await client.call("chat.context.copy", { taskId: chat.id, epoch: latest.epoch });
  expect(context.text).toContain("[user] Parser prompt 1\n\n[assistant] ### Parser reply 1");
  expect(context.text).toContain("[user] Parser prompt 28\n\n[assistant] ### Parser reply 28");
  expect(context.text.length).toBeLessThanOrEqual(36_000);
  await expect(client.call("chat.context.copy", { taskId: chat.id, epoch: latest.epoch + 1 })).rejects.toThrow("已变化");
});

test("stores scoped chat quick commands and launches a new conversation once per request", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: { enabled: true, command: process.execPath, args: [fixture, "codex"] } });
  const [first, second] = await Promise.all([scratch(), scratch()].map((path) => client.call("project.add", { path })));
  const [source, other] = await Promise.all([first, second].map(({ id }) =>
    client.call("chat.create", { projectId: id, providerId: "codex" })));
  const local = { id: "quick-local", label: "Review worktree", providerId: "codex", prompt: "Review the workspace", scope: "project" as const };
  const saved = await client.call("chat.quick.save", { taskId: source.id, command: local });
  const global = { ...local, id: "quick-global", label: "Global review", scope: "global" as const };
  const globalSaved = await client.call("chat.quick.save", { taskId: other.id, command: global });
  expect((await client.call("chat.quick.list", { taskId: source.id })).map(({ id }) => id)).toEqual([local.id, global.id]);
  expect(await client.call("chat.quick.list", { taskId: other.id })).toEqual([
    { id: global.id, label: global.label, scope: "global", providerId: "codex", revision: globalSaved.revision },
  ]);
  const filtered = await client.call("chat.quick.list", { projectId: first.id, query: "workSPACE", preview: true });
  expect(filtered).toEqual([
    { id: local.id, label: local.label, scope: local.scope, providerId: "codex", revision: saved.revision, preview: local.prompt },
    { id: global.id, label: global.label, scope: global.scope, providerId: "codex", revision: globalSaved.revision, preview: global.prompt },
  ]);
  await expect(client.call("chat.quick.run", { projectId: second.id, id: local.id, revision: saved.revision, requestId: randomUUID() })).rejects.toThrow("不可用");
  await expect(client.call("chat.quick.run", { projectId: second.id, cwd: first.path, id: global.id,
    revision: globalSaved.revision, requestId: randomUUID() })).rejects.toThrow("worktree");
  const projectLaunch = { projectId: second.id, id: global.id, revision: globalSaved.revision, requestId: randomUUID() };
  expect(await client.call("chat.quick.run", projectLaunch)).toEqual({ taskId: projectLaunch.requestId });
  expect(await client.call("chat.quick.run", projectLaunch)).toEqual({ taskId: projectLaunch.requestId });
  const fromProject = await waitTask(client, projectLaunch.requestId, "running");
  expect(fromProject.task).toMatchObject({ title: global.label, cwd: second.path, projectId: second.id });
  expect(fromProject.messages.filter(({ role }) => role === "user").map(({ text }) => text)).toEqual([global.prompt]);
  await expect(client.call("chat.quick.get", { taskId: other.id, id: local.id })).rejects.toThrow("不可用");
  await expect(client.call("chat.quick.remove", { taskId: other.id, id: local.id, revision: saved.revision })).rejects.toThrow("不可用");
  await expect(client.call("chat.quick.save", { taskId: other.id, command: local })).rejects.toThrow("不可用");
  await expect(client.call("chat.quick.run", { taskId: other.id, id: local.id, revision: saved.revision, requestId: randomUUID() })).rejects.toThrow("不可用");
  await expect(client.call("chat.quick.run", { taskId: source.id, id: local.id, revision: saved.revision, requestId: source.id })).rejects.toThrow("已被使用");
  const request = { taskId: source.id, id: local.id, revision: saved.revision, requestId: randomUUID() };
  expect(await Promise.all([client.call("chat.quick.run", request), client.call("chat.quick.run", request)]))
    .toEqual([{ taskId: request.requestId }, { taskId: request.requestId }]);
  const launched = await waitTask(client, request.requestId, "running");
  expect(launched.task).toMatchObject({ title: local.label, providerId: local.providerId, cwd: source.cwd, projectId: first.id });
  expect(launched.messages.filter(({ role }) => role === "user").map(({ text }) => text)).toEqual([local.prompt]);
  expect((await client.call("task.get", { taskId: source.id })).messages).toEqual([]);

  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const updated = await connect(restarted.connection.direct);
  expect(await updated.call("chat.quick.get", { taskId: source.id, id: local.id })).toEqual(saved);
  const edited = await updated.call("chat.quick.save", { taskId: source.id, command: { ...saved, prompt: "Review README only" } });
  await expect(updated.call("chat.quick.run", { ...request, requestId: randomUUID() })).rejects.toThrow("已变化");
  await expect(updated.call("chat.quick.remove", { taskId: source.id, id: local.id, revision: saved.revision })).rejects.toThrow("已变化");
  await updated.call("chat.quick.remove", { taskId: source.id, id: local.id, revision: edited.revision });
  expect(await updated.call("chat.quick.run", request)).toEqual({ taskId: request.requestId });
  expect((await updated.call("task.get", { taskId: request.requestId })).messages.filter(({ role }) => role === "user")).toHaveLength(1);
});

test("hands off a verified native session and reads its log without resuming the original", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const profile = scratch();
  const id = randomUUID();
  const name = `rollout-2026-12-07T00-00-00-${id}.jsonl`;
  mkdirSync(join(profile, "sessions"));
  const path = join(profile, "sessions", name);
  const header = JSON.stringify({ type: "session_meta", payload: { id, cwd } }) + "\n";
  const contents = header + " ".repeat(64 * 1024 - 2 - Buffer.byteLength(header)) + "树🙂\n" +
    JSON.stringify({ role: "assistant", text: "Original native reply" });
  writeFileSync(path, contents);
  const marker = join(cwd, `.agentboard-fixture-${id}`);
  writeFileSync(marker, "created");
  const entry = { id, cwd, path, name: "Original native chat", updatedAt: 1_785_000_008,
    prompt: "Original native request", reply: "Original native reply" };
  const listing = join(cwd, ".agentboard-native-history.json");
  writeFileSync(listing, JSON.stringify([entry]));
  await client.call("provider.set", { providerId: "codex", config: {
    enabled: true, command: process.execPath, args: [fixture, "codex"], env: { CODEX_HOME: profile },
  } });
  const project = await client.call("project.add", { path: cwd });
  const context = { projectId: project.id, providerId: "codex" };
  const [row] = await client.call("chat.history", { ...context, unopenedOnly: true });
  const session = { source: "native" as const, ...context, sessionId: id, resumeKey: row.resumeKey! };
  expect(await client.call("chat.resume.handoff.info", session)).toEqual({ focused: true, complete: true });
  const first = await client.call("chat.resume.log", { session, part: 0, offset: 0 });
  expect(first).toMatchObject({ name, parts: 1, offset: 0, nextOffset: 64 * 1024 - 2 });
  const second = await client.call("chat.resume.log", { session, part: 0, offset: first.nextOffset! });
  expect(first.text + second.text).toBe(contents);
  const initial = await client.call("chat.resume.log", { session, part: 0, offset: 0, length: 1024 * 1024 });
  const emoji = Buffer.from("🌳");
  appendFileSync(path, emoji.subarray(0, 2));
  const tail = { session, part: 0, offset: initial.through!, identity: initial.identity, checkpoint: initial.checkpoint, length: 1024 * 1024 };
  const incomplete = await client.call("chat.resume.log", tail);
  expect(incomplete).toMatchObject({ through: initial.through, text: "" });
  appendFileSync(path, emoji.subarray(2));
  const appended = await client.call("chat.resume.log", tail);
  expect(appended).toMatchObject({ through: initial.through! + 4, text: "🌳" });
  writeFileSync(path, contents.replace("Original native reply", "Replaced native reply") + "🌳");
  utimesSync(path, 1_785_000_010, 1_785_000_010);
  const rewritten = await client.call("chat.resume.log", { ...tail, offset: appended.through!, checkpoint: appended.checkpoint });
  expect(rewritten).toMatchObject({ offset: 0, identity: initial.identity });
  expect(rewritten.text).toContain("Replaced native reply");
  writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id, cwd: scratch() } }) + "\n" + contents);
  await expect(client.call("chat.resume.log", { ...tail, offset: rewritten.through!, checkpoint: rewritten.checkpoint }))
    .rejects.toThrow("没有可读取的日志");
  const replacement = path + ".new";
  writeFileSync(replacement, header + '{"text":"Replaced log"}\n');
  renameSync(replacement, path);
  const replaced = await client.call("chat.resume.log", tail);
  expect(replaced).toMatchObject({ offset: 0, text: header + '{"text":"Replaced log"}\n' });
  expect(replaced.identity).not.toBe(initial.identity);
  writeFileSync(path, contents);
  await expect(client.call("chat.resume.log", { session: { ...session, resumeKey: "0".repeat(64) }, part: 0, offset: 0 }))
    .rejects.toThrow("会话来源已更改");
  writeFileSync(path, JSON.stringify({ type: "session_meta", payload: { id, cwd: scratch() } }) + "\n");
  await expect(client.call("chat.resume.log", { session, part: 0, offset: 0 })).rejects.toThrow("没有可读取的日志");
  writeFileSync(path, contents);

  const outside = join(scratch(), name);
  writeFileSync(outside, "Private unrelated file");
  writeFileSync(listing, JSON.stringify([{ ...entry, path: outside }]));
  expect(await client.call("chat.resume.handoff.info", session)).toEqual({ focused: true, complete: false });
  await expect(client.call("chat.resume.log", { session, part: 0, offset: 0 })).rejects.toThrow("没有可读取的日志");
  const input = { session, providerId: "codex", title: "Original native chat", context: "complete" as const };
  await expect(client.call("chat.resume.handoff", input)).rejects.toThrow("没有可读取的完整记录");
  expect((await client.call("board.get", {})).chats).toHaveLength(0);
  writeFileSync(listing, JSON.stringify([entry]));

  const focused = await client.call("chat.resume.handoff", { ...input, model: "fixture-alternate", context: "focused" });
  const newChat = await waitTask(client, focused.id, "running");
  expect(newChat.task.selectedOptions?.model).toBe("fixture-alternate");
  expect(newChat.messages[0].text).toContain("Original native reply");
  expect(newChat.messages[0].text).not.toContain(name);
  expect(newChat.messages.at(-1)?.role).toBe("assistant");
  const complete = await client.call("chat.resume.handoff", input);
  const fullChat = await waitTask(client, complete.id, "running");
  expect(fullChat.messages[0].text).toContain(name);
  expect((await client.call("chat.session.info", { taskId: complete.id })).id).not.toBe(id);
  expect(readFileSync(marker, "utf8")).toBe("created");

  const saved = { source: "saved" as const, taskId: focused.id };
  await client.call("provider.set", { providerId: "codex", config: {
    enabled: true, command: process.execPath, args: [fixture, "codex"], env: { CODEX_HOME: profile, FIXTURE_HOLD_HANDOFF: "1" },
  } });
  const copied = await client.call("chat.resume.handoff", { ...input, session: saved });
  const archive = await client.call("task.get", { taskId: copied.id });
  const logs = JSON.parse(archive.messages[0].text.split("\n\n").at(-1)!) as string[];
  expect(JSON.parse(readFileSync(logs[0], "utf8").split("\n")[0])).toMatchObject({ text: newChat.messages[0].text, role: "user" });
  await expect.poll(async () => Boolean((await client.call("task.get", { taskId: copied.id })).task.activeChatTurn)).toBe(true);
  await client.call("task.cancel", { taskId: copied.id });
  await expect.poll(() => existsSync(logs[0])).toBe(false);
});

test("continues Cursor terminal history outside ACP with the same id after restarting", async () => {
  const { writeAcpTranscriptFixture } = await import("./fixtures/acp-transcript-fixture.mjs");
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const profile = scratch();
  const project = await client.call("project.add", { path: cwd });
  const id = randomUUID();
  const label = "Cursor terminal history";
  const body = "Only in terminal transcript 山水";
  const marker = join(cwd, `.agentboard-fixture-${id}`);
  writeFileSync(marker, "created");
  const { opening, metadata, transcript, env } = writeAcpTranscriptFixture("cursor", profile, cwd, id, body);
  writeFileSync(metadata, JSON.stringify({ cwd, title: label }));
  writeFileSync(join(dirname(metadata), "store.db"), "fixture");
  await client.call("provider.set", { providerId: "cursor", config: {
    enabled: true, command: process.execPath, args: [fixture, "cursor", "acp", "--workspace=ignored", "--trust"], env, approval: "manual",
  } });
  const pane = await client.call("chat.create", { projectId: project.id, providerId: "cursor" });
  const context = { projectId: project.id, scopeTaskId: pane.id, providerId: "cursor" };
  const [row] = await client.call("chat.history", { ...context, unopenedOnly: true });
  expect(row).toMatchObject({ id, title: label });
  await client.call("chat.resume.search.configure", { enabled: true });
  expect(await client.call("chat.resume.nativeSearch", {
    ...context, sessions: [{ id, resumeKey: row.resumeKey! }], query: "transcript 山水",
  })).toEqual({ matches: [{ id, role: "assistant", excerpt: body }] });
  const chat = await client.call("chat.adopt", { ...context, sessionId: id, resumeKey: row.resumeKey });
  expect((await client.call("task.get", { taskId: chat.id })).messages.map(({ text }) => text)).toEqual([opening, body]);
  expect(readFileSync(marker, "utf8")).toBe("created");

  const send = async (connection: BoardClient, prompt: string) => {
    await connection.call("chat.send", { taskId: chat.id, messageId: randomUUID(), draft: { text: prompt } });
    return waitTask(connection, chat.id, "running");
  };
  const exchange = await send(client, "Continue the saved terminal chat");
  expect(exchange.messages.at(-1)?.text).toBe("Continued in original Cursor CLI session: Continue the saved terminal chat");
  expect(readFileSync(marker, "utf8")).toBe("resumed");
  const launch = JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-legacy-input"), "utf8"));
  expect(launch).toMatchObject({ id, prompt: "Continue the saved terminal chat", args: expect.arrayContaining(["--mode=ask", "--workspace", cwd]) });
  expect(launch.args).not.toContain("--trust");
  expect(launch.args).not.toContain("--workspace=ignored");

  rmSync(transcript);
  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const reconnect = await connect(restarted.connection.direct);
  const continued = await send(reconnect, "Continue after daemon restart");
  expect(continued.messages.at(-1)?.text).toBe("Continued in original Cursor CLI session: Continue after daemon restart");
  expect((await reconnect.call("chat.session.info", { taskId: chat.id })).id).toBe(id);
  const mismatch = await send(reconnect, "Fixture mismatched identity");
  expect(mismatch.task.error).toContain("不同的会话标识");
  expect(mismatch.messages.some(({ text, role }) => role === "assistant" && text.includes("Fixture mismatched identity"))).toBe(false);

  await reconnect.call("chat.send", {
    taskId: chat.id, messageId: randomUUID(), draft: { text: "Fixture wait until cancelled" },
  });
  await expect.poll(async () => {
    const live = await reconnect.call("task.get", { taskId: chat.id });
    const promptIndex = live.messages.findLastIndex(({ role, text }) => role === "user" && text === "Fixture wait until cancelled");
    return live.task.active && promptIndex >= 0 &&
      live.messages.slice(promptIndex + 1).some(({ timeline }) => timeline?.kind === "tool" && timeline.title === "read");
  }, { timeout: 12_000 }).toBe(true);
  const live = await reconnect.call("task.get", { taskId: chat.id });
  expect(live.messages.findLast(({ role }) => role === "assistant")?.text).toBe("Continued in original Cursor CLI session");
  await reconnect.call("task.cancel", { taskId: chat.id });
  const cancelled = await waitTask(reconnect, chat.id, "running");
  expect(cancelled.messages.findLast(({ role }) => role === "assistant")?.text).toBe("Continued in original Cursor CLI session");
  expect(cancelled.messages.at(-1)?.text).toBe("本轮已停止");
});

test.each(["cursor", "antigravity"])("searches and restores %s CLI transcript files in their original workspace", async (providerId) => {
  const { writeAcpTranscriptFixture } = await import("./fixtures/acp-transcript-fixture.mjs");
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const foreign = scratch();
  const profile = scratch();
  const project = await client.call("project.add", { path: cwd });
  const id = randomUUID();
  const marker = join(cwd, `.agentboard-fixture-${id}`);
  writeFileSync(marker, "created");
  const { opening, metadata, env } = writeAcpTranscriptFixture(providerId, profile, cwd, id, "Native body marker 丹青");
  const listing = join(cwd, ".agentboard-native-history.json");
  const nativeRow = { id, cwd, name: "Original CLI session", updatedAt: 1_778_000_008, prompt: opening, reply: "Native body marker 丹青" };
  writeFileSync(listing, JSON.stringify([nativeRow]));
  await client.call("provider.set", { providerId, config: {
    enabled: true, command: process.execPath,
    args: [fixture, providerId, ...(providerId === "antigravity" ? ["--gemini_dir", profile, "--app_data_dir=antigravity-cli"] : [])],
    env: {
      ...env, ...(providerId === "antigravity" ? { FIXTURE_NATIVE_REPLAY_TAIL: "1" } : { FIXTURE_NO_NATIVE_REPLAY: "1" }),
    },
  } });
  const pane = await client.call("chat.create", { projectId: project.id, providerId });
  const context = { projectId: project.id, scopeTaskId: pane.id, providerId };
  const [row] = await client.call("chat.history", { ...context, unopenedOnly: true });
  expect(row?.id).toBe(id);
  const preview = { ...context, source: "native" as const, sessionId: id, resumeKey: row.resumeKey! };
  expect(await client.call("chat.resume.preview", preview)).toEqual({
    firstPrompt: opening,
    recent: [{ role: "user", excerpt: opening }, { role: "assistant", excerpt: "Native body marker 丹青" }],
  });
  const search = { ...context, sessions: [{ id, resumeKey: row.resumeKey! }], query: "body marker 丹青" };
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  await client.call("chat.resume.search.configure", { enabled: true });
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({
    matches: [{ id, role: "assistant", excerpt: "Native body marker 丹青" }],
  });
  expect(readFileSync(marker, "utf8")).toBe("created");
  expect(await client.call("chat.resume.nativeSearch", { ...search, query: "Ignored output marker 风筝" })).toEqual({ matches: [] });
  writeFileSync(metadata, JSON.stringify({ cwd: foreign }));
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  expect(await client.call("chat.resume.preview", preview)).toEqual({ recent: [] });
  if (providerId === "cursor") {
    writeFileSync(metadata, "{}");
    expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  }
  writeFileSync(metadata, JSON.stringify({ cwd }));
  writeFileSync(listing, JSON.stringify([{ ...nativeRow, cwd: foreign }]));
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
  writeFileSync(listing, JSON.stringify([nativeRow]));
  const adopted = await client.call("chat.adopt", { ...context, sessionId: id, resumeKey: row.resumeKey });
  expect((await client.call("chat.session.info", { taskId: adopted.id })).id).toBe(id);
  expect((await client.call("task.get", { taskId: adopted.id })).messages.map(({ text }) => text))
    .toEqual([opening, "Native body marker 丹青"]);
  expect(readFileSync(marker, "utf8")).toBe("resumed");
  expect(await client.call("chat.resume.nativeSearch", search)).toEqual({ matches: [] });
}, 120_000);

test("changes the provider in place and forwards prior context on the next send", async () => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const cwd = scratch();
  const project = await client.call("project.add", { path: cwd });
  for (const providerId of ["codex", "cursor"]) {
    await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  }
  const catalog = await client.call("provider.models", { providerId: "cursor" });
  expect(catalog.choices.map(({ id }) => id)).toContain("cursor-fast");
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("task.message", { taskId: chat.id, text: "Prior conversation" });
  const prior = await waitTask(client, chat.id, "running");
  await client.call("chat.approval", { taskId: chat.id, approval: "manual" });
  await expect(client.call("chat.switchProvider", { taskId: chat.id, providerId: "cursor", model: "missing-model" }))
    .rejects.toThrow("所选模型在此会话中不可用");
  expect((await client.call("task.get", { taskId: chat.id })).task.providerId).toBe("codex");
  const switched = await client.call("chat.switchProvider", { taskId: chat.id, providerId: "cursor", model: "cursor-fast" });
  expect(switched).toMatchObject({ id: chat.id, providerId: "cursor", active: false, chatApproval: "manual", selectedOptions: { model: "cursor-fast" } });
  expect(switched.controls?.options[0]).toMatchObject({ id: "cursor-model", current: "cursor-fast" });
  const idle = await client.call("task.get", { taskId: chat.id });
  expect(idle.messages.map(({ text }) => text)).toEqual(prior.messages.map(({ text }) => text));
  await client.call("task.message", { taskId: chat.id, text: "Continue on Cursor" });
  await waitTask(client, chat.id, "running");
  const { prompt, model } = JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8"));
  expect(prompt).toContain("Prior conversation");
  expect(prompt).toContain("Continue on Cursor");
  expect(model).toBe("cursor-fast");
  await client.call("task.message", { taskId: chat.id, text: "Second Cursor prompt" });
  await waitTask(client, chat.id, "running");
  expect(JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8")).prompt).toBe("Second Cursor prompt");
});

test("Cursor resolves bare model IDs only for a unique ACP variant", async () => {
  const client = await connect((await start()).connection.direct);
  const cwd = scratch();
  const providerId = "cursor";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_CURSOR_VARIANTS: "1" },
  } });
  const project = await client.call("project.add", { path: cwd });
  const { id: taskId } = await client.call("task.create", { projectId: project.id, description: "test cursor",
    execution: { providerId, options: { model: "gemini-4-carbon" } } });
  await client.call("task.start", { taskId });
  await waitTask(client, taskId, "running");
  const sent = () => JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8")).model;
  expect(sent()).toBe("gemini-4-carbon[context=300k,reasoning_effort=medium]");
  const change = (value: string) => client.call("chat.option", { taskId, option: "model", value });
  await change("gemini-4-neon");
  await client.call("task.message", { taskId, text: "Next" });
  await waitTask(client, taskId, "running");
  expect(sent()).toBe("gemini-4-neon[context=300k,reasoning_effort=high]");
  await expect(change("multi")).rejects.toThrow();
  await expect(change("multi[a=2]")).resolves.toBeDefined();
});

test("recovers a missing Cursor draft on model change but never replaces a conversation", async () => {
  const client = await connect((await start()).connection.direct);
  const cwd = scratch();
  const providerId = "cursor";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_MISSING_CURSOR_SESSION: "1" },
  } });
  const project = await client.call("project.add", { path: cwd });
  const { id: taskId } = await client.call("chat.create", { projectId: project.id, providerId });
  await client.call("chat.controls", { taskId });
  const disconnect = () => client.call("provider.set", { providerId, config: { enabled: true } });
  await disconnect();
  const changed = await client.call("chat.option", { taskId, option: "model", value: "cursor-fast" });
  expect(changed.options[0]?.current).toBe("cursor-fast");
  await disconnect();
  await client.call("task.message", { taskId, text: "First Cursor message" });
  await waitTask(client, taskId, "running");
  expect(JSON.parse(readFileSync(join(cwd, ".agentboard-cursor-prompt"), "utf8")).model).toBe("cursor-fast");
  await disconnect();
  await expect(client.call("chat.option", { taskId, option: "model", value: "cursor-default" }))
    .rejects.toThrow(/Session ".+" not found/u);
});

test("switches the model after a Codex draft loses its unmaterialized rollout", async () => {
  const home = scratch();
  const cwd = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], env: { FIXTURE_LAZY_CODEX_ROLLOUT: "1" },
  } });
  const project = await client.call("project.add", { path: cwd });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("chat.controls", { taskId: chat.id });
  await client.call("provider.set", { providerId: "codex", config: { enabled: true } });
  const queryMarker = join(cwd, ".agentboard-fixture-model-query");
  const originalThread = readFileSync(queryMarker, "utf8");
  const other = await connect(daemon.connection.direct);
  const switching = client.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-alternate" });
  void switching.catch(() => undefined);
  await expect.poll(() => readFileSync(queryMarker, "utf8"), { timeout: 10_000 }).not.toBe(originalThread);
  await expect(other.call("task.message", { taskId: chat.id, text: "Must wait for selection" })).rejects.toThrow();
  const changed = await switching;
  expect(changed.options).toContainEqual(expect.objectContaining({ id: "model", current: "fixture-alternate" }));
  client.close();
  await daemon.close();

  const reopened = await connect((await start({ home })).connection.direct);
  await reopened.call("task.message", { taskId: chat.id, text: "First message after changing models" });
  const finished = await waitTask(reopened, chat.id, "running");
  expect(finished.task.error).toBeUndefined();
  expect(readFileSync(join(cwd, ".agentboard-fixture-turn-model"), "utf8")).toBe("fixture-alternate");
  expect(finished.messages.at(-1)?.text).toContain("First message after changing models");
  const first = finished.messages.find(({ role }) => role === "user")!;
  await reopened.call("chat.rewind", { taskId: chat.id, messageId: first.id });
  await reopened.call("provider.set", { providerId: "codex", config: { enabled: true } });
  await expect(reopened.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-model" }))
    .rejects.toThrow("no rollout found");
});

test("keeps standalone tabs outside the board and preserves a conversation across cancellation and restart", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const path = scratch();
  writeFileSync(join(path, "notes.txt"), "notes");
  const project = await client.call("project.add", { path });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  await client.call("provider.default", { providerId: "codex" });
  const chat = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  expect((await client.call("board.get", {})).tasks).toEqual([]);
  expect(await client.call("project.files", { projectId: project.id, taskId: chat.id, query: "notes" })).toEqual(["notes.txt"]);
  const controls = await client.call("chat.controls", { taskId: chat.id });
  expect(controls.commands).toContainEqual(expect.objectContaining({ name: "fixture-skill", kind: "skill" }));
  await client.call("chat.option", { taskId: chat.id, option: "model", value: "fixture-model" });
  await client.call("chat.option", { taskId: chat.id, option: "effort", value: "high" });
  await client.call("task.message", { taskId: chat.id, text: "Wait forever" });
  await client.call("task.cancel", { taskId: chat.id });
  await waitTask(client, chat.id, "running");
  await client.call("task.message", {
    taskId: chat.id, text: "Continue chat", attachments: [{ kind: "reference", name: "notes.txt", path: "notes.txt" }],
  });
  await waitTask(client, chat.id, "running");
  await client.call("chat.rename", { taskId: chat.id, title: "Persistent chat" });
  client.close();
  await daemon.close();
  const after = await connect((await start({ home })).connection.direct);
  const snapshot = await after.call("board.get", {});
  expect(snapshot.chats?.[0]?.title).toBe("Persistent chat");
  const restored = await after.call("chat.controls", { taskId: chat.id });
  expect(restored.options).toContainEqual(expect.objectContaining({ id: "effort", current: "high" }));
  expect((await after.call("task.get", { taskId: chat.id })).messages.at(-1)?.text).toContain("Continue chat");
});

test("review questions keep the submission, explicit revisions require resubmission or manual acceptance", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  expect((await client.call("board.get", {})).capabilities?.taskReviewActions).toBe(true);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const { id: taskId } = await client.call("task.create", { projectId, description: "Submit initial fix" });
  const manual = { taskId, fromWaiting: true };
  await expect(client.call("task.finish", manual)).rejects.toThrow();
  await client.call("task.start", { taskId, providerId: "codex" });
  await waitTask(client, taskId, "review");
  await expect(client.call("task.finish", manual)).rejects.toThrow();

  const question = { taskId, messageId: "follow-up", draft: { text: "push到哪儿了？" } };
  expect(await client.call("chat.send", question)).toMatchObject({ stage: "running", active: true });
  const answered = await waitTask(client, taskId, "review");
  expect(answered.messages.at(-1)?.text).toContain(question.draft.text);

  // A follow-up should drain the queue, but a fresh submission still pauses it.
  await client.call("task.message", { taskId, text: "Permission to check the branch" });
  const readPermission = async () => (await client.call("task.get", { taskId })).task.permission;
  await expect.poll(readPermission).toBeDefined();
  await client.call("chat.send", { taskId, messageId: "new-result", draft: { text: "Submit updated fix" } });
  await client.call("chat.send", { taskId, messageId: "another-question", draft: { text: "Which branch?" } });
  await client.call("task.permission", { taskId, permissionId: (await readPermission())!.id, optionId: "accept" });
  const resubmitted = await waitTask(client, taskId, "review");
  expect(resubmitted.messages.at(-1)?.text).toContain("Submit updated fix");
  expect(resubmitted.queuePaused).toBe(true);
  await expect(client.call("task.finish", { taskId })).rejects.toThrow("队列");
  await client.call("chat.queue.resume", { taskId });
  const followUps = await waitTask(client, taskId, "review");
  expect(followUps.messages.at(-1)?.text).toContain("Which branch?");
  expect(followUps.queued?.length ?? 0).toBe(0);

  const revision = { taskId, messageId: "revision", draft: { text: "Change the fix" }, intent: "revise" as const };
  await client.call("chat.send", revision);
  const waiting = await waitTask(client, taskId, "running");
  expect(waiting.messages.at(-1)?.turnEnd?.state).toBe("completed");
  await expect(client.call("task.finish", { taskId })).rejects.toThrow();
  await expect(client.call("chat.send", { ...revision, messageId: "stale" })).rejects.toThrow();
  client.close();
  await daemon.close();
  const after = await connect((await start({ home })).connection.direct);
  expect(await after.call("task.finish", manual)).toMatchObject({ stage: "done", active: false });
  expect((await after.call("task.get", { taskId })).messages).toEqual(waiting.messages);
  await expect(after.call("task.finish", manual)).rejects.toThrow();
});

test("stopping a review question leaves it waiting and manual acceptance cannot skip active or queued work", async () => {
  const client = await connect((await start()).connection.direct);
  const { id: projectId } = await client.call("project.add", { path: scratch() });
  await client.call("provider.set", { providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] } });
  const chat = await client.call("chat.create", { projectId, providerId: "codex" });
  await expect(client.call("task.finish", { taskId: chat.id, fromWaiting: true })).rejects.toThrow();
  const { id: taskId } = await client.call("task.create", { projectId, description: "Submit first result" });
  await client.call("task.start", { taskId, providerId: "codex" });
  await waitTask(client, taskId, "review");
  await client.call("task.message", { taskId, text: "Wait forever" });
  await expect(client.call("task.finish", { taskId, fromWaiting: true })).rejects.toThrow();
  await client.call("chat.send", { taskId, messageId: "queued", draft: { text: "What changed?" } });
  await client.call("task.cancel", { taskId });
  await waitTask(client, taskId, "running");
  await expect(client.call("task.finish", { taskId, fromWaiting: true })).rejects.toThrow("队列");
  await client.call("chat.queue.resume", { taskId });
  await waitTask(client, taskId, "running");
  expect((await client.call("task.finish", { taskId, fromWaiting: true })).stage).toBe("done");
});

test.each(["codex", "antigravity", "cursor", "codebuddy"])("%s supports the complete task and review flow", async (providerId) => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const hostId = (await client.call("board.get", {})).host.id;
  const provider = await client.call("provider.set", {
    providerId, config: { command: process.execPath, args: [fixture, providerId], env: { FIXTURE: "example" } },
  });
  expect(provider.envKeys).toEqual(["FIXTURE"]);
  expect(JSON.stringify(provider)).not.toContain("example");
  const project = await client.call("project.add", { path: scratch(), name: "Project Alpha" });
  const task = await client.call("task.create", { projectId: project.id, title: "Feature", description: "Ask a question" });
  expect(task.stage).toBe("todo");
  await expect(client.call("task.finish", { taskId: task.id })).rejects.toThrow();
  await client.call("task.start", { taskId: task.id, providerId });
  await expect(client.call("task.start", { taskId: task.id, providerId })).rejects.toThrow();
  const ordinary = await waitTask(client, task.id, "running");
  expect(ordinary.messages.at(-1)?.text).toContain("Ask a question");
  const nativeSession = ordinary.messages.at(-1)?.text.match(/session ([^:]+):/)?.[1];
  expect(nativeSession).toBeTruthy();

  await client.call("task.message", { taskId: task.id, text: "Permission please" });
  await expect.poll(async () => (await client.call("task.get", { taskId: task.id })).task.permission?.title)
    .toBe("fixture command");
  const pending = (await client.call("task.get", { taskId: task.id })).task.permission!;
  await expect(client.call("task.permission", { taskId: task.id, permissionId: "stale", optionId: "accept" })).rejects.toThrow();
  await client.call("task.permission", { taskId: task.id, permissionId: pending.id, optionId: "accept" });
  await waitTask(client, task.id, "running");

  await client.call("task.message", { taskId: task.id, text: "Submit first deliverable" });
  const review = await waitTask(client, task.id, "review");
  expect(review.messages.at(-1)?.text).toContain(`${nativeSession}: Submit first deliverable`);
  expect(review.messages.at(-1)?.text).not.toContain("AGENTBOARD2_SUBMIT");

  client.close();
  await daemon.close();
  const restarted = await start({ home });
  const after = await connect(restarted.connection.direct);
  expect((await after.call("board.get", {})).host.id).toBe(hostId);
  await after.call("task.message", { taskId: task.id, text: "Submit revised deliverable", revise: true });
  const revised = await waitTask(after, task.id, "review");
  expect(revised.messages.at(-1)?.text).toContain(`${nativeSession}: Submit revised deliverable [restored]`);
  expect(revised.messages.slice(0, review.messages.length)).toEqual(review.messages);
  const done = await after.call("task.finish", { taskId: task.id });
  expect(done.stage).toBe("done");
  await expect(after.call("task.message", { taskId: task.id, text: "unexpected" })).rejects.toThrow();
});

test.each([
  ["codex", "Fixture model"],
  ["cursor", "Fixture Cursor model"],
  ["codebuddy", "Fixture ACP model"],
])("lists %s models without creating a board conversation", async (providerId, label) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_MODEL_CATALOG: "1" },
  } });
  const result = await client.call("provider.models", { providerId });
  expect(result.choices).toContainEqual({ id: "fixture-model", label });
  const snapshot = await client.call("board.get", {});
  expect(snapshot.capabilities?.providerModels).toBe(true);
  expect(snapshot.chats).toEqual([]);
});

test.each([
  ["boolean", "fast_mode", true, false],
  ["select", "speed", "fast", "normal"],
] as const)("maps ACP %s Fast controls for tasks and live changes", async (type, key, on, off) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codebuddy";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_MODEL_CATALOG: "1", FIXTURE_SPEED: type },
  } });
  const catalog = await client.call("provider.models", { providerId });
  expect(catalog.settings?.["fixture-model"].fast).toBe(true);
  expect(catalog.settings?.another.fast).toBe(false);
  const task = await client.call("task.create", { projectId: project.id, description: "Draft",
    execution: { providerId, options: { model: "fixture-model", speed: "priority" } } });
  await client.call("task.start", { taskId: task.id });
  await waitTask(client, task.id, "running");
  const wire = () => JSON.parse(readFileSync(join(project.path, ".speed-option"), "utf8"));
  expect(wire()).toEqual([key, on]);
  const controls = await client.call("chat.option", { taskId: task.id, option: "speed", value: "default" });
  expect(controls.options).toContainEqual(expect.objectContaining({ id: "speed", current: "default" }));
  expect(wire()).toEqual([key, off]);
});

test("caches provider.models until refresh or provider configuration changes, and never caches failures", async () => {
  const home = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const counterFile = join(scratch(), "agy-models.count");
  await client.call("provider.set", { providerId: "antigravity", config: {
    command: process.execPath,
    args: [fixture, "antigravity"],
    env: { FIXTURE_AGY_MODELS: "1", FIXTURE_AGY_MODELS_COUNTER: counterFile, FIXTURE_AGY_MODELS_FAIL_ONCE: "1" },
  } });

  await expect(client.call("provider.models", { providerId: "antigravity" })).rejects.toThrow("无法查询 Antigravity 模型");
  expect(readFileSync(counterFile, "utf8")).toBe("1");

  const [first, concurrent] = await Promise.all([
    client.call("provider.models", { providerId: "antigravity" }),
    client.call("provider.models", { providerId: "antigravity" }),
  ]);
  expect(first.choices).toEqual([{ id: "gemini-4-neon-v2", label: "Gemini 4 Neon v2" }]);
  expect(concurrent.choices).toEqual(first.choices);
  expect(readFileSync(counterFile, "utf8")).toBe("2");

  const cached = await client.call("provider.models", { providerId: "antigravity" });
  expect(cached.choices).toEqual(first.choices);
  expect(readFileSync(counterFile, "utf8")).toBe("2");

  const refreshed = await client.call("provider.models", { providerId: "antigravity", refresh: true });
  expect(refreshed.choices).toEqual([{ id: "gemini-4-neon-v3", label: "Gemini 4 Neon v3" }]);
  expect(readFileSync(counterFile, "utf8")).toBe("3");

  client.close();
  await daemon.close();
  const restored = await connect((await start({ home })).connection.direct);
  await restored.call("provider.detect", { providerId: "antigravity" });
  const cachedAfterRefresh = await restored.call("provider.models", { providerId: "antigravity" });
  expect(cachedAfterRefresh).toEqual(refreshed);
  expect(readFileSync(counterFile, "utf8")).toBe("3");
  expect(readFileSync(join(home, "provider-models.json"), "utf8")).not.toContain("FIXTURE_AGY_MODELS");

  writeFileSync(counterFile, "0");
  await expect(restored.call("provider.models", { providerId: "antigravity", refresh: true })).rejects.toThrow("无法查询 Antigravity 模型");
  expect(await restored.call("provider.models", { providerId: "antigravity" })).toEqual(refreshed);
  expect(readFileSync(counterFile, "utf8")).toBe("1");

  writeFileSync(counterFile, "3");
  await restored.call("provider.environment", { providerId: "antigravity", name: "EXTRA_FLAG", value: "1" });
  const afterConfigChange = await restored.call("provider.models", { providerId: "antigravity" });
  expect(afterConfigChange.choices).toEqual([{ id: "gemini-4-neon-v4", label: "Gemini 4 Neon v4" }]);
  expect(readFileSync(counterFile, "utf8")).toBe("4");
});

test("persists Provider defaults and overrides without exposing secret values or restarting live chats", async () => {
  const home = scratch();
  const cwd = scratch();
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", { providerId: "codex", config: {
    command: process.execPath, args: [fixture, "codex"], surface: "chat",
  } });
  const secret = "provider-env-fixture-secret";
  await client.call("provider.environment", { providerId: "codex", name: "FIXTURE_RECORD_PERMISSIONS", value: "1" });
  const configured = await client.call("provider.environment", { providerId: "codex", name: "TEST_SECRET", value: secret });
  expect(configured.envKeys).toContain("TEST_SECRET");
  expect(JSON.stringify(configured)).not.toContain(secret);
  await client.call("provider.defaults", { approval: "manual", codexHistoryHome: home });
  const project = await client.call("project.add", { path: cwd });
  const task = await client.call("chat.create", { projectId: project.id, providerId: "codex" });
  await client.call("task.message", { taskId: task.id, text: "Manual approval" });
  await waitTask(client, task.id, "running");
  expect(JSON.parse(readFileSync(join(cwd, ".agentboard-fixture-permissions.json"), "utf8")))
    .toEqual({ policy: "on-request", sandbox: "read-only", reviewer: "user" });

  await client.call("provider.default", { providerId: "blank-terminal" });
  await client.call("provider.defaults", { surface: "cli" });
  await client.call("task.message", { taskId: task.id, text: "Keep using this session" });
  const continued = await waitTask(client, task.id, "running");
  expect(continued.messages.at(-1)?.text).not.toContain("[restored]");
  client.close();
  await daemon.close();
  const reopened = await connect((await start({ home })).connection.direct);
  expect(await reopened.call("board.get", {})).toMatchObject({
    capabilities: { providerSettings: true }, defaultProvider: "blank-terminal",
    providerDefaults: { approval: "manual", surface: "cli" },
  });
  const cleared = await reopened.call("provider.environment", { providerId: "codex", name: "TEST_SECRET" });
  expect(cleared.envKeys).not.toContain("TEST_SECRET");
});

test("imports an early JSON board once and keeps its conversation rows", async () => {
  const home = scratch();
  const path = scratch();
  const at = new Date().toISOString();
  const project = { id: "legacy-project", name: "Legacy", path };
  const task = {
    id: "legacy-task", projectId: project.id, title: "Legacy task",
    description: "Legacy description", cwd: path, stage: "done",
    active: false, createdAt: at, updatedAt: at,
  };
  const messages = [{ id: "legacy-message", role: "assistant", text: "message\u0000tail", at }];
  const oldFile = join(home, "board.json");
  writeFileSync(oldFile, JSON.stringify({ version: 1, providers: {}, projects: [project], tasks: [{ task, messages }] }));
  const migrated = await start({ home });
  const first = await connect(migrated.connection.direct);
  expect(await first.call("task.get", { taskId: task.id })).toEqual({ task, messages });
  first.close();
  await migrated.close();
  rmSync(oldFile);
  const reopened = await start({ home });
  const second = await connect(reopened.connection.direct);
  expect(await second.call("task.get", { taskId: task.id })).toEqual({ task, messages });
});

test("keeps host datasets independent and rejects a second writer and unauthorized clients", async () => {
  const home = scratch();
  const shared = scratch();
  const first = await start({ home });
  const second = await start();
  const a = await connect(first.connection.direct);
  const b = await connect(second.connection.direct);
  const project = await a.call("project.add", { path: shared, name: "Shared Git repository" });
  const other = await b.call("project.add", { path: shared, name: "Shared Git repository" });
  expect(other.id).not.toEqual(project.id);
  expect((await a.call("board.get", {})).host.id).not.toEqual((await b.call("board.get", {})).host.id);
  await expect(startDaemon({ home, port: 0 })).rejects.toThrow("already using");
  await expect(connect({ ...first.connection.direct, token: "wrong" })).rejects.toThrow();
});

test.each([
  ["antigravity", "Verification fixture", "账号需要验证"],
  ["codebuddy", "Refusal fixture", "Fixture provider refused"],
])("%s keeps a provider error actionable", async (providerId, description, error) => {
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", {
    providerId, config: { command: process.execPath, args: [fixture, providerId] },
  });
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("task.create", { projectId: project.id, title: "Provider error", description });
  await client.call("task.start", { taskId: task.id, providerId });
  expect((await waitTask(client, task.id, "running")).task.error).toContain(error);
  await client.call("task.message", { taskId: task.id, text: "Submit after recovery" });
  expect((await waitTask(client, task.id, "review")).task.error).toBeUndefined();
});

test("validates a real existing worktree again before continuing", async () => {
  const root = scratch();
  const worktree = join(root, "worktree");
  const main = join(root, "main");
  mkdirSync(main);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: main, stdio: "ignore" });
  git("init");
  git("-c", "user.name=AgentBoard2", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "fixture");
  git("worktree", "add", "-b", "test-branch", worktree);
  const daemon = await start();
  const client = await connect(daemon.connection.direct);
  await client.call("provider.set", {
    providerId: "cursor", config: { command: process.execPath, args: [fixture, "cursor"] },
  });
  const project = await client.call("project.add", { path: main });
  await expect(client.call("task.create", {
    projectId: project.id, title: "Invalid", description: "Invalid", cwd: root,
  })).rejects.toThrow();
  const task = await client.call("task.create", {
    projectId: project.id, title: "Worktree", description: "Submit result", cwd: worktree,
  });
  await client.call("task.start", { taskId: task.id, providerId: "cursor" });
  await waitTask(client, task.id, "review");
  rmSync(join(worktree, ".git"));
  await expect(client.call("task.message", { taskId: task.id, text: "Continue" })).rejects.toThrow("worktree");
  expect((await client.call("task.get", { taskId: task.id })).task.stage).toBe("review");
});

test("a large live turn stays paged when opened, pushed and committed", async () => {
  const home = scratch();
  const finish = join(home, "finish");
  writeFileSync(join(home, "plugin.mjs"), `
    import { existsSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    export default {
      id: "fixture-pages", name: "Fixture Pages", command: "unused", args: [],
      async open() {
        return {
          id: "pages-session", closed: false,
          async run(input, hooks) {
            for (let i = 0; i < 500; i++) {
              hooks.timeline({ id: String(i), kind: "tool", title: "Inspect", text: "z".repeat(4000), status: "completed" });
            }
            const parts = Array.from({length: 250}, (_, i) => i + "x".repeat(500));
            const reply = parts.join("\\n\\n");
            hooks.text(reply, parts);
            for (let i = 0; i < 200 && !existsSync(${JSON.stringify(finish)}); i++) await delay(25);
            return reply;
          },
          close() {},
        };
      },
    };
  `);
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["plugin.mjs"] }));
  const daemon = await start({ home });
  const pushes: ConversationPage[] = [];
  const client = new BoardClient(daemon.connection.direct, { chatPage: page => pushes.push(page) }, socket);
  clients.push(client);
  await client.connect();
  const project = await client.call("project.add", { path: scratch() });
  const { id: taskId } = await client.call("task.create", { projectId: project.id, description: "Produce a long reply" });
  const open = () => client.call("chat.page", { taskId });
  await open();
  await client.call("task.start", { taskId, providerId: "fixture-pages" });
  await expect.poll(() => pushes.at(-1)?.messages.at(-1)?.pending).toBe(true);
  const live = await open();
  expect(live.total - live.persistedTotal!).toBe(501);
  expect(live.messages.length).toBeGreaterThan(1);
  expect(live.messages.length).toBeLessThan(40); // Byte budget reached first.
  const draft = live.messages.at(-1)!;
  expect(draft.replyParts).toHaveLength(12);
  const earlier = await client.call("chat.page", { taskId, before: live.start });
  expect(earlier.start + earlier.messages.length).toBe(live.start);
  expect(Number(earlier.messages.at(-1)?.timeline?.id) + 1).toBe(Number(live.messages[0].timeline?.id));
  writeFileSync(finish, "");
  await expect.poll(() => pushes.at(-1)?.task.active).toBe(false);
  const saved = await open();
  expect(saved.persistedTotal).toBe(live.total);
  expect(saved.messages.at(-1)?.id).toBe(draft.id);
  for (const page of [live, earlier, saved, ...pushes]) {
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(100 * 1024);
  }
});

test("keeps live reply identity and interleaved tool order when the provider appends a final suffix", async () => {
  const home = scratch();
  const next = join(home, "next");
  const finish = join(home, "finish");
  writeFileSync(join(home, "plugin.mjs"), `
    import { existsSync } from "node:fs";
    import { setTimeout as delay } from "node:timers/promises";
    async function release(path) {
      for (let attempts = 0; attempts < 200; attempts++) {
        if (existsSync(path)) return;
        await delay(25);
      }
      throw new Error("Test did not release " + path);
    }
    export default {
      id: "fixture-stream", name: "Fixture Stream", command: "unused", args: [],
      async open() {
        return {
          id: "stream-session", closed: false,
          async run(input, hooks) {
            hooks.text("Before marker", ["Before marker"]);
            await release(${JSON.stringify(next)});
            hooks.timeline({ id: "command", kind: "tool", title: "Inspect marker", status: "completed" });
            hooks.text("Before marker\\n\\nAfter marker", ["Before marker", "After marker"]);
            await release(${JSON.stringify(finish)});
            return "Before marker\\n\\nAfter marker with the final suffix.";
          },
          close() {},
        };
      },
    };
  `);
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["plugin.mjs"] }));
  const daemon = await start({ home });
  const client = await connect(daemon.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const task = await client.call("task.create", { projectId: project.id, title: "Stream", description: "Produce a reply" });
  await client.call("task.start", { taskId: task.id, providerId: "fixture-stream" });
  const get = () => client.call("task.get", { taskId: task.id });
  const reply = async () => (await get()).messages.find(({ role }) => role === "assistant");
  await expect.poll(async () => (await reply())?.text).toBe("Before marker");
  const first = (await reply())!;
  writeFileSync(next, "");
  await expect.poll(async () => (await reply())?.text).toBe("Before marker\n\nAfter marker");
  const live = (await reply())!;
  const command = (await get()).messages.find(({ timeline }) => timeline?.id === "command")!;
  expect(live).toMatchObject({ id: first.id, at: first.at, pending: true });
  expect(live.replyParts).toHaveLength(2);
  expect(live.replyParts![0].order).toBeLessThan(command.turnOrder!);
  expect(live.replyParts![1].order).toBeGreaterThan(command.turnOrder!);
  const find = { taskId: task.id, query: "marker", from: 0, to: 10, ordered: true };
  const ordered = [
    { id: `${first.id}:part:0`, sourceId: first.id, ordinal: 0, count: 1 },
    { id: command.id, ordinal: 1, count: 1 },
    { id: `${first.id}:part:1`, sourceId: first.id, ordinal: 2, count: 1 },
  ];
  expect(await client.call("chat.find.occurrences", find)).toMatchObject({ total: 3, covered: ordered });
  expect((await client.call("board.get", {})).capabilities?.chatFindProse).toBe(true);
  expect(await client.call("chat.find.occurrences", { ...find, proseOnly: true }))
    .toEqual({ total: 0, before: 0, covered: [] });
  const replyIndex = (await get()).messages.findIndex(({ id }) => id === first.id);
  expect(await client.call("chat.find.occurrences", { ...find, from: replyIndex, to: replyIndex + 1, ordinal: 1 }))
    .toMatchObject({ total: 3, before: 0, covered: [ordered[0], ordered[2]], hit: { id: command.id, occurrence: 0 } });
  const commandIndex = (await get()).messages.findIndex(({ id }) => id === command.id);
  expect(await client.call("chat.find.occurrences", { ...find, from: commandIndex, to: commandIndex + 1 }))
    .toMatchObject({ total: 3, before: 1, covered: [ordered[1]] });
  writeFileSync(finish, "");
  await waitTask(client, task.id, "running");
  expect(await reply()).toMatchObject({ id: first.id, at: first.at, replyParts: live.replyParts,
    text: "Before marker\n\nAfter marker with the final suffix." });
  expect((await reply())?.pending).toBeUndefined();
  expect(await client.call("chat.find.occurrences", find)).toMatchObject({ total: 3, covered: ordered });
  expect(await client.call("chat.find.occurrences", { ...find, proseOnly: true, ordinal: 1 })).toMatchObject({
    total: 2, covered: [ordered[0], { ...ordered[2], ordinal: 1 }],
    hit: { id: ordered[2].id, sourceId: first.id, occurrence: 0 },
  });
});

test("supports a separately configured provider module and recovers interrupted runs", async () => {
  const home = scratch();
  const plugin = `
    export default {
      id: "fixture-plugin", name: "Fixture Plugin", command: "unused", args: [],
      async open(launch, previousId) {
        return {
          id: previousId ?? "module-session", closed: false,
          async run(input) {
            if (input.startsWith("Reject")) throw new Error("Plugin request failed");
            return "Plugin replied";
          },
          close() { throw new Error("Plugin cleanup failed"); },
        };
      },
    };
  `;
  writeFileSync(join(home, "plugin.mjs"), plugin);
  writeFileSync(join(home, "settings.json"), JSON.stringify({ plugins: ["plugin.mjs"] }));
  const first = await start({ home });
  const client = await connect(first.connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const pluginTask = await client.call("task.create", { projectId: project.id, title: "Plugin", description: "Reply" });
  await client.call("task.start", { taskId: pluginTask.id, providerId: "fixture-plugin" });
  expect((await waitTask(client, pluginTask.id, "running")).messages.at(-1)?.text).toBe("Plugin replied");
  await client.call("task.message", { taskId: pluginTask.id, text: "Reject this turn" });
  expect((await waitTask(client, pluginTask.id, "running")).task.error).toBe("Plugin request failed");
  await client.call("provider.set", {
    providerId: "codex", config: { command: process.execPath, args: [fixture, "codex"] },
  });
  const interrupted = await client.call("task.create", {
    projectId: project.id, title: "Recovery", description: "Wait forever",
  });
  await client.call("task.start", { taskId: interrupted.id, providerId: "codex" });
  await expect.poll(async () => (await client.call("task.get", { taskId: interrupted.id })).task.active).toBe(true);
  await first.close();
  const second = await start({ home });
  const after = await connect(second.connection.direct);
  expect((await after.call("task.get", { taskId: interrupted.id })).task.error).toContain("中断");
  await after.call("task.message", { taskId: interrupted.id, text: "Submit recovered result" });
  await waitTask(after, interrupted.id, "review");
});

test("role models default from the lock and can be overridden when saving or launching a task", async () => {
  const client = await connect((await start()).connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: {
    command: process.execPath, args: [fixture, providerId], env: { FIXTURE_TASK_OPTIONS: "1" },
  } });
  const defaults = { model: "fixture-model", effort: "high" };
  const { roles: [role] } = await client.call("team.manage", { revision: 0, change: { op: "role", role: {
    name: "Reviewer", providerId, ...defaults, persona: "Review", manual: true, skills: [], servers: [], mode: "inherit",
  } } });
  const request = { roleId: role.id, projectId: project.id, title: "Review", description: "Check login" };
  const options = { model: "fixture-alternate", effort: "low" };
  const execution = { providerId, options };
  const draft = await client.call("task.create", { description: "idea" });
  const todo = { id: draft.id, updatedAt: draft.updatedAt };
  await expect(client.call("team.roleTask", { ...request, todo, execution: { providerId: "other", options } }))
    .rejects.toThrow("角色执行器");
  const assigned = await client.call("team.roleTask", { ...request, todo, execution });
  expect(assigned).toMatchObject({ id: draft.id, roleDefaults: defaults, execution, selectedOptions: options, chatApproval: "manual" });
  const modelOnly = { providerId, options: { model: options.model } };
  const created = await client.call("team.roleTask", { ...request, execution: modelOnly });
  expect(created.execution).toEqual(modelOnly);
  expect(created.roleDefaults).toEqual(defaults);
  const inherited = await client.call("team.roleTask", request);
  expect(inherited.selectedOptions).toEqual(defaults);
  await expect(client.call("task.start", { taskId: inherited.id, providerId: "other", options })).rejects.toThrow("角色指定");
  for (const input of [{ taskId: assigned.id }, { taskId: inherited.id, options }]) {
    await client.call("task.start", input);
    const result = await waitTask(client, input.taskId, "running");
    expect(result.task.selectedOptions).toEqual(options);
    expect(result.messages.some(m => m.text.includes("当前专业角色：Reviewer"))).toBe(true);
    expect(JSON.parse(readFileSync(join(project.path, ".task-options"), "utf8"))).toMatchObject(options);
  }
  expect((await client.call("team.library", {})).roles[0]).toMatchObject(defaults);
});

test("existing todos adopt roles or become team objectives once, only after validation", async () => {
  const client = await connect((await start()).connection.direct);
  const project = await client.call("project.add", { path: scratch() });
  const providerId = "codex";
  await client.call("provider.set", { providerId, config: { command: process.execPath, args: [fixture, providerId] } });
  const library = await client.call("team.manage", { revision: 0, change: { op: "role", role: {
    name: "Reviewer", providerId, persona: "Review", manual: true, skills: [], servers: [], mode: "inherit",
  } } });
  const role = library.roles[0];
  const first = await client.call("task.create", { description: "idea" });
  const request = { todo: { id: first.id, updatedAt: first.updatedAt }, roleId: role.id, projectId: project.id,
    title: "Review", description: "Check login" };
  await expect(client.call("team.roleTask", { ...request, roleId: role.id + "-missing" })).rejects.toThrow();
  const assigned = await client.call("team.roleTask", request);
  expect(assigned).toMatchObject({ id: first.id, createdAt: first.createdAt, roleLabel: role.name, projectId: project.id });
  await expect(client.call("team.roleTask", request)).rejects.toThrow();
  const second = await client.call("task.create", { description: "idea 2" });
  const member = { providerId, title: "Check", instruction: "read", needs: [], write: false };
  const plan = { todo: { id: second.id, updatedAt: second.updatedAt }, projectId: project.id, goal: "Check",
    captain: { providerId }, members: [member] };
  await expect(client.call("team.start", { ...plan, members: [{ ...member, needs: [0] }] })).rejects.toThrow();
  await expect(client.call("team.start", { ...plan, todo: { id: second.id, updatedAt: "stale" } })).rejects.toThrow();
  expect((await client.call("board.get", {})).tasks).toHaveLength(2);
  const team = await client.call("team.start", plan);
  await expect(client.call("team.start", plan)).rejects.toThrow();
  const board = await client.call("board.get", {});
  expect(board.tasks.filter(t => t.id === second.id)).toHaveLength(0);
  expect(board.teamTasks).toMatchObject([{ id: second.id, teamId: team.id, createdAt: second.createdAt }]);
});

test("team library pins Git packages, migrates roles and keeps running objectives independent", async () => {
  const client = await connect((await start()).connection.direct);
  const project = await client.call("project.add",{path:scratch()});
  const providerId="codex";
  await client.call("provider.set",{providerId,config:{command:process.execPath,args:[fixture,providerId]}});
  const location=scratch();
  const git = (...args:string[])=>execFileSync("git",args,{cwd:location,stdio:"pipe"});
  git("init","-b","main");
  const publish=(version:string)=>{
    writeFileSync(join(location,"SKILL.md"),"---\nname: demo\ndescription: Example\n---\n# Example "+version);
    writeFileSync(join(location,"skill.json"),JSON.stringify({name:"@test/demo",version}));
    git("add",".");
    git("-c","user.name=test","-c","user.email=test@example.org","commit","-m",version);
  };
  publish("1.0.0");
  let db=await client.call("team.library",{});
  const change=async (change:import("@agentboard2/protocol").Params<"team.manage">["change"])=>{
    db=await client.call("team.manage",{change,revision:db.revision});
  };
  await change({op:"sync",source:{kind:"git",scope:"test",location}});
  const name="@test/demo";
  expect(db.releases[0]).toMatchObject({name,version:"1.0.0"});
  await change({op:"role",role:{name:"Developer",providerId,persona:"Be precise",manual:true,
    skills:[{name,range:"^1.0.0",optional:false}],mode:"inherit",servers:[]}});
  const role=db.roles[0];
  const task=await client.call("team.roleTask",{roleId:role.id,projectId:project.id,title:"Read",description:"read"});
  expect(task.roleLabel).toBe("Developer");
  const member={roleId:role.id,role:role.name,providerId,title:"Check",instruction:"read",needs:[],write:false};
  await change({op:"roster",roster:{name:"QA",members:[member],captain:{providerId},maxParallel:2,maxRepairs:0}});
  await expect(change({op:"deleteRole",id:role.id})).rejects.toThrow();
  const roster=db.rosters[0];
  const {id}=await client.call("team.start",{...roster,rosterId:roster.id,projectId:project.id,goal:"Review",taskTitle:"Login"});
  expect((await client.call("board.get",{})).teamTasks?.[0]).toMatchObject({teamId:id,title:"Login",teamMain:{label:"QA",total:2}});
  publish("2.0.0");
  await change({op:"sync",source:db.sources[0]});
  expect(db.releases[0].version).toBe("2.0.0");
  expect((await client.call("team.previewRole",{role})).packages[0].version).toBe("1.0.0");
  await expect(change({op:"remove",name})).rejects.toThrow();
  await change({op:"remove",name,force:true});
  await expect(client.call("team.previewRole",{role})).rejects.toThrow();
  await change({op:"clean"});
  await client.call("task.start",{taskId:task.id});
  const result=await waitTask(client,task.id,"running");
  expect(result.messages.some(m=>m.text.includes("当前专业角色：Developer"))).toBe(true);
  await client.call("team.control",{id,action:"cancel"});
},30000);

test("team library detects local changes, missing dependencies, and conflicting MCP aliases", async () => {
  const client=await connect((await start()).connection.direct);
  const location=scratch();
  writeFileSync(join(location,"SKILL.md"),"---\nname: demo\n---\n# Example");
  writeFileSync(join(location,"mcp.yaml"),"name: android\ncommand: node\nargs: [test.js]");
  const db=await client.call("team.manage",{revision:0,change:{op:"sync",source:{scope:"sample",kind:"local",location}}});
  const src=db.sources[0];
  expect(src.packages).toHaveLength(2);
  const pkg=src.packages.find(p=>p.kind==="skill")!;
  writeFileSync(join(location,"SKILL.md"),"# Updated");
  await expect(client.call("team.manage",{revision:1,change:{op:"select",sourceId:src.id,name:pkg.name,digest:pkg.digest}})).rejects.toThrow();
  const server={name:"@sample/android",alias:"logs",tools:[]};
  const role={name:"QA",providerId:"codex",persona:"",manual:true,skills:[{name:"@sample/demo",range:"latest",optional:true}],mode:"only" as const,servers:[]};
  expect((await client.call("team.previewRole",{role})).warnings).toHaveLength(1);
  await expect(client.call("team.manage",{revision:1,change:{op:"role",role:{...role,servers:[server,server]}}})).rejects.toThrow();
});

test("role skills are native on first turn and require independently approved checks before review", async () => {
  const client = await connect((await start()).connection.direct);
  const path = scratch(), location = scratch(), providerId = "codex";
  const project = await client.call("project.add", { path });
  await client.call("provider.set", {providerId, config:{command:process.execPath,args:[fixture,providerId],env:{FIXTURE_TASK_OPTIONS:"1"}}});
  writeFileSync(join(location,"SKILL.md"),"---\nname: native-demo\ndescription: Fixture\n---\n# Example");
  let db = await client.call("team.manage",{revision:0,change:{op:"sync",source:{scope:"test",kind:"local",location}}});
  const { name, digest } = db.sources[0].packages[0];
  const check = JSON.stringify([process.execPath,"check.cjs"]);
  db = await client.call("team.manage",{revision:db.revision,change:{op:"role",role:{
    name:"Developer",providerId,persona:"Be precise",manual:true,mode:"inherit",servers:[],
    skills:[{name,range:"latest",optional:false,invocation:"verify",check}]
  }}});
  const {id:taskId} = await client.call("team.roleTask",{roleId:db.roles[0].id,projectId:project.id,title:"Role",description:"Role submission"});
  const permission = async () => (await client.call("task.get",{taskId})).task.permission;
  const approve = async (optionId:string) => {
    await expect.poll(permission,{timeout:8000}).toMatchObject({context:{detail:check}});
    await client.call("task.permission",{taskId,permissionId:(await permission())!.id,optionId});
  };
  const input = () => JSON.parse(readFileSync(join(path,".task-options"),"utf8")).input;
  writeFileSync(join(path,"check.cjs"),'require("fs").writeFileSync("ran","1");process.exit(3)');
  await client.call("task.start",{taskId});
  await approve("deny");
  expect((await waitTask(client,taskId,"running")).task.error).toContain("未获批准");
  expect(existsSync(join(path,"ran"))).toBe(false);
  expect(input()[1]).toMatchObject({type:"skill",name:"native-demo",path:expect.stringContaining(digest)});
  expect(input()[0].text).not.toContain("capability-store");
  expect(input()[0].text).toContain("$native-demo");
  await client.call("task.message",{taskId,text:"Role submission"});
  await approve("run");
  expect((await waitTask(client,taskId,"running")).task.error).toContain("退出码 3");
  expect(input()).toHaveLength(1);
  await expect(client.call("task.finish",{taskId,fromWaiting:true})).rejects.toThrow("强制验收");
  writeFileSync(join(path,"check.cjs"),"process.exit(0)");
  await client.call("task.message",{taskId,text:"Role submission"});
  await approve("run");
  expect((await waitTask(client,taskId,"review")).messages.some(m=>m.text.includes("验收通过"))).toBe(true);
  await client.call("task.finish",{taskId});
},30000);

test("portable capability sources resolve the same skill and MCP names across hosts, reject namespace drift and retain approved releases", async () => {
  const location=scratch();
  mkdirSync(join(location,"skills"));
  writeFileSync(join(location,"skills","SKILL.md"),"---\nname: trace\ndescription: Analyze a trace\n---\n# Example");
  writeFileSync(join(location,"mcp.yaml"),"name: logs\ncommand: node\n");
  const file=join(location,"agentboard.yaml");
  writeFileSync(file,"namespace: android\n");
  const git=(...args:string[])=>execFileSync("git",args,{cwd:location,stdio:"pipe"});
  git("init","-b","main");
  git("add",".");
  git("-c","user.name=test","-c","user.email=test@example.org","commit","-m","sources");
  const a=await connect((await start()).connection.direct);
  const b=await connect((await start()).connection.direct);
  const sync=(client:BoardClient,revision:number,source:Omit<import("@agentboard2/protocol").SourceConfig,"scope">&{scope?:string})=>
    client.call("team.manage",{revision,change:{op:"sync",source}});
  for (const kind of ["codex", "project"] as const)
    await expect(sync(a,0,{kind,location:""})).rejects.toThrow("新增能力源仅支持");
  const local={kind:"local" as const,location};
  const first=(await sync(a,0,local)).sources[0];
  const repo=(await sync(b,0,{kind:"git",location})).sources[0];
  for (const source of [first,repo]) {
    expect(source).toMatchObject({scope:"android",scopeOrigin:"manifest"});
    expect(source.packages.map(p=>p.name).sort()).toEqual(["@android/logs","@android/trace"]);
  }
  const {name,digest}=first.packages.find(p=>p.kind==="skill")!;
  const role={name:"QA",providerId:"codex",persona:"",manual:true,mode:"inherit" as const,servers:[],
    skills:[{name,range:"latest",optional:false}]};
  const sourceLock=await a.call("team.previewRole",{role});
  expect((await b.call("team.previewRole",{role})).packages[0]).toMatchObject({name,digest,version:sourceLock.packages[0].version});
  await expect(sync(a,1,{kind:"git",location})).rejects.toThrow("已被其他来源");
  await expect(sync(a,1,{...local,scope:"other"})).rejects.toThrow("冲突");
  writeFileSync(file,"namespace: changed\n");
  await expect(sync(a,1,first)).rejects.toThrow("冲突");
  writeFileSync(file,"namespace: 'Bad Name'\n");
  await expect(sync(a,1,first)).rejects.toThrow("无效");
  writeFileSync(file,"{}");
  await expect(sync(a,1,first)).rejects.toThrow("移除命名空间");
  await expect(sync(a,1,local)).rejects.toThrow("未声明命名空间");
  const legacy=(await sync(b,1,{...local,scope:"legacy"})).sources.find(s=>s.scope==="legacy")!;
  expect(legacy.scopeOrigin).toBe("legacy");
  expect((await sync(b,2,legacy)).sources.find(s=>s.id===legacy.id)?.scope).toBe("legacy");
  const saved=await a.call("team.library",{});
  expect(saved.revision).toBe(1);
  expect(saved.releases.find(r=>r.name===name)).toMatchObject({name,digest});
  writeFileSync(join(location,"skills","skill.json"),JSON.stringify({name:"@android/trace"}));
  expect((await sync(a,1,first)).sources[0]).toMatchObject({scope:"android",scopeOrigin:"package"});
  writeFileSync(join(location,"mcp.yaml"),"name: '@other/logs'\ncommand: node\n");
  await expect(sync(a,2,first)).rejects.toThrow("冲突");
},30000);
