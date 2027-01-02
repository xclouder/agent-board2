import { useState } from "react";
import { Text, View } from "react-native";
import { executeCategory, type ExecuteConfig, type Params } from "@agentboard2/protocol";
import { useTaskExecution } from "./forms";
import { SettingsGroup, ui } from "./ProviderSettings";
import type { SettingsViewProps } from "./SettingsPanel";
import { Button, ErrorText, Field } from "./ui";
import type { Machine } from "./useFleet";

type Props = { machine: Machine; fleet: SettingsViewProps["fleet"] };
type Change = Params<"executeConfig.change">;

function Editor({ machine, fleet, config, save, cancel, busy }: Props & {
  config?: ExecuteConfig; save(change: Change): void; cancel(): void; busy: boolean;
}) {
  const [category, setCategory] = useState(config?.category ?? "");
  const [name, setName] = useState(config?.name ?? "");
  const [description, setDescription] = useState(config?.description ?? "");
  const { fields, execution } = useTaskExecution(fleet, machine, config && {
    providerId: config.execution.providerId, selectedOptions: config.execution.options,
  });
  const invalid = !executeCategory.safeParse(category).success;
  const duplicate = !config && machine.snapshot?.executeConfigs?.some(item => item.category === category);
  const valid = !invalid && !duplicate && name.trim() && name.trim().length <= 180 && description.trim().length <= 500;
  const changed = config && execution && (execution.providerId !== config.execution.providerId ||
    execution.options?.model !== config.execution.options?.model);
  return <SettingsGroup title={config ? "编辑执行配置" : "新增执行配置"}>
    <View style={{ padding: 12, gap: 10 }}>
      {config ? <Text selectable style={ui.label}>Category · {category}</Text> : <>
        <Field label="Category" placeholder="例如 deep" value={category} onChange={setCategory} />
        <Text style={ui.hint}>以字母或数字开头，可含 . _ -，最多 64 个字符。保存后不可更改。</Text>
        {duplicate && <ErrorText error="此 Category 已存在" />}
        {!!category && invalid && <ErrorText error="Category 格式不正确" />}
      </>}
      <Field label="显示名称" placeholder="例如 深度分析" value={name} onChange={setName} />
      <Field label="说明（可选）" placeholder="向调用方介绍适用场景" value={description} onChange={setDescription} />
      {(name.trim().length > 180 || description.trim().length > 500) &&
        <ErrorText error="名称最多 180 个字符，说明最多 500 个字符" />}
      <Text style={ui.hint}>外部应用可以读取以上信息。下方的执行参数仅在 AgentBoard2 中管理。</Text>
      {fields}
      {changed && <Text style={ui.hint}>当前选择与已保存的执行器或模型不同，请确认后保存。</Text>}
      <View style={ui.rowActions}>
        <Button kind="ghost" disabled={busy} onPress={cancel}>取消</Button>
        <Button kind="primary" loading={busy} disabled={!valid || !execution} onPress={() => {
          if (execution) save({ op: config ? "edit" : "add", config: {
            category, name: name.trim(), description: description.trim() || undefined,
            execution: { providerId: execution.providerId, options: execution.options },
          } });
        }}>保存</Button>
      </View>
    </View>
  </SettingsGroup>;
}

export function ExecuteConfigSettings({ machine, fleet }: Props) {
  const [editing, setEditing] = useState<ExecuteConfig | "new">();
  const [deleting, setDeleting] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const configs = machine.snapshot?.executeConfigs;
  if (!configs) return <Text style={ui.hint}>请升级主机以使用执行配置。</Text>;
  async function change(input: Change) {
    setBusy(true);
    setError(undefined);
    try {
      await fleet.clientFor(machine.key).call("executeConfig.change", input);
      setEditing(undefined);
      setDeleting(undefined);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <View style={ui.page}>
    {editing ? <Editor machine={machine} fleet={fleet} config={editing === "new" ? undefined : editing}
      save={change} cancel={() => { setEditing(undefined); setError(undefined); }} busy={busy} /> :
      <SettingsGroup title="执行配置" description="本机所有项目共用。外部应用通过 Category 选择配置，留空时使用默认项。更改仅对新任务生效。"
        action={<Button kind="primary" disabled={busy} onPress={() => setEditing("new")}>新增配置</Button>}>
        {!configs.length && <View style={ui.groupRow}>
          <View style={{ gap: 4 }}>
            <View style={ui.subtitle}><Text style={ui.label}>默认执行</Text><Text style={ui.badge}>内置</Text></View>
            <Text style={ui.hint}>default · 使用主机默认执行器。添加首个配置后，将由它替代此项。</Text>
          </View>
        </View>}
        {configs.map((config, index) => {
          const { category, name, description, execution: { providerId, options } } = config;
          const provider = machine.snapshot?.providers.find(item => item.id === providerId);
          return <View key={category} style={ui.groupRow}>
            <View style={{ flex: 1, minWidth: 160, gap: 3 }}>
              <View style={ui.subtitle}>
                <Text style={ui.label}>{name}</Text>
                <Text selectable style={ui.command}>{category}</Text>
                {!index && <Text style={ui.badge}>默认</Text>}
              </View>
              {!!description && <Text style={ui.hint}>{description}</Text>}
              <Text style={ui.hint}>{[provider?.name ?? providerId, options?.model, options?.effort,
                options?.speed === "priority" && "Fast"].filter(Boolean).join(" · ")}</Text>
              {(!provider?.enabled || provider.detection?.chat === false) && <ErrorText error="执行器不可用" />}
            </View>
            <View style={ui.rowActions}>
              {deleting === category ? <>
                <Button kind="ghost" disabled={busy} onPress={() => setDeleting(undefined)}>取消</Button>
                <Button disabled={busy} onPress={() => change({ op: "delete", category })}>确认删除</Button>
              </> : <>
                {index > 0 && <Button kind="ghost" disabled={busy} onPress={() => change({ op: "default", category })}>设为默认</Button>}
                <Button kind="ghost" disabled={busy} onPress={() => setEditing(config)}>编辑</Button>
                <Button kind="ghost" disabled={busy} onPress={() => setDeleting(category)}>删除</Button>
              </>}
            </View>
          </View>;
        })}
      </SettingsGroup>}
    {error && <ErrorText error={error} />}
  </View>;
}
