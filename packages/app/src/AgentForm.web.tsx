import { useEffect, useState } from "react";
import { A2uiSurface } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import { formComponents, type AgentQuestion } from "@agentboard2/protocol";

function buildForm(questions: AgentQuestion[]) {
  const processor = new MessageProcessor([basicCatalog]);
  const surfaceId = "questions";
  const fields = formComponents(questions);
  const errors = processor.processMessagesWithErrors([
    { version: "1.0", createSurface: { surfaceId, catalogId: basicCatalog.id } },
    { version: "1.0", updateComponents: { surfaceId, components: [
      { id: "root", component: "Column", children: fields.map(field => field.id) }, ...fields,
    ] } },
  ]);
  const surface = processor.model.surfacesMap.get(surfaceId);
  if (errors.length || !surface) {
    processor.dispose();
    throw new Error("Unable to create question form");
  }
  return { processor, surface, fields };
}

export default function AgentForm({ questions, disabled, submit }: {
  questions: AgentQuestion[];
  disabled: boolean;
  submit(answers: Record<string, string>): void;
}) {
  const [form] = useState(() => buildForm(questions));
  const [missing, setMissing] = useState("");
  useEffect(() => () => form.processor.dispose(), [form]);
  function send() {
    const answers: Record<string, string> = Object.create(null);
    for (const [i, question] of questions.entries()) {
      const raw = form.surface.dataModel.get<unknown>("/" + form.fields[i].id);
      if (question.checkbox) {
        answers[question.id] = raw === true ? "是" : "否";
        continue;
      }
      const value = Array.isArray(raw) ? raw[0] : raw;
      if (typeof value !== "string" || !value.trim() || value.length > 16384 ||
          question.options.length && !question.options.some(option => option.id === value)) {
        setMissing(question.title);
        return;
      }
      answers[question.id] = question.options.length ? value : value.trim();
    }
    if (!disabled) submit(answers);
  }
  return <>
    <div inert={disabled} style={{ overflow: "auto", padding: "10px 14px" }} onInput={() => setMissing("")}>
      <A2uiSurface surface={form.surface} />
    </div>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 12, padding: "6px 12px 10px" }}>
      {missing && <span role="alert">请检查「{missing}」</span>}
      <button type="button" disabled={disabled} onClick={send} style={{ background: "var(--form-accent, #2464cc)",
        border: 0, borderRadius: 6, padding: "7px 12px", color: "white", flexShrink: 0, cursor: "pointer" }}>提交回答</button>
    </div>
  </>;
}
