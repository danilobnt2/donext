import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import type { AuthUser } from '@donext/shared';
import { MCP_SCOPES, OAUTH_SCOPES_SUPPORTED, type McpAuthProps } from './mcp';

export type OAuthWorkerEnv = Env & {
  OAUTH_PROVIDER: OAuthHelpers;
  OIDC_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
};

const SUPPORTED_SCOPE_SET = new Set<string>(OAUTH_SCOPES_SUPPORTED);

const SCOPE_COPY: Record<string, { label: string; detail: string }> = {
  'todos:read': {
    label: 'Read your To-Dos',
    detail: 'View the To-Dos on your Do Next board.',
  },
  'todos:write': {
    label: 'Add new To-Dos',
    detail: 'Create new To-Dos on your Do Next board.',
  },
  offline_access: {
    label: 'Stay connected',
    detail: 'Refresh access automatically without signing in again.',
  },
};

export async function handleOAuthAuthorize(
  request: Request,
  url: URL,
  env: OAuthWorkerEnv,
  user: AuthUser | null,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }

  try {
    if (request.method === 'GET') {
      return await handleAuthorizeGet(request, url, env, user);
    }
    return await handleAuthorizePost(request, url, env, user);
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message =
        error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      return new Response(message, {
        status: 400,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    throw error;
  }
}

async function handleAuthorizeGet(
  request: Request,
  url: URL,
  env: OAuthWorkerEnv,
  user: AuthUser | null,
): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest = await oauth.parseAuthRequest(request);

  if (authRequest.scope.some((s) => !SUPPORTED_SCOPE_SET.has(s))) {
    return Response.redirect(
      authorizationErrorRedirect(authRequest, 'invalid_scope', 'Unsupported scope requested.'),
      302,
    );
  }

  // Resolve client metadata before redirecting to sign-in or writing a consent transaction.
  const details = await oauth.describeConsent(authRequest);

  if (!user) {
    const returnTo = `${url.pathname}${url.search}`;
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/api/v1/auth/login?return_to=${encodeURIComponent(returnTo)}`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const scopesToShow = details.scope.length > 0 ? details.scope : [...MCP_SCOPES];
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set('Content-Type', 'text/html; charset=utf-8');
  consent.headers.set('Referrer-Policy', 'no-referrer');
  consent.headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  );

  return new Response(renderConsentPage(user, details, scopesToShow, consent.handle), {
    status: 200,
    headers: consent.headers,
  });
}

async function handleAuthorizePost(
  request: Request,
  url: URL,
  env: OAuthWorkerEnv,
  user: AuthUser | null,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) {
    return new Response('Forbidden.', { status: 403 });
  }
  if (!user) {
    return new Response('Sign in required.', {
      status: 401,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const form = await request.formData();
  const handle = String(form.get('handle') ?? '');
  const decision = String(form.get('decision') ?? '');
  const selectedScopes = form
    .getAll('scope')
    .map((v) => String(v))
    .filter((s) => SUPPORTED_SCOPE_SET.has(s));

  const oauth = env.OAUTH_PROVIDER;
  if (decision !== 'approve' || selectedScopes.length === 0) {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  const approved = await oauth.approveConsent(request, handle, {
    scope: Array.from(new Set(selectedScopes)),
  });
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: encodeURIComponent(user.id),
    metadata: { email: user.email, name: user.name },
    scope: approved.request.scope,
    props: { userId: user.id } satisfies McpAuthProps,
  });
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

function renderConsentPage(
  user: AuthUser,
  details: ConsentDescription,
  scopes: string[],
  handle: string,
): string {
  const clientName = escapeHtml(details.clientName);
  const clientIdentity = details.clientDomain
    ? `Published by <strong>${escapeHtml(details.clientDomain)}</strong>.`
    : 'This client registered dynamically; its name is not verified.';
  const loopbackWarning = details.redirectIsLoopback
    ? `<p class="warning" role="alert"><strong>Local app redirect:</strong> Access will be sent to <code>${escapeHtml(details.redirectHost)}</code> on your device. Continue only if you started connecting from it.</p>`
    : '';

  const scopeInputs = scopes
    .map((scope) => {
      const copy = SCOPE_COPY[scope] ?? { label: scope, detail: '' };
      return `
        <label class="scope-item">
          <input type="checkbox" name="scope" value="${escapeHtml(scope)}" checked />
          <span>
            <strong>${escapeHtml(copy.label)}</strong>
            ${copy.detail ? `<small>${escapeHtml(copy.detail)} (<code>${escapeHtml(scope)}</code>)</small>` : ''}
          </span>
        </label>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Authorize ${clientName} — Do Next</title>
    <style>
      :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
      body { margin: 0; padding: 2rem 1rem; display: flex; justify-content: center; background: Canvas; color: CanvasText; }
      main { width: 100%; max-width: 440px; border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); border-radius: 12px; padding: 1.5rem; }
      h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
      p { margin: 0.5rem 0; line-height: 1.45; }
      .muted { opacity: 0.75; font-size: 0.9rem; }
      .meta { margin: 1rem 0; padding: 0.75rem; border-radius: 8px; background: color-mix(in srgb, CanvasText 6%, transparent); font-size: 0.875rem; word-break: break-all; }
      .warning { margin: 1rem 0; padding: 0.75rem; border-radius: 8px; border: 1px solid #d97706; background: color-mix(in srgb, #d97706 12%, transparent); font-size: 0.875rem; }
      fieldset { border: 0; padding: 0; margin: 1rem 0; }
      legend { font-weight: 600; margin-bottom: 0.5rem; }
      .scope-item { display: flex; gap: 0.6rem; align-items: flex-start; padding: 0.5rem 0; cursor: pointer; }
      .scope-item input { margin-top: 0.2rem; }
      .scope-item small { display: block; opacity: 0.75; }
      .actions { display: flex; gap: 0.75rem; margin-top: 1.25rem; }
      button { flex: 1; padding: 0.65rem 1rem; border-radius: 8px; font: inherit; font-weight: 600; cursor: pointer; border: 1px solid color-mix(in srgb, CanvasText 25%, transparent); background: transparent; color: inherit; }
      button.primary { background: #1d4ed8; border-color: #1d4ed8; color: #fff; }
      code { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 0.85em; }
    </style>
  </head>
  <body>
    <main>
      <h1>Allow ${clientName} to access Do Next?</h1>
      <p class="muted">Signed in as ${escapeHtml(user.name)}${user.email ? ` (${escapeHtml(user.email)})` : ''}</p>
      <div class="meta">
        <p>${clientIdentity}</p>
        <p>Access will be sent to <strong>${escapeHtml(details.redirectHost)}</strong>.</p>
      </div>
      ${loopbackWarning}
      <form method="post">
        <input type="hidden" name="handle" value="${escapeHtml(handle)}" />
        <fieldset>
          <legend>Permissions</legend>
          ${scopeInputs}
        </fieldset>
        <div class="actions">
          <button type="submit" name="decision" value="deny">Deny</button>
          <button type="submit" name="decision" value="approve" class="primary">Allow</button>
        </div>
      </form>
    </main>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
