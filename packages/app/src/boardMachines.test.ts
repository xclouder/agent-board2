import { expect, test } from "vitest";
import { boardMachines } from "./boardMachines";

const a = { key: "owner:a", status: "online" };
const b = { key: "owner:b", status: "online" };
const local = { key: "local", status: "online" };

test("an online local host takes precedence over the account preference", () => {
  expect(boardMachines([a, b, local], "b")).toEqual([local, a, b]);
});

test("remote clients prefer the configured host, falling back to the original online order", () => {
  expect(boardMachines([a, b], "b")).toEqual([b, a]);
  expect(boardMachines([a, b, { ...local, status: "offline" }], "b")).toEqual([b, a]);
  expect(boardMachines([a, { ...b, status: "offline" }], "b")).toEqual([a]);
  expect(boardMachines([a, b], null)).toEqual([a, b]);
  expect(boardMachines([], "b")).toEqual([]);
});
