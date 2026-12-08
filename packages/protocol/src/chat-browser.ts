import { z } from "zod";

const pageId = z.string().uuid();
const url = z.string().min(1).max(8192);
const width = z.number().int().min(240).max(1600);
const height = z.number().int().min(160).max(1000);
const modifiers = z.number().int().min(0).max(15);
const mouse = {
  x: z.number().min(0).max(1600), y: z.number().min(0).max(1000), modifiers,
  buttons: z.number().int().min(0).max(7),
};
const input = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pointer"), ...mouse, type: z.enum(["mouseMoved", "mousePressed", "mouseReleased"]),
    button: z.enum(["none", "left", "right", "middle"]), clickCount: z.number().int().min(0).max(3) }),
  z.object({ kind: z.literal("wheel"), ...mouse, deltaX: z.number().min(-2000).max(2000), deltaY: z.number().min(-2000).max(2000) }),
  z.object({ kind: z.literal("key"), type: z.enum(["keyDown", "keyUp"]), key: z.string().min(1).max(40),
    code: z.string().max(40), modifiers, repeat: z.boolean(), keyCode: z.number().int().min(0).max(255),
    text: z.string().max(12).optional() }),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(16_384) }),
]);

export const chatBrowserRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), taskId: z.string().min(1).max(256), url, width, height }),
  z.object({ action: z.literal("close"), pageId }),
  z.object({ action: z.literal("frame"), pageId, after: z.number().int().nonnegative() }),
  z.object({ action: z.literal("navigate"), pageId, url }),
  z.object({ action: z.literal("command"), pageId, command: z.enum(["back", "forward", "reload", "stop"]) }),
  z.object({ action: z.literal("resize"), pageId, width, height }),
  z.object({ action: z.literal("input"), pageId, input: z.array(input).min(1).max(32) }),
]);

export type ChatBrowserRequest = z.infer<typeof chatBrowserRequest>;
export type ChatBrowserInput = z.infer<typeof input>;
export type ChatBrowserFrame = {
  sequence: number; image?: string; imageType?: "png" | "jpeg"; width: number; height: number;
  url: string; title: string; loading: boolean; back: boolean; forward: boolean;
  error?: string; popup?: { url: string; id: number };
};
export type ChatBrowserResult = { pageId?: string; frame?: ChatBrowserFrame };
