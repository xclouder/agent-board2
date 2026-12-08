import { Platform, Pressable, StyleSheet } from "react-native";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

export function SidebarAction({ icon, label, onPress }: {
  icon: "settings" | "addProject" | "plus" | "close"; label: string; onPress(): void;
}) {
  const button = <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
    <ComposerIcon name={icon} size={18} color={palette.onDark} />
  </Pressable>;
  return Platform.OS === "web" ? <div title={label}>{button}</div> : button;
}

const styles = StyleSheet.create({
  button: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 7 },
  pressed: { backgroundColor: palette.dark2 },
});
