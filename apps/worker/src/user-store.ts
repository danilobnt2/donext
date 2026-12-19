import * as Automerge from '@automerge/automerge';
import {
  CARD_LIMIT,
  addTodo as addTodoToDoc,
  applyCardMutations,
  applyValidatedSync,
  createBoard,
  createCardId,
  decodeFrame,
  encodeFrame,
  listTodos as listTodosFromDoc,
  normalizeActor,
  validateDraftCardInput,
  type ActionCard,
  type BoardDoc,
  type CardRound,
  type CardSequence,
  type CardStatus,
  type DraftCardInput,
  type Todo,
} from '@donext/shared';
import { DurableObject } from 'cloudflare:workers';

type BoardRow = { doc_id: string; snapshot: ArrayBuffer };

type CardRow = {
  id: string;
  actor: string;
  sequence: string;
  status: string;
  dedupe_key: string | null;
  rounds_json: string;
  created_at: number;
  updated_at: number;
  expires_at: number | null;
};

export type CardMutationError = {
  ok: false;
  code: 'bad_request' | 'conflict' | 'not_found';
  message: string;
};

/**
 * Holds the canonical Automerge document and Action Cards in Durable Object SQLite storage and
 * validates every incoming WebSocket sync frame on a clone before accepting and broadcasting it.
 */
export class UserStore extends DurableObject<Env> {
  private docId!: string;
  private doc!: Automerge.Doc<BoardDoc>;
  private readonly syncStates = new WeakMap<WebSocket, Automerge.SyncState>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec('DROP TABLE IF EXISTS work_items');
      sql.exec('DROP TABLE IF EXISTS schema_migrations');
      sql.exec('DROP TABLE IF EXISTS __drizzle_migrations');
      sql.exec('CREATE TABLE IF NOT EXISTS board (doc_id TEXT NOT NULL, snapshot BLOB NOT NULL)');
      sql.exec(`
        CREATE TABLE IF NOT EXISTS action_cards (
          id TEXT PRIMARY KEY,
          actor TEXT NOT NULL,
          sequence TEXT NOT NULL,
          status TEXT NOT NULL,
          dedupe_key TEXT,
          rounds_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          expires_at INTEGER
        )
      `);
      sql.exec(
        'CREATE INDEX IF NOT EXISTS idx_action_cards_status_created ON action_cards (status, created_at DESC, id DESC)',
      );

      const row = sql.exec<BoardRow>('SELECT doc_id, snapshot FROM board LIMIT 1').toArray()[0];
      if (row) {
        this.docId = row.doc_id;
        this.doc = Automerge.load<BoardDoc>(new Uint8Array(row.snapshot));
      } else {
        this.writeFreshBoard();
      }
    });
  }

  override fetch(): Response {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    this.syncStates.set(server, Automerge.initSyncState());
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, raw: ArrayBuffer | string): void {
    if (typeof raw === 'string') return this.sendReset(ws);
    const frame = decodeFrame(new Uint8Array(raw));
    if (!frame || frame.kind !== 'sync') return this.sendReset(ws);
    if (frame.docId !== this.docId) return this.sendReset(ws);

    let syncState = this.syncStates.get(ws) ?? Automerge.initSyncState();
    if (frame.data.byteLength > 0) {
      const res = applyValidatedSync(this.doc, this.docId, syncState, frame.data);
      if (!res) return this.sendReset(ws);
      syncState = res.syncState;
      if (res.changed) {
        this.doc = res.doc;
        this.persist();
        for (const peer of this.ctx.getWebSockets()) {
          if (peer !== ws) this.flush(peer, this.syncStates.get(peer) ?? Automerge.initSyncState());
        }
      }
    }
    this.flush(ws, syncState);
  }

  override webSocketClose(ws: WebSocket, code: number, reason: string): void {
    if (code === 1000 || (code >= 3000 && code <= 4999)) ws.close(code, reason);
    else ws.close();
  }

  /** Returns every To-Do on this user's board, newest first. */
  listTodos(): Todo[] {
    return listTodosFromDoc(this.doc);
  }

  /** Appends a validated To-Do to the canonical board and broadcasts it to connected peers. */
  addTodo(title: unknown): { ok: true; todo: Todo } | { ok: false; message: string } {
    const res = addTodoToDoc(this.doc, title);
    if (!res.ok) return { ok: false, message: res.message };
    this.doc = res.doc;
    this.persist();
    this.broadcastBoard();
    return { ok: true, todo: res.todo };
  }

  /** Lists Action Cards for this user, defaulting to open cards newest first. */
  listCards(status: CardStatus | 'all' = 'open'): ActionCard[] {
    const now = Date.now();
    this.expireStaleCards(now);
    const sql = this.ctx.storage.sql;
    const rows =
      status === 'all'
        ? sql
            .exec<CardRow>('SELECT * FROM action_cards ORDER BY created_at DESC, id DESC LIMIT 50')
            .toArray()
        : sql
            .exec<CardRow>(
              'SELECT * FROM action_cards WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 50',
              status,
            )
            .toArray();
    return rows.map(rowToCard);
  }

  /** Drafts a validated single-round predetermined Action Card, enforcing dedupe and the 10-card cap. */
  draftCard(
    input: DraftCardInput,
    actor: unknown,
  ): { ok: true; card: ActionCard } | { ok: false; message: string } {
    const now = Date.now();
    const checked = validateDraftCardInput(input, now);
    if (!checked.ok) return checked;

    this.expireStaleCards(now);
    const sql = this.ctx.storage.sql;
    const { message, options, dedupeKey, expiresAt } = checked.value;
    const cleanActor = normalizeActor(actor);

    if (dedupeKey !== null) {
      sql.exec(
        "UPDATE action_cards SET status = 'expired', updated_at = ? WHERE status = 'open' AND dedupe_key = ?",
        now,
        dedupeKey,
      );
    }

    const openRows = sql
      .exec<{ id: string }>(
        "SELECT id FROM action_cards WHERE status = 'open' ORDER BY created_at ASC, id ASC",
      )
      .toArray();
    const overflow = openRows.length - (CARD_LIMIT - 1);
    for (let i = 0; i < overflow; i++) {
      sql.exec(
        "UPDATE action_cards SET status = 'expired', updated_at = ? WHERE id = ?",
        now,
        openRows[i]!.id,
      );
    }

    const id = createCardId(now);
    const createdIso = new Date(now).toISOString();
    const rounds: CardRound[] = [
      {
        role: 'coach',
        message,
        input: { kind: 'single_choice', options },
        createdAt: createdIso,
      },
    ];

    sql.exec(
      `INSERT INTO action_cards
        (id, actor, sequence, status, dedupe_key, rounds_json, created_at, updated_at, expires_at)
       VALUES (?, ?, 'predetermined', 'open', ?, ?, ?, ?, ?)`,
      id,
      cleanActor,
      dedupeKey,
      JSON.stringify(rounds),
      now,
      now,
      expiresAt,
    );

    this.broadcastCardsChanged();
    return {
      ok: true,
      card: {
        id,
        actor: cleanActor,
        sequence: 'predetermined',
        status: 'open',
        dedupeKey,
        createdAt: createdIso,
        updatedAt: createdIso,
        expiresAt: expiresAt !== null ? new Date(expiresAt).toISOString() : null,
        rounds,
      },
    };
  }

  /** Applies the selected option's 0..N mutations atomically and closes the card. */
  actOnCard(
    cardId: string,
    optionId: string,
  ): { ok: true; card: ActionCard; addedTodos: Todo[] } | CardMutationError {
    const now = Date.now();
    this.expireStaleCards(now);
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<CardRow>('SELECT * FROM action_cards WHERE id = ? LIMIT 1', cardId)
      .toArray()[0];
    if (!row) return { ok: false, code: 'not_found', message: 'Action card not found.' };
    if (row.status !== 'open') {
      return { ok: false, code: 'conflict', message: 'This card is no longer open.' };
    }

    const card = rowToCard(row);
    const latestRound = card.rounds[card.rounds.length - 1];
    if (!latestRound || latestRound.input.kind !== 'single_choice') {
      return { ok: false, code: 'bad_request', message: 'Unsupported card round.' };
    }

    const option = latestRound.input.options.find((o) => o.id === optionId);
    if (!option) {
      return { ok: false, code: 'bad_request', message: 'Unknown option for this card.' };
    }

    const applied = applyCardMutations(this.doc, option.mutations, now);
    if (!applied.ok) {
      return { ok: false, code: 'bad_request', message: applied.message };
    }

    if (applied.addedTodos.length > 0) {
      this.doc = applied.doc;
      this.persist();
      this.broadcastBoard();
    }

    sql.exec(
      "UPDATE action_cards SET status = 'applied', updated_at = ? WHERE id = ?",
      now,
      cardId,
    );
    this.broadcastCardsChanged();

    return {
      ok: true,
      card: {
        ...card,
        status: 'applied',
        updatedAt: new Date(now).toISOString(),
      },
      addedTodos: applied.addedTodos,
    };
  }

  /** Dismisses an open Action Card without mutating the board. */
  dismissCard(cardId: string): { ok: true; card: ActionCard } | CardMutationError {
    const now = Date.now();
    this.expireStaleCards(now);
    const sql = this.ctx.storage.sql;
    const row = sql
      .exec<CardRow>('SELECT * FROM action_cards WHERE id = ? LIMIT 1', cardId)
      .toArray()[0];
    if (!row) return { ok: false, code: 'not_found', message: 'Action card not found.' };
    if (row.status !== 'open') {
      return { ok: false, code: 'conflict', message: 'This card is no longer open.' };
    }

    sql.exec(
      "UPDATE action_cards SET status = 'dismissed', updated_at = ? WHERE id = ?",
      now,
      cardId,
    );
    this.broadcastCardsChanged();

    const card = rowToCard(row);
    return {
      ok: true,
      card: {
        ...card,
        status: 'dismissed',
        updatedAt: new Date(now).toISOString(),
      },
    };
  }

  /** Wipes the active document and its CRDT history, rotating `docId` for every device. */
  resetBoard(): { docId: string } {
    const snapshot = this.writeFreshBoard();
    const reset = encodeFrame('reset', this.docId, snapshot);
    for (const peer of this.ctx.getWebSockets()) {
      this.syncStates.set(peer, Automerge.initSyncState());
      this.send(peer, reset);
    }
    return { docId: this.docId };
  }

  private expireStaleCards(now: number): void {
    const expired = this.ctx.storage.sql
      .exec<{ id: string }>(
        "SELECT id FROM action_cards WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?",
        now,
      )
      .toArray();
    if (expired.length === 0) return;
    this.ctx.storage.sql.exec(
      "UPDATE action_cards SET status = 'expired', updated_at = ? WHERE status = 'open' AND expires_at IS NOT NULL AND expires_at <= ?",
      now,
      now,
    );
    this.broadcastCardsChanged();
  }

  private writeFreshBoard(): Uint8Array {
    const fresh = createBoard();
    this.docId = fresh.docId;
    this.doc = fresh.doc;
    return this.persist();
  }

  private persist(): Uint8Array {
    const snapshot = Automerge.save(this.doc);
    const buf = snapshot.buffer.slice(
      snapshot.byteOffset,
      snapshot.byteOffset + snapshot.byteLength,
    );
    this.ctx.storage.sql.exec('DELETE FROM board');
    this.ctx.storage.sql.exec(
      'INSERT INTO board (doc_id, snapshot) VALUES (?, ?)',
      this.docId,
      buf,
    );
    return snapshot;
  }

  private broadcastBoard(): void {
    for (const peer of this.ctx.getWebSockets()) {
      this.flush(peer, this.syncStates.get(peer) ?? Automerge.initSyncState());
    }
  }

  private broadcastCardsChanged(): void {
    const frame = encodeFrame('cards', this.docId);
    for (const peer of this.ctx.getWebSockets()) {
      this.send(peer, frame);
    }
  }

  private flush(ws: WebSocket, syncState: Automerge.SyncState): void {
    const [nextSync, reply] = Automerge.generateSyncMessage(this.doc, syncState);
    this.syncStates.set(ws, nextSync);
    if (reply) this.send(ws, encodeFrame('sync', this.docId, reply));
  }

  private sendReset(ws: WebSocket): void {
    this.syncStates.set(ws, Automerge.initSyncState());
    this.send(ws, encodeFrame('reset', this.docId, Automerge.save(this.doc)));
  }

  private send(ws: WebSocket, bytes: Uint8Array): void {
    try {
      ws.send(bytes);
    } catch {
      // Closed sockets are cleaned up by the runtime.
    }
  }
}

function rowToCard(row: CardRow): ActionCard {
  return {
    id: row.id,
    actor: row.actor,
    sequence: row.sequence as CardSequence,
    status: row.status as CardStatus,
    dedupeKey: row.dedupe_key,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    expiresAt: row.expires_at !== null ? new Date(row.expires_at).toISOString() : null,
    rounds: JSON.parse(row.rounds_json) as CardRound[],
  };
}
