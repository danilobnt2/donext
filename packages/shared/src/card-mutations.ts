import * as Automerge from '@automerge/automerge/slim';
import { nextTodoId, toAutomergeTodo, type BoardDoc } from './automerge';
import type { CardMutation } from './card';
import { checkTitle, TODO_LIMIT, type Todo } from './todo';

type MutationByKind<K extends CardMutation['kind']> = Extract<CardMutation, { kind: K }>;

type MutationNormalizeResult<M> = { ok: true; value: M } | { ok: false; message: string };

interface MutationApplyContext {
  now: number;
  createdAt: string;
  addedTodos: Todo[];
}

interface MutationHandler<K extends CardMutation['kind']> {
  normalize(mutation: MutationByKind<K>): MutationNormalizeResult<MutationByKind<K>>;
  describe(mutation: MutationByKind<K>): string;
  apply(draft: BoardDoc, mutation: MutationByKind<K>, ctx: MutationApplyContext): void;
}

type MutationRegistry = {
  [K in CardMutation['kind']]: MutationHandler<K>;
};

const MUTATION_HANDLERS = {
  add_todo: {
    normalize(mutation) {
      const checked = checkTitle(mutation.title);
      if (!checked.ok) return checked;
      return { ok: true, value: { kind: 'add_todo', title: checked.title } };
    },
    describe(mutation) {
      return `Add To-Do: ${mutation.title}`;
    },
    apply(draft, mutation, ctx) {
      const todo: Todo = {
        id: nextTodoId(ctx.now),
        title: mutation.title,
        state: 'new',
        createdAt: ctx.createdAt,
      };
      draft.todos[todo.id] = toAutomergeTodo(todo);
      ctx.addedTodos.push(todo);
    },
  },
} satisfies MutationRegistry;

function dispatch<R>(
  mutation: CardMutation,
  run: <K extends CardMutation['kind']>(
    handler: MutationHandler<K>,
    mutation: MutationByKind<K>,
  ) => R,
): R {
  // Runtime invariant: MUTATION_HANDLERS[mutation.kind] matches mutation's concrete variant.
  const handler = MUTATION_HANDLERS[mutation.kind] as unknown as MutationHandler<
    CardMutation['kind']
  >;
  return run(handler, mutation);
}

/** Validates and normalizes a single Action Card mutation using its registered handler. */
export function normalizeCardMutation(
  mutation: CardMutation,
): MutationNormalizeResult<CardMutation> {
  return dispatch(mutation, (handler, m) => handler.normalize(m));
}

/** Returns a human-readable preview label for a single Action Card mutation. */
export function describeCardMutation(mutation: CardMutation): string {
  return dispatch(mutation, (handler, m) => handler.describe(m));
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

  const normalized: CardMutation[] = [];
  for (const mutation of mutations) {
    const checked = normalizeCardMutation(mutation);
    if (!checked.ok) return checked;
    normalized.push(checked.value);
  }

  const ctx: MutationApplyContext = {
    now,
    createdAt: new Date(now).toISOString(),
    addedTodos: [],
  };

  const nextDoc = Automerge.change(Automerge.clone(doc), (draft) => {
    for (const mutation of normalized) {
      dispatch(mutation, (handler, m) => handler.apply(draft, m, ctx));
    }
  });

  if (Object.keys(nextDoc.todos).length > TODO_LIMIT) {
    return { ok: false, message: 'This board is full.' };
  }

  return { ok: true, doc: nextDoc, addedTodos: ctx.addedTodos };
}
