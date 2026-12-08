import { useEffect, useId, useRef, useState } from "react";
import type { ProviderInfo, Task } from "@agentboard2/protocol";
import { ComposerIcon, ProviderIcon } from "./ComposerIcons";
import { palette } from "./ui";

export function ChatSplitLanding({ providers, preferred, chats, online, busy, autofocus, close, launch, open }: {
  providers: ProviderInfo[]; preferred?: string; chats: Task[]; online: boolean; busy: boolean; autofocus: boolean;
  close(): void; launch(providerId: string): void; open(id: string): void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const term = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(term);
  const agents = [...providers].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
    .filter(({ name }) => matches(name));
  const saved = chats.filter(({ title }) => matches(title));
  const options = [
    ...agents.map(({ id, name }) => ({ key: `provider-${id}`, kind: "provider" as const, provider: id,
      label: `新建 ${name} 对话`, disabled: !online || busy, pick: () => launch(id) })),
    ...saved.map(({ id, title, providerId }) => ({ key: `chat-${id}`, kind: "chat" as const, provider: providerId,
      label: title, disabled: busy, pick: () => open(id) })),
  ];
  const available = options.filter(({ disabled }) => !disabled);
  const index = Math.min(cursor, available.length - 1);
  const active = available[index];
  useEffect(() => {
    if (active) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active?.key]);

  return <div data-testid="chat-split-landing" style={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column", background: palette.paper }}>
    <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", padding: "16px" }}>
      <div style={{ width: "100%", maxWidth: 380, margin: "auto" }}>
        <div style={{ border: `1px solid ${palette.edge}`,
        borderRadius: 10, boxShadow: "0 8px 26px #17213814", overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 11px", borderBottom: `1px solid ${palette.edge}` }}>
          <ComposerIcon name="search" size={14} />
          <input autoFocus={autofocus} role="combobox" aria-label="搜索代理与会话" aria-controls={listId} aria-expanded
            aria-activedescendant={active ? `${listId}-${active.key}` : undefined} value={query} placeholder="搜索代理与会话"
            onChange={(event) => { setQuery(event.currentTarget.value); setCursor(0); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setCursor(Math.max(0, Math.min(available.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
              } else if (event.key === "Enter" && active) {
                event.preventDefault();
                active.pick();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                if (query) { setQuery(""); setCursor(0); }
                else if (!busy) close();
              }
            }} style={{ flex: 1, minWidth: 0, border: 0, padding: "3px 0", outlineColor: palette.accent, color: palette.ink, fontSize: 13 }} />
        </div>
        <div ref={list} id={listId} role="listbox" aria-label="分屏内容" style={{ maxHeight: 280, overflowY: "auto", padding: 5 }}>
          {options.length === 0 && <div style={{ padding: 9, fontSize: 12, color: palette.muted }}>没有匹配的代理或会话</div>}
          {options.map((option, position) => <div key={option.key}>
            {(position === 0 || options[position - 1].kind !== option.kind) && <div style={{ padding: "4px 8px", color: palette.muted, fontSize: 11 }}>
              {option.kind === "provider" ? "新建对话" : "已有会话"}
            </div>}
            <button type="button" role="option" tabIndex={-1} id={`${listId}-${option.key}`} aria-selected={active?.key === option.key}
              disabled={option.disabled} onMouseDown={(event) => event.preventDefault()} onClick={option.pick}
              style={{ width: "100%", minHeight: 31, display: "flex", gap: 7, alignItems: "center", padding: "2px 9px",
                border: 0, borderRadius: 5, color: palette.ink, fontSize: 13, opacity: option.disabled ? 0.5 : 1,
                background: active?.key === option.key ? palette.accentSoft : palette.paper, cursor: option.disabled ? "default" : "pointer" }}>
              {option.provider ? <ProviderIcon id={option.provider} label={option.provider} size={14} /> : <ComposerIcon name="comment" size={14} />}
              <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", textAlign: "left" }}>{option.label}</span>
            </button>
          </div>)}
        </div>
        </div>
        <button type="button" aria-label="关闭分屏" onClick={close} disabled={busy} style={{ display: "block", margin: "10px auto 0",
          padding: "5px 8px", background: "none", border: 0, color: palette.muted, fontSize: 12, cursor: "pointer" }}>关闭窗格</button>
      </div>
    </div>
  </div>;
}
