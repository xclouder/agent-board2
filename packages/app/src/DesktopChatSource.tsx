import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { editor } from "monaco-editor";
import type { ChatAttachment, Results, WorkspaceText } from "@agentboard2/protocol";
import type { BoardClient } from "@agentboard2/client";
import { DesktopSingleChatImage } from "./DesktopChatImageGallery";
import { attachedChatImage } from "./chatImageEntries";
import { loadDesktopCodeEditor } from "./ChatHistoryLog";
import { MarkdownDocument, MarkdownTabs } from "./ChatTranscript";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { chatFileRequestPath, chatWorkspaceFilePath, isMarkdownFile, resolveChatFilePath, type ChatFileTarget } from "./desktopChatFileLink";
import { maximumSplitRatio, minimumSplitRatio } from "./chatPaneLayout";
import { Button, Dialog, ErrorText, Pending, palette } from "./ui";

type SourceFile = Extract<ChatAttachment, { kind: "text" | "image" }> | WorkspaceText;
export type ChatSourceRequest = { taskId: string; cwd: string; target: ChatFileTarget; trigger?: HTMLElement };
type FileStatus = { dirty: boolean; busy: boolean };
type SourceTab = FileStatus & { key: string; path?: string; request: ChatSourceRequest };
const defaultWidth = 0.46;

export function DesktopChatFiles({ request, visible, online, connectionEpoch, documents, writable, client, retain, restoreFocus }: {
  request?: ChatSourceRequest; visible: boolean; online: boolean; documents: boolean; writable: boolean;
  connectionEpoch?: number;
  client(): BoardClient; retain(value: boolean): void; restoreFocus(trigger?: HTMLElement): void;
}) {
  const [tabs, setTabs] = useState<SourceTab[]>([]);
  const [selected, setSelected] = useState<string>();
  const [discard, setDiscard] = useState<string>();
  const [width, setWidth] = useState(defaultWidth);
  const drag = useRef<{ start: number; total: number; width: number } | undefined>(undefined);
  const tablist = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const retainFiles = tabs.length > 0;
  useLayoutEffect(() => { retain(retainFiles); }, [retain, retainFiles]);
  const unfinished = tabs.some(({ dirty, busy }) => dirty || busy);
  useLayoutEffect(() => {
    if (!unfinished) return;
    function confirmExit(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "文件有未保存的更改";
    }
    window.addEventListener("beforeunload", confirmExit);
    return () => window.removeEventListener("beforeunload", confirmExit);
  }, [unfinished]);

  const openTab = useCallback((request: ChatSourceRequest) => {
    const location = chatWorkspaceFilePath(request.target.path, request.cwd);
    const key = location?.key ?? JSON.stringify([request.cwd, request.target.path]);
    setTabs((current) => current.some((tab) => tab.key === key)
      ? current.map((tab) => tab.key === key ? { ...tab, request } : tab)
      : [...current, { key, path: location?.path, request, dirty: false, busy: false }]);
    setSelected(key);
  }, []);
  useEffect(() => { if (request) openTab(request); }, [request, openTab]);

  const updateStatus = useCallback((key: string, status: FileStatus) => {
    setTabs((current) => current.map((tab) => tab.key === key ? { ...tab, ...status } : tab));
  }, []);

  function close(key: string, saved = false) {
    const index = tabs.findIndex((tab) => tab.key === key);
    if (index === -1 || (tabs[index].busy && !saved)) return;
    if (selected === key) {
      const next = tabs[index + 1] ?? tabs[index - 1];
      setSelected(next?.key);
      if (!next) restoreFocus(tabs[index].request.trigger);
      else tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[tabs[index + 1] ? index + 1 : index - 1]?.focus();
    }
    setTabs((current) => current.filter((tab) => tab.key !== key));
    setDiscard(undefined);
  }
  function resize(next: number) {
    setWidth(Math.max(minimumSplitRatio, Math.min(maximumSplitRatio, next)));
  }
  if (!tabs.length) return null;
  return <>
  <div role="separator" tabIndex={0} aria-label="调整文件窗格宽度" aria-orientation="vertical"
    aria-valuemin={minimumSplitRatio * 100} aria-valuemax={maximumSplitRatio * 100} aria-valuenow={Math.round(width * 100)}
    style={{ flex: "0 0 7px", background: `linear-gradient(90deg, transparent 3px, ${palette.edge} 3px 4px, transparent 4px)`,
      cursor: "col-resize", touchAction: "none" }}
    onPointerDown={(event) => {
      if (event.button !== 0) return;
      const total = event.currentTarget.parentElement?.getBoundingClientRect().width;
      if (!total) return;
      drag.current = { start: event.clientX, total, width };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={(event) => {
      if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
      resize(drag.current.width + (drag.current.start - event.clientX) / drag.current.total);
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onDoubleClick={() => resize(defaultWidth)}
    onKeyDown={(event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      resize(width + (event.key === "ArrowLeft" ? 0.05 : -0.05));
    }} />
  <aside aria-label="工作区文件" data-chat-source style={{ display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0,
    flex: `0 1 ${width * 100}%`, background: palette.paper }}>
    <div ref={tablist} role="tablist" aria-label="文件页签" style={{ display: "flex", minHeight: 35, overflowX: "auto",
      borderBottom: `1px solid ${palette.edge}` }}>
      {tabs.map((tab, index) => {
        const name = (tab.path ?? tab.request.target.path).split(/[/\\]/u).at(-1) || tab.request.target.path;
        const active = tab.key === selected;
        return <div key={tab.key} style={{ display: "flex", alignItems: "center", flex: "0 0 auto", maxWidth: 210,
          borderRight: `1px solid ${palette.edge}`, borderBottom: `2px solid ${active ? palette.accent : "transparent"}`,
          color: active ? palette.ink : palette.muted, background: active ? palette.paper : palette.canvas }}>
          <button type="button" role="tab" id={prefix + "-tab-" + index} aria-controls={prefix + "-panel-" + index}
            tabIndex={active ? 0 : -1} aria-selected={active} title={resolveChatFilePath(tab.request.target.path, tab.request.cwd)}
            onClick={() => setSelected(tab.key)} onKeyDown={(event) => {
              const offset = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : undefined;
              const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
                : offset === undefined ? undefined : (index + offset + tabs.length) % tabs.length;
              if (next === undefined) return;
              event.preventDefault();
              setSelected(tabs[next].key);
              tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
            }} style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0,
              border: 0, background: "none", color: "inherit", padding: "0 6px 0 9px", font: "inherit", fontSize: 12, cursor: "pointer" }}>
            <ComposerIcon name="file" size={13} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span>
            {tab.dirty && <span aria-label="有未保存的更改" title="有未保存的更改">●</span>}
          </button>
          <ComposerIconButton icon="close" compact label={active ? "关闭文件" : `关闭 ${name}`} disabled={tab.busy}
            onPress={() => { if (tab.dirty) setDiscard(tab.key); else close(tab.key); }} />
        </div>;
      })}
    </div>
    {tabs.map((tab, index) => <DesktopChatDocument key={tab.key} tab={tab} active={visible && tab.key === selected}
      id={prefix + "-panel-" + index} labelledBy={prefix + "-tab-" + index} online={online} connectionEpoch={connectionEpoch}
      documents={documents} writable={writable} client={client} updateStatus={updateStatus} openTab={openTab}
      confirmClose={visible && discard === tab.key}
      cancelClose={(showFile) => { setDiscard(undefined); if (showFile) setSelected(tab.key); }}
      close={(saved) => close(tab.key, saved)} />)}
  </aside></>;
}

function editableText(text: string) {
  return text.replace(/\r\n?/gu, "\n");
}

const dialogActions = { display: "flex", justifyContent: "flex-end", gap: 8 } as const;

function DesktopChatDocument({ tab, id, labelledBy, active, online, connectionEpoch, documents, writable, client, updateStatus,
  confirmClose, cancelClose, close, openTab }: {
  openTab(request: ChatSourceRequest): void;
  tab: SourceTab; active: boolean; online: boolean; documents: boolean; writable: boolean;
  id: string; labelledBy: string; connectionEpoch?: number;
  client(): BoardClient; updateStatus(key: string, status: FileStatus): void;
  confirmClose: boolean; cancelClose(showFile: boolean): void; close(saved?: boolean): void;
}) {
  const { path, request } = tab;
  const { taskId, target } = request;
  const host = useRef<HTMLDivElement>(null);
  const navigated = useRef<{ request: ChatSourceRequest; editor: editor.IStandaloneCodeEditor } | undefined>(undefined);
  const rpc = useRef(client);
  rpc.current = client;
  const [file, setFile] = useState<SourceFile>();
  const [reload, setReload] = useState(0);
  const [widget, setWidget] = useState<editor.IStandaloneCodeEditor>();
  const [baseline, setBaseline] = useState<WorkspaceText>();
  const [value, setValue] = useState<string>();
  const [conflict, setConflict] = useState<WorkspaceText>();
  const [error, setError] = useState<string>();
  const [confirmation, setConfirmation] = useState<"reload" | "overwrite">();
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const dirty = baseline !== undefined && value !== undefined && editableText(baseline.text) !== value;
  const editable = writable && baseline !== undefined;
  const loadedText = file?.kind === "text" ? file.text : undefined;
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<{ request: ChatSourceRequest; source: boolean }>();
  const markdown = path !== undefined && isMarkdownFile(path) && loadedText !== undefined;
  const showSource = !markdown || (mode?.request === request ? mode.source : !!target.line);
  // Defer Monaco until source is requested, then keep its model and undo stack across previews.
  const needEditor = showSource || !!widget;

  useLayoutEffect(() => { updateStatus(tab.key, { dirty, busy: saving }); }, [dirty, saving, tab.key, updateStatus]);
  const current = useRef({ dirty, file, widget, active });
  current.current = { dirty, file, widget, active };
  useEffect(() => {
    if (!path) { setError("文件必须位于当前项目工作区内"); return; }
    if (!online) { if (!current.current.file) setError("当前主机离线"); return; }
    if (current.current.dirty || busy.current) return;
    const initialModel = current.current.widget?.getModel();
    const version = initialModel?.getVersionId();
    let live = true;
    setError(undefined);
    void (async () => {
      try {
        const connection = rpc.current();
        const input = { taskId: request.taskId, path };
        const result = await (documents ? connection.call("chat.workspace.open", input) : connection.call("chat.file", input));
        if (!live || busy.current || current.current.dirty || initialModel?.getVersionId() !== version) return;
        if (result.kind !== "text" && result.kind !== "image") throw new Error("无法读取此文件的内容");
        if (result.kind === "image") {
          setBaseline(undefined);
          setWidget(undefined);
          setFile(result);
        } else {
          const text = editableText(result.text);
          setBaseline("revision" in result && typeof result.revision === "string" ? { ...result, revision: result.revision } : undefined);
          const editor = current.current.widget;
          const model = editor?.getModel();
          if (model && editor) {
            if (editableText(model.getValue()) !== text) {
              const view = editor.saveViewState();
              model.setValue(text);
              if (view) editor.restoreViewState(view);
              if (current.current.active && request.target.line) navigate(editor, request.target);
            }
          } else setFile(result);
          setValue(text);
        }
      } catch (failure) {
        if (live) setError(failure instanceof Error ? failure.message : String(failure));
      }
    })();
    return () => { live = false; };
  }, [connectionEpoch, documents, online, path, reload, request]);

  useEffect(() => {
    if (!needEditor || loadedText === undefined) return;
    let live = true;
    let instance: editor.IStandaloneCodeEditor | undefined;
    let model: editor.ITextModel | undefined;
    let changes: { dispose(): void } | undefined;
    void loadDesktopCodeEditor().then((api) => {
      if (!live || !host.current) return;
      model = api.createModel(editableText(loadedText), "plaintext");
      api.setModelLanguage(model, sourceLanguage(path));
      instance = api.create(host.current, {
        model, theme: "agentboard-log", ariaLabel: "源文件内容", readOnly: true, domReadOnly: true, wordWrap: "on",
        automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 13,
        links: false, dropIntoEditor: { enabled: false }, renderLineHighlight: "all",
      });
      changes = model.onDidChangeContent(() => { if (model) setValue(editableText(model.getValue())); });
      setWidget(instance);
    }).catch((failure: unknown) => {
      if (live) setError(failure instanceof Error ? failure.message : String(failure));
    });
    return () => { live = false; changes?.dispose(); instance?.dispose(); model?.dispose(); };
  }, [loadedText, path, needEditor]);

  useEffect(() => { widget?.updateOptions({ readOnly: !editable, domReadOnly: !editable }); }, [editable, widget]);
  useLayoutEffect(() => {
    if (!widget || !active || !showSource) return;
    widget.layout();
    if (navigated.current?.request === request && navigated.current.editor === widget) return;
    navigate(widget, target);
    navigated.current = { request, editor: widget };
    if (window.document.activeElement === request.trigger) widget.focus();
  }, [active, request, showSource, target.column, target.line, widget]);

  async function change<T>(work: (connection: BoardClient) => Promise<T>) {
    if (busy.current || !online) return;
    busy.current = true;
    setSaving(true);
    setError(undefined);
    try { return await work(client()); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { busy.current = false; setSaving(false); }
  }

  async function save(overwrite = false) {
    const model = widget?.getModel();
    const base = overwrite ? conflict : baseline;
    if (!path || !model || !editable || !base || (!overwrite && conflict)) return;
    const text = editableText(model.getValue());
    if (text === editableText(base.text) && !overwrite) return true;
    return change(async (connection) => {
      const result: Results["chat.workspace.save"] = await connection.call("chat.workspace.save",
        { taskId, path, revision: base.revision, text });
      if (result.outcome === "conflict") { setConflict(result.file); return false; }
      setBaseline(result.file);
      setConflict(undefined);
      return editableText(model.getValue()) === text;
    });
  }

  function loadFromDisk() {
    const model = widget?.getModel();
    if (!path || !model) return;
    const version = model.getVersionId();
    void change(async (connection) => {
      const updated = await connection.call("chat.workspace.open", { taskId, path });
      if (updated.kind !== "text") throw new Error("文件已变更为非文本内容");
      if (model.getVersionId() !== version) throw new Error("重新读取期间有新的编辑，已保留当前内容");
      model.setValue(editableText(updated.text));
      setBaseline(updated);
      setConflict(undefined);
    });
  }

  const fullPath = resolveChatFilePath(target.path, request.cwd);
  return <div role="tabpanel" id={id} aria-labelledby={labelledBy}
    style={{ display: active ? "flex" : "none", flex: 1, flexDirection: "column", minHeight: 0, minWidth: 0 }}
    onKeyDownCapture={(event) => {
      if (!event.nativeEvent.isComposing && !event.altKey && !event.shiftKey &&
        (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopPropagation();
        void save();
      }
    }}>
    <div style={{ display: "flex", minHeight: 31, alignItems: "center", gap: 7, padding: "0 8px",
      borderBottom: `1px solid ${palette.edge}`, color: palette.secondary }}>
      <span title={chatFileRequestPath({ ...target, path: fullPath })} style={{ flex: 1, fontSize: 11, whiteSpace: "nowrap",
        overflow: "hidden", textOverflow: "ellipsis" }}>{path ?? fullPath}</span>
      {markdown && <MarkdownTabs source={showSource} select={(source) => setMode({ request, source })} />}
      {showSource && target.line && <span style={{ fontSize: 11, color: palette.muted }}>
        第 {target.line} 行{target.column ? ` · 第 ${target.column} 列` : ""}
      </span>}
      {editable && <ComposerIconButton icon="save" compact label="保存文件" disabled={!online || !dirty || saving || !!conflict}
        onPress={() => void save()} />}
    </div>
    {(error || (!online && dirty)) && <div style={{ display: "flex", alignItems: "center", gap: 8, padding: 8 }}>
      <ErrorText error={error || "主机离线，重新连接后可以保存"} />
      {!file && path && online && <Button onPress={() => setReload((count) => count + 1)}>重试</Button>}
    </div>}
    {conflict && <div role="status" style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6,
      color: "#854e10", fontSize: 12, background: "#fff4da", padding: 8 }}>
      <span style={{ flex: 1 }}>磁盘上的文件已更改</span>
      <Button disabled={saving || !online} onPress={() => setConfirmation("reload")}>重新载入</Button>
      <Button disabled={saving || !online || !editable} onPress={() => setConfirmation("overwrite")}>保留我的版本</Button>
    </div>}
    {file?.kind === "image" && <>
      <button type="button" aria-label={`全屏查看 ${file.name}`} title="全屏查看图片" onClick={() => setExpanded(true)}
        style={{ minHeight: 0, flex: 1, border: 0, padding: 0, background: "transparent", cursor: "zoom-in" }}>
        <img alt={file.name} src={`data:${file.mimeType};base64,${file.data}`}
          style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
      </button>
      {active && expanded && <DesktopSingleChatImage entry={attachedChatImage(file, "workspace", 0)} close={() => setExpanded(false)} />}
    </>}
    {markdown && !showSource && <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 18 }}>
      <MarkdownDocument text={value ?? loadedText} links={{ path, open: (target) => openTab({ ...request, target }) }} />
    </div>}
    <div ref={host} data-chat-source-editor style={{ flex: 1, minHeight: 0, position: "relative",
      display: loadedText === undefined || !showSource ? "none" : undefined }} />
    {!error && (!file || (showSource && loadedText !== undefined && !widget)) && <div style={{ padding: 12 }}><Pending label="正在打开文件…" /></div>}
    {active && confirmation && <Dialog title={confirmation === "reload" ? "重新载入文件？" : "保存当前版本？"}
      close={() => setConfirmation(undefined)} maxWidth={420}>
      <p style={{ margin: 0, fontSize: 13, color: palette.ink }}>{confirmation === "reload"
        ? "这会载入磁盘上的版本，并放弃当前编辑。" : "这会以当前编辑替换磁盘上的版本。"}</p>
      <div style={dialogActions}>
        <Button onPress={() => setConfirmation(undefined)}>取消</Button>
        <Button kind="primary" onPress={() => {
          const action = confirmation;
          setConfirmation(undefined);
          if (action === "reload") loadFromDisk(); else void save(true);
        }}>{confirmation === "reload" ? "重新载入" : "保存当前版本"}</Button>
      </div>
    </Dialog>}
    {confirmClose && <Dialog title="未保存的更改" close={() => { if (!busy.current) cancelClose(false); }} maxWidth={510}>
      <p style={{ margin: 0, fontSize: 13, color: palette.ink }}>“{file?.name ?? target.path}”有未保存的更改，要在关闭前保存吗？</p>
      <div style={dialogActions}>
        <Button disabled={saving} onPress={() => cancelClose(false)}>取消</Button>
        <Button disabled={saving} onPress={() => close()}>不保存</Button>
        <Button kind="primary" disabled={!online || !editable || saving || !!conflict} onPress={() => {
          void save().then((saved) => { if (saved) close(true); else cancelClose(true); });
        }}>保存</Button>
      </div>
    </Dialog>}
  </div>;
}

function navigate(widget: editor.IStandaloneCodeEditor, target: ChatFileTarget) {
  const location = { lineNumber: target.line ?? 1, column: target.column ?? 1 };
  const position = widget.getModel()?.validatePosition(location);
  if (!position) return;
  widget.setPosition(position);
  widget.revealPositionInCenter(position, 1);
}

function sourceLanguage(path?: string) {
  if (path && isMarkdownFile(path)) return "markdown";
  const extension = path?.split(".").at(-1)?.toLowerCase();
  switch (extension) {
    case "tsx": case "ts": case "mts": case "cts": return "typescript";
    case "jsx": case "js": case "mjs": case "cjs": return "javascript";
    case "json": case "jsonc": return "agentboard-log-jsonl";
    case "py": return "python";
    case "go": return "go";
    case "rs": return "rust";
    case "css": return "css";
    case "html": case "htm": return "html";
    case "yml": case "yaml": return "yaml";
    default: return "plaintext";
  }
}
