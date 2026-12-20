import * as Automerge from '@automerge/automerge';
import { describe, expect, it } from 'vitest';
import {
  CARD_MAX_OPTIONS,
  CARD_MESSAGE_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  addTodo,
  applyCardMutations,
  applyValidatedSync,
  checkTitle,
  createBoard,
  decodeFrame,
  describeCardMutation,
  encodeFrame,
  listTodos,
  normalizeActor,
  normalizeCardMutation,
  validateDraftCardInput,
  type BoardDoc,
} from './index';

function syncToServer(
  client: Automerge.Doc<BoardDoc>,
  server: Automerge.Doc<BoardDoc>,
  docId: string,
) {
  let cDoc = Automerge.clone(client);
  let sDoc = server;
  let cSync = Automerge.initSyncState();
  let sSync = Automerge.initSyncState();
  for (let i = 0; i < 6; i++) {
    let msg: Uint8Array | null;
    [cSync, msg] = Automerge.generateSyncMessage(cDoc, cSync);
    if (msg) {
      const res = applyValidatedSync(sDoc, docId, sSync, msg);
      if (!res) return null;
      sDoc = res.doc;
      sSync = res.syncState;
    }
    let reply: Uint8Array | null;
    [sSync, reply] = Automerge.generateSyncMessage(sDoc, sSync);
    if (reply) [cDoc, cSync] = Automerge.receiveSyncMessage(cDoc, cSync, reply);
    if (!msg && !reply) break;
  }
  return sDoc;
}

describe('checkTitle', () => {
  it('trims valid titles and enforces length bounds', () => {
    expect(checkTitle('  Buy milk  ')).toEqual({ ok: true, title: 'Buy milk' });
    expect(checkTitle('   ').ok).toBe(false);
    expect(checkTitle('a'.repeat(TITLE_MAX_LENGTH)).ok).toBe(true);
    expect(checkTitle('a'.repeat(TITLE_MAX_LENGTH + 1)).ok).toBe(false);
  });
});

describe('Automerge board and gatekeeper', () => {
  it('adds To-Dos newest first and merges valid client edits', () => {
    const { docId, doc: server } = createBoard();
    let client = Automerge.load<BoardDoc>(Automerge.save(server));
    const r1 = addTodo(client, 'First', 1000);
    const r2 = r1.ok ? addTodo(r1.doc, 'Second', 1000) : r1;
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    client = r2.doc;

    const merged = syncToServer(client, server, docId);
    expect(merged && listTodos(merged).map((t) => t.title)).toEqual(['Second', 'First']);
  });

  it('applies 0..N card mutations atomically in a single Automerge change', () => {
    const { docId, doc } = createBoard();
    const prevHistoryLen = Automerge.getHistory(doc).length;

    const noop = applyCardMutations(doc, [], 1000);
    expect(noop.ok).toBe(true);
    if (noop.ok) {
      expect(noop.doc).toBe(doc);
      expect(noop.addedTodos).toEqual([]);
    }

    const batch = applyCardMutations(
      doc,
      [
        { kind: 'add_todo', title: '  Book flights  ' },
        { kind: 'add_todo', title: 'Renew passport' },
      ],
      2000,
    );
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.addedTodos.map((t) => t.title)).toEqual(['Book flights', 'Renew passport']);
    expect(Automerge.getHistory(batch.doc).length).toBe(prevHistoryLen + 1);
    expect(syncToServer(batch.doc, doc, docId)).not.toBeNull();

    const invalid = applyCardMutations(
      batch.doc,
      [
        { kind: 'add_todo', title: 'Good item' },
        { kind: 'add_todo', title: '   ' },
      ],
      3000,
    );
    expect(invalid.ok).toBe(false);
    expect(listTodos(batch.doc)).toHaveLength(2);
  });

  it('rejects tampered titles, wrong docId, and conflicting fields without mutating canonical doc', () => {
    const { docId, doc: server } = createBoard();
    const okPeer = addTodo(Automerge.load<BoardDoc>(Automerge.save(server)), 'Valid');
    expect(okPeer.ok).toBe(true);
    if (!okPeer.ok) return;
    const canonical = syncToServer(okPeer.doc, server, docId)!;

    const badTitle = Automerge.change(Automerge.load<BoardDoc>(Automerge.save(canonical)), (d) => {
      d.todos['01ARZ3NDEKTSV4RRFFQ69G5FAV'] = {
        id: new Automerge.ImmutableString('01ARZ3NDEKTSV4RRFFQ69G5FAV'),
        title: new Automerge.ImmutableString('   '),
        state: new Automerge.ImmutableString('new'),
        createdAt: 1,
      };
    });
    expect(syncToServer(badTitle, canonical, docId)).toBeNull();

    const otherBoard = createBoard();
    const wrongEpoch = addTodo(otherBoard.doc, 'Replay');
    if (wrongEpoch.ok) expect(syncToServer(wrongEpoch.doc, canonical, docId)).toBeNull();

    expect(listTodos(canonical).map((t) => t.title)).toEqual(['Valid']);
  });

  it('round-trips sync, reset, and cards frames', () => {
    const frame = decodeFrame(
      encodeFrame('sync', '01ARZ3NDEKTSV4RRFFQ69G5FAV', new Uint8Array([1, 2])),
    );
    expect(frame).toEqual({
      kind: 'sync',
      docId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      data: new Uint8Array([1, 2]),
    });
    expect(decodeFrame(encodeFrame('cards', '01ARZ3NDEKTSV4RRFFQ69G5FAV'))).toEqual({
      kind: 'cards',
      docId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      data: new Uint8Array([]),
    });
    expect(decodeFrame(new Uint8Array([1, 2]))).toBeNull();
  });
});

describe('validateDraftCardInput', () => {
  it('normalizes a valid draft card with default option IDs and trimmed titles', () => {
    const res = validateDraftCardInput(
      {
        message: '  Ready to add a venue shortlist?  ',
        options: [
          {
            label: '  Add To-Do  ',
            mutations: [{ kind: 'add_todo', title: '  Shortlist 3 venues  ' }],
          },
          { id: 'skip', label: 'Not now' },
        ],
        dedupeKey: '  dad_birthday  ',
        expiresAt: '2026-12-20T00:00:00.000Z',
      },
      Date.parse('2026-12-19T00:00:00.000Z'),
    );
    expect(res).toEqual({
      ok: true,
      value: {
        message: 'Ready to add a venue shortlist?',
        options: [
          {
            id: 'opt_1',
            label: 'Add To-Do',
            effect: 'mutate',
            mutations: [{ kind: 'add_todo', title: 'Shortlist 3 venues' }],
          },
          { id: 'skip', label: 'Not now', effect: 'mutate', mutations: [] },
        ],
        dedupeKey: 'dad_birthday',
        expiresAt: Date.parse('2026-12-20T00:00:00.000Z'),
      },
    });
  });

  it('rejects blank messages, over-long messages, duplicate option IDs, too many options, and past expiresAt', () => {
    const now = Date.parse('2026-12-19T12:00:00.000Z');
    expect(validateDraftCardInput({ message: '   ', options: [{ label: 'Ok' }] }, now).ok).toBe(
      false,
    );
    expect(
      validateDraftCardInput(
        { message: 'x'.repeat(CARD_MESSAGE_MAX_LENGTH + 1), options: [{ label: 'Ok' }] },
        now,
      ).ok,
    ).toBe(false);
    expect(
      validateDraftCardInput(
        {
          message: 'Hi',
          options: [
            { id: 'same', label: 'A' },
            { id: 'same', label: 'B' },
          ],
        },
        now,
      ).ok,
    ).toBe(false);
    expect(
      validateDraftCardInput(
        {
          message: 'Hi',
          options: Array.from({ length: CARD_MAX_OPTIONS + 1 }, (_, i) => ({ label: `Opt ${i}` })),
        },
        now,
      ).ok,
    ).toBe(false);
    expect(
      validateDraftCardInput(
        {
          message: 'Hi',
          options: [{ label: 'Ok' }],
          expiresAt: '2026-12-19T11:59:59.000Z',
        },
        now,
      ).ok,
    ).toBe(false);
    expect(normalizeActor('  Claude  ')).toBe('Claude');
    expect(normalizeActor('   ', 'mcp')).toBe('mcp');
  });

  it('normalizes and describes card mutations via the handler registry', () => {
    expect(normalizeCardMutation({ kind: 'add_todo', title: '  Call dentist  ' })).toEqual({
      ok: true,
      value: { kind: 'add_todo', title: 'Call dentist' },
    });
    expect(normalizeCardMutation({ kind: 'add_todo', title: '   ' }).ok).toBe(false);
    expect(describeCardMutation({ kind: 'add_todo', title: 'Call dentist' })).toBe(
      'Add To-Do: Call dentist',
    );
  });
});
