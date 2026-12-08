import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { fileConversations } from "./file-history.js";

test("deep file history ranks the whole directory and opens a record beyond the old inventory limit", async () => {
  const root = mkdtempSync(join(tmpdir(), "ab2-depth-files-"));
  try {
    const cwd = join(root, "workspace");
    const config = join(root, "agent");
    const bucket = cwd.replace(/[/\\:]+/gu, "-").replace(/-+/gu, "-").replace(/^-|-$/gu, "");
    const entries = join(config, "projects", bucket);
    mkdirSync(cwd);
    mkdirSync(entries, { recursive: true });
    const count = 613;
    for (let index = 0; index < count; index++) {
      const id = `session-${String(index).padStart(3, "0")}`;
      const path = join(entries, id + ".jsonl");
      const mtime = new Date(1_700_000_000_000 + index * 1000);
      writeFileSync(path, JSON.stringify({
        sessionId: id, cwd, type: "user", timestamp: mtime.toISOString(),
        message: { role: "user", content: `Question ${index}` },
      }) + "\n");
      utimesSync(path, mtime, mtime);
    }
    const launch = { cwd, command: process.execPath, args: [], env: { CODEBUDDY_CONFIG_DIR: config } };
    const limited = await fileConversations(launch, "codebuddy", undefined, false, { limit: 500 });
    expect(limited.conversations).toHaveLength(500);
    expect(limited.conversations[0]).toMatchObject({ id: "session-612", titleFromPreview: true });
    const all = await fileConversations(launch, "codebuddy", undefined, false, { limit: Infinity });
    expect(all.conversations).toHaveLength(count);
    expect(all.conversations.at(-1)?.id).toBe("session-000");
    const prior = await fileConversations(launch, "codebuddy", "session-000");
    expect(prior.history?.[0]?.text).toBe("Question 0");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
