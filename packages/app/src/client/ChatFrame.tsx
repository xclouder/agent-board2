import { createContext, useState, type ReactNode } from "react";
import { View, useWindowDimensions } from "react-native";
import type { Conversation } from "./slots";
import { TaskSource } from "../PanelPlugins";
import { Slot, useEntries } from "./Slot";
import { useLayout } from "./LayoutContext";

export const ChatDock = createContext({ open: false, toggle: () => {} });

export function ChatFrame({ task, machine, children }: Conversation & { children: ReactNode }) {
  const { config } = useLayout();
  const { width } = useWindowDimensions();
  const [expanded, setExpanded] = useState(false);
  const location = width < 960 ? "bottom" : config.positions["workspace.panels"] ?? "right";
  const value = { task, machine };
  const headers = useEntries("chat.header");
  const fallback = task.source && (machine.key !== "local" || !headers.some(e => e.id === task.source?.pluginId));
  return <ChatDock.Provider value={{ open: expanded, toggle: () => setExpanded(!expanded) }}>
    {fallback && <TaskSource task={task} />}
    <Slot name="chat.header" value={value} />
    <View style={{ flex: 1, minWidth: 0, minHeight: 0,
      flexDirection: location === "bottom" ? "column" : location === "left" ? "row-reverse" : "row" }}>
      <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <Slot name="chat.view" entryKey={task.kind ?? "task"} value={value}>{children}</Slot>
      </View>
      <Slot name="workspace.panels" value={value} />
    </View>
  </ChatDock.Provider>;
}
