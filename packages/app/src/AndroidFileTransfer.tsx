import React, { useEffect, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { BoardClient } from "@agentboard2/client";
import { type FileBridge, transferChatFile } from "./chatFileTransfer";
import { isHtmlReport } from "./desktopChatFileLink";
import { Button, ErrorText, palette } from "./ui";

type ChatFiles = FileBridge & {
  exportReply?(html: string, format: "html" | "png"): Promise<string>;
};
const disk = Platform.OS === "android" ? requireOptionalNativeModule<ChatFiles>("AgentBoardChatFiles") : null;

export function exportAndroidReply(format: "html" | "png", content: { question: string; answer: string }): Promise<string> {
  if (!disk?.exportReply) throw new Error("请更新 Android 客户端以导出问答");
  // The standalone Markdown renderer is shared with Electron. Load it only for an export.
  const { replyDocument } = require("../../desktop/src/reply-document.mjs");
  return disk.exportReply(replyDocument({ format, ...content }), format);
}

function formatSize(n: number) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}

type Props = { machineKey: string; client?: BoardClient; taskId: string; path: string; inline?: boolean };

export function AndroidFileTransfer(props: Props) {
  const id = JSON.stringify([props.machineKey, props.taskId, props.path]);
  return Platform.OS !== "android" ? null : disk ? <Transfer key={id} {...props} disk={disk} id={id} />
    : <ErrorText error="请更新 Android 客户端以使用文件下载" />;
}

function Transfer({ disk, id, client, taskId, path, inline }: Props & { disk: FileBridge; id: string }) {
  const [phase, setPhase] = useState<"loading" | "ready" | "running" | "pausing" | "finishing">("loading");
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [size, setSize] = useState<number>();
  const [offset, setOffset] = useState(0);
  const mounted = useRef(false);
  const running = useRef(false);
  const pause = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void disk.partial(id).then(part => { if (mounted.current) setOffset(part?.offset ?? 0); })
      .catch(e => { if (mounted.current) setError(String(e)); })
      .finally(() => { if (mounted.current) setPhase("ready"); });
    return () => { mounted.current = false; pause.current = true; };
  }, [disk, id]);

  async function start(preview = false, reset = false) {
    if (!client || running.current) return;
    running.current = true;
    pause.current = false;
    setSaved(undefined);
    setError(undefined);
    setPhase("running");
    const current = () => mounted.current && !pause.current;
    try {
      if (reset) {
        await disk.reset(id);
        setOffset(0);
        setSize(undefined);
      }
      const file = await transferChatFile(client, disk, { taskId, path }, id, current, (done, total) => {
        setOffset(done);
        setSize(total);
      });
      if (!file || !current()) return;
      setPhase("finishing");
      if (preview) {
        await disk.preparePreview();
        if (current()) await disk.preview(id, file.revision, file.size, file.name);
      } else {
        setSaved(await disk.save(id, file.revision, file.size, file.name));
        setOffset(0);
        setSize(undefined);
      }
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      running.current = false;
      if (mounted.current) setPhase("ready");
    }
  }

  const percent = size ? Math.floor(offset * 100 / size) : 0;
  const ready = phase === "ready";
  const html = isHtmlReport(path);
  const download = <Button disabled={!ready || !client} onPress={() => void start()}>
    {offset && offset === size ? "保存到下载目录" : offset ? "继续下载" : "下载文件"}
  </Button>;
  if (inline && (ready || phase === "loading") && client && !html && !offset && !saved && !error) {
    return <View style={{ marginLeft: "auto" }}>{download}</View>;
  }
  return <View style={[{ gap: 10 }, inline ? { width: "100%" } : { paddingVertical: 10 }]}>
    {saved && <Text selectable style={{ color: palette.secondary }}>已保存到 {saved}</Text>}
    {!client && <Text style={{ color: palette.muted }}>等待主机连接</Text>}
    {(offset > 0 || !ready) && <Text style={{ color: palette.secondary, fontSize: 13 }}>
      {phase === "finishing" ? "正在打开或保存文件…" : phase === "pausing" ? "正在暂停…" :
        size === undefined && !offset ? "正在读取文件信息…" :
          (ready && offset !== size ? "已暂停 · " : "") + formatSize(offset) +
          (size ? " / " + formatSize(size) + " · " + percent + "%" : "")}
    </Text>}
    {!!size && <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: percent }}
      style={{ height: 5, borderRadius: 3, overflow: "hidden", backgroundColor: palette.edge }}>
      <View style={{ height: 5, width: `${percent}%`, backgroundColor: palette.accent }} />
    </View>}
    {error && <ErrorText error={error} />}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: inline ? "flex-end" : "flex-start" }}>
      {ready && html && <Button kind="primary" disabled={!client} onPress={() => void start(true)}>预览 HTML</Button>}
      {ready && download}
      {phase === "running" && <Button onPress={() => { pause.current = true; setPhase("pausing"); }}>暂停</Button>}
      {ready && !!offset && <Button kind="ghost" disabled={!client} onPress={() => void start(false, true)}>重新下载</Button>}
    </View>
  </View>;
}
