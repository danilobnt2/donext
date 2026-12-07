import * as z from 'zod';

/** Longest To-Do title accepted, in characters (Unicode code points). */
export const TITLE_MAX_LENGTH = 500;

/** Most To-Dos one board can hold. */
export const TODO_LIMIT = 10_000;

export const TODO_STATES = ['new', 'active', 'pending', 'done'] as const;

export const todoStateSchema = /*#__PURE__*/ z.enum(TODO_STATES);
export type TodoState = z.infer<typeof todoStateSchema>;

export const todoSchema = /*#__PURE__*/ z.object({
  id: /*#__PURE__*/ z.string(),
  title: /*#__PURE__*/ z.string(),
  state: todoStateSchema,
  createdAt: /*#__PURE__*/ z.string(),
});
export type Todo = z.infer<typeof todoSchema>;

export type TitleCheck = { ok: true; title: string } | { ok: false; message: string };

/** Trims the title and checks it is non-empty and within TITLE_MAX_LENGTH. */
export function checkTitle(input: unknown): TitleCheck {
  if (typeof input !== 'string') return { ok: false, message: 'Title must be text.' };
  const title = input.trim();
  if (title.length === 0) return { ok: false, message: 'Title is required.' };
  if ([...title].length > TITLE_MAX_LENGTH) {
    return { ok: false, message: `Title must be at most ${TITLE_MAX_LENGTH} characters.` };
  }
  return { ok: true, title };
}
