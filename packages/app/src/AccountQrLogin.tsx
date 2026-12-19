import { CameraView, useCameraPermissions } from "expo-camera";
import QRCode from "qrcode";
import { useEffect, useMemo, useRef, useState } from "react";
import { Linking, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import {
  createAccountLoginQr,
  parseAccountLoginQr,
  type AccountLoginQr,
} from "@agentboard2/protocol";
import { Button, ErrorText, palette } from "./ui";

function QrSvg({ value, label, size = 196 }: { value: string; label: string; size?: number }) {
  const { modules } = useMemo(() => QRCode.create(value, { errorCorrectionLevel: "M" }), [value]);
  const viewSize = modules.size + 8;
  const dots: string[] = [];
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (modules.get(row, col)) dots.push(`M${col + 4} ${row + 4}h1v1h-1z`);
    }
  }
  return (
    <View style={styles.qrFrame}>
      <Svg width={size} height={size} viewBox={`0 0 ${viewSize} ${viewSize}`} accessibilityLabel={label}>
        <Rect width={viewSize} height={viewSize} fill="#ffffff" />
        <Path d={dots.join("")} fill="#111827" />
      </Svg>
    </View>
  );
}

function formatRemaining(ms: number) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function AccountLoginQrCard({
  server,
  sessionCount,
  disabled,
  requestQr,
  cancelQr,
  refreshAccount,
  onLoggedIn,
}: {
  server: string;
  sessionCount: number;
  disabled?: boolean;
  requestQr(): Promise<AccountLoginQr>;
  cancelQr(): Promise<void>;
  refreshAccount(): Promise<void>;
  onLoggedIn(message: string): void;
}) {
  const [qr, setQr] = useState<AccountLoginQr>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const baselineSessions = useRef<number | undefined>(undefined);

  const remaining = qr ? Math.max(0, qr.expires - now) : 0;
  const expired = Boolean(qr && remaining <= 0);
  const link = useMemo(() => (qr ? createAccountLoginQr(server, qr.code) : undefined), [qr, server]);

  useEffect(() => {
    if (!qr) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [qr]);

  useEffect(() => {
    if (!qr || expired) return;
    const poll = setInterval(() => void refreshAccount(), 4000);
    return () => clearInterval(poll);
  }, [qr, expired, refreshAccount]);

  useEffect(() => {
    if (!qr || baselineSessions.current === undefined) return;
    if (sessionCount > baselineSessions.current) {
      baselineSessions.current = undefined;
      setQr(undefined);
      setError("");
      onLoggedIn("新设备已扫码登录，可在「登录设备」中查看或撤销。");
    }
  }, [qr, sessionCount, onLoggedIn]);

  async function issue() {
    if (busy || disabled) return;
    setBusy(true);
    setError("");
    try {
      baselineSessions.current = sessionCount;
      const next = await requestQr();
      setNow(Date.now());
      setQr(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function hide() {
    if (busy) return;
    setBusy(true);
    setError("");
    baselineSessions.current = undefined;
    setQr(undefined);
    try {
      await cancelQr();
    } catch {
      /* Ignore revoke failures when hiding; the code expires automatically. */
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>手机扫码登录</Text>
      <Text style={styles.note}>
        在手机端打开「多设备互联 → 扫码直接登录」，扫描二维码即可免输入地址和密码登录当前账号。
      </Text>
      {qr && link ? (
        <View style={styles.qrLayout}>
          <View style={expired ? styles.expiredQr : undefined}>
            <QrSvg value={link} label="手机扫码登录二维码" />
          </View>
          <View style={styles.qrMeta}>
            <Text style={expired ? styles.expiredText : styles.countdown}>
              {expired ? "二维码已过期，请重新生成" : `有效期剩余 ${formatRemaining(remaining)} · 单次扫码有效`}
            </Text>
            <Text style={styles.note}>
              扫码后会为手机创建独立会话，不会共享本机登录凭证，可随时在「登录设备」撤销。
            </Text>
            <View style={styles.actions}>
              <Button kind="primary" disabled={busy || disabled} onPress={() => void issue()}>
                {busy ? "生成中…" : "刷新二维码"}
              </Button>
              <Button disabled={busy} onPress={() => void hide()}>
                隐藏并作废
              </Button>
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.actions}>
          <Button kind="primary" disabled={busy || disabled} onPress={() => void issue()}>
            {busy ? "生成中…" : "显示登录二维码"}
          </Button>
        </View>
      )}
      <ErrorText error={error} />
    </View>
  );
}

export function AccountQrScanner({
  busy,
  onScan,
  onCancel,
}: {
  busy: boolean;
  onScan(payload: { server: string; code: string }): Promise<void>;
  onCancel(): void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const scanned = useRef(false);
  const cooldown = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(cooldown.current), []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const access = permission?.granted ? permission : await requestPermission();
        if (!active) return;
        if (!access.granted) {
          setError("请允许相机权限后再扫码登录。");
          return;
        }
        scanned.current = false;
        setReady(true);
      } catch {
        if (active) setError("无法打开相机，请检查系统权限或手动输入服务器地址登录。");
      }
    })();
    return () => {
      active = false;
    };
  }, [permission?.granted]);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>扫码直接登录</Text>
      {ready ? (
        <>
          <CameraView
            facing="back"
            style={styles.camera}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onMountError={() => {
              setReady(false);
              setError("无法打开相机，请手动输入服务器地址登录。");
            }}
            onBarcodeScanned={({ data }) => {
              if (scanned.current || busy) return;
              let parsed: { server: string; code: string };
              try {
                parsed = parseAccountLoginQr(data);
              } catch {
                setError("这个二维码不是有效的 AgentBoard2 登录二维码。");
                return;
              }
              scanned.current = true;
              setError("");
              void onScan(parsed).catch((err) => {
                setError(err instanceof Error ? err.message : String(err));
                clearTimeout(cooldown.current);
                cooldown.current = setTimeout(() => {
                  scanned.current = false;
                }, 2000);
              });
            }}
          />
          <Text style={styles.note}>请对准桌面端「账号与设备 → 手机扫码登录」中的二维码。</Text>
        </>
      ) : (
        <Text style={styles.note}>{error ? "相机未就绪。" : "正在打开相机…"}</Text>
      )}
      <ErrorText error={error} />
      <View style={styles.actions}>
        {Platform.OS === "android" && permission && !permission.granted && !permission.canAskAgain && (
          <Button onPress={() => void Linking.openSettings().catch(() => setError("无法打开系统设置"))}>
            相机权限设置
          </Button>
        )}
        <Button disabled={busy} onPress={onCancel}>
          取消扫码
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 12,
    padding: 15,
    borderWidth: 1,
    borderColor: palette.edge,
    borderRadius: 14,
    backgroundColor: palette.paper,
  },
  title: { color: palette.ink, fontWeight: "700", fontSize: 16 },
  note: { color: palette.secondary, fontSize: 13, lineHeight: 20 },
  qrLayout: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 16 },
  qrFrame: {
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: palette.edge,
    backgroundColor: "#ffffff",
    alignSelf: "flex-start",
  },
  expiredQr: { opacity: 0.25 },
  qrMeta: { flex: 1, minWidth: 210, gap: 10 },
  countdown: { color: palette.accent, fontSize: 13, fontWeight: "700" },
  expiredText: { color: palette.danger, fontSize: 13, fontWeight: "700" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  camera: { height: 260, borderRadius: 10, overflow: "hidden" },
});
