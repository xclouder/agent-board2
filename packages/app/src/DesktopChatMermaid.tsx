import type { ReactNode } from "react";

export type DesktopChatMermaidProps = { source: string; streaming?: boolean; fallback: ReactNode };

export function DesktopChatMermaid({ fallback }: DesktopChatMermaidProps): ReactNode { return fallback; }
