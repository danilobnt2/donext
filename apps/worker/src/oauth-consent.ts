import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import type { AuthUser } from '@donext/shared';
import { renderConsentPage } from './consent-page';
import { MCP_SCOPES, OAUTH_SCOPES_SUPPORTED, type McpAuthProps } from './mcp';

export type OAuthWorkerEnv = Env & {
  OAUTH_PROVIDER: OAuthHelpers;
  OIDC_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
};

const SUPPORTED_SCOPE_SET = new Set<string>(OAUTH_SCOPES_SUPPORTED);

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
  consent.headers.set('Referrer-Policy', 'same-origin');
  consent.headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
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
  // Safari/WebKit webviews may send `Origin: null` on form POSTs; CSRF is enforced by
  // the single-use consent handle bound to the browser's __Host- consent cookie.
  if (origin !== null && origin !== 'null' && origin !== url.origin) {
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
  const client = await oauth.lookupClient(approved.request.clientId).catch(() => null);
  const actor = client?.clientName?.trim() || approved.request.clientId;
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: encodeURIComponent(user.id),
    metadata: { email: user.email, name: user.name },
    scope: approved.request.scope,
    props: { userId: user.id, actor } satisfies McpAuthProps,
  });
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}
