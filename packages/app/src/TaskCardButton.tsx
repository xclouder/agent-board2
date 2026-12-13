import { useState, type MouseEvent } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type PressableProps } from "react-native";
import { palette } from "./ui";

export function TaskCardButton({ edit, ...props }: PressableProps & { edit(): void }) {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const { width, height } = useWindowDimensions();
  const menuWidth = 132;
  const close = () => setPoint(undefined);
  const web = Platform.OS === "web" ? {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      event.preventDefault();
      event.stopPropagation();
      const { left, bottom } = event.currentTarget.getBoundingClientRect();
      setPoint({ x: event.clientX || left, y: event.clientY || bottom });
    },
  } : {};

  return <>
    <Pressable {...props} {...web} accessibilityRole="button"
      onLongPress={Platform.OS === "web" ? undefined : ({ nativeEvent }) =>
        setPoint({ x: nativeEvent.pageX, y: nativeEvent.pageY })} />
    {point && <Modal transparent animationType="none" onRequestClose={close}>
      <View style={{ flex: 1 }}>
        <Pressable accessibilityLabel="关闭菜单" style={StyleSheet.absoluteFill} onPress={close} />
        <View accessibilityRole="menu" style={[styles.menu, {
          width: menuWidth,
          left: Math.max(8, Math.min(point.x, width - menuWidth - 8)),
          top: Math.max(8, Math.min(point.y, height - 56)),
        }]}>
          <Pressable accessibilityRole="menuitem" onPress={() => { close(); edit(); }}
            style={({ pressed }) => [styles.item, pressed && { backgroundColor: palette.accentSoft }]}>
            <Text style={styles.label}>编辑任务</Text>
          </Pressable>
        </View>
      </View>
    </Modal>}
  </>;
}

const styles = StyleSheet.create({
  menu: {
    position: "absolute", padding: 4, borderRadius: 8, backgroundColor: palette.paper,
    borderWidth: 1, borderColor: palette.edge, elevation: 6,
    shadowColor: "#000", shadowOpacity: 0.15, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
  },
  item: { borderRadius: 5, paddingHorizontal: 10, paddingVertical: 8 },
  label: { color: palette.ink, fontSize: 14 },
});
