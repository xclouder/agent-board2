import { runDaemon } from "./index.js";

runDaemon().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
