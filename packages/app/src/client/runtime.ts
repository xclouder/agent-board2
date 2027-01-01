import { Slots, type SlotName, type Declarations } from "./slots";
import { Context, type Plugin } from "@deepseek-ai/cordis";
import type { ComponentType, ComponentProps } from "react";
import type { Task } from "@agentboard2/protocol";
import type { ComposerIcon } from "../ComposerIcons";
import type { SettingsItem } from "../SettingsPanel";
import type { useFleet } from "../useFleet";

export type Fleet = ReturnType<typeof useFleet>;
export interface PageProps {
  fleet: Fleet;
  compact: boolean;
  openChat(machine: string, task: Pick<Task, "projectId" | "id">): void;
}
export interface Page {
  id: string;
  label: string;
  icon: ComponentProps<typeof ComposerIcon>["name"];
  View: ComponentType<PageProps>;
}
export interface Actions {
  board(): void;
  page(id: string): void;
  settings(): void;
  ask(): void;
  task(): void;
  project(): void;
  devices(): void;
}
export interface Command {
  slot: "home" | "projects" | "footer" | "quick";
  id: string;
  label: string;
  icon: Page["icon"];
  run(actions: Actions): void;
}

// Contributions live on the fiber that registered them, including nested plugins.
export class ClientRegistry {
  readonly settings = new Map<string, SettingsItem>();
  readonly pages = new Map<string, Page>();
  readonly commands = new Map<string, Command>();

  add<T extends { id: string }>(ctx: Context, slot: Map<string, T>, item: T) {
    if (slot.has(item.id)) throw Error("重复的客户端入口 " + item.id);
    ctx.effect(() => {
      slot.set(item.id, item);
      return () => { slot.delete(item.id); };
    });
  }
}

declare module "@deepseek-ai/cordis" {
  interface Context { clientUI: ClientRegistry }
}

interface Contributions {
  declares?: Declarations;
  requires?: string[];
  settings?: SettingsItem[];
  pages?: Page[];
  commands?: Command[];
  setup?(ctx: Context): void | Promise<void>;
}

export function feature<const N extends string, S extends object>(name: N, services: S, options: Contributions = {}) {
  return {
    name, services,
    inject: ["clientUI", "slots", ...(options.requires ?? []).map(key => "ui:" + key)],
    async apply(ctx: Context) {
      ctx.provide("ui:" + name, services);
      const ui = ctx.clientUI;
      for (const [key, [kind, label]] of Object.entries(options.declares ?? {})) ctx.slots.declare(key as SlotName, kind, label);
      for (const item of options.settings ?? []) ui.add(ctx, ui.settings, item);
      for (const page of options.pages ?? []) ui.add(ctx, ui.pages, page);
      for (const command of options.commands ?? []) ui.add(ctx, ui.commands, command);
      await options.setup?.(ctx);
    },
  } satisfies Plugin.Object & { name: N; services: S };
}

export interface ClientGraph {
  ctx: Context;
  ui: ClientRegistry;
  slots: Slots;
  names: string[];
  revision: number;
}

// Build away from the visible React tree. An invalid update never publishes a
// half-populated navigation bar or disposes the currently running services.
export class ClientRuntime {
  private ticket = 0;
  private active?: ClientGraph;
  private listeners = new Set<() => void>();
  snapshot = () => this.active;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };

  async replace(plugins: readonly Plugin[]) {
    const ticket = ++this.ticket;
    const ctx = new Context();
    const names: string[] = [];
    const ui = new ClientRegistry();
    try {
      new Slots(ctx);
      ctx.provide("clientUI", ui);
      for (const plugin of plugins) {
        const fiber = await ctx.plugin(plugin);
        if (fiber.signal.aborted) throw Error("客户端插件缺少依赖 " + fiber.name);
        if (names.includes(fiber.name)) throw Error("重复的客户端插件 " + fiber.name);
        names.push(fiber.name);
      }
    } catch (error) {
      await ctx.fiber.dispose();
      throw error;
    }
    if (ticket !== this.ticket) return ctx.fiber.dispose();
    const previous = this.active;
    this.active = { ctx, names, ui, slots: ctx.slots, revision: (previous?.revision ?? 0) + 1 };
    for (const notify of this.listeners) notify();
    await previous?.ctx.fiber.dispose();
  }

  async dispose() {
    this.ticket++;
    const graph = this.active;
    this.active = undefined;
    await graph?.ctx.fiber.dispose();
  }
}
