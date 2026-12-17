import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Platform, StyleSheet, TextInput, View } from "react-native";
import { palette } from "./ui";

interface FieldProps {
  label: string;
  value: string;
  change(value: string): void;
  caret(position: number): void;
  keys(key: string, modifiers: { shift: boolean; command: boolean }): boolean;
  receive(files: File[]): void;
  children?: ReactNode;
  phoneLayout?: boolean;
  compact?: boolean;
  disabled?: boolean;
  focusChanged?(focused: boolean): void;
  selectionChanged?(start: number, end: number): void;
}

export interface PromptFieldHandle {
  focus(position?: number): void;
  blur(): void;
  selection(): { start: number; end: number } | undefined;
}

export const PromptField = forwardRef<PromptFieldHandle, FieldProps>(function PromptField(
  { label, value, change, caret, keys, receive, children, phoneLayout, compact, disabled, focusChanged, selectionChanged }, ref,
) {
  const web = useRef<HTMLTextAreaElement>(null);
  const native = useRef<TextInput>(null);
  const [contentHeight, setContentHeight] = useState(30);
  useImperativeHandle(ref, () => ({
    blur() {
      web.current?.blur();
      native.current?.blur();
    },
    selection() {
      const input = web.current;
      if (input) return { start: input.selectionStart, end: input.selectionEnd };
    },
    focus(position) {
      if (Platform.OS === "web") {
        web.current?.focus();
        if (position !== undefined) requestAnimationFrame(() => web.current?.setSelectionRange(position, position));
      } else {
        native.current?.focus();
        if (position !== undefined) requestAnimationFrame(() => native.current?.setSelection(position, position));
      }
    },
  }), []);
  return <View style={styles.frame}>
    {children}
    {Platform.OS === "web"
      ? <textarea ref={web} aria-label={label} value={value} rows={2} readOnly={disabled} placeholder="随心输入，@ 引用文件，/ 使用命令"
        onChange={(event) => { change(event.currentTarget.value); caret(event.currentTarget.selectionStart); }}
        onSelect={(event) => caret(event.currentTarget.selectionStart)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Enter" && event.repeat && (!event.shiftKey || event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            return;
          }
          if (keys(event.key, { shift: event.shiftKey, command: event.ctrlKey || event.metaKey })) event.preventDefault();
        }}
        onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          if (!disabled) receive(Array.from(event.dataTransfer.files));
        }}
        onPaste={(event) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          if (!disabled) receive(Array.from(event.clipboardData.files));
        }}
        style={{ fontFamily: "inherit", fontSize: 14, lineHeight: 1.5, minHeight: 54, maxHeight: 200,
          width: "100%", boxSizing: "border-box", fieldSizing: "content", resize: "none", border: 0, padding: "5px 7px",
          outlineColor: palette.accent, color: palette.ink, background: palette.paper }} />
      : <TextInput ref={native} accessibilityLabel={label} value={value} editable={!disabled} multiline autoCapitalize="none"
        textAlignVertical={compact ? "center" : "top"} placeholderTextColor={palette.muted}
        placeholder={phoneLayout ? "随心输入" : "随心输入，@ 引用文件，/ 使用命令"} style={phoneLayout ? [styles.phoneInput,
          { height: compact ? 38 : Math.min(158, Math.max(30, contentHeight)) }] : styles.native}
        onFocus={() => focusChanged?.(true)} onBlur={() => focusChanged?.(false)}
        onContentSizeChange={phoneLayout ? ({ nativeEvent }) => setContentHeight(nativeEvent.contentSize.height) : undefined}
        scrollEnabled={!phoneLayout || contentHeight > 158}
        onChangeText={change} onSelectionChange={({ nativeEvent: { selection } }) => {
          caret(selection.start);
          selectionChanged?.(selection.start, selection.end);
        }}
        onKeyPress={({ nativeEvent }) => {
          if (nativeEvent.key === "Escape") keys("Escape", { shift: false, command: false });
        }} />}
  </View>;
});

const styles = StyleSheet.create({
  frame: { flexShrink: 1, gap: 5 },
  phoneInput: { includeFontPadding: false, paddingHorizontal: 6, paddingVertical: 2, fontSize: 16, lineHeight: 22, color: palette.ink },
  native: { minHeight: 58, maxHeight: 160, paddingHorizontal: 5, paddingVertical: 7, fontSize: 14, color: palette.ink },
});
