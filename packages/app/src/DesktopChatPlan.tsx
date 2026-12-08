import { chatFindPattern, chatPlanChanges, chatPlanStepLabel, type ChatPlan, type ChatPlanChange } from "@agentboard2/protocol";
import { ChatPlanSteps, ChatPlanStepRow } from "./ChatWorkDock";
import { ComposerIcon } from "./ComposerIcons";
import { ChatFindText } from "./desktopChatFind";
import { palette } from "./ui";

function describeChange({ kind, step }: ChatPlanChange) {
  switch (kind) {
    case "added": return `已添加 ${step.text}`;
    case "removed": return `已移除 ${step.text}`;
    case "started": return `已开始 ${step.text}`;
    case "completed": return `已完成 ${step.text}`;
    case "reset": return `已标记为待处理：${step.text}`;
    case "updated": return `已更新 ${chatPlanStepLabel(step)}`;
  }
}

export function DesktopChatPlan({ plan, previous, title, open, setOpen, searchQuery }: {
  plan: ChatPlan; previous?: ChatPlan; title: string; open: boolean; setOpen(open: boolean): void; searchQuery?: string;
}) {
  const changes = previous ? chatPlanChanges(previous, plan) : undefined;
  const done = plan.steps.filter(({ state }) => state === "completed").length;
  const titleHit = searchQuery && chatFindPattern(searchQuery).test(title);

  return <div data-chat-plan-update="" data-chat-plan-progress={`${done}/${plan.steps.length}`}
    style={{ display: "flex", flexDirection: "column", gap: 3, padding: "4px 0", color: palette.muted, fontSize: 12 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 19 }}>
      <ComposerIcon name="checklist" size={15} />
      <span><ChatFindText enabled={Boolean(titleHit)}>{titleHit ? title : "任务"}</ChatFindText></span>
      <span aria-label={`已完成 ${done}/${plan.steps.length} 项任务`} style={{ fontVariantNumeric: "tabular-nums" }}>
        {done}/{plan.steps.length}
      </span>
    </div>
    {changes ? <>
      {changes.length ? <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        {changes.map((change, index) => <ChatPlanStepRow key={index} desktop step={change.step} change={describeChange(change)} />)}
      </div> : <div>任务未变更</div>}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        style={{ border: 0, background: "transparent", cursor: "pointer", padding: "3px 0", font: "inherit", color: "inherit",
          display: "flex", gap: 4, alignItems: "center", alignSelf: "start" }}>
        完整任务列表
        <span aria-hidden style={{ display: "flex", transform: open ? undefined : "rotate(-90deg)" }}><ComposerIcon name="chevron" size={13} /></span>
      </button>
    </> : null}
    {(!changes || open) && <ChatPlanSteps plan={plan} explanation={false} desktop searchable />}
    {plan.explanation && <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}><ChatFindText enabled>{plan.explanation}</ChatFindText></span>}
  </div>;
}
