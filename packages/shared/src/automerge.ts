import * as Automerge from '@automerge/automerge/slim';
import { monotonicFactory } from 'ulid';
import type { CardMutation } from './card';
import { checkTitle, TODO_LIMIT, TODO_STATES, type Todo, type TodoState } from './todo';

export type AutomergeTodo = {
  id: Automerge.ImmutableString;
  title: Automerge.ImmutableString;
  state: Automerge.ImmutableString;
  createdAt: number;
};

export type BoardDoc = {
  docId: Automerge.ImmutableString;
  todos: Record<string, AutomergeTodo>;
};

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const STATES = new Set<string>(TODO_STATES);
const nextUlid = monotonicFactory();

/** Creates a fresh, history-free Automerge board document with a new `docId`. */
export function createBoard(docId: string = nextUlid()): {
  docId: string;
  doc: Automerge.Doc<BoardDoc>;
} {
  const doc = Automerge.from<BoardDoc>({
    docId: new Automerge.ImmutableString(docId),
    todos: {},
  });
  return { docId, doc };
}

function toAutomergeTodo(todo: Todo): AutomergeTodo {
  return {
    id: new Automerge.ImmutableString(todo.id),
    title: new Automerge.ImmutableString(todo.title),
    state: new Automerge.ImmutableString(todo.state),
    createdAt: Date.parse(todo.createdAt),
  };
}

function fromAutomergeTodo(item: AutomergeTodo): Todo {
  return {
    id: item.id.val,
    title: item.title.val,
    state: item.state.val as TodoState,
    createdAt: new Date(item.createdAt).toISOString(),
  };
}

/** Reads every To-Do from the document, newest first. */
export function listTodos(doc: Automerge.Doc<BoardDoc>): Todo[] {
  return Object.values(doc.todos)
    .sort((a, b) => (a.id.val < b.id.val ? 1 : a.id.val > b.id.val ? -1 : 0))
    .map(fromAutomergeTodo);
}

/** Validates locally and returns a cloned document with the new To-Do appended. */
export function addTodo(
  doc: Automerge.Doc<BoardDoc>,
  inputTitle: unknown,
  now: number = Date.now(),
): { ok: true; doc: Automerge.Doc<BoardDoc>; todo: Todo } | { ok: false; message: string } {
  const checked = checkTitle(inputTitle);
  if (!checked.ok) return checked;
  if (Object.keys(doc.todos).length >= TODO_LIMIT) {
    return { ok: false, message: 'This board is full.' };
  }
  const todo: Todo = {
    id: nextUlid(now),
    title: checked.title,
    state: 'new',
    createdAt: new Date(now).toISOString(),
  };
  const nextDoc = Automerge.change(Automerge.clone(doc), (draft) => {
    draft.todos[todo.id] = toAutomergeTodo(todo);
  });
  return { ok: true, doc: nextDoc, todo };
}

/** Validates and applies 0..N Action Card mutations atomically in a single Automerge change. */
export function applyCardMutations(
  doc: Automerge.Doc<BoardDoc>,
  mutations: readonly CardMutation[],
  now: number = Date.now(),
): { ok: true; doc: Automerge.Doc<BoardDoc>; addedTodos: Todo[] } | { ok: false; message: string } {
  if (mutations.length === 0) {
    return { ok: true, doc, addedTodos: [] };
  }

  const newTitles: string[] = [];
  for (const mutation of mutations) {
    if (mutation.kind === 'add_todo') {
      const checked = checkTitle(mutation.title);
      if (!checked.ok) return checked;
      newTitles.push(checked.title);
    }
  }

  if (Object.keys(doc.todos).length + newTitles.length > TODO_LIMIT) {
    return { ok: false, message: 'This board is full.' };
  }

  const createdAt = new Date(now).toISOString();
  const addedTodos: Todo[] = newTitles.map((title) => ({
    id: nextUlid(now),
    title,
    state: 'new',
    createdAt,
  }));

  const nextDoc = Automerge.change(Automerge.clone(doc), (draft) => {
    for (const todo of addedTodos) {
      draft.todos[todo.id] = toAutomergeTodo(todo);
    }
  });
  return { ok: true, doc: nextDoc, addedTodos };
}

/** Checks that a candidate Automerge document satisfies the board schema, field rules and cap. */
export function isValidBoardDoc(doc: Automerge.Doc<BoardDoc>, expectedDocId: string): boolean {
  const raw = doc as Record<string, unknown>;
  if (Object.keys(raw).length !== 2) return false;
  if (Automerge.getConflicts(raw, 'docId') || Automerge.getConflicts(raw, 'todos')) return false;
  if (!Automerge.isImmutableString(raw.docId) || raw.docId.val !== expectedDocId) return false;
  if (!isPlainRecord(raw.todos)) return false;

  const entries = Object.entries(raw.todos);
  if (entries.length > TODO_LIMIT) return false;

  for (const [key, item] of entries) {
    if (!ULID_RE.test(key) || !isPlainRecord(item)) return false;
    const keys = Object.keys(item);
    if (keys.length !== 4 || keys.some((k) => Automerge.getConflicts(item, k) !== undefined)) {
      return false;
    }
    if (!Automerge.isImmutableString(item.id) || item.id.val !== key) return false;
    if (!Automerge.isImmutableString(item.state) || !STATES.has(item.state.val)) return false;
    if (!Automerge.isImmutableString(item.title)) return false;
    const title = checkTitle(item.title.val);
    if (!title.ok || title.title !== item.title.val) return false;
    if (typeof item.createdAt !== 'number' || !Number.isSafeInteger(item.createdAt)) return false;
  }
  return true;
}

/** Applies a sync message to a temporary copy and returns the new state only if valid. */
export function applyValidatedSync(
  doc: Automerge.Doc<BoardDoc>,
  docId: string,
  syncState: Automerge.SyncState,
  message: Uint8Array,
): { doc: Automerge.Doc<BoardDoc>; syncState: Automerge.SyncState; changed: boolean } | null {
  try {
    const prevHeads = Automerge.getHeads(doc);
    const clonedSync = Automerge.decodeSyncState(Automerge.encodeSyncState(syncState));
    const [nextDoc, nextSync] = Automerge.receiveSyncMessage(
      Automerge.clone(doc),
      clonedSync,
      message,
    );
    if (!isValidBoardDoc(nextDoc, docId)) return null;
    const changed = !headsEqual(prevHeads, Automerge.getHeads(nextDoc));
    return { doc: changed ? nextDoc : doc, syncState: nextSync, changed };
  } catch {
    return null;
  }
}

export function headsEqual(a: Automerge.Heads, b: Automerge.Heads): boolean {
  return a.length === b.length && a.every((h, i) => h === b[i]);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
