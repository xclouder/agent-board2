import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { AgentOption } from "@agentboard2/protocol";
import { ComposerIcon } from "./ComposerIcons";
import { ComposerPopover } from "./ComposerPopover";
import { palette } from "./ui";

const descriptions: Record<string, string> = {
  plain: "用文字和 Markdown 回复",
  auto: "按需要展示表单、图表或文字",
  interactive: "优先用卡片展示结果，用表单收集选择",
};
const shortNames: Record<string, string> = { plain: "普通", auto: "自动", interactive: "交互" };

export function ReplyModePicker({ option, disabled, phone, select }: {
  option: AgentOption; disabled: boolean; phone: boolean; select(value: string): void;
}) {
  const current = option.choices.find(choice => choice.id === option.current);
  if (!current) return null;
  return <ComposerPopover label={`回复方式 · ${current.label}`} hoverTip={`回复方式 · ${current.label}`}
    disabled={disabled} width={272} height={206} align="start" hasPopup="menu" restoreFocus
    triggerStyle={phone ? styles.phone : styles.trigger}
    trigger={<>
      <Text numberOfLines={1} style={styles.value}>{phone ? shortNames[current.id] : current.label}</Text>
      <ComposerIcon name="chevron" size={13} color={palette.muted} />
    </>}>
    {close => <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.menu}>
      <Text style={styles.heading}>回复方式 · 当前会话</Text>
      {option.choices.map(choice => {
        const selected = current.id === choice.id;
        return <Pressable key={choice.id} accessibilityRole="menuitem" accessibilityLabel={choice.label}
          accessibilityState={{ selected }} disabled={disabled}
          onPress={() => { close(); select(choice.id); }}
          style={({ pressed }) => [styles.row, (pressed || selected) && styles.selected]}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.value}>{choice.label}</Text>
            <Text style={styles.detail}>{descriptions[choice.id]}</Text>
          </View>
          {selected && <ComposerIcon name="check" size={15} color={palette.accent} />}
        </Pressable>;
      })}
    </ScrollView>}
  </ComposerPopover>;
}

const styles = StyleSheet.create({
  trigger: { paddingHorizontal: 7, minWidth: 78 },
  phone: { minWidth: 57, minHeight: 38, paddingHorizontal: 5 },
  value: { color: palette.ink, fontSize: 13, fontWeight: "600" },
  detail: { color: palette.muted, fontSize: 12 },
  heading: { color: palette.muted, paddingHorizontal: 9, paddingVertical: 6, fontSize: 12 },
  row: { flexDirection: "row", alignItems: "center", paddingHorizontal: 9, paddingVertical: 8, borderRadius: 6 },
  selected: { backgroundColor: palette.accentSoft },
  menu: { padding: 5 },
});
