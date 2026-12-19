import { monotonicFactory } from 'ulid';
import * as z from 'zod';
import { checkTitle } from './todo';

const nextCardUlid = monotonicFactory();

/** Generates a monotonically ordered ULID for Action Cards. */
export function createCardId(now: number = Date.now()): string {
  return nextCardUlid(now);
}

/** Maximum number of open Action Cards kept per user. */
export const CARD_LIMIT = 10;

/** Maximum length of a card round prompt message, in Unicode code points. */
export const CARD_MESSAGE_MAX_LENGTH = 500;

/** Maximum length of a choice button label, in Unicode code points. */
export const CARD_OPTION_LABEL_MAX_LENGTH = 60;

/** Maximum number of options allowed on a single_choice round. */
export const CARD_MAX_OPTIONS = 4;

/** Maximum number of mutations bundled on a single option. */
export const CARD_MAX_MUTATIONS_PER_OPTION = 10;

/** Maximum length of a card actor name, in Unicode code points. */
export const CARD_ACTOR_MAX_LENGTH = 100;

/** Maximum length of a card deduplication key, in Unicode code points. */
export const CARD_DEDUPE_KEY_MAX_LENGTH = 128;

export const CARD_STATUSES = ['open', 'applied', 'dismissed', 'expired'] as const;
export const cardStatusSchema = /*#__PURE__*/ z.enum(CARD_STATUSES);
export type CardStatus = z.infer<typeof cardStatusSchema>;

export const CARD_SEQUENCES = ['predetermined', 'dynamic'] as const;
export const cardSequenceSchema = /*#__PURE__*/ z.enum(CARD_SEQUENCES);
export type CardSequence = z.infer<typeof cardSequenceSchema>;

export const cardMutationSchema = /*#__PURE__*/ z.discriminatedUnion('kind', [
  /*#__PURE__*/ z.object({
    kind: /*#__PURE__*/ z.literal('add_todo'),
    title: /*#__PURE__*/ z.string(),
  }),
]);
export type CardMutation = z.infer<typeof cardMutationSchema>;

export const cardOptionSchema = /*#__PURE__*/ z.object({
  id: /*#__PURE__*/ z.string(),
  label: /*#__PURE__*/ z.string(),
  effect: /*#__PURE__*/ z.literal('mutate'),
  mutations: /*#__PURE__*/ z.array(cardMutationSchema),
});
export type CardOption = z.infer<typeof cardOptionSchema>;

export const cardRoundInputSchema = /*#__PURE__*/ z.discriminatedUnion('kind', [
  /*#__PURE__*/ z.object({
    kind: /*#__PURE__*/ z.literal('single_choice'),
    options: /*#__PURE__*/ z.array(cardOptionSchema),
  }),
]);
export type CardRoundInput = z.infer<typeof cardRoundInputSchema>;

export const cardRoundSchema = /*#__PURE__*/ z.object({
  role: /*#__PURE__*/ z.literal('coach'),
  message: /*#__PURE__*/ z.string(),
  input: cardRoundInputSchema,
  createdAt: /*#__PURE__*/ z.string(),
});
export type CardRound = z.infer<typeof cardRoundSchema>;

export const actionCardSchema = /*#__PURE__*/ z.object({
  id: /*#__PURE__*/ z.string(),
  actor: /*#__PURE__*/ z.string(),
  sequence: cardSequenceSchema,
  status: cardStatusSchema,
  dedupeKey: /*#__PURE__*/ z.string().nullable(),
  createdAt: /*#__PURE__*/ z.string(),
  updatedAt: /*#__PURE__*/ z.string(),
  expiresAt: /*#__PURE__*/ z.string().nullable(),
  rounds: /*#__PURE__*/ z.array(cardRoundSchema),
});
export type ActionCard = z.infer<typeof actionCardSchema>;

export interface DraftCardOptionInput {
  id?: string | undefined;
  label: string;
  mutations?: CardMutation[] | undefined;
}

export interface DraftCardInput {
  message: string;
  options: DraftCardOptionInput[];
  dedupeKey?: string | undefined;
  expiresAt?: string | undefined;
}

export interface ValidatedDraftCard {
  message: string;
  options: CardOption[];
  dedupeKey: string | null;
  expiresAt: number | null;
}

export type DraftCardCheck =
  { ok: true; value: ValidatedDraftCard } | { ok: false; message: string };

/** Normalizes an actor label (for example an MCP client name) to a safe bounded string. */
export function normalizeActor(input: unknown, fallback = 'mcp'): string {
  if (typeof input !== 'string') return fallback;
  const trimmed = input.trim();
  if (!trimmed) return fallback;
  const chars = [...trimmed];
  return chars.length > CARD_ACTOR_MAX_LENGTH
    ? chars.slice(0, CARD_ACTOR_MAX_LENGTH).join('')
    : trimmed;
}

/** Validates and normalizes a single-round predetermined Action Card draft. */
export function validateDraftCardInput(input: unknown, now: number = Date.now()): DraftCardCheck {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { ok: false, message: 'Card payload must be an object.' };
  }
  const raw = input as Record<string, unknown>;

  if (typeof raw.message !== 'string') {
    return { ok: false, message: 'Card message must be text.' };
  }
  const message = raw.message.trim();
  if (message.length === 0) {
    return { ok: false, message: 'Card message is required.' };
  }
  if ([...message].length > CARD_MESSAGE_MAX_LENGTH) {
    return {
      ok: false,
      message: `Card message must be at most ${CARD_MESSAGE_MAX_LENGTH} characters.`,
    };
  }

  if (!Array.isArray(raw.options) || raw.options.length === 0) {
    return { ok: false, message: 'Card must have at least one option.' };
  }
  if (raw.options.length > CARD_MAX_OPTIONS) {
    return {
      ok: false,
      message: `Card can have at most ${CARD_MAX_OPTIONS} options.`,
    };
  }

  const seenIds = new Set<string>();
  const options: CardOption[] = [];
  for (let i = 0; i < raw.options.length; i++) {
    const entry = raw.options[i];
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      return { ok: false, message: `Option ${i + 1} must be an object.` };
    }
    const opt = entry as Record<string, unknown>;

    if (typeof opt.label !== 'string') {
      return { ok: false, message: `Option ${i + 1} label must be text.` };
    }
    const label = opt.label.trim();
    if (label.length === 0) {
      return { ok: false, message: `Option ${i + 1} label is required.` };
    }
    if ([...label].length > CARD_OPTION_LABEL_MAX_LENGTH) {
      return {
        ok: false,
        message: `Option label must be at most ${CARD_OPTION_LABEL_MAX_LENGTH} characters.`,
      };
    }

    let id: string;
    if (opt.id === undefined) {
      id = `opt_${i + 1}`;
    } else if (
      typeof opt.id === 'string' &&
      opt.id.trim().length > 0 &&
      opt.id.trim().length <= 64
    ) {
      id = opt.id.trim();
    } else {
      return {
        ok: false,
        message: `Option ${i + 1} id must be a non-empty string up to 64 chars.`,
      };
    }
    if (seenIds.has(id)) {
      return { ok: false, message: `Duplicate option id "${id}".` };
    }
    seenIds.add(id);

    const rawMutations = opt.mutations ?? [];
    if (!Array.isArray(rawMutations)) {
      return { ok: false, message: `Option "${label}" mutations must be an array.` };
    }
    if (rawMutations.length > CARD_MAX_MUTATIONS_PER_OPTION) {
      return {
        ok: false,
        message: `Option "${label}" can have at most ${CARD_MAX_MUTATIONS_PER_OPTION} mutations.`,
      };
    }

    const mutations: CardMutation[] = [];
    for (const m of rawMutations) {
      const parsed = cardMutationSchema.safeParse(m);
      if (!parsed.success) {
        return { ok: false, message: `Option "${label}" contains an invalid mutation.` };
      }
      if (parsed.data.kind === 'add_todo') {
        const checked = checkTitle(parsed.data.title);
        if (!checked.ok) return checked;
        mutations.push({ kind: 'add_todo', title: checked.title });
      }
    }

    options.push({ id, label, effect: 'mutate', mutations });
  }

  let dedupeKey: string | null = null;
  if (raw.dedupeKey !== undefined && raw.dedupeKey !== null) {
    if (typeof raw.dedupeKey !== 'string') {
      return { ok: false, message: 'dedupeKey must be text.' };
    }
    const trimmed = raw.dedupeKey.trim();
    if (trimmed.length === 0) {
      return { ok: false, message: 'dedupeKey cannot be blank.' };
    }
    if ([...trimmed].length > CARD_DEDUPE_KEY_MAX_LENGTH) {
      return {
        ok: false,
        message: `dedupeKey must be at most ${CARD_DEDUPE_KEY_MAX_LENGTH} characters.`,
      };
    }
    dedupeKey = trimmed;
  }

  let expiresAt: number | null = null;
  if (raw.expiresAt !== undefined && raw.expiresAt !== null) {
    if (typeof raw.expiresAt !== 'string') {
      return { ok: false, message: 'expiresAt must be an ISO-8601 timestamp.' };
    }
    const parsedTime = Date.parse(raw.expiresAt);
    if (!Number.isFinite(parsedTime)) {
      return { ok: false, message: 'expiresAt must be a valid ISO-8601 timestamp.' };
    }
    if (parsedTime <= now) {
      return { ok: false, message: 'expiresAt must be in the future.' };
    }
    expiresAt = parsedTime;
  }

  return { ok: true, value: { message, options, dedupeKey, expiresAt } };
}
