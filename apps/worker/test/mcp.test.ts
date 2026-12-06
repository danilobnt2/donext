import * as Automerge from '@automerge/automerge';
import {
  addTodo,
  decodeFrame,
  encodeFrame,
  listTodos,
  TITLE_MAX_LENGTH,
  type BoardDoc,
  type Todo,
} from '@donext/shared';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { env, SELF } from 'cloudflare:test';
import { base64url } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';

const BASE = 'http://localhost:8787';
const MCP_URL = `${BASE}/mcp`;
const REDIRECT_URI = 'http://127.0.0.1:4321/callback';

let userSeq = 0;

function nextAlias(prefix = 'mcp'): string {
  return `${prefix}${++userSeq}`;
}

async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64url.encode(bytes);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url.encode(new Uint8Array(digest)) };
}

async function devSignIn(alias: string): Promise<string> {
  const res = await SELF.fetch(`${BASE}/api/v1/auth/login?as=${alias}`, { redirect: 'manual' });
  expect(res.status).toBe(302);
  const cookie = (res.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  expect(cookie).toMatch(/^session=.+/);
  return cookie;
}

async function registerDcrClient(name = 'Test MCP Client'): Promise<{ client_id: string }> {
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
  return (await res.json()) as { client_id: string };
}

function extractConsentHandle(html: string): string {
  const match = /name="handle"\s+value="([^"]+)"/.exec(html);
  expect(match?.[1]).toBeTruthy();
  return match![1]!;
}

function extractCookiePairs(headers: Headers): string[] {
  return headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .filter(Boolean);
}

async function authorizeAndGetTokens(options: {
  alias: string;
  clientId?: string;
  requestedScopes?: string[];
  approvedScopes?: string[];
  redirectUri?: string;
  fetcher?: (request: Request) => Promise<Response>;
  origin?: string;
}): Promise<{ accessToken: string; refreshToken?: string; sessionCookie: string }> {
  const origin = options.origin ?? BASE;
  const doFetch = options.fetcher ?? ((req: Request) => SELF.fetch(req));
  const redirectUri = options.redirectUri ?? REDIRECT_URI;
  const requestedScopes = options.requestedScopes ?? ['todos:read', 'todos:write'];
  const approvedScopes = options.approvedScopes ?? requestedScopes;

  let clientId = options.clientId;
  if (!clientId) {
    const reg = await registerDcrClient();
    clientId = reg.client_id;
  }

  const sessionCookie = await devSignIn(options.alias);
  const { verifier, challenge } = await createPkce();
  const state = `st_${++userSeq}`;

  const authUrl = new URL(`${origin}/oauth/authorize`);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('resource', `${origin}/mcp`);
  if (requestedScopes.length > 0) {
    authUrl.searchParams.set('scope', requestedScopes.join(' '));
  }

  const consentRes = await doFetch(new Request(authUrl, { headers: { Cookie: sessionCookie } }));
  expect(consentRes.status).toBe(200);
  const consentHtml = await consentRes.text();
  const handle = extractConsentHandle(consentHtml);
  const consentCookies = [sessionCookie, ...extractCookiePairs(consentRes.headers)].join('; ');

  const form = new URLSearchParams();
  form.set('handle', handle);
  form.set('decision', 'approve');
  for (const s of approvedScopes) form.append('scope', s);

  const approveRes = await doFetch(
    new Request(`${origin}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Cookie: consentCookies,
        Origin: origin,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      redirect: 'manual',
    }),
  );
  expect(approveRes.status).toBe(302);
  const callback = new URL(approveRes.headers.get('Location')!);
  expect(callback.origin + callback.pathname).toBe(redirectUri);
  expect(callback.searchParams.get('state')).toBe(state);
  expect(callback.searchParams.get('iss')).toBe(origin);
  const code = callback.searchParams.get('code');
  expect(code).toBeTruthy();

  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code: code!,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource: `${origin}/mcp`,
  });
  const tokenRes = await doFetch(
    new Request(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenBody.toString(),
    }),
  );
  expect(tokenRes.status).toBe(200);
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    token_type: string;
  };
  expect(tokens.token_type.toLowerCase()).toBe('bearer');
  expect(tokens.access_token).toBeTruthy();
  return {
    accessToken: tokens.access_token,
    ...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {}),
    sessionCookie,
  };
}

function createMcpClient(
  accessToken: string,
  mode: 'legacy' | { pin: '2026-07-28' } = { pin: '2026-07-28' },
): { client: Client; transport: StreamableHTTPClientTransport } {
  const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
    fetch: (input, init) => SELF.fetch(input, init),
  });
  const client = new Client(
    { name: 'donext-test-client', version: '1.0.0' },
    { versionNegotiation: { mode } },
  );
  return { client, transport };
}

class SyncPeer {
  docId = '';
  doc: Automerge.Doc<BoardDoc> | null = null;
  syncState = Automerge.initSyncState();
  private waiters: Array<() => void> = [];
  private chain = Promise.resolve();

  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener('message', (event) => {
      const data = event.data as ArrayBuffer | Blob;
      this.chain = this.chain.then(async () => {
        const buf = data instanceof Blob ? await data.arrayBuffer() : data;
        const frame = decodeFrame(new Uint8Array(buf));
        if (!frame) return;
        if (frame.kind === 'reset') {
          this.docId = frame.docId;
          this.doc = Automerge.load<BoardDoc>(frame.data);
          this.syncState = Automerge.initSyncState();
          this.flush();
        } else if (this.doc && frame.docId === this.docId) {
          [this.doc, this.syncState] = Automerge.receiveSyncMessage(
            this.doc,
            this.syncState,
            frame.data,
          );
          this.flush();
        }
        for (const w of this.waiters.splice(0)) w();
      });
    });
  }

  static async connect(cookie: string): Promise<SyncPeer> {
    const res = await SELF.fetch(`${BASE}/api/v1/sync`, {
      headers: { Upgrade: 'websocket', Cookie: cookie },
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    ws.accept();
    const peer = new SyncPeer(ws);
    ws.send(encodeFrame('sync', ''));
    await peer.until(() => peer.doc !== null);
    return peer;
  }

  flush(): void {
    if (!this.doc) return;
    const [next, msg] = Automerge.generateSyncMessage(this.doc, this.syncState);
    this.syncState = next;
    if (msg) this.ws.send(encodeFrame('sync', this.docId, msg));
  }

  titles(): string[] {
    return this.doc ? listTodos(this.doc).map((t) => t.title) : [];
  }

  async until(pred: () => boolean): Promise<void> {
    while (!pred()) await new Promise<void>((r) => this.waiters.push(r));
  }

  close(): void {
    this.ws.close(1000);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MCP OAuth 2.1 discovery, consent, CIMD, and tools', () => {
  it('publishes RFC 9728 / RFC 8414 metadata and challenges unauthenticated /mcp requests', async () => {
    const unauth = await SELF.fetch(MCP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(unauth.status).toBe(401);
    const wwwAuth = unauth.headers.get('WWW-Authenticate') ?? '';
    expect(wwwAuth).toContain('Bearer');
    expect(wwwAuth).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );

    const prmRes = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(prmRes.status).toBe(200);
    const prm = (await prmRes.json()) as Record<string, unknown>;
    expect(prm).toMatchObject({
      resource: MCP_URL,
      authorization_servers: [BASE],
      scopes_supported: ['todos:read', 'todos:write'],
      resource_name: 'Do Next',
    });

    const asRes = await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server`);
    expect(asRes.status).toBe(200);
    const asMeta = (await asRes.json()) as Record<string, unknown>;
    expect(asMeta).toMatchObject({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/oauth/token`,
      registration_endpoint: `${BASE}/oauth/register`,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('redirects unauthenticated /oauth/authorize to human login, shows consent, and handles Deny', async () => {
    const { client_id } = await registerDcrClient('Accountability Companion');
    const { challenge } = await createPkce();
    const state = 'deny_state_1';
    const authPath =
      `/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}` +
      `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
      `&code_challenge=${challenge}&code_challenge_method=S256` +
      `&scope=${encodeURIComponent('todos:read todos:write')}` +
      `&resource=${encodeURIComponent(MCP_URL)}&state=${state}`;

    // Unauthenticated -> redirect to /api/v1/auth/login with return_to.
    const unauthRes = await SELF.fetch(`${BASE}${authPath}`, { redirect: 'manual' });
    expect(unauthRes.status).toBe(302);
    const loginLoc = new URL(unauthRes.headers.get('Location')!, BASE);
    expect(loginLoc.pathname).toBe('/api/v1/auth/login');
    expect(loginLoc.searchParams.get('return_to')).toBe(authPath);

    // Completing dev login preserves return_to back to /oauth/authorize.
    loginLoc.searchParams.set('as', nextAlias('login'));
    const loginRes = await SELF.fetch(loginLoc, { redirect: 'manual' });
    expect(loginRes.status).toBe(302);
    expect(loginRes.headers.get('Location')).toBe(authPath);
    const sessionCookie = extractCookiePairs(loginRes.headers)[0]!;

    // Signed-in GET renders the consent screen with client name, redirect host, and loopback warning.
    const consentRes = await SELF.fetch(`${BASE}${authPath}`, {
      headers: { Cookie: sessionCookie },
    });
    expect(consentRes.status).toBe(200);
    expect(consentRes.headers.get('X-Frame-Options')).toBe('DENY');
    expect(consentRes.headers.get('Cache-Control')).toContain('no-store');
    const html = await consentRes.text();
    expect(html).toContain('Accountability Companion');
    expect(html).toContain('127.0.0.1');
    expect(html).toContain('Local app redirect');

    // Clicking Deny redirects back with error=access_denied, state, and RFC 9207 iss.
    const handle = extractConsentHandle(html);
    const cookies = [sessionCookie, ...extractCookiePairs(consentRes.headers)].join('; ');
    const denyRes = await SELF.fetch(`${BASE}/oauth/authorize`, {
      method: 'POST',
      headers: {
        Cookie: cookies,
        Origin: BASE,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ handle, decision: 'deny' }).toString(),
      redirect: 'manual',
    });
    expect(denyRes.status).toBe(302);
    const denyTarget = new URL(denyRes.headers.get('Location')!);
    expect(denyTarget.origin + denyTarget.pathname).toBe(REDIRECT_URI);
    expect(denyTarget.searchParams.get('error')).toBe('access_denied');
    expect(denyTarget.searchParams.get('state')).toBe(state);
    expect(denyTarget.searchParams.get('iss')).toBe(BASE);
  });

  it('supports CIMD (Client ID Metadata Document) clients end-to-end', async () => {
    const cimdClientId = 'https://assistant.example/oauth-client.json';
    const cimdRedirect = 'https://assistant.example/oauth/callback';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === cimdClientId) {
        return Response.json({
          client_id: cimdClientId,
          client_name: 'Example AI Assistant',
          redirect_uris: [cimdRedirect],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        });
      }
      throw new Error(`Unexpected outbound fetch: ${url}`);
    });

    const prodOrigin = 'https://donext.orben.dev';
    const prodEnv = {
      ...env,
      ENVIRONMENT: 'production',
      PUBLIC_ORIGIN: prodOrigin,
      SESSION_SECRET: 'prod-test-session-secret-at-least-32-bytes!',
    };
    const devSession = await worker.fetch(
      new Request(`${BASE}/api/v1/auth/login?as=${nextAlias('cimd')}`),
      { ...env, SESSION_SECRET: prodEnv.SESSION_SECRET },
    );
    const rawSessionVal = extractCookiePairs(devSession.headers)[0]!.replace(/^session=/, '');
    const prodSessionCookie = `__Host-session=${rawSessionVal}`;

    const { verifier, challenge } = await createPkce();
    const authUrl = new URL(`${prodOrigin}/oauth/authorize`);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', cimdClientId);
    authUrl.searchParams.set('redirect_uri', cimdRedirect);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'todos:read todos:write');
    authUrl.searchParams.set('resource', `${prodOrigin}/mcp`);
    authUrl.searchParams.set('state', 'cimd_st');

    const consentRes = await worker.fetch(
      new Request(authUrl, { headers: { Cookie: prodSessionCookie } }),
      prodEnv,
    );
    expect(consentRes.status).toBe(200);
    const html = await consentRes.text();
    expect(html).toContain('Example AI Assistant');
    expect(html).toContain('assistant.example');

    const handle = extractConsentHandle(html);
    const cookies = [prodSessionCookie, ...extractCookiePairs(consentRes.headers)].join('; ');
    const approveRes = await worker.fetch(
      new Request(`${prodOrigin}/oauth/authorize`, {
        method: 'POST',
        headers: {
          Cookie: cookies,
          Origin: prodOrigin,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams([
          ['handle', handle],
          ['decision', 'approve'],
          ['scope', 'todos:read'],
          ['scope', 'todos:write'],
        ]).toString(),
      }),
      prodEnv,
    );
    expect(approveRes.status).toBe(302);
    const callback = new URL(approveRes.headers.get('Location')!);
    expect(callback.searchParams.get('iss')).toBe(prodOrigin);
    const code = callback.searchParams.get('code')!;

    const tokenRes = await worker.fetch(
      new Request(`${prodOrigin}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: cimdClientId,
          redirect_uri: cimdRedirect,
          code_verifier: verifier,
          resource: `${prodOrigin}/mcp`,
        }).toString(),
      }),
      prodEnv,
    );
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    const client = new Client(
      { name: 'cimd-client', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(`${prodOrigin}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${access_token}` } },
      fetch: (input, init) => worker.fetch(new Request(input, init), prodEnv),
    });
    await client.connect(transport);
    expect(client.getProtocolEra()).toBe('modern');
    const res = await client.callTool({ name: 'list_todos', arguments: {} });
    expect(res.structuredContent).toEqual({ todos: [] });
    await client.close();
  });

  it('exposes only list_todos and add_todo on both 2026-07-28 and legacy eras, syncing live with WebSocket peers', async () => {
    const alias = nextAlias('sync');
    const { accessToken, sessionCookie } = await authorizeAndGetTokens({ alias });

    const peer = await SyncPeer.connect(sessionCookie);
    const { client, transport } = createMcpClient(accessToken, { pin: '2026-07-28' });
    await client.connect(transport);
    expect(client.getProtocolEra()).toBe('modern');

    // Only existing functionalities are exposed.
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['add_todo', 'list_todos']);

    // Initially empty.
    const initial = await client.callTool({ name: 'list_todos', arguments: {} });
    expect(initial.structuredContent).toEqual({ todos: [] });

    // Adding a To-Do via MCP persists and fans out live to the connected WebSocket peer.
    const added = await client.callTool({
      name: 'add_todo',
      arguments: { title: '  Renew passport  ' },
    });
    expect(added.isError).toBeFalsy();
    const createdTodo = (added.structuredContent as { todo: Todo }).todo;
    expect(createdTodo.title).toBe('Renew passport');
    expect(createdTodo.state).toBe('new');
    await peer.until(() => peer.titles().includes('Renew passport'));
    expect(peer.titles()).toEqual(['Renew passport']);

    // Adding a To-Do from the WebSocket peer becomes visible in MCP list_todos (newest first).
    const peerAdded = addTodo(peer.doc!, 'Book train tickets', Date.now() + 1000);
    if (peerAdded.ok) peer.doc = peerAdded.doc;
    peer.flush();
    // Wait until server processes the WebSocket update.
    await new Promise((r) => setTimeout(r, 50));

    const listed = await client.callTool({ name: 'list_todos', arguments: {} });
    const todos = (listed.structuredContent as { todos: Todo[] }).todos;
    expect(todos.map((t) => t.title)).toEqual(['Book train tickets', 'Renew passport']);

    // Validation errors use shared rules and return tool errors without mutating the board.
    const blank = await client.callTool({ name: 'add_todo', arguments: { title: '   ' } });
    expect(blank.isError).toBe(true);
    const tooLong = await client.callTool({
      name: 'add_todo',
      arguments: { title: 'x'.repeat(TITLE_MAX_LENGTH + 1) },
    });
    expect(tooLong.isError).toBe(true);

    // 2025-era legacy MCP clients also work against the same endpoint.
    const legacy = createMcpClient(accessToken, 'legacy');
    await legacy.client.connect(legacy.transport);
    expect(legacy.client.getProtocolEra()).toBe('legacy');
    const legacyTools = await legacy.client.listTools();
    expect(legacyTools.tools.map((t) => t.name).sort()).toEqual(['add_todo', 'list_todos']);
    const legacyList = await legacy.client.callTool({ name: 'list_todos', arguments: {} });
    expect((legacyList.structuredContent as { todos: Todo[] }).todos.map((t) => t.title)).toEqual([
      'Book train tickets',
      'Renew passport',
    ]);

    await legacy.client.close();
    await client.close();
    peer.close();
  });

  it('isolates boards per user and enforces per-tool scopes with 403 insufficient_scope challenges', async () => {
    const alice = await authorizeAndGetTokens({ alias: nextAlias('alice') });
    const bob = await authorizeAndGetTokens({ alias: nextAlias('bob') });

    const aliceMcp = createMcpClient(alice.accessToken);
    const bobMcp = createMcpClient(bob.accessToken);
    await aliceMcp.client.connect(aliceMcp.transport);
    await bobMcp.client.connect(bobMcp.transport);

    await aliceMcp.client.callTool({ name: 'add_todo', arguments: { title: 'Alice goal' } });
    await bobMcp.client.callTool({ name: 'add_todo', arguments: { title: 'Bob goal' } });

    const aliceList = await aliceMcp.client.callTool({ name: 'list_todos', arguments: {} });
    const bobList = await bobMcp.client.callTool({ name: 'list_todos', arguments: {} });
    expect((aliceList.structuredContent as { todos: Todo[] }).todos.map((t) => t.title)).toEqual([
      'Alice goal',
    ]);
    expect((bobList.structuredContent as { todos: Todo[] }).todos.map((t) => t.title)).toEqual([
      'Bob goal',
    ]);

    await aliceMcp.client.close();
    await bobMcp.client.close();

    // Read-only grant: list_todos works, add_todo triggers 403 insufficient_scope for todos:write.
    const readOnly = await authorizeAndGetTokens({
      alias: nextAlias('readonly'),
      requestedScopes: ['todos:read', 'todos:write'],
      approvedScopes: ['todos:read'],
    });
    const readClient = createMcpClient(readOnly.accessToken);
    await readClient.client.connect(readClient.transport);
    const okRead = await readClient.client.callTool({ name: 'list_todos', arguments: {} });
    expect(okRead.structuredContent).toEqual({ todos: [] });
    await readClient.client.close();

    const stepUpRes = await SELF.fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${readOnly.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'add_todo',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'add_todo',
          arguments: { title: 'Should require write scope' },
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    expect(stepUpRes.status).toBe(403);
    const stepUpHeader = stepUpRes.headers.get('WWW-Authenticate') ?? '';
    expect(stepUpHeader).toContain('error="insufficient_scope"');
    expect(stepUpHeader).toContain('scope="todos:write"');
    expect(stepUpHeader).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });
});
