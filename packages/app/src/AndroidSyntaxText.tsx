import { Text } from "react-native";
import type { CodeSegment } from "./androidCodeSyntax";

export function AndroidSyntaxText({ text, segments, expandTabs }: { text: string; segments?: CodeSegment[]; expandTabs?: boolean }) {
  const display = (value: string) => expandTabs ? value.replaceAll("\t", "    ") : value;
  if (!segments) return display(text);
  return segments.map((segment, index) => segment.color
    ? <Text key={index} style={{ color: segment.color }}>{display(segment.text)}</Text>
    : display(segment.text));
}
