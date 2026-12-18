import { expect, test } from "vitest";
import { teamCoverage } from "@agentboard2/protocol";
import { assess, validateContract } from "../packages/daemon/src/team-quality";

const task = { providerId: "codex", title: "Build", instruction: "Implement", write: true, needs: [],
  kind: "implementation" as const, acceptance: "works", scope: "./src/**", exclude: "src/private", verify: "npm test" };
const report = (extra = {}) => "[TEAM_RESULT] " + JSON.stringify({
  verdict: "pass", checks: [{ pass: true, evidence: "1 passed" }], commands: ["npm test"],
  paths: ["src/index.ts"], findings: [], ...extra,
});

test("team coverage only counts current accepted evidence", () => {
  const accepted = { ...task, coverage: "login", submitted: true, verdict: "pass" };
  expect(teamCoverage("login\nlogout", [accepted, { ...accepted, removed: true, coverage: "logout" }]))
    .toEqual([{ item: "login", tasks: [1], passed: true }, { item: "logout", tasks: [], passed: false }]);
  expect(teamCoverage("login", [accepted, { ...accepted, submitted: false }])[0].passed).toBe(false);
});

test("team quality requires evidence, command coverage and safe scope", () => {
  validateContract(task);
  expect(assess(task, report()).pass).toBe(true);
  for (const path of ["src/.env.local", "src/.git/config", "src/private/file", "src/./private/file", "src//private/file", "src/../other", "src2/file", "C:/src/file"]) {
    expect(assess(task, report({ paths: [path] })).pass).toBe(false);
  }
  for (const extra of [{ checks: [] }, { commands: [] }, { findings: ["broken"] }, { checks: [{ pass: true, evidence: " " }] }])
    expect(assess(task, report(extra)).pass).toBe(false);
  expect(assess({ ...task, write: false }, report()).pass).toBe(false);
  expect(() => validateContract({ ...task, scope: "../src" })).toThrow();
});
