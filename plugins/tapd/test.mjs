import { test } from "node:test";
import assert from "node:assert/strict";
import { selectionFor, groupsFor } from "./client.mjs";
import { query, pages, inferOwner } from "./query.mjs";

const now = new Date("2026-12-17T17:00:00Z");
const settings = { workspace: "12", prompt: "Investigate" };
const bug = { id: "1069991863167620051", title: "标题", description: "<p>描述</p>", status: "new",
  current_owner: "tester;other;", iteration_id: "34" };
const iteration = { id: "34", name: "Sprint 34", startdate: "2026-12-18", enddate: "2026-12-18", status: "open" };

test("owner inference never guesses between co-owners", () => {
  assert.throws(() => inferOwner([bug]), /账号/);
  assert.equal(inferOwner([bug, { current_owner: "tester;" }]), "tester");
  assert.equal(inferOwner([]), "");
});

test("combines overlapping iterations in China time and syncs reassigned bugs outside the list", async () => {
  const result = await query({ settings, linkedKeys: ["12/123", "99/222"] }, async (name, args) => {
    if (name === "iterations_get") {
      assert.equal(args.startdate, "<2026-12-19");
      return [iteration, { ...iteration, id: "35", name: "Second" }, { ...iteration, id: "36", status: "done" },
        { ...iteration, id: "37", startdate: "2026-12-19" }];
    }
    if (name === "user_todo_bugs_get") return [bug, {current_owner:"tester"}];
    assert.equal(name, "bugs_get");
    if (args.id) {
      assert.equal(args.id, "123");
      return { data: [{ ...bug, id: "123", current_owner: "another", status: "closed" }] };
    }
    assert.equal(args.current_owner, "USER_OR<tester>");
    assert.equal(args.iteration_id, "34|35");
    return { data: [bug, { ...bug, id: "1", current_owner: "tester2" }, { ...bug, id: "2", iteration_id: "37" }] };
  }, now);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].key, "12/" + bug.id);
  assert.match(result.items[0].description, /描述/);
  assert.equal(result.items[1].hidden, true);
  assert.equal(result.items[1].status, "closed");
});

test("uses count and actual page size, refuses a repeated page", async () => {
  const rows = await pages(async (_, {page}) => ({ count: 2, data: [{ id: String(page) }] }), "bugs_get", {});
  assert.equal(rows.length, 2);
  await assert.rejects(pages(async () => ({ count: 2, data: [bug] }), "bugs_get", {}), /分页/);
});

test("no assigned bugs does not query all users", async () => {
  const result = await query({ settings, linkedKeys: [] }, async name => {
    assert.notEqual(name, "bugs_get");
    return name === "iterations_get" ? [iteration] : [];
  }, now);
  assert.deepEqual(result.items, []);
});

test("explicit iteration IDs are deduplicated and keep same-name sprints distinct", async () => {
  const longId = "1069991863167620052";
  const context = { settings: { ...settings, iteration: "34， " + longId + ",34", owner: "tester" }, linkedKeys: [] };
  const result = await query(context, async (name, args) => {
    if (name === "iterations_get") {
      assert.equal(args.id, "34|" + longId);
      assert.equal(args.startdate, undefined);
      return [iteration, { ...iteration, id: longId, status: "done" }];
    }
    assert.equal(name, "bugs_get");
    assert.equal(args.iteration_id, "34|" + longId);
    return [bug, { ...bug, id: "2", iteration_id: longId }, { ...bug, id: "3", iteration_id: "35" }];
  }, now);
  assert.deepEqual(result.data.iterationOptions.map(i => i.id), ["34", longId]);
  assert.deepEqual(result.items.map(i => i.data.iterationId), ["34", longId]);
  await assert.rejects(query(context, async () => [iteration], now), /找不到指定迭代/);
  context.settings.iteration = "34,invalid";
  await assert.rejects(query(context, assert.fail, now), /数字格式/);
});

test("iteration filters survive incomplete previews and same-name sprints", () => {
  const saved = { "12": ["41", "42"], "13": ["43"] };
  assert.deepEqual(selectionFor(saved, "12", new Map([["42", "Sprint"]]), true), ["42"]);
  assert.deepEqual(saved["12"], ["41", "42"]);
  assert.deepEqual(selectionFor(saved, "12", new Map([["41", "Sprint"], ["42", "Sprint"]]), false), ["41", "42"]);
  selectionFor(saved, "12", new Map([["42", "Sprint"]]), false);
  assert.deepEqual(saved, { "12": ["42"], "13": ["43"] });
  selectionFor(saved, "12", new Map(), false);
  assert.deepEqual(saved, { "13": ["43"] });
});

test("linked view keeps moved bugs and active excludes resolved bugs", () => {
  const items = [
    { key: "a", status: "resolved", data: { iterationId: "1" } },
    { key: "b", status: "closed", hidden: true, data: { iterationId: "2" } },
    { key: "c", status: "new", data: { iterationId: "1" } },
  ];
  const links = new Map([["b", "已完成"]]);
  const groups = groupsFor(items, new Set(), links);
  assert.deepEqual(groups["待处理"], [items[2]]);
  assert.deepEqual(groups["全部"], [items[0], items[2]]);
  assert.deepEqual(groups["已关联"], [items[1]]);
  assert.deepEqual(groupsFor(items, new Set(["1"]), links)["已关联"], []);
});
