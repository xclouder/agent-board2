import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import { parsePairingInput, parseRelayGroupLink, relayGroupLinkPrefix, type RelayGroupInvite, type RelayPairing } from "@agentboard2/protocol";
import { Button, ErrorText, Field, palette } from "./ui";

export function PairingEditor({ initial = "", ready, groupsReady, busy, onConnect, onJoin }: {
  initial?: string;
  ready: boolean;
  groupsReady: boolean;
  busy: boolean;
  onConnect(pairing: RelayPairing): void;
  onJoin(link: string, invite: RelayGroupInvite, name: string): void;
}) {
  const [input, setInput] = useState(initial);
  const [name, setName] = useState("");
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>();
  const scanned = useRef(false);
  let pair: RelayPairing | undefined;
  let invite: RelayGroupInvite | undefined;
  const groupLink = input.trim().startsWith(relayGroupLinkPrefix);
  try {
    if (groupLink) invite = parseRelayGroupLink(input);
    else if (input.trim()) pair = parsePairingInput(input);
  } catch { /* Validate on submit. */ }

  async function scan() {
    setError(undefined);
    try {
      const access = permission?.granted ? permission : await requestPermission();
      if (!access.granted) {
        setError("请允许相机权限，或粘贴配对链接。");
        return;
      }
      scanned.current = false;
      setScanning(true);
    } catch { setError("无法打开相机，请粘贴配对链接。"); }
  }

  if (scanning) return <View style={{ gap: 8 }}>
    <CameraView facing="back" style={styles.camera} barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
      onMountError={() => { setScanning(false); setError("无法打开相机，请粘贴配对链接。"); }}
      onBarcodeScanned={({ data }) => {
        if (scanned.current) return;
        scanned.current = true;
        setScanning(false);
        try {
          if (data.trim().startsWith(relayGroupLinkPrefix)) parseRelayGroupLink(data);
          else parsePairingInput(data);
          setInput(data);
        } catch { setError("这个二维码没有有效的 AgentBoard2 配对或设备组邀请。"); }
      }} />
    <Text style={styles.hint}>扫描 Relay 配对二维码或设备组邀请二维码。</Text>
    <Button onPress={() => setScanning(false)}>取消扫码</Button>
  </View>;

  return <View style={{ gap: 8 }}>
    <Field label="配对链接" value={input} multiline placeholder="粘贴配对链接、配对 JSON 或设备组邀请"
      onChange={(value) => { setInput(value); setError(undefined); }} />
    {pair && <Text style={styles.hint}>连接到 {pair.name} · {pair.connection.url}</Text>}
    {invite?.role === "viewer" && <Field label="设备名称" value={name} onChange={setName} placeholder={Platform.OS === "android" ? "Android" : "客户端"} />}
    {invite?.role === "host" && <Text style={styles.hint}>将本机作为主机加入 · {invite.endpoint}</Text>}
    <View style={styles.actions}>
      {Platform.OS === "android" && <Button disabled={busy} onPress={() => void scan()}>扫描二维码</Button>}
      {Platform.OS === "android" && permission && !permission.granted && !permission.canAskAgain &&
        <Button onPress={() => void Linking.openSettings().catch(() => setError("无法打开系统设置"))}>相机权限设置</Button>}
      <Button kind="primary" disabled={busy || !(groupLink ? groupsReady : ready) || !input.trim()} onPress={() => {
        if (invite) onJoin(input, invite, name.trim().slice(0, 80) || (Platform.OS === "android" ? "Android" : "客户端"));
        else if (pair) onConnect(pair);
        else if (groupLink) setError("设备组邀请链接无效，请复制完整链接。");
        else setError("配对链接或 JSON 无效，请从主机的 Relay 设置复制完整链接。");
      }}>{groupLink ? "加入设备组" : "连接机器"}</Button>
    </View>
    <ErrorText error={error} />
  </View>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  hint: { color: palette.muted, fontSize: 13 },
  camera: { height: 250, borderRadius: 8, overflow: "hidden" },
});
