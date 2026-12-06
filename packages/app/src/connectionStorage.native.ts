import * as SecureStore from "expo-secure-store";
import type { RelayPairing } from "@agentboard2/protocol";
import type { DesktopBridge } from "./connectionStorage";

const key = "agentboard2.relay-connections";

export const desktopBridge: DesktopBridge | undefined = undefined;

export function readStoredPairs(): Promise<string | null> {
  return SecureStore.getItemAsync(key);
}

export function writeStoredPairs(pairs: RelayPairing[]): Promise<void> {
  return SecureStore.setItemAsync(key, JSON.stringify(pairs));
}
