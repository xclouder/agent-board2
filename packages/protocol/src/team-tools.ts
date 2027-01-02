import { z } from "zod";

// Host supplies team, sender and attempt identity. Never accept these from model arguments.
export function makeTeamTools(member: z.ZodType) {
  const task = z.number().int().min(1).max(65).describe("任务编号，从 1 开始");
  const text = z.string().trim().min(1).max(4000);
  const plan = { members: z.array(member).min(1).max(48) };
  const tools: Record<string, { description: string; input: z.ZodObject; member: boolean }> = {};
  function register(name: string, description: string, shape: z.ZodRawShape, allowed = false) {
    tools["agent_teams_" + name] = { description, input: z.strictObject(shape), member: allowed };
  }
  register("status", "读取当前团队、任务号、成员、依赖、进度和验收状态。", {}, true);
  register("send_message", "给同队任务发送留言。接收方在启动或当前回合结束后读取。", { task, text }, true);
  register("claim_task", "确认自己的派发或领取已就绪的共享任务。", { task }, true);
  register("update_task", "向团队报告本轮进展或阻塞。最终交付仍须按会话提交协议完成。", { text }, true);
  const explain = "每项为一个任务，role 指定成员，相同 role 串行执行；needs 是前置任务从 0 开始的下标。不要添加最终汇总。";
  register("create", "为当前团队创建待审批计划。" + explain, plan);
  register("edit_plan", "整体替换待审批计划。" + explain, plan);
  register("approve", "将草稿提交给用户审批。不会自行启动。", {});
  register("add_member", "为新成员添加首项任务。", { member });
  register("create_task", "追加任务，needs 使用从 0 开始的下标。", { member });
  register("remove_member", "按任务号移除该成员，未完成的任务回到共享池，保留依赖。", { task });
  register("reassign_task", "转派任务，保留原任务合同。", { task, member });
  register("amend_task", "修订未完成的任务与验收合同。", { task, member });
  register("resume", "按用户要求恢复团队，提供原因。", { text });
  register("delete", "按用户明确要求结束并归档团队。", {});
  register("discover", "查询本次批准的专家目录、分组、能力、并发和等待状态。", {
    query: z.string().trim().max(100).optional(),
  }, true);
  register("request_help", "按专家编号咨询、委派或召唤。异步返回任务号，结束当前回合等待回信。不得轮询。", {
    expert: z.number().int().min(1).max(48), purpose: z.enum(["ask","delegate","summon"]),
    text: z.string().trim().min(1).max(2400), context: z.string().trim().max(1200).optional(),
  }, true);
  register("context", "读取本团队共享发现、指定任务的报告，或发布带来源的发现。禁止写入密钥。", {
    task: task.optional(), publish: z.string().trim().min(1).max(1200).optional(),
    offset: z.number().int().min(0).optional(),
  }, true);
  return tools;
}
