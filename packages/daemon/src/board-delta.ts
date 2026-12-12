import type { BoardCollectionDelta, BoardDelta, Snapshot, Task } from "@agentboard2/protocol";

function summary(task: Task): Task {
  const { controls: _controls, ...rest } = task;
  return rest;
}

type BoardItem = { id: string };

function index<T extends BoardItem>(rows: T[]) {
  return {
    rows,
    fingerprints: new Map(rows.map((row) => [row.id, JSON.stringify(row)])),
  };
}

function collectionDelta<T extends BoardItem>(
  previous: ReturnType<typeof index<T>>, current: ReturnType<typeof index<T>>,
): BoardCollectionDelta<T> | undefined {
  const upserts = current.rows.filter(({ id }) => previous.fingerprints.get(id) !== current.fingerprints.get(id));
  const reordered = previous.rows.length !== current.rows.length ||
    current.rows.some(({ id }, i) => previous.rows[i]?.id !== id);
  if (!upserts.length && !reordered) return;
  return {
    upserts: upserts.length ? upserts : undefined,
    order: reordered ? current.rows.map(({ id }) => id) : undefined,
  };
}

function indexBoard(snapshot: Snapshot) {
  const { projects, tasks, chats, providers, ...metadata } = snapshot;
  return {
    projects: index(projects), tasks: index(tasks.map(summary)),
    chats: index((chats ?? []).map(summary)), providers: index(providers),
    metadata, metadataFingerprint: JSON.stringify(metadata),
  };
}

const indexes = new WeakMap<Snapshot, ReturnType<typeof indexBoard>>();

// Each subscriber tracks what it has sent. Index a published snapshot once across subscribers.
export function boardUpdates(initial: Snapshot) {
  let previous = indexBoard(initial);
  return {
    snapshot: {
      ...previous.metadata, projects: previous.projects.rows, tasks: previous.tasks.rows,
      chats: previous.chats.rows, providers: previous.providers.rows,
    },
    update(snapshot: Snapshot): BoardDelta | undefined {
      let current = indexes.get(snapshot);
      if (!current) {
        current = indexBoard(snapshot);
        indexes.set(snapshot, current);
      }
      const delta = {
        projects: collectionDelta(previous.projects, current.projects),
        tasks: collectionDelta(previous.tasks, current.tasks),
        chats: collectionDelta(previous.chats, current.chats),
        providers: collectionDelta(previous.providers, current.providers),
        metadata: previous.metadataFingerprint === current.metadataFingerprint ? undefined : current.metadata,
      };
      previous = current;
      if (Object.values(delta).some((value) => value !== undefined)) return delta;
    },
  };
}
