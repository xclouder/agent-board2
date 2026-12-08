import { useEffect, useState } from "react";
import { ActivityIndicator } from "react-native";
import { ComposerIcon } from "./ComposerIcons";
import { palette } from "./ui";

export type DesktopChatTranscriptPlaceholder =
  | { kind: "loading" }
  | { kind: "empty"; agent: string }
  | { kind: "error"; message: string; retry(): void };

export function DesktopChatTranscriptState({ state }: { state: DesktopChatTranscriptPlaceholder }) {
  return <div data-chat-transcript-placeholder={state.kind}>
    {state.kind === "loading" ? <LoadingCue /> : <div data-chat-transcript-placeholder-content>
      <span aria-hidden="true" data-chat-transcript-placeholder-icon style={{
        background: state.kind === "error" ? palette.errorBg : palette.canvas,
      }}><ComposerIcon name={state.kind === "error" ? "warning" : "comment"} size={24}
        color={state.kind === "error" ? palette.danger : palette.ink} /></span>
      <div role={state.kind === "error" ? "alert" : undefined} data-chat-transcript-placeholder-copy>
        <h2>{state.kind === "empty" ? `开始与 ${state.agent} 聊天` : "无法加载对话"}</h2>
        <p>{state.kind === "empty" ? `让 ${state.agent} 检查代码、解释输出或进行修改` : state.message}</p>
      </div>
      {state.kind === "error" && <button type="button" onClick={state.retry}>重试</button>}
    </div>}
    <style>{`
      [data-chat-transcript-placeholder] {
        position: absolute; inset: 0; display: flex; flex-direction: column; overflow: auto;
        container: chat-transcript-placeholder / size; scrollbar-width: thin;
      }
      [data-chat-transcript-placeholder-content], [data-chat-loading-cue] {
        box-sizing: border-box; width: 100%; margin: auto; flex: 0 0 auto;
        display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 24px;
      }
      [data-chat-transcript-placeholder-icon] {
        display: grid; place-items: center; border-radius: 100%; width: 48px; height: 48px;
      }
      [data-chat-transcript-placeholder-copy] { text-align: center; max-width: 384px; overflow-wrap: anywhere; }
      [data-chat-transcript-placeholder-copy] h2 { margin: 0; color: ${palette.ink}; font-size: 14px; font-weight: 600; }
      [data-chat-transcript-placeholder-copy] p { margin: 12px 0 0; color: ${palette.muted}; font-size: 12px; line-height: 1.45; text-wrap: balance; }
      [data-chat-transcript-placeholder] button {
        padding: 5px 10px; border: 1px solid ${palette.edge}; border-radius: 6px;
        color: ${palette.ink}; background: ${palette.paper}; cursor: pointer;
      }
      @container chat-transcript-placeholder (height < 192px) {
        [data-chat-transcript-placeholder-content] { gap: 8px; padding-block: 8px; }
        [data-chat-transcript-placeholder-icon] { display: none; }
        [data-chat-transcript-placeholder-copy] p { margin-top: 8px; }
      }
    `}</style>
  </div>;
}

function LoadingCue() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 250);
    return () => clearTimeout(timer);
  }, []);
  return shown ? <div role="status" aria-label="正在加载聊天" data-chat-loading-cue>
    <ActivityIndicator size="small" color={palette.muted} />
  </div> : null;
}
