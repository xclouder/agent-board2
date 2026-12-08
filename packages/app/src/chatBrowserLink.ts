import { parsePreviewUrl } from "@agentboard2/protocol";

export const isRemoteLoopbackChatLink = (value: string) => !!parsePreviewUrl(value);
