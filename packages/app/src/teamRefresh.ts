// A successful poll confirms connectivity, but doesn't resolve validation or action errors.
export function errorAfterTeamRefresh(error: string | undefined) {
  return error === "Daemon request timed out" || error === "Daemon connection timed out"
    ? undefined
    : error;
}
