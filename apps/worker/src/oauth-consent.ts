import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import type { ApiError, AuthUser, OAuthConsentDetails } from '@donext/shared';
import { MCP_SCOPES, OAUTH_SCOPES_SUPPORTED, type McpAuthProps } from './mcp';

export type OAuthWorkerEnv = Env & {
  OAUTH_PROVIDER: OAuthHelpers;
  OIDC_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
};

const SUPPORTED_SCOPE_SET = new Set<string>(OAUTH_SCOPES_SUPPORTED);

export async function handleOAuthConsent(
  request: Request,
  url: URL,
  env: OAuthWorkerEnv,
  user: AuthUser,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  }

  try {
    if (request.method === 'GET') {
      return await handleConsentGet(request, url, env);
    }
    return await handleConsentPost(request, env, user);
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.json(
        { redirectTo: error.redirectTo },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message =
        error instanceof AuthorizationError ? error.description : 'This app could not be verified.';
      const body: ApiError = { error: { code: 'bad_request', message } };
      return Response.json(body, { status: 400, headers: { 'Cache-Control': 'no-store' } });
    }
    throw error;
  }
}

async function handleConsentGet(
  request: Request,
  url: URL,
  env: OAuthWorkerEnv,
): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authReq = new Request(new URL(`/oauth/authorize${url.search}`, url.origin), {
    headers: request.headers,
  });
  const authRequest = await oauth.parseAuthRequest(authReq);

  if (authRequest.scope.some((s) => !SUPPORTED_SCOPE_SET.has(s))) {
    return Response.json(
      {
        redirectTo: authorizationErrorRedirect(
          authRequest,
          'invalid_scope',
          'Unsupported scope requested.',
        ),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const details = await oauth.describeConsent(authRequest);
  const consent = await oauth.beginConsent(authRequest);
  consent.headers.set('Content-Type', 'application/json');

  const payload: OAuthConsentDetails = {
    handle: consent.handle,
    clientName: details.clientName,
    ...(details.clientDomain ? { clientDomain: details.clientDomain } : {}),
    redirectHost: details.redirectHost,
    redirectIsLoopback: details.redirectIsLoopback,
    scopes: details.scope.length > 0 ? details.scope : [...MCP_SCOPES],
  };
  return new Response(JSON.stringify(payload), { status: 200, headers: consent.headers });
}

async function handleConsentPost(
  request: Request,
  env: OAuthWorkerEnv,
  user: AuthUser,
): Promise<Response> {
  let body: { handle?: unknown; decision?: unknown; scopes?: unknown };
  try {
    body = (await request.json()) as { handle?: unknown; decision?: unknown; scopes?: unknown };
  } catch {
    const err: ApiError = { error: { code: 'bad_request', message: 'Invalid JSON body.' } };
    return Response.json(err, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const handle = typeof body.handle === 'string' ? body.handle : '';
  const decision = body.decision === 'approve' ? 'approve' : 'deny';
  const selectedScopes = Array.isArray(body.scopes)
    ? Array.from(
        new Set(
          body.scopes.filter(
            (s): s is string => typeof s === 'string' && SUPPORTED_SCOPE_SET.has(s),
          ),
        ),
      )
    : [];

  const oauth = env.OAUTH_PROVIDER;
  if (decision !== 'approve' || selectedScopes.length === 0) {
    const denied = await oauth.denyConsent(request, handle);
    const redirectTo = denied.headers.get('Location')!;
    denied.headers.delete('Location');
    denied.headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify({ redirectTo }), { status: 200, headers: denied.headers });
  }

  const approved = await oauth.approveConsent(request, handle, { scope: selectedScopes });
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: encodeURIComponent(user.id),
    metadata: { email: user.email, name: user.name },
    scope: approved.request.scope,
    props: { userId: user.id } satisfies McpAuthProps,
  });
  approved.headers.set('Content-Type', 'application/json');
  return new Response(JSON.stringify({ redirectTo }), { status: 200, headers: approved.headers });
}
