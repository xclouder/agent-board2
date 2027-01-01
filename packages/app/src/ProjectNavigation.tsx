import { useState } from "react";
import { Image, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { internalTaskProjectId, type Project } from "@agentboard2/protocol";
import { Slot } from "./client/Slot";
import { useLayout } from "./client/LayoutContext";
import { themes } from "./client/layout";
import type { Actions } from "./client/runtime";
import { ComposerIcon } from "./ComposerIcons";
import { SidebarAction } from "./SidebarAction";
import type { useBoard } from "./TaskBoard";
import { Button, Dialog, ErrorText, palette } from "./ui";
import type { WorkspaceScope as Scope } from "./workspaceHistory";
import { ContextMenuButton, styles } from "./WorkbenchUI";

export function ProjectNavigation({ compact, actions, scope, page, taskIndex, changeScope, close, updates, remove }: {
  compact: boolean; actions: Actions; scope?: Scope; page?: string;
  taskIndex: ReturnType<typeof useBoard>["taskIndex"];
  changeScope(scope?: Scope): void; close(): void; updates(): void;
  remove(target: { machine: string; project: Project }): void;
}) {
  const { config } = useLayout();
  const nav = { actions, compact, page, home: !page && !scope };
  return <Slot name="sidebar" value={nav}>
    <View style={[styles.rail, { width: config.railWidth, backgroundColor: themes[config.theme].rail }, compact && styles.compactRail]}>
      <Slot name="sidebar.header" value={nav}>
      <View style={[styles.brand, compact && styles.drawerBrand]}>
        <Image source={require("../assets/branding/icon.png")} style={styles.brandIcon} />
        <Text style={styles.brandName}>AgentBoard2</Text>
        {compact && <SidebarAction icon="close" label="关闭侧边栏" onPress={close} />}
      </View>
      </Slot>
      <ScrollView style={{ maxHeight: "36%", flexGrow: 0 }}>
        <Slot name="sidebar.items" value={nav} />
      </ScrollView>
      <View style={styles.railHeader}>
        <Text style={styles.railLabel}>机器与项目</Text>
        <View style={styles.railActions}>
          <Slot name="sidebar.projects" value={nav} />
        </View>
      </View>
      <ScrollView nativeID="project-list" style={{ flex: 1 }} contentContainerStyle={{ gap: 6, paddingBottom: 12 }}>
        {taskIndex.map(({machine, counts}) => <View key={machine.key}>
          <Pressable accessibilityRole="button" accessibilityLabel={`机器 ${machine.name}`}
            style={[styles.navItem, scope?.machine === machine.key && !scope.project && styles.navCurrent]}
            onPress={() => changeScope({ machine: machine.key })}>
            <View testID={machine.status === "online" ? "online-machine" : undefined}
              style={[styles.dot, { backgroundColor: machine.status === "online" ? "#6dd9a8" : "#7d879e" }]} />
            <Text numberOfLines={1} style={[styles.navText, { flex: 1 }]}>{machine.name}</Text>
            {machine.status !== "online" && <Text style={styles.offline}>{machine.status === "connecting" ? "连接中" : "离线"}</Text>}
          </Pressable>
          {machine.error && <Text numberOfLines={2} style={styles.machineError}>{machine.error}</Text>}
          {machine.updateRequired === "client" && <Button onPress={() => {close();updates();}}>检查客户端更新</Button>}
          {machine.snapshot?.chats?.some((chat) => chat.kind === "chat" && chat.projectId === internalTaskProjectId) &&
            <Pressable accessibilityRole="button" style={styles.navItem}
              onPress={() => changeScope({ machine: machine.key, project: internalTaskProjectId })}>
              <Text style={styles.navText}>未关联项目的会话</Text>
            </Pressable>}
          {machine.snapshot?.projects.map((project) => <SidebarProject key={project.id} project={project} count={counts.get(project.id) ?? 0}
            selected={scope?.machine === machine.key && scope.project === project.id}
            open={() => changeScope({ machine: machine.key, project: project.id })}
            remove={machine.status === "online" && machine.snapshot?.capabilities?.projectRemoval ? () => {
              close();
              remove({ machine: machine.key, project });
            } : undefined} />)}
        </View>)}
      </ScrollView>
      <View style={styles.railFooter}>
        <Slot name="sidebar.footer" value={nav} />
      </View>
    </View>
  </Slot>;
}

function SidebarProject({ project, count, selected, open, remove }: {
  project: Project; count: number; selected: boolean; open(): void; remove?(): void;
}) {
  return <ContextMenuButton accessibilityLabel={project.name} accessibilityState={{ selected }}
    {...(Platform.OS === "web" && selected ? { "aria-current": "page" } : {})}
    options={remove ? [{ label: "删除项目", run: remove, destructive: true }] : undefined}
    onPress={open} style={[styles.navProject, selected && styles.navCurrent]}>
    <ComposerIcon name="folder" size={15} color="#aea8fb" />
    <Text numberOfLines={2} style={styles.projectText}>{project.name}</Text>
    <Text style={styles.offline}>{count}</Text>
  </ContextMenuButton>;
}

export function RemoveProjectDialog({ project, close, remove }: { project: Project; close(): void; remove(): Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function confirm() {
    setBusy(true);
    setError(undefined);
    try { await remove(); close(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  }
  return <Dialog title="移除项目" close={() => { if (!busy) close(); }}>
    <Text style={styles.cardTitle}>{project.name}</Text>
    <Text selectable style={styles.cardDescription}>{project.path}</Text>
    <Text style={styles.cardDescription}>文件会保留。重新添加同一目录可恢复任务和会话。</Text>
    <ErrorText error={error} />
    <View style={styles.removeActions}>
      <Button disabled={busy} onPress={close}>取消</Button>
      <Button kind="primary" disabled={busy} onPress={() => void confirm()}>确认移除</Button>
    </View>
  </Dialog>;
}
