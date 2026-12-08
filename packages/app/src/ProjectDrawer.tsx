import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, Easing, Modal, Platform, Pressable, StatusBar, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { palette } from "./ui";

export function ProjectDrawer({ open, width, close, children }: {
  open: boolean; width: number; close(): void; children: ReactNode;
}) {
  const { top, bottom, left } = useSafeAreaInsets();
  const progress = useRef(new Animated.Value(0)).current;
  const [retained, setRetained] = useState(open);

  useEffect(() => {
    if (open) setRetained(true);
    const animation = Animated.timing(progress, {
      toValue: open ? 1 : 0,
      duration: open ? 240 : 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== "web",
    });
    animation.start(({ finished }) => {
      if (finished && !open) setRetained(false);
    });
    return () => animation.stop();
  }, [open, progress]);

  if (!open && !retained) return null;
  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] });

  return <Modal transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
    <StatusBar barStyle="light-content" />
    <View style={styles.layer} pointerEvents={open ? "auto" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: progress }]}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
      </Animated.View>
      <Animated.View testID="project-drawer" accessibilityViewIsModal onAccessibilityEscape={close}
        style={[styles.panel, { width, paddingTop: top, paddingBottom: bottom, paddingLeft: left, transform: [{ translateX }] }]}>
        {children}
      </Animated.View>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  layer: { flex: 1 },
  backdrop: { backgroundColor: "rgba(14, 18, 37, 0.48)" },
  panel: { flex: 1, backgroundColor: palette.dark, elevation: 16 },
});
