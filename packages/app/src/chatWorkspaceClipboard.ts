import * as Clipboard from "expo-clipboard";
import { Platform } from "react-native";
import { desktopBridge } from "./connectionStorage";

let latestIntent = 0;
let observingCopy = false;
let copyingViaSelection = false;

export function reserveClipboardWrite() {
  if (!observingCopy && Platform.OS === "web") {
    observingCopy = true;
    document.addEventListener("copy", () => {
      if (!copyingViaSelection) latestIntent++;
    }, true);
  }
  return ++latestIntent;
}

async function writeClipboard(value: string) {
  if (desktopBridge?.writeClipboardText) return desktopBridge.writeClipboardText(value);
  if (Platform.OS === "web" && navigator.clipboard) return navigator.clipboard.writeText(value);
  if (!await Clipboard.setStringAsync(value)) throw new Error("无法访问剪贴板");
}

export async function copyChatText(value: string, intent = reserveClipboardWrite()) {
  if (intent !== latestIntent) return false;
  if (Platform.OS === "web" && !desktopBridge?.writeClipboardText && !navigator.clipboard) {
    if (!copyWebSelection(value)) throw new Error("无法访问剪贴板");
    return intent === latestIntent;
  }
  try {
    await writeClipboard(value);
  } catch (error) {
    if (intent !== latestIntent) return false;
    if (Platform.OS !== "web" || !copyWebSelection(value)) throw error;
  }
  return intent === latestIntent;
}

function copyWebSelection(value: string) {
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.style.cssText = "position:fixed;left:-9999px;top:0";
  field.value = value;
  document.body.appendChild(field);
  copyingViaSelection = true;
  try {
    field.select();
    return document.execCommand("copy");
  } finally {
    copyingViaSelection = false;
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

export function copyDesktopChatCode(text: string) {
  const windows = /Windows/iu.test(navigator.userAgent);
  return copyChatText(windows && text.length <= 256 * 1024 ? text.replace(/\r?\n/gu, "\r\n") : text);
}
