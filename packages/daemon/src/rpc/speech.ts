import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("speech", ["dictation", "cleanup"], ({ dictation, cleanup }) => ({
  "speech.configure": (input) => dictation.configure(input),
  "speech.download": (input) => dictation.download(input.modelId),
  "speech.record.append": (input, owner) => dictation.append(owner, input),
  "speech.record.cancel": (input, owner) => dictation.cancel(owner, input.id),
  "speech.cleanup.settings": (input) => cleanup.settings(input.providerId),
  "speech.cleanup.configure": (input) => cleanup.configure(input),
  "speech.cleanup.run": (input, owner, signal) =>
    cleanup.run(owner, input, signal),
  "speech.cleanup.cancel": (input, owner) => cleanup.cancel(owner, input.id),
}));
