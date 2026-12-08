import type { ReactNode } from "react";
import { ComposerIcon, ComposerIconButton } from "./ComposerIcons";
import { palette } from "./ui";

export function DesktopChatToast({ title, detail, icon, closeLabel, close, children }: {
  title: string; detail?: string; icon: Parameters<typeof ComposerIcon>[0]["name"];
  closeLabel: string; close(): void; children?: ReactNode;
}) {
  return require("react-dom").createPortal(<div role="status" style={{
    position: "fixed", zIndex: 1000, bottom: 40, right: 16, display: "flex", alignItems: "flex-start", gap: 10,
    width: "min(416px, calc(100vw - 32px))", boxSizing: "border-box", padding: "13px 14px", background: palette.paper,
    border: `1px solid ${palette.edge}`, borderRadius: 8, boxShadow: "0 4px 16px #17213820", color: palette.ink, fontSize: 13,
  }}>
    <ComposerIcon name={icon} size={16} />
    <div style={{ display: "flex", flexDirection: "column", gap: detail ? 4 : 8, alignItems: "flex-start", minWidth: 0, flex: 1 }}>
      <span title={title} style={{ maxWidth: "100%", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis",
        fontWeight: detail ? 600 : undefined }}>{title}</span>
      {detail && <span style={{ overflowWrap: "anywhere", color: palette.secondary }}>{detail}</span>}
      {children}
    </div>
    <ComposerIconButton compact icon="close" label={closeLabel} onPress={close} />
  </div>, document.body);
}
