import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Store, type StoredTask } from "../packages/daemon/src/store.js";

let home: string;
let store: Store;
let db: DatabaseSync;

function entry(id: string): StoredTask {
  const at = "2026-12-29T10:22:00.000Z";
  return {
    task: { id, title: id, projectId: "project", cwd: home, description: "", stage: "running",
      active: false, createdAt: at, updatedAt: at },
    messages: [0, 1, 2].map(index => ({ id: id + index, at, role: "assistant", text: "row " + index })),
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agentboard2-store-"));
  store = new Store(home);
  store.update(state => state.tasks.push(entry("a"), entry("b")));
  db = new DatabaseSync(join(home, "board.db"));
});

afterEach(() => {
  db.close();
  store.close();
  rmSync(home, { recursive: true, force: true });
});

test("metadata updates preserve history identity and return usable committed records", () => {
  const before = store.state;
  const updated = store.update(state => {
    state.tasks[0].task.title = "new";
    return state.tasks[0];
  });
  expect(updated).toBe(store.state.tasks[0]);
  expect(updated.task.title).toBe("new");
  expect(before.tasks[0].task.title).toBe("a");
  expect(updated.messages).toBe(before.tasks[0].messages);
  expect(store.state.tasks[1]).toBe(before.tasks[1]);
  const selection = store.update(state => state.tasks.map(row => row.task));
  expect(structuredClone(selection)).toEqual(store.state.tasks.map(row => row.task));
});

test("message edits persist only changed rows, including multiple edits and an append", () => {
  db.exec(`
    CREATE TRIGGER forbid_board BEFORE INSERT ON board BEGIN SELECT RAISE(ABORT, 'rewrote board'); END;
    CREATE TRIGGER forbid_message BEFORE UPDATE ON messages WHEN old.task_id = 'b' OR old.sequence = 1
      BEGIN SELECT RAISE(ABORT, 'rewrote unchanged message'); END;
  `);
  const before = store.state.tasks[0].messages;
  const messages = store.update(state => {
    const rows = state.tasks[0].messages;
    rows[0].nativeTurnId = "turn";
    rows[2].text = "edited";
    rows.push({ ...rows[2], id: "a3" });
    return rows;
  });
  expect(messages[1]).toBe(before[1]);
  expect(before[0].nativeTurnId).toBeUndefined();
  expect(before[2].text).toBe("row 2");
  expect(before).toHaveLength(3);
  store.close();
  store = new Store(home);
  expect(store.state.tasks[0].messages).toEqual(messages);
});

test("late worker rows stay in the original turn across restart and cannot resurrect a removed turn", () => {
  const [opener, worker, next] = store.update(state => {
    const rows = state.tasks[0].messages;
    rows[0].nativeTurnId = rows[1].nativeTurnId = "first";
    rows[2].nativeTurnId = "next";
    return rows;
  });
  const updates = new Map([
    ["late", { ...worker, id: "late" }],
    [worker.id, { ...worker, text: "done" }],
  ]);
  expect(store.persistWorkerRows("a", opener.id, "first", updates)).toBe(1);
  store.close();
  store = new Store(home);
  expect(store.state.tasks[0].messages).toEqual([opener, updates.get(worker.id), updates.get("late"), next]);
  store.update(state => { state.tasks[0].messages = [next]; });
  expect(store.persistWorkerRows("a", opener.id, "first", updates)).toBeUndefined();
  expect(store.state.tasks[0].messages).toEqual([next]);
});

test("mutation errors and SQLite failures leave memory and disk at the previous commit", () => {
  const before = store.state;
  const snapshot = structuredClone(before);
  expect(() => store.update(state => {
    state.tasks[0].messages[0].text = "discard";
    throw new Error("cancel");
  })).toThrow("cancel");
  db.exec("CREATE TRIGGER fail_write BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'failed insert'); END");
  expect(() => store.update(state => {
    state.tasks[0].task.title = "discard";
    state.tasks[0].messages.splice(0, 1);
  })).toThrow("failed insert");
  expect(store.state).toBe(before);
  expect(store.state).toEqual(snapshot);
  store.close();
  store = new Store(home);
  expect(store.state).toEqual(snapshot);
});
