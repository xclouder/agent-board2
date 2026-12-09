import { Platform, Pressable, StyleSheet } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { palette } from "./ui";

export function SidebarAction({ icon, label, onPress }: {
  icon: "settings" | "addProject" | "connectMachine"; label: string; onPress(): void;
}) {
  const button = <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
    <Svg width={17} height={17} viewBox="0 0 24 24" fill="none" stroke={palette.onDark}
      strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      {icon === "settings" ? <>
        <Path d="M19.0 8.6L19.5 9.9L21.8 10.3L21.8 13.7L19.5 14.1L19.0 15.4L18.5 16.4L17.6 17.4L18.4 19.7L15.4 21.4L13.9 19.6L12.5 19.8L11.5 19.8L10.1 19.6L8.6 21.4L5.6 19.7L6.4 17.4L5.5 16.4L5.0 15.4L4.5 14.1L2.2 13.7L2.2 10.3L4.5 9.9L5.0 8.6L5.5 7.6L6.4 6.6L5.6 4.3L8.6 2.6L10.1 4.4L11.5 4.2L12.5 4.2L13.9 4.4L15.4 2.6L18.4 4.3L17.6 6.6L18.5 7.6Z" />
        <Circle cx={12} cy={12} r={3} />
      </> : icon === "addProject"
        ? <Path d="M3 19a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5l2 2h11a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3 M9 13h6 M12 10v6" />
        : <Path d="M4 12h16 M12 4v16" />}
    </Svg>
  </Pressable>;
  return Platform.OS === "web" ? <div title={label}>{button}</div> : button;
}

const styles = StyleSheet.create({
  button: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 7 },
  pressed: { backgroundColor: palette.dark2 },
});
