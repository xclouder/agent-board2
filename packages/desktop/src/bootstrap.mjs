if (process.argv.includes("--agentboard2-browser-worker")) {
  if (!process.connected) process.exit(1);
  await import("./chat-browser-worker.mjs");
} else {
  await import("./main.mjs");
}
