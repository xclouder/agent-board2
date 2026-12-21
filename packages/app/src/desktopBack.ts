import { useEffect, useEffectEvent } from "react";
import { Platform } from "react-native";
import { desktopBridge } from "./connectionStorage";

export const browserBackEvent = "agentboard2:browser-back";

function backInForeground(target: EventTarget | null) {
  const dialog = document.querySelector<HTMLDialogElement>("dialog[open]:modal");
  if (dialog) {
    dialog.requestClose();
    return true;
  }
  if (document.querySelector('[aria-modal="true"]')) {
    // RN Web closes the active Modal on keyup. Task forms require a matching keydown.
    const escape = { key: "Escape", code: "Escape", bubbles: true, cancelable: true };
    if (document.dispatchEvent(new KeyboardEvent("keydown", escape))) {
      document.dispatchEvent(new KeyboardEvent("keyup", escape));
    }
    return true;
  }
  const browser = target instanceof Element ? target.closest("[data-chat-browser-tab]") : null;
  return browser && !browser.dispatchEvent(new Event(browserBackEvent, { cancelable: true }));
}

export function useDesktopBack(back: () => void) {
  const navigate = useEffectEvent(back);
  useEffect(() => {
    if (Platform.OS !== "web") return;
    let last: { source: string; time: number } | undefined;
    function handle(source: string, target: EventTarget | null) {
      // Some drivers deliver both a DOM event and Electron's app-command.
      const time = performance.now();
      if (last && source !== last.source && time - last.time < 150) return;
      last = { source, time };
      if (!backInForeground(target)) navigate();
    }
    const unsubscribe = desktopBridge?.onNavigateBack?.(() =>
      handle("native", document.querySelector("[data-chat-browser-tab]:hover") ?? document.activeElement));
    function mouse(event: MouseEvent) {
      if (event.button !== 3) {
        if (event.type === "pointerdown") last = undefined;
        return;
      }
      // Don't focus another split or send a click to a remote desktop.
      event.stopPropagation();
      if (event.type.startsWith("mouse")) event.preventDefault();
      if (event.type === "mouseup") handle("mouse", event.target);
    }
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey ||
          !(event.key === "BrowserBack" || (event.altKey && event.key === "ArrowLeft"))) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) handle("key", event.target);
    }
    const mouseEvents = ["pointerdown", "pointerup", "mousedown", "mouseup"] as const;
    for (const type of mouseEvents) window.addEventListener(type, mouse, true);
    window.addEventListener("keydown", key, true);
    return () => {
      unsubscribe?.();
      for (const type of mouseEvents) window.removeEventListener(type, mouse, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
}
