import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { advanceReply, displayedReply, receiveReply } from "./chatReplyStream";

export function useChatReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(() =>
    Platform.OS === "web" && typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (Platform.OS === "web") {
      const query = window.matchMedia("(prefers-reduced-motion: reduce)");
      const change = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    }
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setReducedMotion(enabled);
    }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReducedMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  return reducedMotion;
}

export function useChatReplyStream(text: string, streaming: boolean, phone: boolean, reducedMotion: boolean,
  streamKey: string, watchedReplies?: Set<string>) {
  const duration = phone ? 180 : 350;
  const step = phone ? 34 : 60;
  const [initial] = useState(() => streaming && !reducedMotion && watchedReplies && !watchedReplies.has(streamKey) ? "" : text);
  const reply = useRef(displayedReply(initial));
  const wasStreaming = useRef(streaming);
  const [visible, setVisible] = useState(initial);

  useLayoutEffect(() => {
    if (streaming) watchedReplies?.add(streamKey);
    const now = performance.now();
    reply.current = reducedMotion || (!streaming && !wasStreaming.current && !reply.current.arrivals.length)
      ? displayedReply(text) : advanceReply(receiveReply(reply.current, text, now), now, duration);
    wasStreaming.current = streaming;
    const shown = reply.current.text.slice(0, reply.current.shown);
    setVisible((previous) => previous === shown ? previous : shown);
  }, [text, streaming, duration, reducedMotion, streamKey, watchedReplies]);

  const behind = !reducedMotion && text.startsWith(visible) && visible.length < text.length;
  useEffect(() => {
    if (!behind) return;
    const timer = setInterval(() => {
      const current = advanceReply(reply.current, performance.now(), duration);
      reply.current = current;
      setVisible(current.text.slice(0, current.shown));
    }, step);
    return () => clearInterval(timer);
  }, [behind, duration, step]);

  return { text: behind ? visible : text, revealing: streaming || behind };
}
