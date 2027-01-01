import { Component, useSyncExternalStore, type ReactNode } from "react";
import { Text } from "react-native";
import { useClient } from "./context";
import { useLayout } from "./LayoutContext";
import { resolveEntries, type Entry, type SlotProps, type SlotName } from "./slots";

class Boundary extends Component<{ label: string; implementation: unknown; fallback?: ReactNode; children: ReactNode }, { error: boolean; implementation: unknown }> {
  state = { error: false, implementation: this.props.implementation };
  static getDerivedStateFromProps({ implementation }: { implementation: unknown }, state: { implementation: unknown }) {
    return implementation === state.implementation ? null : { implementation, error: false };
  }
  static getDerivedStateFromError() { return { error: true }; }
  render() {
    if (!this.state.error) return this.props.children;
    return this.props.fallback ?? <Text accessibilityRole="alert">{this.props.label} 加载失败</Text>;
  }
}

export function useCatalog() {
  const { slots } = useClient();
  return useSyncExternalStore(slots.subscribe, slots.snapshot);
}

export function useEntries<K extends SlotName>(name: K) {
  const { slots } = useClient();
  const current = () => slots.entries(name);
  return useSyncExternalStore(slots.subscribe, current);
}

export function Slot<K extends SlotName>({ name, value, entryKey, children }: {
  name: K; value: SlotProps[K]; entryKey?: string; children?: ReactNode;
}) {
  const entries = useEntries(name);
  const { config } = useLayout();
  const { slots } = useClient();
  const kind = slots.kind(name);
  if (!kind || !entries.length) return children ?? null;
  const selected = resolveEntries(name, kind, entries, config, value, entryKey);
  function render({ id, label, component: View }: Entry<K>, body?: ReactNode) {
    return <Boundary key={id} implementation={View} label={label ?? id} fallback={body}>
      <View key={id} {...value} children={body} />
    </Boundary>;
  }
  if (kind === "list") return <>{children}{selected.map(item => render(item))}</>;
  if (kind === "hoc") return selected.reduceRight<ReactNode>((body, item) => render(item, body), children);
  return selected.length ? render(selected[0], children) : children ?? null;
}
