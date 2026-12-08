import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function writeAcpTranscriptFixture(provider, profile, cwd, id, body) {
  const save = (path, records) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, records.map((record) => JSON.stringify(record)).join("\n") + "\n");
  };
  const opening = "Original CLI request from the transcript";
  if (provider === "cursor") {
    const transcript = join(profile, "projects", "workspace-key", "agent-transcripts", id, id + ".jsonl");
    const metadata = join(profile, "chats", "workspace-hash", id, "meta.json");
    save(metadata, [{ cwd }]);
    save(transcript, [
      { role: "user", message: { content: [{ type: "text", text: opening }] } },
      { role: "tool", content: "Ignored output marker 风筝" },
      { role: "assistant", message: { content: [{ type: "text", text: body }] } },
    ]);
    return { opening, metadata, transcript, env: { CURSOR_CONFIG_DIR: profile } };
  }
  const app = join(profile, "antigravity-cli");
  const logs = join(app, "brain", id, ".system_generated", "logs", "chunks", "transcript_full");
  const metadata = join(app, "conversations", id + ".meta");
  save(metadata, [{ cwd }]);
  save(join(logs, "chunk_2.jsonl"), [
    { source: "USER_EXPLICIT", type: "USER_INPUT", content: `<USER_REQUEST>${opening}</USER_REQUEST>` },
    { source: "TOOL", type: "RESULT", content: "Ignored output marker 风筝" },
  ]);
  save(join(logs, "chunk_10.jsonl"), [
    { source: "MODEL", type: "PLANNER_RESPONSE", content: body },
  ]);
  return { opening, metadata, env: { GEMINI_HOME: profile } };
}
