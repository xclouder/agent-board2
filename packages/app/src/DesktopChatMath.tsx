import type { ReactNode } from "react";

export type DesktopChatMathProps = { expression: string; source: string; display?: boolean; complete?: boolean };

export function DesktopChatMath({ source }: DesktopChatMathProps): ReactNode { return source; }
