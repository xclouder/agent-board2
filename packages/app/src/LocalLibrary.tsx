import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { BoardClient } from "@agentboard2/client";
import type { Catalog, LocalCandidate, Message, Params } from "@agentboard2/protocol";
import { Button, Dialog, ErrorText, Field, palette as p } from "./ui";
import { desktopBridge } from "./connectionStorage";

export function SkillReceipt({ skill }: { skill: NonNullable<Message["savedSkill"]> }) {
  const [open, toggle] = useState(false);
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={s.title}>已保存到本地能力库</Text>
        <Text style={s.tag}>MCP · create_local_skill</Text>
      </View>
      <Text selectable>
        {skill.name}　·　{skill.version}
      </Text>
      {open && (
        <>
          <Text selectable style={s.hint}>
            {skill.location}
          </Text>
          <Text selectable>{skill.files.join("　")}</Text>
          <Text style={s.hint}>在「设置 → 能力库 → 角色」中勾选即可用于后续任务。</Text>
        </>
      )}
      <View style={s.row}>
        <Button onPress={() => toggle(!open)}>{open ? "收起" : "查看 Skill"}</Button>
      </View>
    </View>
  );
}

export function Check({
  title,
  checked,
  toggle,
  hint,
  disabled = false,
}: {
  title: string;
  checked: boolean;
  toggle(): void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={title}
      accessibilityState={{ checked, disabled }}
      onPress={toggle}
      disabled={disabled}
      style={[s.check, disabled && { opacity: 0.6 }]}
    >
      <View style={[s.box, checked && { backgroundColor: p.accent, borderColor: p.accent }]}>
        <Text style={{ color: "white", fontSize: 13, lineHeight: 16 }}>{checked ? "✓" : ""}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: "600", color: checked ? p.accent : p.ink }}>{title}</Text>
        {!!hint && (
          <Text style={s.hint} numberOfLines={2}>
            {hint}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

export function LocalLibrary({
  db,
  client,
  hostKey,
  busy,
  update,
  compact = false,
}: {
  db: Catalog;
  client: BoardClient;
  hostKey: string;
  busy: boolean;
  compact?: boolean;
  update(result: Catalog, names: string[]): void;
}) {
  const [mode, show] = useState<"move" | "import">();
  const [path, setPath] = useState("");
  const [items, scan] = useState<LocalCandidate[]>();
  const [selected, choose] = useState<string[]>([]);
  const [pending, wait] = useState(false);
  const [error, fail] = useState("");
  const [notice, notify] = useState("");
  const local = db.localLibrary;
  if (!local) return null;
  const count = db.sources.find((s) => s.id === local.sourceId)?.packages.length ?? 0;
  const bridge = hostKey === "local" ? desktopBridge : undefined;
  const moving = mode === "move";
  const disabled = busy || pending;
  const changePath = (value: string) => {
    setPath(value);
    scan(undefined);
    choose([]);
    fail("");
  };
  const open = (next: "move" | "import") => {
    changePath(next === "move" ? local.location : "");
    notify("");
    show(next);
  };
  const close = () => {
    if (!pending) {
      show(undefined);
      fail("");
    }
  };
  const all = (items ?? []).filter((r) => !r.error && r.digest);
  const chosen = all.filter((r) => selected.includes(r.path));
  async function run(change: Params<"team.manage">["change"]) {
    wait(true);
    fail("");
    notify("");
    try {
      const result = await client.call("team.manage", { revision: db.revision, change });
      if (change.op === "previewSkills") {
        const candidates = result.localPreview ?? [];
        scan(candidates);
        choose(candidates.filter((r) => !r.error).map((r) => r.path));
      } else if (change.op === "localDirectory" && change.preview) {
        scan([]);
      } else {
        const names = change.op === "importSkills" ? chosen.map((row) => row.name) : [];
        update(result, names);
        notify(
          names.length
            ? "已导入 " + names.length + " 个 Skill"
            : change.op === "refreshLocal"
              ? "已重新扫描本地能力库"
              : "已切换目录，原文件已保留",
        );
        show(undefined);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  const start = (
    <Button disabled={disabled} kind={compact ? "secondary" : "primary"} onPress={() => open("import")}>
      从目录导入
    </Button>
  );
  return (
    <>
      {compact ? (
        start
      ) : (
        <View style={s.card}>
          <View style={s.row}>
            <View style={{ flex: 1, minWidth: 220, gap: 4 }}>
              <View style={s.row}>
                <Text style={s.title}>本地能力库</Text>
                <Text style={s.tag}>{local.location === local.defaultLocation ? "默认" : "自定义"}</Text>
                <Text style={s.hint}>{count} 个 Skills</Text>
              </View>
              <Text selectable style={s.hint}>
                {local.location}
              </Text>
            </View>
            <Button disabled={disabled} onPress={() => open("move")}>
              更改目录
            </Button>
            {bridge?.openSkills && (
              <Button onPress={() => void bridge.openSkills?.().catch((e) => fail(String(e)))}>打开目录</Button>
            )}
            <Button disabled={disabled} onPress={() => run({ op: "refreshLocal" })}>
              重新扫描
            </Button>
            {start}
          </View>
        </View>
      )}
      {!mode && !!notice && <Text style={s.hint}>{notice}</Text>}
      {!mode && <ErrorText error={error} />}
      {mode && (
        <Dialog title={moving ? "更改本地能力库目录" : "从目录导入 Skill"} close={close} maxWidth={660}>
          <ScrollView contentContainerStyle={{ gap: 14, padding: 20 }}>
            <Text style={s.hint}>
              {moving
                ? "仅在当前工程机生效。Agent 通过 MCP 创建的 Skill 和从目录导入的 Skill 都会保存到新目录。"
                : "选择单个 Skill 文件夹，或包含多个 Skill 的上级目录。复制后原目录保持独立。"}
            </Text>
            <View style={s.note}>
              <Text style={s.hint}>{moving ? "当前目录" : "导入到本地能力库"}</Text>
              <Text selectable>{local.location}</Text>
            </View>
            <Field
              inputStyle={{ flex: 1, minWidth: 100 }}
              label={moving ? "新目录" : "导入目录"}
              value={path}
              onChange={(value) => {
                if (!pending) changePath(value);
              }}
              placeholder="输入当前工程机的绝对路径"
              trailing={
                bridge && (
                  <Button
                    disabled={disabled}
                    onPress={async () => {
                      try {
                        const dir = await bridge.pickFolder();
                        if (dir) changePath(dir);
                      } catch (e) {
                        fail(String(e));
                      }
                    }}
                  >
                    选择文件夹
                  </Button>
                )
              }
            />
            {!!path.trim() && (
              <Text selectable style={s.hint}>
                {path.trim()}
              </Text>
            )}
            <View style={s.row}>
              {moving && (
                <Button kind="ghost" disabled={disabled} onPress={() => changePath(local.defaultLocation)}>
                  恢复默认目录
                </Button>
              )}
              <Button
                disabled={disabled || !path.trim() || (moving && path.trim() === local.location)}
                onPress={() =>
                  run(
                    moving
                      ? { op: "localDirectory", location: path, preview: true }
                      : { op: "previewSkills", location: path },
                  )
                }
              >
                {moving ? "检查目录" : "扫描目录"}
              </Button>
              {moving && items && !error && <Text style={{ color: "#247453" }}>目录可写，未发现冲突</Text>}
            </View>
            {moving ? (
              <View style={s.note}>
                <Text>将复制现有的 {count} 个 Skill，保留原文件和角色引用。</Text>
                <Text style={s.hint}>新目录已有的 Skill 将一并加载。内容相同的直接复用，同名内容不同则停止切换。</Text>
              </View>
            ) : (
              items && (
                <>
                  <View style={s.row}>
                    <Text style={s.title}>扫描结果 · {items.length} 项</Text>
                    <Button
                      kind="ghost"
                      disabled={pending}
                      onPress={() => choose(all.length === chosen.length ? [] : all.map((r) => r.path))}
                    >
                      {all.length && all.length === chosen.length ? "取消全选" : "全选可导入项"}
                    </Button>
                  </View>
                  {!items.length && <Text style={s.hint}>未找到 Skill，请检查目录下是否有 SKILL.md。</Text>}
                  {items.map((row) => (
                    <View key={row.path} style={s.row}>
                      <Check
                        title={row.name}
                        disabled={!!row.error || pending}
                        checked={selected.includes(row.path)}
                        hint={[row.path, row.error || row.description].filter(Boolean).join(" · ")}
                        toggle={() =>
                          choose(
                            selected.includes(row.path)
                              ? selected.filter((v) => v !== row.path)
                              : [...selected, row.path],
                          )
                        }
                      />
                      <Text style={s.tag}>{row.error ? "跳过" : "可导入"}</Text>
                    </View>
                  ))}
                </>
              )
            )}
            <ErrorText error={error} />
            <View style={[s.row, { justifyContent: "flex-end" }]}>
              <Button disabled={pending} onPress={close}>
                取消
              </Button>
              <Button
                kind="primary"
                disabled={disabled || !items || (!moving && !chosen.length)}
                onPress={() =>
                  run(
                    moving
                      ? { op: "localDirectory", location: path }
                      : {
                          op: "importSkills",
                          location: path,
                          items: chosen.map((row) => ({ path: row.path, digest: row.digest! })),
                        },
                  )
                }
              >
                {pending ? "处理中…" : moving ? "保存并切换" : "导入 " + chosen.length + " 个 Skill"}
              </Button>
            </View>
          </ScrollView>
        </Dialog>
      )}
    </>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: "row", gap: 10, alignItems: "center", flexWrap: "wrap" },
  title: { fontWeight: "700", color: p.ink, fontSize: 17 },
  hint: { fontSize: 13, color: p.secondary, lineHeight: 20 },
  tag: {
    fontSize: 12,
    color: p.accent,
    backgroundColor: p.accentSoft,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  card: { padding: 18, gap: 10, borderWidth: 1, borderColor: p.edge, borderRadius: 14, backgroundColor: p.paper },
  note: { padding: 13, gap: 4, borderRadius: 9, backgroundColor: p.canvas },
  check: { flex: 1, minWidth: 150, flexDirection: "row", gap: 10, alignItems: "center", paddingVertical: 5 },
  box: {
    width: 17,
    height: 17,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: p.muted,
    alignItems: "center",
    justifyContent: "center",
  },
});
