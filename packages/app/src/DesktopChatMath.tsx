import { memo, useMemo } from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { SvgXml } from "react-native-svg";

export type DesktopChatMathProps = { expression: string; source: string; display?: boolean; complete?: boolean; fontSize?: number };

export const DesktopChatMath = memo(function DesktopChatMath({
  expression, source, display = false, complete = true, fontSize = 14,
}: DesktopChatMathProps) {
  const { fontScale, width: screenWidth } = useWindowDimensions();
  const formula = useMemo(() => {
    if (!complete) return;
    // Keep the typesetter off the startup path for chats without formulas.
    const { androidChatMath } = require("./androidChatMath") as typeof import("./androidChatMath");
    return androidChatMath(expression, display);
  }, [expression, display, complete]);
  const fallback = <Text selectable style={{ color: "#1a1a1a", fontSize }}>{source}</Text>;
  if (!formula) return fallback;
  const em = fontSize * fontScale * 1.1;
  const width = Math.ceil(formula.width * em);
  const height = Math.ceil(formula.height * em);
  const image = <SvgXml xml={formula.xml} width={width} height={height} color="#1a1a1a" fallback={fallback} />;
  if (display) return <ScrollView horizontal nestedScrollEnabled style={{ flexGrow: 0, maxWidth: "100%" }}
    contentContainerStyle={{ flexGrow: 1, justifyContent: "center" }}>
    <View accessible accessibilityLabel={source}>{image}</View>
  </ScrollView>;
  // Android anchors the bottom of the view at the baseline. Keep deep fractions above the next line.
  const inlineWidth = Math.min(width, screenWidth * 0.8);
  return <View accessible accessibilityLabel={source} style={{ width: inlineWidth, height,
    transform: [{ translateY: Math.min(0.3, Math.max(0, formula.descent)) * em }] }}>
    {width > inlineWidth ? <ScrollView horizontal nestedScrollEnabled>{image}</ScrollView> : image}
  </View>;
});
