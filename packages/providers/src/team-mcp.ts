import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { basename, join, resolve } from "node:path";
import { existsSync } from "node:fs";
import { localSkillTool } from "@agentboard2/protocol";
import type { RunHooks } from "./index.js";

// A dedicated endpoint per ACP session. The agent never supplies sender or team identity.
export async function teamBridge(tools: {name:string}[], active:()=>RunHooks["teamTool"]) {
  const script = typeof __filename === "string" && basename(__filename)==="daemon.cjs"
    ? join(__dirname,"team-mcp.cjs") : resolve(import.meta.dirname,"../../cli/dist/team-mcp.js");
  if (!existsSync(script)) throw Error("缺少团队 MCP，请重新构建 CLI");
  const key=randomBytes(32).toString("hex");
  const server=createServer({requestTimeout:15000,headersTimeout:5000},async (req,res)=>{
    const fail=(code:number,msg:string)=>{res.writeHead(code); res.end(msg);};
    if (req.method!=="POST" || req.url!=="/call" || req.headers.origin || req.headers.authorization!=="Bearer "+key)
      return fail(403,"Forbidden");
    const call=active();
    if(!call) return fail(409,"团队回合已结束");
    try {
      const parts:Buffer[]=[];
      let size=0;
      for await (const part of req) {
        size+=part.length;
        if(size>512*1024) return fail(413,"参数过大");
        parts.push(part);
      }
      const {name,args}=JSON.parse(Buffer.concat(parts).toString());
      if(!tools.some(t=>t.name===name) || active()!==call) return fail(403,"无权调用此工具");
      const result=await call(name,args);
      res.end(JSON.stringify(result));
    } catch(e) { fail(400,e instanceof Error?e.message:"调用失败"); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  server.unref();
  const address=server.address();
  if(!address || typeof address==="string") {server.close();throw Error("团队工具启动失败");}
  const env={ELECTRON_RUN_AS_NODE:"1",AB2_TEAM_PORT:String(address.port),AB2_TEAM_TOKEN:key,
    AB2_TEAM_TOOLS:tools.map(t=>t.name).join(",")};
  return {config:{name:tools.length===1 && tools[0].name===localSkillTool.name?"agentboard2_library":"agentboard2_team",command:process.execPath,args:[script],
    env:Object.entries(env).map(([name,value])=>({name,value}))},
    close(){server.close();server.closeAllConnections();}};
}
