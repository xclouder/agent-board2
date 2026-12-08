import { useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Switch } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import { changeDictationTerms, MAX_DICTATION_TERMS, MAX_DICTATION_TERM_LENGTH,
  type DictationTerm, type DictationTermChange, type Project } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { desktopDictationPreferences, setDesktopDictationPreferences, useDesktopDictationPreferences } from "./desktopDictationPreferences";
import { SettingsGroup } from "./ProviderSettings";
import { ErrorText, palette } from "./ui";

export type DictationProject = { project: Project; client?: BoardClient };
const noTerms: readonly DictationTerm[] = [];

function groupTerms(entries: readonly DictationTerm[]) {
  const chips = new Map<string, string[]>();
  for (const { term, heardAs } of entries) {
    const aliases = chips.get(term) ?? [];
    if (heardAs) aliases.push(heardAs);
    chips.set(term, aliases);
  }
  return [...chips];
}

export function DesktopDictationWords({ scope }: { scope?: DictationProject }) {
  const preferences = useDesktopDictationPreferences();
  const [useProject, setUseProject] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<string>();
  const [term, setTerm] = useState("");
  const [heardAs, setHeardAs] = useState("");
  const personal = preferences.terms;
  const project = scope?.project;
  const projectTerms = project?.dictationTerms ?? noTerms;
  const inProject = !!project && useProject;
  const entries = inProject ? projectTerms : personal;
  const chips = groupTerms(entries);
  const full = entries.length >= MAX_DICTATION_TERMS;
  const unavailable = inProject && !scope?.client;

  function switchScope(projectTerms: boolean) {
    setUseProject(projectTerms);
    setTerm("");
    setHeardAs("");
    setError(undefined);
  }

  async function update(change: DictationTermChange) {
    if (pending.current || unavailable) return false;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (inProject && scope?.client) {
        await scope.client.call("project.dictation.terms", { projectId: scope.project.id, change });
      } else {
        setDesktopDictationPreferences({ terms: changeDictationTerms(desktopDictationPreferences().terms, change) });
      }
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法保存词汇");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const spelling = term.trim();
    const alias = heardAs.trim();
    if (!spelling || full || busy) return;
    if (await update({ action: "add", entry: { term: spelling, ...(alias && { heardAs: alias }) } })) {
      setTerm("");
      setHeardAs("");
    }
  }

  return <SettingsGroup title="文字处理"><div style={{ padding: "0 12px 6px" }}>
    <WordSetting label="去除语气词" description="移除「呃」「嗯」等停顿语气词。" enabled={preferences.removeFillers}
      change={(removeFillers) => setDesktopDictationPreferences({ removeFillers })} />
    <div style={{ display: "grid", gap: 10, padding: "10px 0" }}>
      <div style={settingText}>
        <strong>词汇</strong>
        <small>按你的写法拼写名称和代码术语。模型总是听错时，可以加上它听成的说法。</small>
      </div>
      <div style={{ ...row, padding: 0, border: 0 }}>
        <small style={{ color: palette.muted }}>{inProject ? `仅在 ${project.name} 中听写时使用` : "在所有项目中使用"}</small>
        {project && <div role="group" aria-label="术语范围" style={{ ...wrap, gap: 2, background: palette.canvas, borderRadius: 8, padding: 2 }}>
          <ScopeChoice active={!inProject} disabled={busy} onClick={() => switchScope(false)}>个人 · {groupTerms(personal).length}</ScopeChoice>
          <ScopeChoice active={inProject} disabled={busy} onClick={() => switchScope(true)}>{project.name} · {groupTerms(projectTerms).length}</ScopeChoice>
        </div>}
      </div>
      {!!entries.length && <ul style={{ ...wrap, padding: 0, margin: 0, listStyle: "none" }}>
        {chips.map(([spelling, aliases]) => <li key={spelling} style={chip}>
          <span>{spelling}</span>
          {!!aliases.length && <span style={{ color: palette.muted }}>← {aliases.join("、")}</span>}
          <button aria-label={`移除 ${spelling}`} type="button" disabled={busy || unavailable} title={`移除 ${spelling}`}
            style={iconButton} onClick={() => void update({ action: "remove", term: spelling })}><ComposerIcon name="close" size={12} /></button>
        </li>)}
      </ul>}
      <form onSubmit={(event) => void add(event)} style={wrap}>
        <input aria-label="词语或短语" placeholder="词语或短语" maxLength={MAX_DICTATION_TERM_LENGTH}
          disabled={busy || unavailable} value={term} onChange={({ currentTarget }) => setTerm(currentTarget.value)} style={input} />
        <input aria-label="听成" placeholder="听成（可选）" maxLength={MAX_DICTATION_TERM_LENGTH}
          disabled={busy || unavailable} value={heardAs} onChange={({ currentTarget }) => setHeardAs(currentTarget.value)} style={input} />
        <button type="submit" style={action} disabled={busy || unavailable || full || !term.trim()}>
          <ComposerIcon name="plus" size={14} />添加
        </button>
      </form>
      {unavailable && <ErrorText error="项目主机离线，连线后即可编辑项目词汇。" />}
      {full && <small style={{ color: palette.muted }}>已达到 {MAX_DICTATION_TERMS} 个条目的上限</small>}
      <ErrorText error={error} />
    </div>
    <WordSetting label="将项目名用作提示" description="帮助识别当前项目的名称。" enabled={preferences.projectNameHint}
      change={(projectNameHint) => setDesktopDictationPreferences({ projectNameHint })} />
  </div></SettingsGroup>;
}

function ScopeChoice({ active, disabled, onClick, children }: { active: boolean; disabled: boolean; onClick(): void; children: ReactNode }) {
  return <button type="button" aria-pressed={active} disabled={disabled} onClick={onClick}
    style={{ ...action, background: active ? palette.paper : "transparent", borderColor: active ? palette.edge : "transparent" }}>{children}</button>;
}

function WordSetting({ label, description, enabled, change }: { label: string; description: string; enabled: boolean; change(value: boolean): void }) {
  return <div style={row}>
    <div style={settingText}><span>{label}</span><small>{description}</small></div>
    <Switch accessibilityLabel={label} value={enabled} onValueChange={change} trackColor={{ true: palette.accent, false: palette.edge }} />
  </div>;
}

const settingText: CSSProperties = { display: "grid", gap: 4, minWidth: 0, fontSize: 13, color: palette.ink };
const wrap: CSSProperties = { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" };
const row: CSSProperties = { ...wrap, justifyContent: "space-between", padding: "6px 0", borderBottom: `1px solid ${palette.edge}` };
const input: CSSProperties = { minWidth: 115, flex: "1 1 140px", minHeight: 32, boxSizing: "border-box", fontSize: 13,
  padding: "4px 8px", borderRadius: 6, border: `1px solid ${palette.edge}`, color: palette.ink, background: palette.paper };
const action: CSSProperties = { display: "inline-flex", alignItems: "center", gap: 5, minHeight: 30, padding: "4px 8px",
  border: `1px solid ${palette.edge}`, borderRadius: 6, background: palette.paper, color: palette.ink, fontSize: 13 };
const chip: CSSProperties = { ...wrap, maxWidth: "100%", overflowWrap: "anywhere", padding: "2px 4px 2px 9px",
  borderRadius: 16, fontSize: 12, border: `1px solid ${palette.edge}`, color: palette.ink, background: palette.paper };
const iconButton: CSSProperties = { display: "inline-grid", placeItems: "center", border: 0, borderRadius: "50%",
  width: 22, height: 22, color: palette.muted, background: "transparent" };
