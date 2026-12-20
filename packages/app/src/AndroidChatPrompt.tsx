import { useRef, useState } from "react";
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from "react-native";
import { formComponents, type PermissionRequest } from "@agentboard2/protocol";
import { useAgentForms } from "./agentFormPreference";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";

// Worker prompts only accept a complete answer map. Accumulate the fallback steps locally.
export function AndroidWorkerForm({ request, disabled, stop, answer }: {
  request: PermissionRequest; disabled: boolean; stop(): void; answer(values: Record<string, string>): Promise<void>;
}) {
  const [folded, setFolded] = useState(false);
  const [previous, setPrevious] = useState<Record<string, string>>({});
  const remaining = request.questions?.filter(q => !Object.hasOwn(previous, q.id));
  const current = remaining?.[0];
  if (!current) return null;
  return <AndroidChatPrompt key={current.id} request={{ ...request, title: current.title, options: current.options,
    allowText: current.allowText, questions: remaining }} disabled={disabled} folded={folded}
    stop={stop} toggle={() => setFolded(!folded)} submitForm={values => answer({ ...previous, ...values })}
    submit={async (option, text) => {
      const values = { ...previous, [current.id]: text ?? option };
      if (remaining.length > 1) setPrevious(values);
      else await answer(values);
    }} />;
}

export function AndroidChatPrompt({ request, folded, disabled, toggle, stop, submit, submitForm }: {
  request: PermissionRequest;
  folded: boolean;
  disabled: boolean;
  toggle(): void;
  stop(): void;
  submit(optionId: string, answer?: string): Promise<void>;
  submitForm(values: Record<string, string>): Promise<void>;
}) {
  const { height } = useWindowDimensions();
  const [choice, setChoice] = useState<string>();
  const [custom, setCustom] = useState(!request.options.length && !!request.allowText);
  const [focusAnswer, setFocusAnswer] = useState(custom);
  const [answer, setAnswer] = useState("");
  const [pending, setPending] = useState<string>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const submitting = useRef(false);
  const input = useRef<TextInput>(null);
  const question = request.kind === "question";
  const enabled = useAgentForms();
  const [standard, setStandard] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const questions = request.questions;
  const formTitle = enabled && !standard && question && questions?.[0]?.formTitle;
  const context = request.context;
  const title = context?.action === "command" ? "运行这条命令？" : context?.action === "files" ? "应用文件更改？" : request.title;
  const contextText = context?.detail ?? (context && !context.reason && request.title !== "Codex permission" ? request.title : undefined);
  const contextPreview = contextText?.split("\n", 7).slice(0, 6).join("\n").slice(0, 420);
  const locked = disabled || pending !== undefined;
  const send = async (optionId: string, text?: string) => {
    if (disabled || submitting.current) return;
    submitting.current = true;
    setPending(optionId);
    Keyboard.dismiss();
    try { await submit(optionId, text); }
    finally { submitting.current = false; setPending(undefined); }
  };

  if (folded) return <View style={styles.strip}>
    <Pressable style={styles.stripTitle} accessibilityRole="button" accessibilityLabel={`展开请求，${title}`}
      accessibilityState={{ expanded: false }} onPress={toggle} disabled={pending !== undefined}>
      <Text style={[styles.title, styles.fill]} numberOfLines={1}>{title}</Text>
      <View style={styles.chevronUp}><ComposerIcon name="chevron" size={15} /></View>
    </Pressable>
    <ComposerIconButton phone icon="stopFilled" label="停止 Agent" disabled={locked} onPress={stop} />
  </View>;

  if (formTitle && questions) {
    const ready = questions.every(({ id, checkbox }) => checkbox || values[id]?.trim());
    const sendForm = async () => {
      if (!ready || locked || submitting.current) return;
      submitting.current = true;
      setPending("form");
      Keyboard.dismiss();
      try { await submitForm(Object.fromEntries(questions.map(({ id }) => [id, values[id]?.trim() ?? "否"]))); }
      finally { submitting.current = false; setPending(undefined); }
    };
    return <View style={styles.card}>
      <View style={[styles.heading, { paddingTop: 12, alignItems: "center" }]}>
        <Text style={[styles.title, styles.fill]} numberOfLines={3}>{formTitle}</Text>
        <Pressable accessibilityRole="button" disabled={locked} onPress={() => setStandard(true)} style={styles.later}>
          <Text style={styles.laterText}>逐题回答</Text>
        </Pressable>
      </View>
      <ScrollView style={{ maxHeight: height * 0.4 }} keyboardShouldPersistTaps="handled"
        nestedScrollEnabled contentContainerStyle={styles.content}>
        {formComponents(questions).map((field, index) => {
          const id = questions[index].id;
          const write = (value: string) => setValues(previous => ({ ...previous, [id]: value }));
          if (field.component === "CheckBox") {
            const checked = values[id] === "是";
            return <Pressable key={field.id} accessibilityRole="checkbox" accessibilityLabel={field.label}
              accessibilityState={{ checked }} disabled={locked} onPress={() => write(checked ? "否" : "是")} style={styles.row}>
              <Text style={styles.label}>{checked ? "☑" : "☐"}</Text>
              <Text style={[styles.label, styles.fill]}>{field.label}</Text>
            </Pressable>;
          }
          return <View key={field.id} style={{ gap: 6 }}>
            <Text style={styles.label}>{field.label}</Text>
            {field.component === "TextField" ? <TextInput style={styles.field} accessibilityLabel={field.label}
              value={values[id] ?? ""} onChangeText={write} editable={!locked} maxLength={16384}
              autoCapitalize="none" placeholder="输入你的回答" multiline /> :
              <View style={styles.group}>{field.options.map(option => {
                const selected = values[id] === option.value;
                return <Pressable key={option.value} disabled={locked} accessibilityRole="radio"
                  accessibilityLabel={option.label} accessibilityState={{ checked: selected }}
                  onPress={() => { Keyboard.dismiss(); write(option.value); }}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}>
                  <Radio selected={selected} /><Text style={[styles.label, styles.fill]}>{option.label}</Text>
                </Pressable>;
              })}</View>}
          </View>;
        })}
      </ScrollView>
      <View style={styles.footer}>
        <Pressable accessibilityRole="button" disabled={locked} style={styles.later} onPress={() => { Keyboard.dismiss(); toggle(); }}>
          <Text style={styles.laterText}>暂不回答</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={locked || !ready} onPress={() => void sendForm()}
          style={[styles.send, (locked || !ready) && styles.disabled]}>
          {pending ? <ActivityIndicator color="#fff" /> : <Text style={styles.sendText}>提交回答</Text>}
        </Pressable>
      </View>
    </View>;
  }
  const canSend = custom ? !!answer.trim() : choice !== undefined;
  const optionRow = (id: string, label: string, description?: string) => {
    const selected = !custom && choice === id;
    return <Pressable key={id} accessibilityRole={question ? "radio" : "button"}
      accessibilityLabel={label} accessibilityHint={description} accessibilityState={question ? { checked: selected } : undefined}
      disabled={locked} style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      onPress={question ? () => { input.current?.blur(); setChoice(id); setCustom(false); } : () => void send(id)}>
      {question && <Radio selected={selected} />}
      <View style={[styles.optionText, question && styles.questionOption]}>
        <Text style={[styles.label, !question && (id === "decline" || id === "cancel") && styles.destructive]}>{label}</Text>
        {!!description && <Text style={styles.description}>{description}</Text>}
      </View>
      {!question && pending === id && <ActivityIndicator size="small" color="#171717" />}
    </Pressable>;
  };
  // Keep stop reachable outside the scrolling list and return the provider's decision when available.
  const stopOption = question ? undefined : request.options.find(option => option.interruptsTurn);
  const choices = stopOption ? request.options.filter(option => option !== stopOption) : request.options;
  const options = choices.length > 0 && <View style={styles.group}>
        {choices.map(({ id, label, description }) => optionRow(id, label, description))}
        {question && request.allowText && <Pressable accessibilityRole="radio" accessibilityLabel="其他答案"
          accessibilityState={{ checked: custom }} disabled={locked} style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => { setChoice(undefined); setCustom(true); setFocusAnswer(true); }}>
          <Radio selected={custom} /><View style={[styles.optionText, styles.questionOption]}><Text style={styles.label}>其他…</Text></View>
        </Pressable>}
  </View>;
  return <View style={styles.card}>
    <ScrollView style={{ maxHeight: height * (question ? 0.42 : 0.22) }} nestedScrollEnabled keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.content}>
      <View style={styles.heading}>
        <ComposerIcon name={question ? "question" : "shield"} size={18} color={question ? "#bc4600" : "#222"} />
        <Text style={[styles.title, styles.fill]}>{question && request.questions?.[0]?.formTitle
          ? `${request.questions[0].formTitle} · ${title}` : title}</Text>
      </View>
      {!!context?.reason && context.reason !== contextText && <Text selectable style={styles.description}>{context.reason}</Text>}
      {!!context?.cwd && <Text selectable style={styles.description}>{context.cwd}</Text>}
      {!!contextText && <Text selectable style={styles.code}>{detailsOpen || contextPreview === contextText ? contextText : `${contextPreview}…`}</Text>}
      {contextText && contextPreview !== contextText && <Pressable accessibilityRole="button" accessibilityState={{ expanded: detailsOpen }}
        onPress={() => setDetailsOpen(!detailsOpen)} style={styles.details}>
        <Text style={styles.description}>{detailsOpen ? "收起详情" : "查看详情"}</Text>
        <View style={detailsOpen && styles.chevronUp}><ComposerIcon name="chevron" size={14} /></View>
      </Pressable>}
      {question && options}
      {question && custom && <TextInput autoFocus={focusAnswer} onFocus={() => setFocusAnswer(false)}
        ref={input} value={answer} onChangeText={setAnswer} editable={!locked}
        accessibilityLabel="输入你的回答" placeholder="输入你的回答" multiline maxLength={4000}
        style={styles.field} />}
    </ScrollView>
    {!question && options && <ScrollView style={{ maxHeight: height * 0.23 }} nestedScrollEnabled contentContainerStyle={styles.content}>
      {options}
    </ScrollView>}
    <View style={styles.footer}>
      <Pressable accessibilityRole="button" disabled={pending !== undefined || !question && disabled} style={styles.later}
        onPress={() => {
          if (stopOption) return void send(stopOption.id);
          Keyboard.dismiss();
          if (question) toggle();
          else stop();
        }}>
        <Text style={[styles.laterText, !question && styles.destructive]}>{question ? "暂不回答" : stopOption?.label ?? "停止"}</Text>
      </Pressable>
      {question && <Pressable accessibilityRole="button" accessibilityLabel="发送回答" disabled={locked || !canSend}
        onPress={() => void (custom ? send("answer", answer) : choice && send(choice))}
        style={[styles.send, (locked || !canSend) && styles.disabled]}>
        {pending !== undefined ? <ActivityIndicator size="small" color="#fff" /> : <Text style={styles.sendText}>发送</Text>}
      </Pressable>}
    </View>
  </View>;
}

function Radio({ selected }: { selected: boolean }) {
  return <View style={[styles.radio, selected && styles.radioSelected]}>{selected && <View style={styles.dot} />}</View>;
}

const styles = StyleSheet.create({
  card: { borderWidth: StyleSheet.hairlineWidth, borderColor: "#ddd", backgroundColor: "#fff", borderRadius: 24, overflow: "hidden" },
  content: { paddingHorizontal: 12, paddingTop: 12, paddingBottom: 2, gap: 9 },
  heading: { flexDirection: "row", gap: 12, alignItems: "flex-start", paddingHorizontal: 15, paddingVertical: 4 },
  title: { color: "#171717", fontSize: 15, fontWeight: "600" },
  fill: { flex: 1, minWidth: 0 },
  group: { backgroundColor: "#f3f3f3", borderRadius: 16, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", minHeight: 47, paddingHorizontal: 15, gap: 12,
    borderBottomColor: "#d9d9d9", borderBottomWidth: StyleSheet.hairlineWidth },
  pressed: { backgroundColor: "#e9e9e9" },
  optionText: { flex: 1, minWidth: 0, paddingVertical: 10, gap: 2 },
  questionOption: { paddingVertical: 12 },
  label: { fontSize: 15, fontWeight: "500", color: "#171717" },
  description: { fontSize: 13, color: "#555" },
  destructive: { color: "#ae2330" },
  radio: { borderColor: "#686868", borderWidth: 1, width: 19, height: 19, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  radioSelected: { borderColor: "#181818", borderWidth: 1.5 },
  dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: "#181818" },
  code: { color: "#242424", fontFamily: "monospace", fontSize: 12, backgroundColor: "#f3f3f3", borderRadius: 12, padding: 11 },
  details: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 8, minHeight: 35, paddingHorizontal: 12 },
  field: { borderRadius: 15, backgroundColor: "#f3f3f3", minHeight: 45, maxHeight: 124, color: "#171717", fontSize: 15, padding: 10 },
  footer: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  later: { paddingHorizontal: 14, minHeight: 38, justifyContent: "center" },
  laterText: { color: "#555", fontSize: 14, fontWeight: "600" },
  send: { backgroundColor: "#171717", minWidth: 64, minHeight: 36, borderRadius: 20, paddingHorizontal: 14,
    justifyContent: "center", alignItems: "center" },
  sendText: { color: "#fff", fontSize: 14, fontWeight: "600" },
  disabled: { backgroundColor: "#a3a3a3" },
  strip: { flexDirection: "row", alignItems: "center", marginHorizontal: -12, marginBottom: -8, gap: 8, minHeight: 45,
    backgroundColor: "#f8f8f8", borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#dedede", paddingHorizontal: 12 },
  stripTitle: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  chevronUp: { transform: [{ rotate: "180deg" }] },
});
