import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

let userSeq = 0;

function nextUser(): string {
  return `e2e_${Date.now().toString(36)}_${++userSeq}`;
}

async function signIn(
  page: Page,
  user: string = nextUser(),
  returnTo: '/' | '/todos' = '/todos',
): Promise<string> {
  await page.goto(`/api/v1/auth/login?as=${user}&return_to=${encodeURIComponent(returnTo)}`);
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  return user;
}

/** Authorizes a temporary MCP OAuth 2.1 client for the currently signed-in browser session. */
async function getMcpAccessToken(page: Page, clientName: string): Promise<string> {
  const origin = new URL(page.url()).origin;
  const redirectUri = 'http://127.0.0.1:4321/callback';
  const regRes = await page.request.post(`${origin}/oauth/register`, {
    data: {
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
  });
  expect(regRes.status()).toBe(201);
  const { client_id: clientId } = (await regRes.json()) as { client_id: string };

  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const scopes = ['todos:read', 'todos:write', 'cards:read', 'cards:write'];

  const authUrl = `${origin}/oauth/authorize?${new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: scopes.join(' '),
    resource: `${origin}/mcp`,
    state: 'e2e',
  })}`;
  const consentRes = await page.request.get(authUrl);
  expect(consentRes.status()).toBe(200);
  const consentHtml = await consentRes.text();
  const handle = /name="handle"\s+value="([^"]+)"/.exec(consentHtml)![1]!;

  const form = new URLSearchParams({ handle, decision: 'approve' });
  for (const s of scopes) form.append('scope', s);
  const approveRes = await page.request.post(`${origin}/oauth/authorize`, {
    headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    data: form.toString(),
    maxRedirects: 0,
  });
  expect(approveRes.status()).toBe(302);
  const code = new URL(approveRes.headers()['location']!).searchParams.get('code')!;

  const tokenRes = await page.request.post(`${origin}/oauth/token`, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: `${origin}/mcp`,
    }).toString(),
  });
  expect(tokenRes.status()).toBe(200);
  const { access_token } = (await tokenRes.json()) as { access_token: string };
  return access_token;
}

async function callMcpTool(
  page: Page,
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
): Promise<void> {
  const origin = new URL(page.url()).origin;
  const callRes = await page.request.post(`${origin}/mcp`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': name,
    },
    data: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
  });
  expect(callRes.status(), await callRes.text()).toBe(200);
}

test('requires sign-in before showing the app, navigates Home and To-Dos, and clears session on sign-out', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Do Next' })).toBeVisible();
  const signInLink = page.getByRole('link', { name: 'Continue with Google' });
  await expect(signInLink).toBeVisible();
  await expect(page.getByLabel('New To-Do')).toHaveCount(0);

  await signInLink.click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(page.getByText('All caught up')).toBeVisible();
  await expect(page.getByLabel('New To-Do')).toHaveCount(0);

  await page.getByRole('link', { name: 'To-Dos' }).click();
  await expect(page).toHaveURL(/\/todos$/);
  await expect(page.getByLabel('New To-Do')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();

  await signInLink.click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.route('**/api/v1/auth/logout', async (route) => {
    const res = await route.fetch();
    await route.fulfill({
      status: 200,
      headers: { ...res.headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ logoutUrl: '/?logged_out=1' }),
    });
  });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\?logged_out=1$/);
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toBeVisible();
});

test('shows an empty board for a newly signed-in user', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('heading', { name: 'Do Next' })).toBeVisible();
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete all' })).toHaveCount(0);
});

test('creates To-Dos in state New, newest first, and keeps them after a reload', async ({
  page,
}) => {
  await signIn(page);
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

  const input = page.getByLabel('New To-Do');
  await input.fill('Plan dad’s 70th birthday');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(input).toHaveValue('');
  await input.fill('Renew passport');
  await input.press('Enter');

  const items = page.getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText('Renew passport');
  await expect(items.first()).toContainText('New');

  await page.reload();
  await expect(items).toHaveText([/Renew passport/, /Plan dad’s 70th birthday/]);
});

test('rejects blank and over-long titles', async ({ page }) => {
  await signIn(page);
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

  const input = page.getByLabel('New To-Do');
  const add = page.getByRole('button', { name: 'Add' });

  await input.fill('   ');
  await add.click();
  await expect(page.getByRole('alert')).toHaveText('Title is required.');

  await input.fill('x'.repeat(501));
  await add.click();
  await expect(page.getByRole('alert')).toHaveText('Title must be at most 500 characters.');
  await expect(input).toHaveAttribute('aria-invalid', 'true');

  await page.reload();
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();
});

test('isolates To-Do boards per user and deletes all only after confirming', async ({
  page,
  browser,
}) => {
  await signIn(page);
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

  const input = page.getByLabel('New To-Do');
  for (const title of ['Cut the lawn', 'Fix the bike brakes']) {
    await input.fill(title);
    await input.press('Enter');
  }
  await expect(page.getByRole('listitem')).toHaveCount(2);

  const otherContext = await browser.newContext();
  try {
    const otherPage = await otherContext.newPage();
    await signIn(otherPage);
    await expect(otherPage.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

    await otherPage.getByLabel('New To-Do').fill('Book dentist');
    await otherPage.getByRole('button', { name: 'Add' }).click();
    await expect(otherPage.getByRole('listitem')).toHaveText([/Book dentist/]);

    await page.getByRole('button', { name: 'Delete all' }).click();
    const confirm = page.getByRole('group', { name: /Delete all 2 To-Dos/ });
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('listitem')).toHaveCount(2);

    await page.getByRole('button', { name: 'Delete all' }).click();
    await confirm.getByRole('button', { name: 'Delete all' }).click();
    await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();
    await expect(otherPage.getByRole('listitem')).toHaveText([/Book dentist/]);
  } finally {
    await otherContext.close();
  }
});

test('keeps offline edits in IndexedDB across reloads and merges live across devices', async ({
  page,
  context,
  browser,
}) => {
  const user = await signIn(page);
  await expect(page.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

  const peerContext = await browser.newContext();
  try {
    const peerPage = await peerContext.newPage();
    await signIn(peerPage, user);
    await expect(peerPage.getByText('Nothing yet. Add your first To-Do above.')).toBeVisible();

    let blockSync = true;
    await context.routeWebSocket('**/api/v1/sync', (ws) => {
      if (blockSync) ws.close();
      else ws.connectToServer();
    });
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));

    await page.getByLabel('New To-Do').fill('Pack hiking boots');
    await page.getByRole('button', { name: 'Add' }).click();

    await page.reload();
    await expect(page.getByRole('listitem')).toHaveText([/Pack hiking boots/]);
    await expect(peerPage.getByRole('listitem')).toHaveCount(0);

    await peerPage.getByLabel('New To-Do').fill('Book train tickets');
    await peerPage.getByRole('button', { name: 'Add' }).click();

    blockSync = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    const merged = [/Book train tickets/, /Pack hiking boots/];
    await expect(page.getByRole('listitem')).toHaveText(merged);
    await expect(peerPage.getByRole('listitem')).toHaveText(merged);
  } finally {
    await peerContext.close();
  }
});

test('shows MCP-drafted Action Cards live on Home, applies atomically to To-Dos, and supports dismiss', async ({
  page,
}) => {
  await signIn(page, nextUser(), '/');
  await expect(page.getByText('All caught up')).toBeVisible();

  const token = await getMcpAccessToken(page, 'E2E Assistant');
  await callMcpTool(page, token, 'draft_card', {
    message: 'Want to capture renewing your passport before the trip?',
    options: [
      {
        id: 'add_passport',
        label: 'Add To-Do',
        mutations: [{ kind: 'add_todo', title: 'Renew passport before summer trip' }],
      },
      { id: 'skip', label: 'Not now' },
    ],
  });

  const card = page.locator('article.card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('E2E Assistant');
  await expect(card).toContainText('Want to capture renewing your passport before the trip?');
  await expect(card).toContainText('Will add To-Do');
  await expect(card).toContainText('Renew passport before summer trip');

  await card.getByRole('button', { name: 'Add To-Do' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Added "Renew passport before summer trip" to To-Dos.',
  );
  await expect(page.getByText('All caught up')).toBeVisible();

  await page.getByRole('button', { name: 'View To-Dos' }).click();
  await expect(page).toHaveURL(/\/todos$/);
  await expect(page.getByRole('listitem')).toHaveText([/Renew passport before summer trip/]);

  await page.getByRole('link', { name: /Home/ }).click();
  await expect(page).toHaveURL(/\/$/);

  await callMcpTool(page, token, 'draft_card', {
    message: 'Unwanted suggestion',
    options: [
      {
        label: 'Add anyway',
        mutations: [{ kind: 'add_todo', title: 'Should not be added' }],
      },
    ],
  });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Dismiss' }).click();
  await expect(page.getByText('All caught up')).toBeVisible();

  await page.getByRole('link', { name: 'To-Dos' }).click();
  await expect(page.getByRole('listitem')).toHaveText([/Renew passport before summer trip/]);
});
