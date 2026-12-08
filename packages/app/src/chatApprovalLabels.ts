import type { ApprovalOptionKind } from "@agentboard2/protocol";

export const approvalKindLabel: Record<ApprovalOptionKind, string> = {
  allow_once: "仅本次允许",
  allow_always: "始终允许",
  reject_once: "仅本次拒绝",
  reject_always: "始终拒绝",
};
