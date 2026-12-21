import { Platform, Pressable, Text, View } from "react-native";
import { chatTextSizes, setChatTextSize } from "./chatDisplayPreferences";
import { palette } from "./ui";

export function ChatLayoutChoices<T extends string | number>({ label, options, value, onChange }: {
  label: string; options: readonly { id: T; label: string }[]; value: T; onChange(value: T): void;
}) {
  const selected = options.findIndex(option => option.id === value);
  return <View accessibilityRole="radiogroup" accessibilityLabel={label}
    style={{ flexDirection: "row", flexShrink: 0, gap: 2, borderRadius: 8, padding: 3, backgroundColor: palette.canvas }}>
    {options.map(({ id, label }, index) => {
      const checked = id === value;
      const color = checked ? palette.accent : palette.secondary;
      const backgroundColor = checked ? palette.paper : "transparent";
      if (Platform.OS !== "web") return <Pressable key={id} accessibilityRole="radio" accessibilityLabel={label}
        accessibilityState={{ checked }} onPress={() => onChange(id)}
        style={{ backgroundColor, borderRadius: 6, minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ color, fontSize: typeof id === "number" ? id : 14 }}>{label}</Text>
      </Pressable>;
      return <button key={id} type="button" role="radio" aria-checked={checked} tabIndex={index === Math.max(0, selected) ? 0 : -1}
        style={{ padding: "5px 10px", cursor: "pointer", border: 0, borderRadius: 6, color, backgroundColor,
          fontSize: typeof id === "number" ? id : 12, minWidth: 40 }}
        onClick={() => onChange(id)} onKeyDown={(event) => {
          const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
            : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
          const next = direction ? (index + direction + options.length) % options.length
            : event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : undefined;
          if (next === undefined) return;
          event.preventDefault();
          onChange(options[next].id);
          event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
        }}>{label}</button>;
    })}
  </View>;
}

export function ChatTextSizePicker({ size }: { size: number }) {
  return <ChatLayoutChoices label="消息字号" options={chatTextSizes} value={size} onChange={setChatTextSize} />;
}
