import { useId } from "react";
import { Image, Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from "react-native-svg";
import type { ProviderApproval } from "@agentboard2/protocol";
import { palette } from "./ui";

const logos: Record<string, number> = {
  antigravity: require("../assets/providers/antigravity.png"),
  cursor: require("../assets/providers/cursor.png"),
  codebuddy: require("../assets/providers/codebuddy.png"),
  opencode: require("../assets/providers/opencode.png"),
  grok: require("../assets/providers/grok.png"),
  cline: require("../assets/providers/cline.png"),
  "mimo-code": require("../assets/providers/mimo-code.png"),
  kimi: require("../assets/providers/kimi.png"),
  kiro: require("../assets/providers/kiro.png"),
  hermes: require("../assets/providers/hermes.png"),
  copilot: require("../assets/providers/copilot.png"),
  goose: require("../assets/providers/goose.png"),
  qwen: require("../assets/providers/qwen-code.png"),
  auggie: require("../assets/providers/aug.png"),
  kilo: require("../assets/providers/kilo.png"),
};

export function ProviderIcon({ id, label, size = 15 }: { id: string; label: string; size?: number }) {
  if (id === "claude") return <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path fill="#D97757" d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" />
  </Svg>;
  if (id === "gemini") return <GradientIcon size={size} viewBox="0 0 24 24" colors={["#4b8cff", "#8e62ec", "#d48bff"]}
    path="M12 0c1.5 7.5 4.5 10.5 12 12-7.5 1.5-10.5 4.5-12 12C10.5 16.5 7.5 13.5 0 12 7.5 10.5 10.5 7.5 12 0Z" />;
  if (id === "omp") return <GradientIcon size={size} viewBox="0 0 64 64" colors={["#f254c1", "#9469f1", "#38d7e1"]}
    path="M10 14h44v9H43v33h-9V23h-9v22h-9V23H10z" />;
  if (id === "codex") return <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path fill={palette.ink} fillRule="evenodd" d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />
  </Svg>;
  if (logos[id]) return <Image source={logos[id]} style={{ width: size, height: size }} resizeMode="contain" />;
  return <Text style={{ color: palette.accent, fontSize: size, fontWeight: "700" }}>{label[0]}</Text>;
}

function GradientIcon({ size, viewBox, colors, path }: { size: number; viewBox: string; colors: string[]; path: string }) {
  const id = "provider-gradient-" + useId().replace(/[^a-z0-9-]/giu, "");
  return <Svg width={size} height={size} viewBox={viewBox}>
    <Defs><LinearGradient id={id} x1={0} y1={0} x2="100%" y2="100%">
      {colors.map((color, index) => <Stop key={color} offset={index / (colors.length - 1)} stopColor={color} />)}
    </LinearGradient></Defs>
    <Path fill={`url(#${id})`} d={path} />
  </Svg>;
}

const paths = {
  plus: "M12 5v14M5 12h14",
  close: "m6 6 12 12M18 6 6 18",
  sidebar: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M9 4v16",
  usage: "M3 3v18h18 M8 16v-5 M13 16V5 M18 16V8",
  board: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M9 4v16 M15 4v16",
  addProject: "M3 19a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5l2 2h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3 M9 13h6 M12 10v6",
  minus: "M5 12h14",
  bolt: "M14 2 4.5 13.5H11L10 22l9.5-11.5H13L14 2Z",
  shield: "M12 22s7-4 7-11V5l-7-3-7 3v6c0 7 7 11 7 11z M12 8v4 M12 16h.01",
  shieldCheck: "M12 22s7-4 7-11V5l-7-3-7 3v6c0 7 7 11 7 11z M9 12l2 2 4-4",
  unlock: "M5 11h14v10H5z M8 11V7a4 4 0 0 1 7.5-2 M12 15v2",
  question: "M21 11.6a9 9 0 0 1-12.7 8.2L3 21l1.2-5.3A9 9 0 1 1 21 11.6Z M9.3 9a2.8 2.8 0 1 1 4.3 2.4c-1 .6-1.6 1-1.6 2.1 M12 17h.01",
  send: "M12 19V5m-7 7 7-7 7 7",
  fork: "M12 18v-4m0 0a6 6 0 0 1-6-6V7m6 7a6 6 0 0 0 6-6V7M8 5a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm12 0a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-6 15a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  sendNow: "m22 2-7 20-4-9-9-4 20-7Zm0 0L11 13",
  planPending: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Z",
  planRunning: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z",
  planComplete: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 12l3 3 5-6",
  checklist: "m3 6 2 2 3-4 M11 6h10 M3 12l2 2 3-4 M11 12h10 M3 18l2 2 3-4 M11 18h10",
  queue: "M4 5h16M4 10h16M4 15h8m8-1v7m-3-3 3 3 3-3",
  steer: "M5 4v5a5 5 0 0 0 5 5h9m-4-4 4 4-4 4",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  trash: "M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5",
  play: "m8 4 12 8-12 8V4Z",
  stop: "M6 6h12v12H6z",
  stopFilled: "M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z",
  chevron: "m6 9 6 6 6-6",
  minimize: "M8 3v5H3m5 0L3 3m13 18v-5h5m-5 0 5 5",
  arrowDown: "M12 5v14m-7-7 7 7 7-7",
  unfold: "m8 7 4-4 4 4M4 12h16m-12 5 4 4 4-4",
  check: "m5 12 4 4L19 6",
  search: "m21 21-4.35-4.35",
  eye: "M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6Zm10 2.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z",
  eyeOff: "M3 3l18 18M7.2 7.2C4.5 9.3 2 12 2 12s3.6 6 10 6c1.7 0 3.2-.4 4.5-1.1M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6s-.9 1.5-2.6 3.1",
  tool: "M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.3-3.3a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9A6 6 0 0 1 18 3l-3.3 3.3Z",
  connection: "M9 3v6m6-6v6M6 9h12v2a6 6 0 1 1-12 0V9Zm6 8v4",
  filter: "M4 6h16M7 12h10m-7 6h4",
  bot: "M12 3v4m-3-4h3m-8 9H2m20 0h-2M6 7h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm3 5h.01m6 0h.01",
  back: "m15 18-6-6 6-6",
  forward: "m9 18 6-6-6-6",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM2 12h20M12 2c2 2.7 3 6.1 3 10s-1 7.3-3 10c-2-2.7-3-6.1-3-10s1-7.3 3-10Z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  copy: "M8 8h12v12H8z M16 8V4H4v12h4",
  external: "M13 5h6v6m0-6-9 9M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5",
  selectText: "M7 4H4v3m13-3h3v3M4 17v3h3m10 0h3v-3M7 9h10M7 12h8m-8 3h6",
  wrapText: "M3 5h18M3 10h13a3 3 0 0 1 0 6h-4m3-3-3 3 3 3M3 16h4",
  shareImage: "M12 16V3m-4 4 4-4 4 4M7 11H4v10h16V11h-3",
  comment: "M20 15a2 2 0 0 1-2 2H9l-5 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z",
  warning: "M10.3 3.9 2.3 18A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3l-8-14.1a2 2 0 0 0-3.4 0ZM12 9v4m0 4h.01",
  quote: "M9 11H4a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-6a5 5 0 0 0-5-5M21 11h-5a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-6a5 5 0 0 0-5-5",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z",
  history: "M4 11a8 8 0 1 1 2 6m-2-6V6m0 5h5m3-4v5l3 2",
  photo: "M4 4h16v16H4z M4 16l5-5 4 4 3-3 4 4 M15 8h.01",
  zoomIn: "M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15ZM16 16l5 5M7 10.5h7m-3.5-3.5v7",
  zoomOut: "M10.5 3a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15ZM16 16l5 5M7 10.5h7",
  fitImage: "M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5",
  file: "M6 3h8l4 4v14H6z M14 3v5h4 M9 13h6 M9 17h6",
  filePlus: "M6 3h8l4 4v14H6z M14 3v5h4 M9 14h6m-3-3v6",
  fileMinus: "M6 3h8l4 4v14H6z M14 3v5h4 M9 14h6",
  fileEdit: "M18 10V7l-4-4H6v18h4m4-18v5h4m-5 11 6-6 2 2-6 6h-2z",
  at: "M16 8v5a2 2 0 0 0 4 0v-1a8 8 0 1 0-4 7 M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  command: "m5 6 6 6-6 6 M13 18h6",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z M5 10v2a7 7 0 0 0 14 0v-2 M12 19v3",
  phone: "M7 2h10v20H7z M11 18h2",
  computer: "M4 5h16v12H4z M4 17l-2 3h20l-2-3",
  download: "M12 3v12m-4-4 4 4 4-4 M4 15v4h16v-4",
  upload: "M12 16V4m-4 4 4-4 4 4 M4 15v4h16v-4",
  commit: "M2 12h6m8 0h6 M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z",
  pencil: "m15 5 4 4 M4 20l4-1L20 7l-4-4L4 15z",
  pin: "M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5Zm3 10v6",
  save: "M4 4h13l3 3v13H4z M8 4v6h8V4 M8 20v-6h8v6",
  rewind: "M4 11h10a5 5 0 0 1 0 10h-2 M10 5l-6 6 6 6",
  folder: "M3 6h6l2 2h9a1 1 0 0 1 1 1v10H3z",
  branch: "M6 15V3m0 11c0-4 4-6 9-6 M6 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z M18 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  pullRequest: "M6 15V7m0 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm12 12v-3a6 6 0 0 0-6-6m3-3-3 3 3 3m3 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  link: "M10 13a4 4 0 0 0 6 0l4-4a4 4 0 1 0-6-6l-2 2m2 6a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2",
  refresh: "M20 7v5h-5 M4 17v-5h5 M5 9a8 8 0 0 1 13-3l2 6 M4 12l2 6a8 8 0 0 0 13-3",
  handoff: "M14 19H9l-5 4V5a2 2 0 0 1 2-2h14v11 M12 10h6m-3-3v6 M17 19h5m-2-2 2 2-2 2",
  splitRight: "M4 4h16v16H4z M13 4v16",
  splitDown: "M4 4h16v16H4z M4 13h16",
  settings: "M12 8.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z M10 3h4l.7 2.5 2 .9 2.4-.8 2 3.4-1.8 1.9v2.2l1.8 1.9-2 3.4-2.4-.8-2 .9L14 21h-4l-.7-2.5-2-.9-2.4.8-2-3.4 1.8-1.9v-2.2L2.9 9l2-3.4 2.4.8 2-.9z",
  taskAdd: "M11 6H4m7 6H4m7 6H4m13-1V7m-5 5h10",
};

type Icon = keyof typeof paths;

export const approvalIcons: Record<ProviderApproval | "default", Icon> = {
  manual: "shield", own: "settings", "full-access": "unlock", automatic: "shieldCheck", "accept-edits": "pencil", default: "refresh",
};

export function ComposerIcon({ name, size = 16, color = palette.secondary, filled }: { name: Icon; size?: number; color?: string; filled?: boolean }) {
  return <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color}
    strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    {name === "search" && <Circle cx="11" cy="11" r="7" />}
    <Path d={paths[name]} fill={filled || name === "stopFilled" ? color : "none"} />
  </Svg>;
}

export function ComposerIconButton({ icon, label, phone, compact, primary, danger, hoverTip, disabled, onPress, onLongPress }: {
  icon: Icon; label: string; phone?: boolean; compact?: boolean; primary?: boolean; disabled?: boolean;
  danger?: boolean; hoverTip?: boolean;
  onPress(): void; onLongPress?(): void;
}) {
  const desktopAction = !phone && (primary || danger);
  const glyph = <ComposerIcon name={icon} size={phone ? 19 : compact || primary || danger ? 14 : 16}
    color={primary || danger ? "#fff" : phone ? "#171717" : undefined} />;
  const button = <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    style={({ pressed }) => [styles.icon, phone && styles.phoneIcon, compact && styles.compactIcon,
      desktopAction ? styles.sendTarget : danger ? styles.danger : primary ? styles.phoneSend : pressed && styles.hover,
      disabled && { opacity: 0.5 }]} onPress={onPress} onLongPress={onLongPress}>
    {desktopAction ? <View style={[styles.desktopAction, danger ? styles.danger : styles.send]}>{glyph}</View> : glyph}
  </Pressable>;
  return (compact || hoverTip) && Platform.OS === "web" ? <span title={label} style={{ display: "flex" }}>{button}</span> : button;
}

export const iconTarget: ViewStyle = { height: 32, width: 32, alignItems: "center", justifyContent: "center" };

const styles = StyleSheet.create({
  icon: { ...iconTarget, borderRadius: 16 },
  compactIcon: { height: 26, width: 26, borderRadius: 5 },
  desktopAction: { alignItems: "center", justifyContent: "center", height: 26, width: 26, borderRadius: 13 },
  phoneIcon: { width: 38, height: 38, borderRadius: 19, backgroundColor: "#f3f3f3" },
  phoneSend: { backgroundColor: "#171717" },
  sendTarget: { margin: 2 },
  send: { backgroundColor: "#26823a" },
  danger: { backgroundColor: palette.danger },
  hover: { backgroundColor: palette.canvas },
});
