import { expect, test } from "vitest";
import { errorAfterTeamRefresh } from "./teamRefresh";

test("a successful team refresh clears stale daemon timeouts", () => {
  expect(errorAfterTeamRefresh("Daemon request timed out")).toBeUndefined();
  expect(errorAfterTeamRefresh("Daemon connection timed out")).toBeUndefined();
});

test("a successful team refresh preserves other errors", () => {
  for (const error of ["本机草稿保存失败", "审批失败", "Other request timed out", undefined]) {
    expect(errorAfterTeamRefresh(error)).toBe(error);
  }
});
