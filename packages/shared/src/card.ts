import { monotonicFactory } from 'ulid';
import * as z from 'zod';
import { checkTitle } from './todo';

const nextCardUlid = monotonicFactory();

/** Generates a monotonically ordered ULID for Action Cards. */
export function createCardId(now: number = Date.now()): string {
  return nextCardUlid(now);
}

export const CARD_LIMIT = 10;
export const CARD_MESSAGE_MAX_LENGTH = 500;
export const CARD_OPTION_LABEL_MAX_LENGTH = 60;
export const CARD_MAX_OPTIONS = 4;
export const CARD_MAX_MUTATIONS_PER_OPTION = 10;
export const CARD_ACTOR_MAX_LENGTH = 100;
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

/** Shared wire input schema for drafting a predetermined single-round Action Card (used by MCP & validation). */
export const draftCardInputSchema = /*#__PURE__*/ z.object({
  message: /*#__PURE__*/ z
    .string()
    .describe(`Concise prompt shown to the user (1 to ${CARD_MESSAGE_MAX_LENGTH} characters).`),
  options: /*#__PURE__*/ z
    .array(
      /*#__PURE__*/ z.object({
        id: /*#__PURE__*/ z
          .string()
          .optional()
          .describe('Optional short unique option identifier (defaults to opt_1, opt_2, …).'),
        label: /*#__PURE__*/ z
          .string()
          .describe(`Crisp button label (1 to ${CARD_OPTION_LABEL_MAX_LENGTH} characters).`),
        mutations: /*#__PURE__*/ z
          .array(cardMutationSchema)
          .max(CARD_MAX_MUTATIONS_PER_OPTION)
          .optional()
          .describe('0..N deterministic board mutations applied atomically if chosen.'),
      }),
    )
    .min(1)
    .max(CARD_MAX_OPTIONS)
    .describe(`1 to ${CARD_MAX_OPTIONS} deterministic choice buttons.`),
  dedupeKey: /*#__PURE__*/ z
    .string()
    .optional()
    .describe(
      `Optional key (up to ${CARD_DEDUPE_KEY_MAX_LENGTH} chars); supersedes any open card with the same key.`,
    ),
  expiresAt: /*#__PURE__*/ z
    .string()
    .optional()
    .describe('Optional ISO-8601 future timestamp after which the card expires automatically.'),
});
export type DraftCardInput = z.infer<typeof draftCardInputSchema>;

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
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (!trimmed) return fallback;
  const chars = [...trimmed];
  return chars.length > CARD_ACTOR_MAX_LENGTH
    ? chars.slice(0, CARD_ACTOR_MAX_LENGTH).join('')
    : trimmed;
}

function checkText(
  raw: string,
  name: string,
  max: number,
): { ok: true; value: string } | { ok: false; message: string } {
  const value = raw.trim();
  if (!value) return { ok: false, message: `${name} is required.` };
  if ([...value].length > max) {
    return { ok: false, message: `${name} must be at most ${max} characters.` };
  }
  return { ok: true, value };
}

/** Validates and normalizes a single-round predetermined Action Card draft. */
export function validateDraftCardInput(input: unknown, now: number = Date.now()): DraftCardCheck {
  const parsed = draftCardInputSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid card payload.' };
  }
  const data = parsed.data;
  const msg = checkText(data.message, 'Card message', CARD_MESSAGE_MAX_LENGTH);
  if (!msg.ok) return msg;

  const seenIds = new Set<string>();
  const options: CardOption[] = [];
  for (let i = 0; i < data.options.length; i++) {
    const opt = data.options[i]!;
    const label = checkText(opt.label, 'Option label', CARD_OPTION_LABEL_MAX_LENGTH);
    if (!label.ok) return label;

    const idCheck =
      opt.id === undefined
        ? { ok: true as const, value: `opt_${i + 1}` }
        : checkText(opt.id, 'Option id', 64);
    if (!idCheck.ok) return idCheck;
    if (seenIds.has(idCheck.value)) {
      return { ok: false, message: `Duplicate option id "${idCheck.value}".` };
    }
    seenIds.add(idCheck.value);

    const mutations: CardMutation[] = [];
    for (const m of opt.mutations ?? []) {
      const checked = checkTitle(m.title);
      if (!checked.ok) return checked;
      mutations.push({ kind: 'add_todo', title: checked.title });
    }
    options.push({ id: idCheck.value, label: label.value, effect: 'mutate', mutations });
  }

  let dedupeKey: string | null = null;
  if (data.dedupeKey !== undefined) {
    const key = checkText(data.dedupeKey, 'dedupeKey', CARD_DEDUPE_KEY_MAX_LENGTH);
    if (!key.ok) return key;
    dedupeKey = key.value;
  }

  let expiresAt: number | null = null;
  if (data.expiresAt !== undefined) {
    const ts = Date.parse(data.expiresAt);
    if (!Number.isFinite(ts) || ts <= now) {
      return { ok: false, message: 'expiresAt must be a valid future ISO-8601 timestamp.' };
    }
    expiresAt = ts;
  }

  return { ok: true, value: { message: msg.value, options, dedupeKey, expiresAt } };
}
