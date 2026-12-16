import { useEffect, useState } from "react";
import { Alert, Platform, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import type { BoardClient } from "@agentboard2/client";
import type { DiagnosticEvent } from "@agentboard2/protocol";
import { diagnosticRecorder, diagnosticSnapshot, clearDiagnostics } from "./diagnostics";
import { SettingsGroup, ui } from "./ProviderSettings";
import { Button, palette } from "./ui";
import type { Machine } from "./useFleet";

const labels: Record<DiagnosticEvent["kind"], string> = {
  rpc: "请求", connect: "开始连接", open: "WebSocket 已连接", secure: "加密握手", online: "主机上线",
  disconnect: "连接断开", retry: "等待重连", socketError: "连接错误", connectTimeout: "连接超时",
  relayProbe: "手机 ↔ Relay", jsError: "JS 异常", jsFatal: "JS 崩溃", rejection: "未处理的 Promise",
  crash: "应用崩溃", nativeCrash: "原生崩溃", anr: "应用无响应", lowMemory: "低内存退出",
  launch: "启动应用", background: "进入后台", active: "进入前台",
};
const outcomes = { ok: "成功", timeout: "超时", error: "失败", disconnected: "连接中断", sendError: "发送失败" };
function abnormal(event: DiagnosticEvent) {
  return (event.outcome && event.outcome !== "ok") ||
    ["socketError", "connectTimeout", "retry", "jsError", "jsFatal", "rejection", "crash", "nativeCrash", "anr", "lowMemory"].includes(event.kind);
}

async function probeRelay(key: string, endpoint: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const start = performance.now();
  let outcome: NonNullable<DiagnosticEvent["outcome"]>;
  try {
    const response = await fetch(endpoint.replace(/^ws/, "http") + "/health", {
      credentials: "omit", signal: controller.signal,
    });
    outcome = response.ok ? "ok" : "error";
  } catch {
    outcome = controller.signal.aborted ? "timeout" : "error";
  } finally {
    clearTimeout(timer);
  }
  const ms = Math.round(performance.now() - start);
  diagnosticRecorder(key)?.({ at: Date.now(), kind: "relayProbe", outcome, ms });
  return outcome === "ok" ? ms + " ms" : outcomes[outcome];
}

function Entry({ event }: { event: DiagnosticEvent }) {
  const details = [
    event.outcome && outcomes[event.outcome],
    event.ms !== undefined && event.ms + " ms",
    event.daemonMs !== undefined && "主机处理 " + event.daemonMs + " ms",
    event.relayMs !== undefined && "主机心跳 " + event.relayMs + " ms",
    event.attempt && "第 " + event.attempt + " 次",
    event.code && "代码 " + event.code,
    event.errorType, event.frames?.[0],
  ].filter(Boolean).join(" · ");
  return <View style={ui.groupRow}>
    <Text style={ui.hint}>{new Date(event.at).toTimeString().slice(0, 8)}</Text>
    <View style={{ flex: 1 }}>
      <Text selectable style={[ui.label, abnormal(event) && { color: palette.danger }]}>{event.method ?? labels[event.kind]}</Text>
      {!!details && <Text style={ui.hint}>{details}</Text>}
    </View>
  </View>;
}

export function DiagnosticsPanel({ machine, client, version }: { machine?: Machine; client?: BoardClient; version: string }) {
  const [snapshot, setSnapshot] = useState(() => diagnosticSnapshot(machine?.key));
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [probe, setProbe] = useState("");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [limit, setLimit] = useState(12);
  const refresh = () => setSnapshot(diagnosticSnapshot(machine?.key));
  useEffect(() => {
    if (!snapshot.ready) {
      const timer = setTimeout(refresh, 300);
      return () => clearTimeout(timer);
    }
  }, [snapshot]);
  const { events } = snapshot;
  // Re-apply the retention window even if the settings screen has been left open.
  const report = () => ({ version, androidApi: Number(Platform.Version), events: diagnosticSnapshot(machine?.key).events });
  const supported = client && machine?.snapshot?.capabilities?.diagnostics;
  const disabled = !!busy || !snapshot.ready;
  const visible = errorsOnly ? events.filter(abnormal) : events;
  async function run(action: "probe" | "upload" | "copy") {
    setBusy(action);
    setMessage("");
    try {
      if (action === "probe" && machine) {
        setProbe("");
        const health = machine.relayEndpoint ? probeRelay(machine.key, machine.relayEndpoint) : undefined;
        const start = performance.now();
        let result = client ? "主机需升级" : "主机离线";
        if (client && supported) {
          try {
            const { relayMs } = await client.call("diagnostics.ping", {});
            result = "全程往返 " + Math.round(performance.now() - start) + " ms";
            if (machine.relayEndpoint) result += "\n主机 ↔ Relay 心跳 " + (relayMs === undefined ? "暂无样本" : relayMs + " ms");
          } catch { result = "主机探测失败，请查看事件记录"; }
        }
        setProbe((health ? "手机 ↔ Relay HTTP " + await health + "\n" : "") + result);
      } else if (action === "copy") {
        if (!await Clipboard.setStringAsync(JSON.stringify(report()))) throw new Error();
        setMessage("报告已复制到剪贴板");
      } else if (action === "upload" && client && supported) {
        const { file } = await client.call("diagnostics.upload", report());
        setMessage("已保存到所选主机的 Daemon 数据目录\ndiagnostics/" + file);
      }
    } catch {
      setMessage(action === "copy" ? "复制失败，请重试" : "未确认收到报告，请检查连接，稍后重试或复制报告。");
    } finally {
      setBusy("");
      refresh();
    }
  }

  return <View style={ui.page}>
    <SettingsGroup title={machine ? machine.status === "online" ? "主机在线" : machine.status === "connecting" ? "连接中" : "主机离线" : "尚未连接主机"}
      description="分别检测手机到 Relay 的 HTTP 耗时、主机心跳和完整请求往返。"
      action={<Button disabled={disabled || (!supported && !machine?.relayEndpoint)} onPress={() => void run("probe")}>
        {busy === "probe" ? "检测中…" : "检测连接"}</Button>}>
      {!!probe && <View style={ui.groupRow}><Text selectable style={ui.label}>{probe}</Text></View>}
      {client && !supported && <View style={ui.groupRow}><Text style={ui.hint}>升级并重启主机 Daemon 后可检测全程耗时和接收报告。</Text></View>}
    </SettingsGroup>
    <SettingsGroup title={"最近 24 小时 · " + events.length + " 条"}
      description="仅含本机应用事件和所选主机的连接、请求记录。全机最多保留 1,500 条，不记录聊天内容、文件路径或密钥。"
      action={<Button kind="ghost" disabled={disabled} onPress={refresh}>刷新</Button>}>
      <View style={ui.groupRow}>
        <Text style={ui.label}>请求 {events.filter(e => e.kind === "rpc").length}</Text>
        <Text style={ui.label}>超时 {events.filter(e => e.outcome === "timeout" || e.kind === "connectTimeout").length}</Text>
        <Text style={ui.label}>重连 {events.filter(e => e.kind === "retry").length}</Text>
        <Text style={ui.label}>异常 {events.filter(abnormal).length}</Text>
      </View>
      <View style={ui.groupRow}>
        <Button kind="primary" disabled={disabled || !supported || !events.length} onPress={() => void run("upload")}>
          {busy === "upload" ? "发送中…" : "发送到主机"}</Button>
        <Button disabled={disabled || !events.length} onPress={() => void run("copy")}>复制报告</Button>
        <Button kind="ghost" disabled={disabled} onPress={() => Alert.alert("清空本机诊断记录？", "将清空手机上所有主机的记录。已发送的报告不受影响。", [
          { text: "取消", style: "cancel" },
          { text: "清空", style: "destructive", onPress: () => { clearDiagnostics(); setMessage(""); setProbe(""); refresh(); } },
        ])}>清空</Button>
      </View>
      {!!message && <View style={ui.groupRow}><Text selectable style={ui.hint}>{message}</Text></View>}
      {snapshot.storageFailed && <View style={ui.groupRow}><Text style={{ color: palette.danger }}>本地存储异常，部分记录可能丢失。</Text></View>}
    </SettingsGroup>
    <SettingsGroup title="事件记录" action={<Button kind="ghost" onPress={() => { setErrorsOnly(!errorsOnly); setLimit(12); }}>
      {errorsOnly ? "显示全部" : "只看异常"}</Button>}>
      {!visible.length && <View style={ui.groupRow}><Text style={ui.hint}>暂无记录</Text></View>}
      {visible.slice(-limit).reverse().map((event, i) => <Entry key={i} event={event} />)}
      {visible.length > limit && <Button kind="ghost" onPress={() => setLimit(limit + 24)}>查看更多</Button>}
    </SettingsGroup>
  </View>;
}
