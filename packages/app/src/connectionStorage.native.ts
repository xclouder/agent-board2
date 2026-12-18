import * as SecureStore from "expo-secure-store";
import type { DesktopBridge } from "./connectionStorage";

export const desktopBridge: DesktopBridge | undefined = undefined;

export async function accountStorage(value?:string|null){
  const key="agentboard2.account";
  if(value===null){await SecureStore.deleteItemAsync(key);return null}
  if(value===undefined)return SecureStore.getItemAsync(key);
  await SecureStore.setItemAsync(key,value);
  return value;
}
