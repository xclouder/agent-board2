import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import { parsePairingInput, type RelayPairing } from "@agentboard2/protocol";
import { Button, ErrorText, Field, palette } from "./ui";

export function PairingEditor({ initial = "", ready, busy, onConnect }: {
  initial?: string;
  ready: boolean;
  busy: boolean;
  onConnect(pairing: RelayPairing): void;
}) {
  const [input, setInput] = useState(initial);
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string>();
  const scanned = useRef(false);
  let pair: RelayPairing | undefined;
  try { if (input.trim()) pair = parsePairingInput(input); } catch { /* Validate on submit. */ }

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
        try { parsePairingInput(data); setInput(data); }
        catch { setError("这个二维码不是有效的 AgentBoard2 配对链接。"); }
      }} />
    <Text style={styles.hint}>将主机上的 Relay 配对二维码对准相机。</Text>
    <Button onPress={() => setScanning(false)}>取消扫码</Button>
  </View>;

  return <View style={{ gap: 8 }}>
    <Field label="配对链接" value={input} multiline placeholder="粘贴 AgentBoard2 配对链接或配对 JSON"
      onChange={(value) => { setInput(value); setError(undefined); }} />
    {pair && <Text style={styles.hint}>连接到 {pair.name} · {pair.connection.url}</Text>}
    <View style={styles.actions}>
      {Platform.OS === "android" && <Button disabled={busy} onPress={() => void scan()}>扫描二维码</Button>}
      {Platform.OS === "android" && permission && !permission.granted && !permission.canAskAgain &&
        <Button onPress={() => void Linking.openSettings().catch(() => setError("无法打开系统设置"))}>相机权限设置</Button>}
      <Button kind="primary" disabled={busy || !ready || !input.trim()} onPress={() => {
        if (pair) onConnect(pair);
        else setError("配对链接或 JSON 无效，请从主机的 Relay 设置复制完整链接。");
      }}>连接机器</Button>
    </View>
    <ErrorText error={error} />
  </View>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  hint: { color: palette.muted, fontSize: 13 },
  camera: { height: 250, borderRadius: 8, overflow: "hidden" },
});
