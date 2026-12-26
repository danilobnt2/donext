import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import type { AuthUser } from '@donext/shared';
import { CONSENT_CSS } from './consent-styles';

const SCOPE_COPY: Record<string, { label: string; detail: string }> = {
  'todos:read': {
    label: 'Read your To-Dos',
    detail: 'View the To-Dos on your Do Next board.',
  },
  'todos:write': {
    label: 'Add new To-Dos',
    detail: 'Create new To-Dos on your Do Next board.',
  },
  'cards:read': {
    label: 'Read your Action Cards',
    detail: 'View open Action Cards on your Do Next Home screen.',
  },
  'cards:write': {
    label: 'Draft Action Cards',
    detail: 'Propose Action Cards on your Home screen for you to confirm or dismiss.',
  },
  offline_access: {
    label: 'Stay connected',
    detail: 'Refresh access automatically without signing in again.',
  },
};

export function renderConsentPage(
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
    <style>${CONSENT_CSS}</style>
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
