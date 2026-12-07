import type { ApiError, AuthUser, OAuthConsentDetails } from '@donext/shared';
import { useEffect, useState } from 'preact/hooks';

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

type ConsentResponse = OAuthConsentDetails | { redirectTo: string };

export function OAuthConsent({ user }: { user: AuthUser }) {
  const [details, setDetails] = useState<OAuthConsentDetails | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/v1/oauth/consent${location.search}`);
        if (cancelled) return;
        const body = (await res.json().catch(() => null)) as ConsentResponse | ApiError | null;
        if (!res.ok) {
          const message =
            body && 'error' in body ? body.error.message : `Request failed (${res.status}).`;
          setError(message);
          return;
        }
        if (body && 'redirectTo' in body) {
          location.replace(body.redirectTo);
          return;
        }
        if (body && 'handle' in body) {
          setDetails(body);
          setSelected(body.scopes);
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function toggleScope(scope: string) {
    setSelected((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  async function submit(decision: 'approve' | 'deny') {
    if (!details || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/oauth/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          handle: details.handle,
          decision,
          scopes: decision === 'approve' ? selected : [],
        }),
      });
      const body = (await res.json().catch(() => null)) as
        { redirectTo?: string } | ApiError | null;
      if (!res.ok || !body || !('redirectTo' in body) || !body.redirectTo) {
        const message =
          body && 'error' in body ? body.error.message : `Request failed (${res.status}).`;
        setError(message);
        setSubmitting(false);
        return;
      }
      location.assign(body.redirectTo);
    } catch (e) {
      setError((e as Error).message);
      setSubmitting(false);
    }
  }

  if (error && !details) {
    return (
      <section class="consent-card" aria-label="Authorization error">
        <h2>Connection request failed</h2>
        <p class="error" role="alert">
          {error}
        </p>
      </section>
    );
  }

  if (!details) return <p class="muted">Loading connection request…</p>;

  return (
    <section class="consent-card" aria-labelledby="consent-heading">
      <h2 id="consent-heading">Connect app</h2>
      <p class="consent-title">
        Allow <strong>{details.clientName}</strong> to access Do Next?
      </p>
      <p class="muted">
        Signed in as {user.name}
        {user.email ? ` (${user.email})` : ''}
      </p>

      <div class="consent-meta">
        <p>
          {details.clientDomain ? (
            <>
              Published by <strong>{details.clientDomain}</strong>.
            </>
          ) : (
            'This client registered dynamically; its name is not verified.'
          )}
        </p>
        <p>
          Access will be sent to <strong>{details.redirectHost}</strong>.
        </p>
      </div>

      {details.redirectIsLoopback && (
        <div class="confirm" role="alert">
          <p>
            <strong>Local app redirect:</strong> Access will be sent to{' '}
            <code>{details.redirectHost}</code> on your device. Continue only if you started
            connecting from it.
          </p>
        </div>
      )}

      <fieldset class="scope-list">
        <legend>Permissions</legend>
        {details.scopes.map((scope) => {
          const copy = SCOPE_COPY[scope] ?? { label: scope, detail: '' };
          return (
            <label key={scope} class="scope-item">
              <input
                type="checkbox"
                checked={selected.includes(scope)}
                onChange={() => toggleScope(scope)}
                disabled={submitting}
              />
              <span>
                <strong>{copy.label}</strong>
                {copy.detail && (
                  <small>
                    {copy.detail} (<code>{scope}</code>)
                  </small>
                )}
              </span>
            </label>
          );
        })}
      </fieldset>

      {error && (
        <p class="error" role="alert">
          {error}
        </p>
      )}

      <div class="row">
        <button type="button" class="quiet" onClick={() => submit('deny')} disabled={submitting}>
          Deny
        </button>
        <button
          type="button"
          onClick={() => submit('approve')}
          disabled={submitting || selected.length === 0}
        >
          Allow
        </button>
      </div>
    </section>
  );
}
