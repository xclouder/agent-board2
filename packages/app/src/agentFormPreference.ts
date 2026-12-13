import { useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

const key = "agentboard2:agent-forms";
const listeners = new Set<() => void>();
let enabled = true;
let touched = false;
let writes = Promise.resolve();
void AsyncStorage.getItem(key).then(value => {
  if (!touched && value === "off") {
    enabled = false;
    for (const listener of listeners) listener();
  }
}).catch(() => {});

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAgentForms() {
  return useSyncExternalStore(subscribe, () => enabled);
}

export function setAgentForms(value: boolean) {
  enabled = value;
  touched = true;
  writes = writes.then(() => AsyncStorage.setItem(key, value ? "on" : "off")).catch(() => {});
  for (const listener of listeners) listener();
}
