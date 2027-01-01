import { Service, type Context } from "@deepseek-ai/cordis";
import type { ComponentType, ReactNode } from "react";
import type { Task, Project } from "@agentboard2/protocol";
import type { Actions, Fleet } from "./runtime";
import type { MobileChatMessage } from "../mobileChatTurns";
import type { usePanelPlugins } from "../PanelPlugins";
import type { SettingsViewProps } from "../SettingsPanel";
import type { Machine } from "../useFleet";
import type { Card } from "../TaskBoard";
import type { TaskDisplayStage } from "../ui";

export type Kind = "single" | "list" | "keyed" | "chain" | "hoc";
export interface Navigation {
  actions: Actions; page?: string; home: boolean; compact: boolean;
}
export interface Frame {
  fleet: Fleet; compact: boolean; actions: Actions; project?: Project; machine?: Machine;
}
export interface Conversation { task: Task; machine: Machine }
export interface Composer extends Conversation { insert(text: string): void; disabled: boolean }
export interface MessageView extends Conversation { entry: MobileChatMessage; agentForms: boolean; quote(text: string): void }
export interface TaskView extends Card { active: boolean; toggleKey(): void; open(): void; finish(): void; act(kind: "edit" | "delete"): void; dense: boolean }

// Plugins can augment this interface with their own child slots.
export interface SlotProps {
  root: { quick: boolean };
  "layout.main": Frame;
  "layout.left": Frame;
  "layout.right": Frame;
  "layout.bottom": Frame;
  "layout.overlay": Frame;
  sidebar: Navigation;
  "sidebar.header": Navigation;
  "sidebar.items": Navigation;
  "sidebar.projects": Navigation;
  "sidebar.footer": Navigation;
  "board.toolbar": { compact: boolean; filter: string; setFilter(text: string): void; create(): void };
  "board.column": { stage: TaskDisplayStage; items: Card[] };
  "board.card": TaskView;
  "task.badges": Card;
  "task.actions": TaskView;
  "task.contextMenu": TaskView & { close(): void; team?: () => void; canFinish: boolean };
  "chat.header": Conversation;
  "chat.tabs": { project: Project; machine: Machine };
  "chat.view": Conversation;
  "message.content": MessageView;
  "message.wrap": MessageView;
  "message.footer": MessageView;
  "message.actions": MessageView;
  "composer.input": Composer & { text: string; change(text: string): void; submit(): void };
  "composer.toolbar": Composer & { attachment: ReactNode };
  "composer.actions": Composer;
  "workspace.panels": Conversation;
  "workspace.statusBar": Conversation & { footer: ReactNode };
  "settings.pages": SettingsViewProps;
  "settings.sections": { plugins: ReturnType<typeof usePanelPlugins>; section: string; fleet: Fleet; select(section: string): void };
}

export type SlotName = Extract<keyof SlotProps, string>;
export type Props<K extends SlotName> = SlotProps[K] & { children?: ReactNode };
export interface Entry<K extends SlotName> {
  id: string;
  label?: string;
  priority?: number;
  order?: number;
  key?: string;
  fixed?: boolean;
  hidden?: boolean;
  component: ComponentType<Props<K>>;
  select?(value: SlotProps[K]): boolean;
}
export type Definition = { kind: Kind; label: string };
export type Declarations = Partial<Record<SlotName, readonly [Kind, string]>>;
type Row = Pick<Entry<SlotName>, "id" | "label" | "key" | "priority" | "order" | "fixed" | "hidden">;
export interface CatalogItem extends Definition {
  name: SlotName;
  entries: readonly Row[];
}
type Region = Definition & { entries: readonly Entry<SlotName>[] };
const empty: never[] = [];
const valid = /^[a-zA-Z][\w./:-]{0,199}$/;

declare module "@deepseek-ai/cordis" {
  interface Context { slots: Slots }
}

export class Slots extends Service {
  private regions = new Map<SlotName, Region>();
  private listeners = new Set<() => void>();
  private catalog: CatalogItem[] = [];

  constructor(ctx: Context) {
    super(ctx, "slots");
    this.declare("root", "single", "应用外壳");
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  snapshot = () => this.catalog;
  private publish() {
    this.catalog = Array.from(this.regions, ([name, region]) => ({ name, ...region }));
    for (const notify of this.listeners) notify();
  }
  entries<K extends SlotName>(name: K): readonly Entry<K>[] {
    return (this.regions.get(name)?.entries ?? empty) as readonly Entry<K>[];
  }
  kind(name: SlotName) { return this.regions.get(name)?.kind; }

  declare(name: SlotName, kind: Kind, label: string) {
    if (!valid.test(name) || this.regions.has(name)) throw Error("无效或重复的插槽 " + name);
    const region: Region = { kind, label, entries: [] };
    this.ctx.effect(() => {
      this.regions.set(name, region);
      this.publish();
      return () => { this.regions.delete(name); this.publish(); };
    });
    this.ctx.provide("region:" + name, region);
  }

  // Cordis binds this.ctx to the caller. When an owner is reloaded, inject
  // disposes the old registrations and runs the callback for the new owner.
  inject(name: SlotName, setup: (ctx: Context) => void) {
    return this.ctx.inject(["region:" + name], setup);
  }

  register<K extends SlotName>(name: K, entry: Entry<K>) {
    const region = this.regions.get(name);
    if (!region) throw Error("未声明的插槽 " + name);
    if (!valid.test(entry.id) || region.entries.some(e => e.id === entry.id)) throw Error("无效或重复的界面入口 " + entry.id);
    if (region.kind === "keyed" && !entry.key) throw Error("缺少界面键 " + name);
    if (region.kind === "chain" && !entry.select) throw Error("缺少匹配函数 " + name);
    const row = entry as Entry<SlotName>;
    return this.ctx.effect(() => {
      region.entries = [...region.entries, row];
      this.publish();
      return () => {
        region.entries = region.entries.filter(e => e !== row);
        this.publish();
      };
    });
  }
}

export interface Rules {
  hidden: string[];
  shown: string[];
  order: Record<string, string[]>;
  picks: Record<string, string>;
}
export function resolveEntries<K extends SlotName>(name: K, kind: Kind, entries: readonly Entry<K>[],
  rules: Rules, value: SlotProps[K], key?: string) {
  const order = rules.order[name] ?? [];
  const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
  const pick = rules.picks[name];
  const result = entries.filter(e => {
    const id = name + "/" + e.id;
    if (!e.fixed && (rules.hidden.includes(id) || (e.hidden && !rules.shown.includes(id)))) return false;
    if (kind === "keyed" && e.key !== key) return false;
    try { return !e.select || e.select(value); } catch { return false; }
  });
  if (kind === "list" || kind === "hoc") {
    return result.sort((a, b) => rank(a.id) - rank(b.id) || (a.order ?? 0) - (b.order ?? 0));
  }
  return result.sort((a, b) => (kind === "chain" ? rank(a.id) - rank(b.id) : 0) || Number(b.id === pick) - Number(a.id === pick)
    || (b.priority ?? 0) - (a.priority ?? 0)).slice(0, 1);
}
