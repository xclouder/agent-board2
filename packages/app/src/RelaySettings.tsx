import * as Clipboard from "expo-clipboard";
import QRCode from "qrcode";
import { useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { createPairingLink, relaySettingsSchema, type RelayStatus } from "@agentboard2/protocol";
import { desktopBridge } from "./connectionStorage";
import { RelayGroupSettings } from "./RelayGroupSettings";
import type { useRelayGroups } from "./useRelayGroups";
import { Button, ErrorText, Field, palette } from "./ui";

export function RelaySettings({ connect, groups }: { connect(): void; groups: ReturnType<typeof useRelayGroups> }) {
  const [status, setStatus] = useState<RelayStatus>();
  const [endpoint, setEndpoint] = useState("");
  const [publicEndpoint, setPublicEndpoint] = useState("");
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [readError, setReadError] = useState<string>();
  const saving = useRef(false);
  const desktop = desktopBridge;

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let initialized = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        if (saving.current) return;
        const next = await desktop.relaySettings();
        if (!active || saving.current) return;
        setStatus(next);
        setReadError(undefined);
        if (!initialized) {
          initialized = true;
          setEndpoint(next.endpoint ?? "");
          setPublicEndpoint(next.publicEndpoint ?? "");
        }
      } catch (failure) {
        if (active && !saving.current) setReadError(errorMessage(failure));
      } finally {
        if (active) timer = setTimeout(() => void refresh(), 2000);
      }
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [desktop]);

  async function save() {
    if (!desktop || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const values = relaySettingsSchema.safeParse({
        endpoint: endpoint.trim() || undefined, publicEndpoint: publicEndpoint.trim() || undefined,
      });
      if (!values.success) throw new Error("请输入有效的 ws:// 或 wss:// Relay 地址，仅填写主机和端口。");
      const next = await desktop.relaySettings(values.data);
      setStatus(next);
      setEndpoint(next.endpoint ?? "");
      setPublicEndpoint(next.publicEndpoint ?? "");
      setShowCode(false);
      setMessage("已保存，daemon 已重启。");
    } catch (failure) { setError(errorMessage(failure)); }
    finally { saving.current = false; setBusy(false); }
  }

  const link = status?.pairing && createPairingLink(status.pairing);
  return <View style={styles.page}>
    {desktop && <>
      <Text style={styles.hint}>配置本机 daemon 的 Relay。清空两个地址并保存可停用 Relay。</Text>
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        {!status ? "正在读取 Relay 配置…" : !status.endpoint ? "Relay 未启用"
          : status.connected ? "Relay 已连接" : "Relay 连接中，正在重试"}
      </Text>
      <Field label="Relay 地址" value={endpoint} onChange={setEndpoint} placeholder="wss://relay.example.com" />
      <Field label="客户端访问地址（可选）" value={publicEndpoint} onChange={setPublicEndpoint}
        placeholder="默认使用相同的 Relay 地址" />
      {status && !status.managed && <Text style={styles.hint}>本机 daemon 独立运行。请通过启动参数或配置文件修改 Relay。</Text>}
      <View style={styles.actions}>
        <Button kind="primary" disabled={!status?.managed || busy ||
          (endpoint === (status.endpoint ?? "") && publicEndpoint === (status.publicEndpoint ?? ""))}
          onPress={() => void save()}>{busy ? "正在重启 daemon…" : "保存并重启 daemon"}</Button>
      </View>
      <ErrorText error={error ?? readError} />
      {message && <Text accessibilityLiveRegion="polite" style={styles.hint}>{message}</Text>}
      {link && <View style={styles.page}>
        <Text style={styles.status}>与其他设备配对</Text>
        <Text style={styles.hint}>配对链接和二维码含连接凭据，请只发给需要访问本机的设备。</Text>
        <View style={styles.actions}>
          <Button disabled={busy} onPress={() => void Clipboard.setStringAsync(link).then((copied) => {
            if (copied) setMessage("配对链接已复制。");
            else setError("无法复制配对链接");
          }).catch(() => setError("无法复制配对链接"))}>复制配对链接</Button>
          <Button disabled={busy} onPress={() => setShowCode(!showCode)}>{showCode ? "隐藏二维码" : "显示二维码"}</Button>
        </View>
        {showCode && <RelayCode link={link} label="Relay 配对二维码" />}
      </View>}
    </>}
    <RelayGroupSettings groups={groups} canCreate={Boolean(status?.endpoint)}
      authorized={status?.groupCreationAuthorized === true} renderCode={(link) =>
      <RelayCode link={link} label="设备组邀请二维码" />} />
    <View style={styles.actions}><Button onPress={connect}>连接远程机器</Button></View>
  </View>;
}

function RelayCode({ link, label }: { link: string; label: string }) {
  const { modules } = useMemo(() => QRCode.create(link, { errorCorrectionLevel: "M" }), [link]);
  const size = modules.size + 8;
  const dots = [];
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) dots.push(`M${col + 4} ${row + 4}h1v1h-1z`);
    }
  }
  return <Svg width={248} height={248} viewBox={`0 0 ${size} ${size}`} accessibilityLabel={label}>
    <Rect width={size} height={size} fill="#fff" /><Path d={dots.join("")} fill="#000" />
  </Svg>;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const styles = StyleSheet.create({
  page: { gap: 10 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  hint: { color: palette.muted, fontSize: 13 },
  status: { color: palette.ink, fontWeight: "600" },
});
