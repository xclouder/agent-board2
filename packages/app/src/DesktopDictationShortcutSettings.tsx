import { Fragment, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { bindingFromEvent, composingDictationKey, defaultDictationBinding, dictationBindingKeys, dictationBindingLabel,
  reservedDictationBinding, type DictationBinding, type DictationMode } from "./desktopDictationBinding";
import { DictationDoubleTapDetector } from "./desktopDictationDoubleTap";
import { setDesktopDictationPreferences, useDesktopDictationPreferences } from "./desktopDictationPreferences";
import { Button, ErrorText, palette } from "./ui";

const modeLabels: Record<DictationMode, string> = { auto: "自动", hold: "按住录音", toggle: "点击切换" };
const modes = ["auto", "hold", "toggle"] as const;

export function DesktopDictationShortcutSettings() {
  const { binding, mode } = useDesktopDictationPreferences();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string>();
  const [taps] = useState(() => new DictationDoubleTapDetector());
  const shortcutRow = useRef<HTMLDivElement>(null);
  const keys = dictationBindingKeys(binding);
  const keyLabel = dictationBindingLabel(binding);
  const defaultLabel = dictationBindingLabel(defaultDictationBinding());
  const doubleTap = binding && "doubleTap" in binding;
  const hint = doubleTap ? (mode === "hold" ? "双击快捷键可在自动或点击切换模式下使用。" : "双击开始，再双击结束。")
    : mode === "auto" ? "轻按开始和停止，或按住快捷键说话。"
    : mode === "hold" ? "按住时录音，松开后转写。" : "按一次开始，再按一次停止。";

  function finishEditing() {
    taps.reset();
    setEditing(false);
    setError(undefined);
    requestAnimationFrame(() => shortcutRow.current?.querySelector<HTMLElement>('[aria-label="更改听写快捷键"]')?.focus());
  }

  function save(next: DictationBinding | null) {
    setDesktopDictationPreferences({ binding: next });
    finishEditing();
  }

  function capture(event: KeyboardEvent<HTMLInputElement>) {
    if (composingDictationKey(event.nativeEvent) || event.key === "Tab") { taps.reset(); return; }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") { taps.reset(); return; }
    if (["Backspace", "Delete"].includes(event.key) && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      save(null);
      return;
    }
    const detected = taps.process(event.nativeEvent, "down", event.nativeEvent.timeStamp);
    if (detected) { save({ doubleTap: detected }); return; }
    const next = bindingFromEvent(event.nativeEvent);
    if (!next) return;
    if (reservedDictationBinding(next)) { setError("此快捷键已用于编辑或窗口操作。"); return; }
    save(next);
  }

  function captureRelease(event: KeyboardEvent<HTMLInputElement>) {
    taps.process(event.nativeEvent, "up", event.nativeEvent.timeStamp);
    // React Native Web closes the enclosing modal on Escape keyup.
    if (event.key !== "Escape" || composingDictationKey(event.nativeEvent)) return;
    event.preventDefault();
    event.stopPropagation();
    finishEditing();
  }

  return <>
    <div ref={shortcutRow} style={row}>
      <span style={caption}>听写快捷键</span>
      <div style={actions}>
        {editing ? <input aria-label="录入听写快捷键" data-dictation-shortcut-editor readOnly autoFocus
          value="" placeholder="按组合键或双击修饰键" onBlur={() => taps.reset()}
          onKeyDown={capture} onKeyUp={captureRelease} style={captureField} />
          : keys.length ? <span aria-label={keyLabel} style={actions}>
            {keys.map((key, index) => <Fragment key={`${key}-${index}`}>
              {index > 0 && !doubleTap && <span aria-hidden="true" style={{ color: palette.muted }}>+</span>}
              <kbd style={keyCap}>{key}</kbd>
            </Fragment>)}
          </span> : <small style={{ color: palette.muted }}>未设置</small>}
        {editing ? <>
          <Button kind="ghost" onPress={() => save(null)}>清除</Button>
          <Button kind="ghost" onPress={finishEditing}>取消</Button>
        </> : <Button kind="ghost" label="更改听写快捷键" onPress={() => setEditing(true)}>更改</Button>}
        {(editing || keyLabel !== defaultLabel) && <Button kind="ghost" onPress={() => save(defaultDictationBinding())}>恢复默认</Button>}
      </div>
    </div>
    <ErrorText error={error} />
    <div style={row}>
      <div style={{ ...caption, display: "grid", gap: 5 }}>
        <span>听写方式</span><small style={{ color: palette.muted }}>{hint}</small>
      </div>
      <div role="group" aria-label="听写方式" style={actions}>
        {modes.map((value) => <button key={value} type="button" aria-pressed={mode === value}
          style={{ ...modeButton, background: mode === value ? palette.accent : palette.paper, color: mode === value ? "#fff" : palette.ink }}
          onClick={() => setDesktopDictationPreferences({ mode: value })}>{modeLabels[value]}</button>)}
      </div>
    </div>
  </>;
}

const caption: CSSProperties = { fontSize: 14, color: palette.ink };
const actions: CSSProperties = { display: "flex", gap: 5, alignItems: "center", flexWrap: "wrap" };
const row: CSSProperties = { ...actions, justifyContent: "space-between", minHeight: 54, padding: "2px 0",
  borderBottom: `1px solid ${palette.edge}`, marginBottom: 8 };
const keyCap: CSSProperties = { fontSize: 12, color: palette.ink, background: palette.canvas,
  border: `1px solid ${palette.edge}`, borderRadius: 5, padding: "3px 6px" };
const modeButton: CSSProperties = { borderRadius: 6, border: 0, fontSize: 13, fontWeight: 600, padding: "7px 10px",
  cursor: "pointer" };
const captureField: CSSProperties = { width: 162, minHeight: 30, color: palette.ink, border: `1px solid ${palette.edge}`,
  borderRadius: 6, background: palette.paper, padding: "4px 7px", fontSize: 13 };
