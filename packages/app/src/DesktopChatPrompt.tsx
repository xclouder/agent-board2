import { Component, lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { AgentQuestion, PermissionRequest } from "@agentboard2/protocol";
import { ChatMarkdown } from "./ChatTranscript";
import { useAgentForms } from "./agentFormPreference";
import { approvalKindLabel } from "./chatApprovalLabels";
import { ComposerIcon } from "./ComposerIcons";
import { palette, stageStyle } from "./ui";

type Answer = { kind: "option" | "text"; value: string };
type Answers = Record<string, Answer>;
type PromptState = { index: number; answers: Answers; typed: Record<string, string>; folded: boolean; details: boolean };
const promptViews = new Map<string, PromptState>();
const emptyView: PromptState = { index: 0, answers: {}, typed: {}, folded: false, details: false };
const autoAdvanceMs = 200;
const AgentForm = lazy(() => import("./AgentForm"));
class FormBoundary extends Component<{ fallback(): void; children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.fallback(); }
  render() { return this.state.failed ? null : this.props.children; }
}

type PromptProps = {
  request: PermissionRequest;
  paneId: string;
  memoryKey: string;
  disabled: boolean;
  activePane: boolean;
  focusRequested?: boolean;
  inWorkerSheet?: boolean;
  stop(): void;
  restoreInputFocus?(): void;
  openFile(path: string): void;
  choose(optionId: string, answer?: string): Promise<boolean>;
  answer(answers: Record<string, string>): Promise<boolean>;
};

export function DesktopChatPrompt({ request, paneId, memoryKey, disabled, activePane, focusRequested, inWorkerSheet,
  stop, openFile, restoreInputFocus, choose, answer }: PromptProps) {
  const [view, setView] = useState(() => promptViews.get(memoryKey) ?? emptyView);
  const [pending, setPending] = useState<string>();
  const inFlight = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const question = request.kind === "question";
  const [standard, setStandard] = useState(false);
  const enabled = useAgentForms();
  const formTitle = question && enabled && !standard && request.questions?.[0]?.formTitle;
  const questions: AgentQuestion[] = request.questions?.length ? request.questions : [{
    id: request.id, title: request.title, options: request.options, allowText: request.allowText,
  }];
  const index = Math.min(view.index, questions.length - 1);
  const current = questions[index];
  const currentAnswer = own(view.answers, current.id);
  const answered = Boolean(currentAnswer?.value.trim());
  const textOnly = !current.options.length && current.allowText;
  const locked = disabled || pending !== undefined;
  const title = question ? current.title : request.context?.action === "command" ? "运行这条命令？"
    : request.context?.action === "files" ? "应用文件更改？" : request.title;

  function update(next: PromptState) {
    promptViews.delete(memoryKey);
    promptViews.set(memoryKey, next);
    if (promptViews.size > 32) {
      const oldest = promptViews.keys().next().value;
      if (oldest !== undefined) promptViews.delete(oldest);
    }
    setView(next);
  }

  const cancelAdvance = () => clearTimeout(advanceTimer.current);
  useEffect(() => {
    if (locked) cancelAdvance();
    return cancelAdvance;
  }, [locked]);

  useLayoutEffect(() => {
    const root = card.current;
    const focused = document.activeElement;
    const insidePane = focused && document.getElementById(paneId)?.contains(focused);
    if (!root || !activePane ||
        !focusRequested && focused && focused !== document.body && (!insidePane || editable(focused) && !root.contains(focused))) return;
    const target = view.folded ? root.querySelector("button") : question && textOnly ? textInput.current : root;
    target?.focus({ preventScroll: true });
  }, [index, memoryKey, paneId, question, textOnly, view.folded, activePane, focusRequested]);

  async function submit(value: string, work: () => Promise<boolean>) {
    if (locked || inFlight.current) return;
    if (card.current?.contains(document.activeElement)) restoreInputFocus?.();
    inFlight.current = true;
    setPending(value);
    try {
      const sent = await work();
      if (sent) promptViews.delete(memoryKey);
      else setPending(undefined);
    } finally { inFlight.current = false; }
  }

  function goTo(next: number, state = view) {
    cancelAdvance();
    if (next >= 0 && next < questions.length) update({ ...state, index: next });
  }

  function confirm(state = view) {
    cancelAdvance();
    if (locked || inFlight.current || !own(state.answers, current.id)?.value.trim()) return;
    if (index < questions.length - 1) { goTo(index + 1, state); return; }
    const missing = questions.findIndex(({ id }) => !own(state.answers, id)?.value.trim());
    if (missing !== -1) { goTo(missing, state); return; }
    const response = own(state.answers, current.id)!;
    void submit("answer", () => request.questions?.length
      ? answer(Object.fromEntries(questions.map(({ id }) => {
        const selected = own(state.answers, id)!;
        return [id, selected.kind === "text" ? selected.value.trim() : selected.value];
      })))
      : response.kind === "text" ? choose("answer", response.value.trim()) : choose(response.value));
  }

  function pick(option: AgentQuestion["options"][number], fromEnter = false) {
    if (locked || inFlight.current) return;
    const wasSelected = currentAnswer?.kind === "option" && currentAnswer.value === option.id;
    if (wasSelected && fromEnter) { confirm(); return; }
    cancelAdvance();
    const answers: Answers = { ...view.answers, [current.id]: { kind: "option", value: option.id } };
    if (wasSelected) delete answers[current.id];
    const next = { ...view, answers };
    update(next);
    if (!wasSelected) advanceTimer.current = setTimeout(() => confirm(next), autoAdvanceMs);
  }

  function write(value: string) {
    cancelAdvance();
    update({ ...view, typed: { ...view.typed, [current.id]: value }, answers: {
      ...view.answers, [current.id]: { kind: "text", value },
    } });
  }

  function fold(folded: boolean) {
    cancelAdvance();
    update({ ...view, folded });
  }

  function cancel() {
    cancelAdvance();
    if (card.current?.contains(document.activeElement)) restoreInputFocus?.();
    stop();
  }

  const keysOutsideCard = useEffectEvent((event: globalThis.KeyboardEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !document.getElementById(paneId)?.contains(target) ||
        card.current?.contains(target) || editable(target) || target.closest("[role=dialog]")) return;
    if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = /^[1-9]$/u.test(event.key) ? Number(event.key) - 1 : -1;
    const option = current.options[index];
    if (!option) return;
    event.preventDefault();
    pick(option);
  });
  useEffect(() => {
    if (!question || formTitle || view.folded || locked) return;
    document.addEventListener("keydown", keysOutsideCard);
    return () => document.removeEventListener("keydown", keysOutsideCard);
  }, [question, formTitle, view.folded, locked]);

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (locked || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing ||
        event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement;
    const inField = target === textInput.current;
    if (!question) {
      if (event.key === "Escape" && !editable(target)) { suppress(event); cancel(); }
      if (event.key === "Tab" && !event.shiftKey && target === card.current) {
        const first = card.current?.querySelector<HTMLButtonElement>("[data-approval-choice]:enabled");
        if (first) { suppress(event); first.focus(); }
      }
      return;
    }
    if (view.folded) return;
    if (event.key === "Escape" && !editable(target)) { suppress(event); fold(true); return; }
    const digit = /^[1-9]$/u.test(event.key) ? Number(event.key) - 1 : -1;
    if (digit >= 0 && !editable(target)) {
      const option = current.options[digit];
      if (option) { suppress(event); pick(option); }
      return;
    }
    if (inField && event.key === "Enter") { suppress(event); confirm(); return; }
    if (event.shiftKey) return;
    if (event.key === "Enter") {
      const optionIndex = target.closest<HTMLButtonElement>("[data-question-option]")?.dataset.questionOption;
      if (optionIndex !== undefined) { suppress(event); pick(current.options[Number(optionIndex)], true); }
      else if (target === card.current) { suppress(event); confirm(); }
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !editable(target) &&
        (target === card.current || target.closest("[data-question-option],[data-question-step]"))) {
      const next = index + (event.key === "ArrowLeft" ? -1 : 1);
      if (next >= 0 && next < questions.length) { suppress(event); goTo(next); }
      return;
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && (inField || !editable(target))) {
      const up = event.key === "ArrowUp";
      const field = textInput.current;
      if (inField && field && (field.selectionStart !== field.selectionEnd ||
          field.selectionStart !== (up ? 0 : field.value.length))) return;
      const options = Array.from(card.current?.querySelectorAll<HTMLButtonElement>("[data-question-option]") ?? []);
      if (!options.length) return;
      const stops: HTMLElement[] = field ? [...options, field] : options;
      const focused = stops.indexOf(target);
      const next = focused === -1 ? (up ? stops.length - 1 : 0) : (focused + (up ? -1 : 1) + stops.length) % stops.length;
      suppress(event);
      stops[next].focus();
      if (stops[next] === field) field?.setSelectionRange(field.value.length, field.value.length);
    }
  }

  if (formTitle) return <div ref={card} role="group" aria-label={formTitle} tabIndex={-1} aria-busy={!!pending}
    style={{ ...styles.card, maxHeight: "55vh" }} data-worker-prompt-focus={inWorkerSheet || undefined}>
    <header style={styles.questionHeader}>
      <ComposerIcon name="question" size={16} color={palette.accent} />
      <div style={styles.title}>{formTitle}</div>
      <button type="button" disabled={locked} style={styles.secondary} onClick={() => setStandard(true)}>逐题回答</button>
      <IconButton name="close" label="停止任务" disabled={locked} onClick={cancel} />
    </header>
    <FormBoundary fallback={() => setStandard(true)}>
      <Suspense fallback={<div style={header}>正在加载表单…</div>}>
        <AgentForm questions={questions} disabled={locked} submit={values => void submit("answer", () => answer(values))} />
      </Suspense>
    </FormBoundary>
  </div>;

  if (question && view.folded) return <div ref={card} role="group" aria-label="等待你的回答" style={styles.strip} onKeyDown={keys}>
    <button type="button" style={styles.stripButton} onClick={() => fold(false)} aria-expanded={false} aria-label={`展开提问，${title}`}
      data-worker-prompt-focus={inWorkerSheet || undefined}>
      <ComposerIcon name="question" size={15} /><span style={styles.stripTitle}>{title}</span>
      <ComposerIcon name="chevron" size={15} />
    </button>
  </div>;

  if (!question) {
    const context = request.context;
    const detail = context?.detail ?? (context && !context.reason && request.title !== "Codex permission" ? request.title : undefined);
    const preview = detail ? detail.split("\n", 4).slice(0, 3).join("\n").slice(0, 350) : undefined;
    const clipped = !!detail && detail !== preview;
    return <div ref={card} role="group" aria-label={title} tabIndex={-1} aria-busy={!!pending}
      data-worker-prompt-focus={inWorkerSheet || undefined} onKeyDown={keys} style={styles.card}>
      <header style={styles.approvalHeader}>
        <ComposerIcon name="shield" size={16} />
        <span style={styles.title}>{title}</span>
        <IconButton name="close" label="停止 Agent" disabled={locked} onClick={cancel} />
      </header>
      {(context?.reason || context?.cwd || detail) && <div style={styles.approvalContext}>
        {!!context?.cwd && <div>工作目录 <code>{context.cwd}</code></div>}
        {!!context?.reason && context.reason !== detail && <div style={styles.reason}>原因 {context.reason}</div>}
        {detail && <pre tabIndex={0} style={styles.detail}>{view.details || !clipped ? detail : `${preview}…`}</pre>}
      </div>}
      <footer style={styles.approvalActions}>
        {clipped && <button type="button" aria-expanded={view.details} style={styles.secondary}
          onClick={() => update({ ...view, details: !view.details })}>{view.details ? "收起详情" : "查看详情"}</button>}
        {request.options.map((option, optionIndex) => {
          const scope = option.approvalKind && approvalKindLabel[option.approvalKind];
          const duplicate = request.options.some((other) => other.id !== option.id && other.label === option.label);
          const label = duplicate && scope ? `${option.label} · ${scope}` : option.label;
          const primary = optionIndex === 0 && !option.interruptsTurn &&
            !option.approvalKind?.startsWith("reject_") && option.id !== "decline";
          return <button key={option.id} type="button" disabled={locked}
            title={option.description ?? scope} data-approval-choice style={primary ? styles.primary : styles.secondary}
            onClick={() => { void submit(option.id, () => choose(option.id)); }}>
            {pending === option.id ? `${label}…` : label}
          </button>;
        })}
      </footer>
    </div>;
  }

  return <div ref={card} role="group" aria-label={title} tabIndex={-1} aria-busy={!!pending}
    data-worker-prompt-focus={inWorkerSheet && !textOnly || undefined} onKeyDown={keys} style={styles.card}>
    <header style={styles.questionHeader}>
      <ComposerIcon name="question" size={16} color={palette.accent} />
      <div style={styles.title}><ChatMarkdown text={title} fontSize={13} openFile={openFile} /></div>
      {questions.length > 1 && <div style={styles.step}>
        {answered && <ComposerIcon name="check" size={13} color={stageStyle.done.color} />}
        <span aria-label={`第 ${index + 1} 题，共 ${questions.length} 题`}>{index + 1}/{questions.length}</span>
        <IconButton name="back" label="上一题" step disabled={locked || index === 0} onClick={() => goTo(index - 1)} />
        <IconButton name="back" label="下一题" step flip disabled={locked || index === questions.length - 1} onClick={() => goTo(index + 1)} />
      </div>}
      <IconButton name="chevron" label="折叠提问" disabled={locked} onClick={() => fold(true)} />
      <IconButton name="close" label="停止 Agent" disabled={locked} onClick={cancel} />
    </header>
    <div style={styles.options}>
      {current.options.map((option, optionIndex) => {
        const selected = currentAnswer?.kind === "option" && currentAnswer.value === option.id;
        return <button key={option.id} type="button" aria-pressed={selected} disabled={locked} data-question-option={optionIndex}
          onClick={() => pick(option)} style={{ ...styles.option, ...(selected && styles.selected) }}>
          <span aria-hidden style={styles.number}>{optionIndex < 9 ? optionIndex + 1 : "·"}</span>
          <span style={{ flex: 1, minWidth: 0 }}>{option.label}
            {option.description && <span style={styles.description}>{option.description}</span>}
          </span>
          {selected && <ComposerIcon name="check" color={palette.accent} size={15} />}
        </button>;
      })}
      {current.allowText && <textarea ref={textInput} rows={1} maxLength={16_384} disabled={locked}
        data-worker-prompt-focus={inWorkerSheet && textOnly || undefined}
        aria-label="输入你的回答" placeholder={textOnly ? "输入你的回答" : "其他答案"}
        value={own(view.typed, current.id) ?? ""}
        onClick={(event) => write(event.currentTarget.value)}
        onChange={(event) => {
          const field = event.currentTarget;
          const value = field.value.replace(/\r?\n/gu, " ");
          if (value !== field.value) {
            const { selectionStart, selectionEnd } = field;
            field.value = value;
            field.setSelectionRange(selectionStart, selectionEnd);
          }
          write(value);
        }} style={styles.field} />}
    </div>
    <footer style={styles.questionActions}>
      <button type="button" onClick={() => confirm()} disabled={!answered || locked}
        style={{ ...styles.primary, ...((!answered || locked) && styles.disabled) }}>
        {pending ? "正在提交…" : index === questions.length - 1 ? "提交回答" : "继续"}
      </button>
    </footer>
  </div>;
}

function IconButton({ name, label, disabled, onClick, step, flip }: {
  name: "back" | "close" | "chevron"; label: string; disabled?: boolean; onClick(): void; step?: boolean; flip?: boolean;
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} data-question-step={step || undefined}
    onClick={onClick} style={{ ...styles.icon, ...(flip && { transform: "rotate(180deg)" }), ...(disabled && styles.disabled) }}>
    <ComposerIcon name={name} size={15} />
  </button>;
}

function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function editable(element: Element) {
  return Boolean(element.closest("input,textarea,[contenteditable=true]"));
}

function suppress(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

const button: CSSProperties = { font: "inherit", color: palette.ink, cursor: "pointer", background: "transparent", border: 0 };
const frame: CSSProperties = {
  alignSelf: "center", width: "100%", boxSizing: "border-box", minWidth: 0, border: `1px solid ${palette.edge}`,
  borderRadius: 10, background: palette.paper, color: palette.ink, fontSize: 13, overflow: "hidden",
};
const header: CSSProperties = { display: "flex", alignItems: "start", gap: 7, padding: "7px 8px 7px 12px" };
const styles = {
  card: { ...frame, maxHeight: "min(360px, 42vh)", display: "flex", flexDirection: "column", outline: "none" },
  strip: frame,
  stripButton: { ...button, display: "flex", alignItems: "center", width: "100%", padding: "8px 11px", textAlign: "left", gap: 7 },
  stripTitle: { flex: 1, minWidth: 0, textOverflow: "ellipsis", whiteSpace: "nowrap", overflow: "hidden" },
  approvalHeader: header,
  questionHeader: { ...header, background: palette.accentSoft, alignItems: "center" },
  title: { fontWeight: 600, flex: 1, minWidth: 0, overflowWrap: "anywhere", lineHeight: "20px", maxHeight: "6em", overflow: "auto" },
  step: { display: "flex", alignItems: "center", gap: 3, color: palette.muted, fontVariantNumeric: "tabular-nums" },
  icon: { ...button, display: "grid", placeItems: "center", minWidth: 24, minHeight: 24, borderRadius: 5, padding: 0 },
  options: { display: "flex", flexDirection: "column", gap: 2, overflow: "auto", minHeight: 0, padding: "6px 11px 3px" },
  option: { ...button, display: "flex", alignItems: "flex-start", gap: 7, width: "100%", borderRadius: 6, textAlign: "left", padding: 5,
    overflowWrap: "anywhere", lineHeight: "19px" },
  selected: { color: palette.accent, background: palette.accentSoft },
  number: { background: palette.canvas, color: palette.muted, width: 18, height: 18, borderRadius: 4, textAlign: "center", flexShrink: 0 },
  description: { display: "block", color: palette.muted, fontSize: 12 },
  field: { font: "inherit", padding: "7px 9px", margin: "4px 0 3px", borderRadius: 6, border: `1px solid ${palette.edge}`,
    background: palette.canvas, color: palette.ink, minHeight: 32, boxSizing: "border-box", resize: "none" },
  questionActions: { padding: "5px 10px 8px", display: "flex", justifyContent: "flex-end" },
  approvalActions: { padding: "7px 10px 9px", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
  approvalContext: { margin: "0 11px 0 32px", color: palette.muted, lineHeight: "18px", fontSize: 12, overflow: "auto", overflowWrap: "anywhere" },
  reason: { whiteSpace: "pre-wrap" },
  detail: { margin: "4px 0 0", padding: "6px 8px", borderRadius: 6, background: palette.canvas, color: palette.ink,
    font: "12px/18px Consolas, monospace", whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  secondary: { ...button, border: `1px solid ${palette.edge}`, borderRadius: 6, padding: "5px 9px" },
  primary: { ...button, background: palette.accent, color: palette.paper, borderRadius: 6, padding: "6px 10px" },
  disabled: { opacity: 0.55, cursor: "default" },
} satisfies Record<string, CSSProperties>;
