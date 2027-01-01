import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("panels", ["panels"], ({ panels }) => ({
  "plugin.list": () => panels.list(),
  "plugin.install": (input) => panels.install(input),
  "plugin.configure": (input) => panels.configure(input),
  "plugin.remove": (input) => panels.remove(input),
  "plugin.panel": (input) => panels.panel(input),
  "plugin.refresh": (input) => panels.refresh(input),
  "plugin.start": (input, _owner, signal) => panels.start(input, signal),
  "plugin.link": input => panels.link(input),
}));
