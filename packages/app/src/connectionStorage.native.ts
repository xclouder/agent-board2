import * as SecureStore from "expo-secure-store";
import type { RelayGroupSession, RelayPairing } from "@agentboard2/protocol";
import type { DesktopBridge } from "./connectionStorage";

const key = "agentboard2.relay-connections";
const groupsKey = "agentboard2.relay-groups";

export const desktopBridge: DesktopBridge | undefined = undefined;

export function readStoredPairs(): Promise<string | null> {
  return SecureStore.getItemAsync(key);
}

export function writeStoredPairs(pairs: RelayPairing[]): Promise<void> {
  return SecureStore.setItemAsync(key, JSON.stringify(pairs));
}

export function readStoredGroups(): Promise<string | null> {
  return SecureStore.getItemAsync(groupsKey);
}

export function writeStoredGroups(groups: RelayGroupSession[]): Promise<void> {
  return SecureStore.setItemAsync(groupsKey, JSON.stringify(groups));
}

export async function accountStorage(value?:string|null){
  const key="agentboard2.account";
  if(value===null){await SecureStore.deleteItemAsync(key);return null}
  if(value===undefined)return SecureStore.getItemAsync(key);
  await SecureStore.setItemAsync(key,value);
  return value;
}
