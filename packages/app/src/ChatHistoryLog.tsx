import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { editor } from "monaco-editor";
import type { BoardClient } from "@agentboard2/client";
import type { ResumeSessionLog, ResumeSessionSource } from "@agentboard2/protocol";
import { ComposerIconButton } from "./ComposerIcons";
import { Button, ErrorText, Pending, palette } from "./ui";

export type HistoryLogTab = {
  key: string;
  title: string;
  session: Extract<ResumeSessionSource, { source: "native" }>;
};

const chunkBytes = 1024 * 1024;
const maxLogBytes = 50 * 1024 * 1024;
const tailInterval = 3000;
type LogWindow = Window & { agentboardLogEditor?: typeof editor };
type LogDownload = { part: number; revision: number; offset: number; identity?: string; checkpoint?: ResumeSessionLog["checkpoint"] };
let loadingEditor: Promise<typeof editor> | undefined;

export function loadDesktopCodeEditor() {
  const host = window as LogWindow;
  return loadingEditor ??= new Promise<typeof editor>((accept, reject) => {
    const script = document.createElement("script");
    script.src = "/log-editor/editor.js";
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/log-editor/editor.css";
    let styleLoaded = false;
    let scriptLoaded = false;
    const fail = () => {
      stylesheet.remove();
      script.remove();
      reject(new Error("无法加载代码编辑器"));
    };
    const done = () => {
      if (!styleLoaded || !scriptLoaded) return;
      if (host.agentboardLogEditor) accept(host.agentboardLogEditor);
      else fail();
    };
    stylesheet.onload = () => { styleLoaded = true; done(); };
    script.onload = () => { scriptLoaded = true; done(); };
    stylesheet.onerror = script.onerror = fail;
    document.head.append(stylesheet, script);
  }).catch((error: unknown) => { loadingEditor = undefined; throw error; });
}

export function HistoryLog({ active, client, tab, nameChanged }: {
  active: boolean; client?: BoardClient; tab: HistoryLogTab; nameChanged(key: string, name: string): void;
}) {
  const [widget, setWidget] = useState<editor.IStandaloneCodeEditor>();
  const [wrapping, setWrapping] = useState(true);
  const [part, setPart] = useState(0);
  const [meta, setMeta] = useState<{ name: string; parts: number; part: number }>();
  const [revision, refresh] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [editorError, setEditorError] = useState<string>();
  const [readError, setReadError] = useState<string>();
  const host = useRef<HTMLDivElement>(null);
  const download = useRef<LogDownload | undefined>(undefined);
  const sessionKey = JSON.stringify(tab.session);

  useEffect(() => {
    let live = true;
    let instance: editor.IStandaloneCodeEditor;
    let model: editor.ITextModel;
    void loadDesktopCodeEditor().then((api) => {
      if (!live || !host.current) return;
      model = api.createModel("", "agentboard-log-jsonl");
      instance = api.create(host.current, {
        model, theme: "agentboard-log", ariaLabel: "会话日志内容", readOnly: true, domReadOnly: true,
        automaticLayout: true, lineNumbers: "on", wordWrap: "on", tabSize: 2, minimap: { enabled: false },
        scrollBeyondLastLine: false, fontSize: 13, lineHeight: 19, padding: { top: 6 },
        links: false, dropIntoEditor: { enabled: false }, renderWhitespace: "none",
        find: { addExtraSpaceOnTop: false, autoFindInSelection: "never", seedSearchStringFromSelection: "selection" },
      });
      setWidget(instance);
    }).catch((error: unknown) => {
      if (live) setEditorError(error instanceof Error ? error.message : String(error));
    });
    return () => { live = false; instance?.dispose(); model?.dispose(); };
  }, []);

  useEffect(() => {
    widget?.updateOptions({ wordWrap: wrapping ? "on" : "off" });
  }, [widget, wrapping]);

  useEffect(() => {
    if (active && loaded) widget?.focus();
  }, [active, loaded, widget]);

  useEffect(() => {
    const model = widget?.getModel();
    if (!active || !client || !model) return;
    const connection = client;
    const logModel = model;
    const session: HistoryLogTab["session"] = JSON.parse(sessionKey);
    const saved = download.current;
    let current = saved?.part === part && saved.revision === revision ? saved : { part, revision, offset: 0 };
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let retryDelay = tailInterval;
    let restoreView = saved?.part === part && saved.revision !== revision ? widget?.saveViewState() : undefined;
    setReadError(undefined);
    if (current !== saved) {
      setLoaded(false);
      logModel.setValue("");
      download.current = current;
    }

    async function read() {
      try {
        while (live) {
          const updated = await connection.call("chat.resume.log", {
            session, part, offset: current.offset, identity: current.identity, checkpoint: current.checkpoint, length: chunkBytes,
          });
          if (!live) return;
          if ((updated.size ?? 0) > maxLogBytes) throw new Error("日志超过 50 MB，无法在编辑器中继续加载");
          const through = updated.through ?? updated.nextOffset ?? (updated.offset + new TextEncoder().encode(updated.text).length);
          if (through > maxLogBytes) throw new Error("日志超过 50 MB，无法在编辑器中继续加载");
          setMeta((old) => old?.name === updated.name && old.parts === updated.parts && old.part === part
            ? old : { name: updated.name, parts: updated.parts, part });
          if (updated.offset === 0) {
            if (updated.text !== logModel.getValue()) logModel.setValue(updated.text);
          } else if (updated.text) {
            const line = logModel.getLineCount();
            const column = logModel.getLineMaxColumn(line);
            logModel.applyEdits([{ range: { startLineNumber: line, endLineNumber: line, startColumn: column, endColumn: column },
              text: updated.text }]);
          }
          current = { part, revision, identity: updated.identity, offset: through, checkpoint: updated.checkpoint };
          download.current = current;
          if (updated.nextOffset === undefined || through === updated.offset) {
            if (restoreView) widget?.restoreViewState(restoreView);
            restoreView = undefined;
            setLoaded(true);
            setReadError(undefined);
            retryDelay = tailInterval;
            timer = setTimeout(poll, tailInterval);
            break;
          }
        }
      } catch (error) {
        if (!live) return;
        setReadError(error instanceof Error ? error.message : String(error));
        setLoaded(false);
        restoreView ??= widget?.saveViewState();
        logModel.setValue("");
        current = { part, revision, offset: 0 };
        download.current = current;
        timer = setTimeout(poll, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 24_000);
      }
    }
    function poll() {
      if (document.visibilityState === "visible") void read();
      else timer = setTimeout(poll, tailInterval);
    }
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [active, client, part, revision, sessionKey, widget]);

  useEffect(() => {
    if (meta?.part === 0) nameChanged(tab.key, meta.name);
  }, [meta, nameChanged, tab.key]);

  const error = editorError ?? (client ? readError : "本机尚未连接");
  return <View style={[styles.log, !active && { display: "none" }]}>
    <View style={styles.header}>
      <View style={styles.title}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.label}>{meta?.name ?? tab.title}</Text>
        <Text style={styles.hint}>只读日志{meta && meta.parts > 1 ? ` · 文件 ${part + 1}/${meta.parts}` : ""}</Text>
      </View>
      {meta && meta.parts > 1 && <>
        <Button kind="ghost" disabled={!part} onPress={() => setPart(part - 1)}>上一文件</Button>
        <Button kind="ghost" disabled={part + 1 >= meta.parts} onPress={() => setPart(part + 1)}>下一文件</Button>
      </>}
      <ComposerIconButton icon="wrapText" label={wrapping ? "关闭自动换行" : "开启自动换行"}
        disabled={!widget} onPress={() => setWrapping(!wrapping)} />
      <ComposerIconButton icon="search" label="查找日志" disabled={!loaded} onPress={() => widget?.trigger("toolbar", "actions.find", null)} />
      <ComposerIconButton icon="refresh" label="刷新日志" disabled={!widget || !client} onPress={() => refresh((value) => value + 1)} />
    </View>
    {error && <View style={styles.status}><ErrorText error={error} /></View>}
    {!loaded && !error && <View style={styles.status}><Pending label="正在读取日志" /></View>}
    <div ref={host} data-testid="history-log-editor" style={{ flex: 1, minHeight: 0, overflow: "hidden" }} />
  </View>;
}

const styles = StyleSheet.create({
  log: { flex: 1, minHeight: 0, backgroundColor: palette.paper },
  header: { flexDirection: "row", gap: 5, alignItems: "center", paddingHorizontal: 10,
    paddingVertical: 5, borderBottomWidth: 1, borderColor: palette.edge },
  title: { flex: 1, minWidth: 0, gap: 2 },
  label: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  hint: { color: palette.muted, fontSize: 12 },
  status: { paddingHorizontal: 10, paddingVertical: 4 },
});
