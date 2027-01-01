import type { Context } from "@deepseek-ai/cordis";
import { Pressable, Text, View } from "react-native";
import { ComposerIcon } from "../ComposerIcons";
import { SidebarAction } from "../SidebarAction";
import { styles } from "../WorkbenchUI";
import { palette, stageStyle, taskDisplayStage } from "../ui";
import { visibleBoardTasks } from "../teamNavigation";
import { useLayout } from "./LayoutContext";
import { themes, docks, type Dock } from "./layout";
import type { Frame, Navigation, Props } from "./slots";
import type { Page } from "./runtime";

export function NavItem({ label, icon, selected, onPress }: {
  label: string; icon: Page["icon"]; selected: boolean; onPress(): void;
}) {
  const { config } = useLayout();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected }}
    onPress={onPress} style={[styles.navItem, selected && styles.navCurrent,
      selected && config.accent !== palette.accent && { backgroundColor: config.accent }]}>
    <ComposerIcon name={icon} color={selected ? "#fff" : "#b7b2ff"} />
    <Text numberOfLines={1} style={[styles.navText, { flex: 1, fontSize: config.font }]}>{label}</Text>
  </Pressable>;
}

export function installNavigation({ slots, clientUI }: Context) {
  for (const command of clientUI.commands.values()) {
    const place = command.slot === "home" ? "sidebar.items" : command.slot === "projects" ? "sidebar.projects" : "sidebar.footer";
    slots.register(place, {
      id: command.id === "board" ? "home" : command.id, label: command.label, fixed: command.id === "settings",
      component: ({ actions, home }: Navigation) => {
        const onPress = () => command.run(actions);
        if (command.slot === "home") return <NavItem label={command.label} icon={command.icon} selected={home} onPress={onPress} />;
        if (command.slot === "quick") return <Pressable accessibilityRole="button" accessibilityLabel={command.label}
          onPress={onPress} style={({ pressed }) => [styles.askButton, pressed && { backgroundColor: palette.dark2 }]}>
          <ComposerIcon name={command.icon} size={18} color={palette.onDark} />
          <Text style={styles.navText}>{command.label}</Text>
        </Pressable>;
        return <SidebarAction icon={command.icon} label={command.label} onPress={onPress} />;
      },
    });
  }
  for (const page of clientUI.pages.values()) {
    slots.register("sidebar.items", { id: page.id, label: page.label, order: 10,
      component: nav => <NavItem label={page.label} selected={nav.page === page.id}
        icon={page.icon} onPress={() => nav.actions.page(page.id)} /> });
  }
  for (const page of clientUI.settings.values()) {
    slots.register("settings.pages", { id: page.id, label: page.label, key: page.id, component: page.View, priority: -100 });
  }
}

export function OutlineInput({ children }: Props<"composer.input">) {
  const { config } = useLayout();
  return <View style={{ borderWidth: 1.5, borderColor: config.accent, borderRadius: 10, padding: config.spacing / 2 }}>
    {children}
  </View>;
}

export function Bubble({ children, entry }: Props<"message.wrap">) {
  const { config } = useLayout();
  return <View style={{ borderRadius: 14, borderWidth: 1, padding: config.spacing / 2, marginVertical: 4,
    borderColor: entry.role === "user" ? config.accent : palette.edge, backgroundColor: themes[config.theme].paper }}>
    {children}
  </View>;
}

function Summary({ fleet, machine, project, compact, dock }: Frame & { dock: Dock }) {
  const { config } = useLayout();
  const rows = fleet.machines.filter(m => !machine || m.key === machine.key)
    .flatMap(m => visibleBoardTasks(m)).filter(task => !project || task.projectId === project.id);
  const side = dock !== "bottom";
  if (side && compact) return null;
  return <View style={{ flexDirection: side ? "column" : "row", width: side ? config.dockWidth : undefined,
    gap: config.spacing, flexWrap: side ? "nowrap" : "wrap", padding: config.spacing, borderColor: palette.edge, borderWidth: 1,
    backgroundColor: themes[config.theme].paper }}>
    <Text style={{ fontWeight: "700", color: config.accent, fontSize: config.font }}>任务概览</Text>
    {(["todo", "running", "waiting", "review", "done"] as const).map(stage =>
      <Text key={stage} style={{ color: palette.secondary, fontSize: config.font }}>
        {stageStyle[stage].title} {rows.filter(t => taskDisplayStage(t) === stage).length}
      </Text>)}
  </View>;
}

export function installShell(ctx: Context) {
  for (const dock of docks) {
    ctx.slots.register(`layout.${dock}`, { id: "summary", label: "任务概览", hidden: true,
      component: props => <Summary {...props} dock={dock} /> });
  }
}
