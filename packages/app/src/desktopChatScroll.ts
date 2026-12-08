export const desktopChatJumpDistance = 48;
export const desktopChatFollowDistance = 4;

export type DesktopChatScrollPosition = { scrollTop: number; scrollHeight: number; clientHeight: number };

export function distanceFromChatTail({ scrollTop, scrollHeight, clientHeight }: DesktopChatScrollPosition) {
  return Math.max(0, scrollHeight - clientHeight - scrollTop);
}

export function readerReachedChatTail(start: DesktopChatScrollPosition, end: DesktopChatScrollPosition) {
  return end.clientHeight === start.clientHeight && end.scrollHeight >= start.scrollHeight &&
    end.scrollTop > start.scrollTop && distanceFromChatTail(end) <= desktopChatFollowDistance;
}

export function gestureReachesChatTranscript(target: EventTarget | null, transcript: HTMLElement, deltaY: number, deltaX = 0) {
  if (!(target instanceof Element) || !transcript.contains(target)) return false;
  for (let node: Element | null = target; node && node !== transcript; node = node.parentElement) {
    const { overflowX, overflowY, overscrollBehaviorY } = getComputedStyle(node);
    if (Math.abs(deltaX) > Math.abs(deltaY) && (overflowX === "auto" || overflowX === "scroll") &&
      node.scrollWidth > node.clientWidth) return false;
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const canMove = deltaY < 0 ? node.scrollTop > 0 : distanceFromChatTail(node) > 1;
    if (canMove || overscrollBehaviorY === "contain" || overscrollBehaviorY === "none") return false;
  }
  return true;
}
