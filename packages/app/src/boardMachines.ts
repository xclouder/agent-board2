export function boardMachines<T extends { key: string; status: string }>(
  machines: readonly T[], preferredHostId?: string | null,
) {
  const online = machines.filter(machine => machine.status === "online");
  const first = online.find(machine => machine.key === "local")
    ?? (preferredHostId && online.find(machine => machine.key === "owner:" + preferredHostId));
  return first && first !== online[0] ? [first, ...online.filter(machine => machine !== first)] : online;
}
