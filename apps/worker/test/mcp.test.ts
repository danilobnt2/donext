import * as Automerge from '@automerge/automerge';
import {
  CARD_LIMIT,
  decodeFrame,
  encodeFrame,
  listTodos,
  TITLE_MAX_LENGTH,
  type ActionCard,
  type BoardDoc,
  type Todo,
} from '@donext/shared';
import {
  Client,
  InsufficientScopeError,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { env, SELF } from 'cloudflare:test';
import { base64url } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const BASE = 'http://localhost:8787';
const MCP_URL = `${BASE}/mcp`;
const REDIRECT_URI = 'http://127.0.0.1:4321/callback';
const ALL_SCOPES = ['todos:read', 'todos:write', 'cards:read', 'cards:write'];

let seq = 0;
const nextAlias = (prefix = 'mcp') => `${prefix}${++seq}`;
const cookiesFrom = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter(Boolean);

async function pkce() {
  const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url.encode(new Uint8Array(digest)) };
}

async function registerClient(name = 'Test Client') {
  const res = await SELF.fetch(`${BASE}/oauth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

async function authorize(opts: {
  alias: string;
  clientId?: string;
  clientName?: string;
  approvedScopes?: string[];
  decision?: 'approve' | 'deny';
  redirectUri?: string;
  origin?: string;
  postOrigin?: string;
  sessionCookie?: string;
  fetcher?: (req: Request) => Promise<Response>;
}) {
  const origin = opts.origin ?? BASE;
  const redirectUri = opts.redirectUri ?? REDIRECT_URI;
  const doFetch = opts.fetcher ?? ((req: Request) => SELF.fetch(req));
  const clientId = opts.clientId ?? (await registerClient(opts.clientName));
  const sessionCookie =
    opts.sessionCookie ??
    cookiesFrom(
      await SELF.fetch(`${BASE}/api/v1/auth/login?as=${opts.alias}`, { redirect: 'manual' }),
    )[0]!;

  const { verifier, challenge } = await pkce();
  const authUrl = `${origin}/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: ALL_SCOPES.join(' '),
    resource: `${origin}/mcp`,
    state: 'st1',
  })}`;

  const consentRes = await doFetch(new Request(authUrl, { headers: { Cookie: sessionCookie } }));
  expect(consentRes.status).toBe(200);
  expect(consentRes.headers.get('Referrer-Policy')).toBe('same-origin');
  expect(consentRes.headers.get('Content-Security-Policy')).not.toContain('form-action');
  const consentHtml = await consentRes.text();
  const handle = /name="handle"\s+value="([^"]+)"/.exec(consentHtml)![1]!;

  const form = new URLSearchParams({ handle, decision: opts.decision ?? 'approve' });
  for (const s of opts.approvedScopes ?? ALL_SCOPES) form.append('scope', s);

  const postRes = await doFetch(
    new Request(`${origin}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Cookie: [sessionCookie, ...cookiesFrom(consentRes)].join('; '),
        Origin: opts.postOrigin ?? origin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      redirect: 'manual',
    }),
  );
  expect(postRes.status).toBe(302);
  const callback = new URL(postRes.headers.get('Location')!);
  if (opts.decision === 'deny') return { callback, consentHtml, sessionCookie, accessToken: '' };

  const tokenRes = await doFetch(
    new Request(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: callback.searchParams.get('code')!,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }).toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  return { callback, consentHtml, sessionCookie, accessToken: access_token };
}

async function connectMcp(
  accessToken: string,
  opts: { url?: string; mode?: 'legacy' | { pin: '2026-07-28' }; fetcher?: typeof fetch } = {},
) {
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    { versionNegotiation: { mode: opts.mode ?? { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(opts.url ?? MCP_URL), {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      fetch: opts.fetcher ?? ((input, init) => SELF.fetch(input, init)),
    }),
  );
  return client;
}

const todoTitles = (res: Awaited<ReturnType<Client['callTool']>>) =>
  (res.structuredContent as { todos: Todo[] }).todos.map((t) => t.title);

afterEach(() => vi.restoreAllMocks());

describe('MCP OAuth 2.1 and To-Do tools', () => {
  it('advertises OAuth discovery metadata and challenges unauthenticated /mcp calls', async () => {
    const unauth = await SELF.fetch(MCP_URL, { method: 'POST', body: '{}' });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('WWW-Authenticate')).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );

    const asMeta = await (
      await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`)
    ).json();
    expect(asMeta).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      client_id_metadata_document_supported: true,
    });
  });

  it('redirects through human login, renders consent, and supports Deny + CIMD', async () => {
    const clientId = await registerClient('Companion');
    const { challenge } = await pkce();
    const authPath = `/oauth/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      scope: 'todos:read',
      resource: MCP_URL,
    })}`;

    const unauth = await SELF.fetch(`${BASE}${authPath}`, { redirect: 'manual' });
    const loginLoc = new URL(unauth.headers.get('Location')!, BASE);
    expect(loginLoc.pathname).toBe('/api/v1/auth/login');
    expect(loginLoc.searchParams.get('return_to')).toBe(authPath);

    loginLoc.searchParams.set('as', nextAlias('login'));
    const loginRes = await SELF.fetch(loginLoc, { redirect: 'manual' });
    expect(loginRes.headers.get('Location')).toBe(authPath);

    const denied = await authorize({
      alias: nextAlias('deny'),
      clientId,
      decision: 'deny',
      postOrigin: 'null',
    });
    expect(denied.consentHtml).toContain('Companion');
    expect(denied.consentHtml).toContain('Local app redirect');
    expect(denied.callback.searchParams.get('error')).toBe('access_denied');
    expect(denied.callback.searchParams.get('iss')).toBe(BASE);

    const crossOrigin = await SELF.fetch(`${BASE}/oauth/authorize`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(crossOrigin.status).toBe(403);

    // CIMD client on production HTTPS origin.
    const cimdId = 'https://assistant.example/oauth-client.json';
    const cimdRedirect = 'https://assistant.example/oauth/callback';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({
        client_id: cimdId,
        client_name: 'Example AI',
        redirect_uris: [cimdRedirect],
        token_endpoint_auth_method: 'none',
      }),
    );

    const prodOrigin = 'https://donext.orben.dev';
    const prodEnv = {
      ...env,
      ENVIRONMENT: 'production',
      PUBLIC_ORIGIN: prodOrigin,
      SESSION_SECRET: 'prod-test-session-secret-at-least-32-bytes!',
    };
    const devLogin = await worker.fetch(
      new Request(`${BASE}/api/v1/auth/login?as=${nextAlias()}`),
      {
        ...env,
        SESSION_SECRET: prodEnv.SESSION_SECRET,
      },
    );
    const prodFetch = (req: Request) => worker.fetch(req, prodEnv);
    const cimd = await authorize({
      alias: 'unused',
      clientId: cimdId,
      redirectUri: cimdRedirect,
      origin: prodOrigin,
      sessionCookie: `__Host-${cookiesFrom(devLogin)[0]!}`,
      fetcher: prodFetch,
    });
    expect(cimd.consentHtml).toContain('assistant.example');

    const client = await connectMcp(cimd.accessToken, {
      url: `${prodOrigin}/mcp`,
      fetcher: (input, init) => prodFetch(new Request(input, init)),
    });
    expect(todoTitles(await client.callTool({ name: 'list_todos', arguments: {} }))).toEqual([]);
    await client.close();
  });

  it('exposes only list_todos and add_todo (modern + legacy) and syncs live to WebSocket', async () => {
    const { accessToken, sessionCookie } = await authorize({ alias: nextAlias('sync') });

    const ws = (
      await SELF.fetch(`${BASE}/api/v1/sync`, {
        headers: { Upgrade: 'websocket', Cookie: sessionCookie },
      })
    ).webSocket!;
    ws.accept();
    let docId = '';
    let doc: Automerge.Doc<BoardDoc> | null = null;
    let syncState = Automerge.initSyncState();
    const waiters: Array<() => void> = [];
    const waitFor = async (pred: () => boolean) => {
      while (!pred()) await new Promise<void>((r) => waiters.push(r));
    };
    ws.addEventListener('message', (e) => {
      void (async () => {
        const frame = decodeFrame(
          new Uint8Array(e.data instanceof Blob ? await e.data.arrayBuffer() : e.data),
        );
        if (!frame) return;
        if (frame.kind === 'reset') {
          docId = frame.docId;
          doc = Automerge.load<BoardDoc>(frame.data);
          syncState = Automerge.initSyncState();
        } else if (doc && frame.docId === docId) {
          [doc, syncState] = Automerge.receiveSyncMessage(doc, syncState, frame.data);
        }
        const [next, msg] = Automerge.generateSyncMessage(doc!, syncState);
        syncState = next;
        if (msg) ws.send(encodeFrame('sync', docId, msg));
        for (const w of waiters.splice(0)) w();
      })();
    });
    ws.send(encodeFrame('sync', ''));
    await waitFor(() => doc !== null);

    const client = await connectMcp(accessToken, { mode: { pin: '2026-07-28' } });
    expect(client.getProtocolEra()).toBe('modern');
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
      'add_todo',
      'draft_card',
      'list_cards',
      'list_todos',
    ]);

    const added = await client.callTool({
      name: 'add_todo',
      arguments: { title: '  Renew passport  ' },
    });
    expect((added.structuredContent as { todo: Todo }).todo).toMatchObject({
      title: 'Renew passport',
      state: 'new',
    });
    await waitFor(() => listTodos(doc!).some((t) => t.title === 'Renew passport'));

    expect((await client.callTool({ name: 'add_todo', arguments: { title: '   ' } })).isError).toBe(
      true,
    );
    expect(
      (
        await client.callTool({
          name: 'add_todo',
          arguments: { title: 'x'.repeat(TITLE_MAX_LENGTH + 1) },
        })
      ).isError,
    ).toBe(true);

    const legacy = await connectMcp(accessToken, { mode: 'legacy' });
    expect(legacy.getProtocolEra()).toBe('legacy');
    expect(todoTitles(await legacy.callTool({ name: 'list_todos', arguments: {} }))).toEqual([
      'Renew passport',
    ]);

    await legacy.close();
    await client.close();
    ws.close(1000);
  });

  it('isolates boards per user and enforces per-tool scopes', async () => {
    const alice = await connectMcp((await authorize({ alias: nextAlias('alice') })).accessToken);
    const bob = await connectMcp((await authorize({ alias: nextAlias('bob') })).accessToken);
    await alice.callTool({ name: 'add_todo', arguments: { title: 'Alice goal' } });
    await bob.callTool({ name: 'add_todo', arguments: { title: 'Bob goal' } });
    expect(todoTitles(await alice.callTool({ name: 'list_todos', arguments: {} }))).toEqual([
      'Alice goal',
    ]);
    await alice.close();
    await bob.close();

    const readOnly = await authorize({ alias: nextAlias('ro'), approvedScopes: ['todos:read'] });
    const roClient = await connectMcp(readOnly.accessToken);
    expect(todoTitles(await roClient.callTool({ name: 'list_todos', arguments: {} }))).toEqual([]);
    const err = await roClient
      .callTool({ name: 'add_todo', arguments: { title: 'Blocked' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsufficientScopeError);
    expect((err as InsufficientScopeError).requiredScope).toBe('todos:write');
    expect((err as InsufficientScopeError).resourceMetadataUrl?.href).toBe(
      `${BASE}/.well-known/oauth-protected-resource/mcp`,
    );

    const cardErr = await roClient
      .callTool({
        name: 'draft_card',
        arguments: { message: 'Blocked card', options: [{ label: 'Ok' }] },
      })
      .catch((e: unknown) => e);
    expect(cardErr).toBeInstanceOf(InsufficientScopeError);
    expect((cardErr as InsufficientScopeError).requiredScope).toBe('cards:write');
    await roClient.close();
  });

  it('drafts Action Cards via MCP, enforces dedupe & cap, notifies WS, and applies/dismisses atomically via REST', async () => {
    const { accessToken, sessionCookie } = await authorize({
      alias: nextAlias('cards'),
      clientName: 'Claude Companion',
    });

    const ws = (
      await SELF.fetch(`${BASE}/api/v1/sync`, {
        headers: { Upgrade: 'websocket', Cookie: sessionCookie },
      })
    ).webSocket!;
    ws.accept();
    let docId = '';
    let doc: Automerge.Doc<BoardDoc> | null = null;
    let syncState = Automerge.initSyncState();
    let cardNotifications = 0;
    const waiters: Array<() => void> = [];
    const waitFor = async (pred: () => boolean) => {
      while (!pred()) await new Promise<void>((r) => waiters.push(r));
    };
    ws.addEventListener('message', (e) => {
      void (async () => {
        const frame = decodeFrame(
          new Uint8Array(e.data instanceof Blob ? await e.data.arrayBuffer() : e.data),
        );
        if (!frame) return;
        if (frame.kind === 'cards') {
          cardNotifications++;
          for (const w of waiters.splice(0)) w();
          return;
        }
        if (frame.kind === 'reset') {
          docId = frame.docId;
          doc = Automerge.load<BoardDoc>(frame.data);
          syncState = Automerge.initSyncState();
        } else if (doc && frame.docId === docId) {
          [doc, syncState] = Automerge.receiveSyncMessage(doc, syncState, frame.data);
        }
        const [next, msg] = Automerge.generateSyncMessage(doc!, syncState);
        syncState = next;
        if (msg) ws.send(encodeFrame('sync', docId, msg));
        for (const w of waiters.splice(0)) w();
      })();
    });
    ws.send(encodeFrame('sync', ''));
    await waitFor(() => doc !== null);

    const client = await connectMcp(accessToken);

    // Draft a card with a dedupeKey and then supersede it with an updated draft.
    const first = await client.callTool({
      name: 'draft_card',
      arguments: {
        message: 'Old check-in',
        dedupeKey: 'birthday_plan',
        options: [{ label: 'Got it' }],
      },
    });
    expect(first.isError).not.toBe(true);

    const drafted = await client.callTool({
      name: 'draft_card',
      arguments: {
        message: 'Ready to split dad’s birthday dinner into two concrete outcomes?',
        dedupeKey: 'birthday_plan',
        options: [
          {
            id: 'apply_both',
            label: 'Add both To-Dos',
            mutations: [
              { kind: 'add_todo', title: 'Shortlist 3 dinner venues' },
              { kind: 'add_todo', title: 'Confirm guest list' },
            ],
          },
          { id: 'skip', label: 'Not now' },
        ],
      },
    });
    const card = (drafted.structuredContent as { card: ActionCard }).card;
    expect(card.actor).toBe('Claude Companion');
    expect(card.sequence).toBe('predetermined');
    expect(card.status).toBe('open');
    await waitFor(() => cardNotifications >= 2);

    const listedMcp = await client.callTool({ name: 'list_cards', arguments: {} });
    const mcpCards = (listedMcp.structuredContent as { cards: ActionCard[] }).cards;
    expect(mcpCards.map((c) => c.id)).toEqual([card.id]);

    const listedRest = await SELF.fetch(`${BASE}/api/v1/cards`, {
      headers: { Cookie: sessionCookie },
    });
    expect(listedRest.status).toBe(200);
    expect(((await listedRest.json()) as { cards: ActionCard[] }).cards.map((c) => c.id)).toEqual([
      card.id,
    ]);

    // Cross-origin POSTs must be rejected.
    const crossOrigin = await SELF.fetch(`${BASE}/api/v1/cards/${card.id}/dismiss`, {
      method: 'POST',
      headers: { Cookie: sessionCookie, Origin: 'https://evil.example' },
    });
    expect(crossOrigin.status).toBe(403);

    // Confirming executes both add_todo mutations atomically and syncs to WebSocket.
    const beforeNotes = cardNotifications;
    const applyRes = await SELF.fetch(`${BASE}/api/v1/cards/${card.id}/action`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookie,
        Origin: BASE,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ optionId: 'apply_both' }),
    });
    expect(applyRes.status).toBe(200);
    const appliedBody = (await applyRes.json()) as { card: ActionCard; addedTodos: Todo[] };
    expect(appliedBody.card.status).toBe('applied');
    expect(appliedBody.addedTodos.map((t) => t.title)).toEqual([
      'Shortlist 3 dinner venues',
      'Confirm guest list',
    ]);
    await waitFor(() => cardNotifications > beforeNotes);
    await waitFor(() => listTodos(doc!).length === 2);

    // Re-applying an already-closed card returns 409 Conflict.
    const dupApply = await SELF.fetch(`${BASE}/api/v1/cards/${card.id}/action`, {
      method: 'POST',
      headers: {
        Cookie: sessionCookie,
        Origin: BASE,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ optionId: 'apply_both' }),
    });
    expect(dupApply.status).toBe(409);

    // Drafting more than CARD_LIMIT cards automatically expires the oldest ones.
    const ids: string[] = [];
    for (let i = 0; i < CARD_LIMIT + 2; i++) {
      const res = await client.callTool({
        name: 'draft_card',
        arguments: { message: `Card ${i}`, options: [{ label: 'Ack' }] },
      });
      ids.push((res.structuredContent as { card: ActionCard }).card.id);
    }
    const capped = (
      (await client.callTool({ name: 'list_cards', arguments: {} })).structuredContent as {
        cards: ActionCard[];
      }
    ).cards;
    expect(capped).toHaveLength(CARD_LIMIT);
    expect(capped.map((c) => c.id)).not.toContain(ids[0]);
    expect(capped.map((c) => c.id)).not.toContain(ids[1]);

    // Dismissing an open card closes it without adding To-Dos.
    const dismissRes = await SELF.fetch(`${BASE}/api/v1/cards/${ids[ids.length - 1]}/dismiss`, {
      method: 'POST',
      headers: { Cookie: sessionCookie, Origin: BASE },
    });
    expect(dismissRes.status).toBe(200);
    expect(((await dismissRes.json()) as { card: ActionCard }).card.status).toBe('dismissed');
    expect(listTodos(doc!)).toHaveLength(2);

    await client.close();
    ws.close(1000);
  });
});
