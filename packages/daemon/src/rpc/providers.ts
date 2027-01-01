import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("providers", ["board"], ({ board }) => ({
  "provider.set": (input) => board.setProvider(input),
  "provider.detect": (input) => board.detect(input.providerId),
  "provider.usage": (input, _owner, signal) =>
    board.planUsage(input.providerId, signal),
  "provider.models": ({ providerId, refresh }, _owner, signal) => board.listModels(providerId, signal, refresh),
  "provider.default": (input) => board.setDefault(input.providerId),
  "provider.defaults": (input) => board.setProviderDefaults(input),
  "provider.environment": (input) => board.setProviderEnvironment(input),
  "provider.accounts": (input) => board.accountStatus(input),
  "provider.account.add": (input) => board.accountAdd(input),
  "provider.account.select": (input) => board.accountSelect(input),
  "provider.account.remove": (input) => board.accountRemove(input),
  "provider.account.rename": (input) => board.accountRename(input),
  "provider.antigravity.auth": (_input, owner) => board.antigravity.status(owner),
  "provider.antigravity.configure": (input, owner) =>
    board.antigravity.configure(owner, input),
  "provider.antigravity.login": (_input, owner, signal) => board.startAntigravityLogin(owner, signal),
  "provider.antigravity.answer": (input, owner) => {
    const { flowId, answer } = input;
    return board.antigravity.answer(owner, flowId, answer);
  },
  "provider.antigravity.cancel": (input, owner) => {
    const { flowId } = input;
    return board.antigravity.cancel(owner, flowId);
  },
  "quick.ask": (input, _owner, signal) =>
    board.quickAsk(input, signal),
}));
