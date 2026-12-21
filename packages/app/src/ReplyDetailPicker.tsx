import { Pressable, Text, View } from "react-native";
import { setReplyDetail, useReplyDetail } from "./chatDisplayPreferences";
import { palette } from "./ui";

const options = [
  ["summary", "只看问题和结论", "隐藏中间过程，保留需要你处理的请求和异常状态。"],
  ["key", "看关键信息", "保留计划、变更和异常，折叠常规执行过程。"],
  ["full", "看详细信息", "按时间顺序展示中间回复、工具调用和执行记录。"],
] as const;

export function ReplyDetailPicker({ dismiss }: { dismiss?: () => void }) {
  const selected = useReplyDetail();
  return <View accessibilityRole="radiogroup" accessibilityLabel="回复显示" style={{ gap: 4 }}>
    {options.map(([id, title, description]) => {
      const checked = selected === id;
      return <Pressable key={id} accessibilityRole="radio" accessibilityLabel={title} aria-checked={checked} accessibilityState={{ checked }}
        onPress={() => { setReplyDetail(id); dismiss?.(); }}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, padding: 10,
          borderRadius: 9, borderWidth: dismiss ? 1 : 0, borderColor: checked ? palette.accent : palette.edge,
          backgroundColor: pressed || (dismiss && checked) ? "#f1f3ff" : palette.paper })}>
        <View style={{ width: 16, height: 16, borderRadius: 8, borderColor: checked ? palette.accent : palette.muted,
          borderWidth: checked ? 5 : 1, backgroundColor: palette.paper }} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontSize: 14, fontWeight: "600", color: checked ? palette.accent : palette.ink }}>{title}</Text>
          {!dismiss && <Text style={{ color: palette.muted, fontSize: 12 }}>{description}</Text>}
        </View>
      </Pressable>;
    })}
  </View>;
}
