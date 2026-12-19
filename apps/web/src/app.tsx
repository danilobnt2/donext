import type { ActionCard, AuthUser, Todo } from '@donext/shared';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { BoardClient, clearCachedBoard } from './board-client';
import { HomeView } from './home-view';
import { TodosView } from './todos-view';

type Route = 'home' | 'todos';

function routeFromPath(pathname: string): Route {
  return pathname === '/todos' ? 'todos' : 'home';
}

export function App() {
  const [route, setRoute] = useState<Route>(() => routeFromPath(location.pathname));
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  const [authError, setAuthError] = useState<string | null>(null);
  const [todos, setTodos] = useState<Todo[] | null>(null);
  const [todosError, setTodosError] = useState<string | null>(null);
  const [cards, setCards] = useState<ActionCard[] | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const clientRef = useRef<BoardClient | null>(null);
  const cardsReqSeq = useRef(0);

  useEffect(() => {
    const onPopState = () => setRoute(routeFromPath(location.pathname));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((next: Route) => {
    const targetPath = next === 'todos' ? '/todos' : '/';
    if (location.pathname !== targetPath) history.pushState(null, '', targetPath);
    setRoute(next);
  }, []);

  const refreshCards = useCallback(async () => {
    const seq = ++cardsReqSeq.current;
    try {
      const res = await fetch('/api/v1/cards', { cache: 'no-store' });
      if (seq !== cardsReqSeq.current) return;
      if (res.status === 401) {
        setCards([]);
        return;
      }
      if (!res.ok) throw new Error(`Request failed (${res.status}).`);
      const body = (await res.json()) as { cards: ActionCard[] };
      if (seq !== cardsReqSeq.current) return;
      setCards(body.cards);
      setCardsError(null);
    } catch (e) {
      if (seq === cardsReqSeq.current) setCardsError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/v1/me');
        if (cancelled) return;
        if (res.status === 401) return setUser(null);
        if (!res.ok) throw new Error(`Request failed (${res.status}).`);
        const me = (await res.json()) as AuthUser;
        if (!cancelled) setUser(me);
      } catch (e) {
        if (!cancelled) {
          setAuthError((e as Error).message);
          setUser(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    setTodos(null);
    setTodosError(null);
    setCards(null);
    setCardsError(null);
    void refreshCards();
    const client = new BoardClient(user.id, setTodos, setTodosError, () => {
      void refreshCards();
    });
    clientRef.current = client;
    void client.start();
    return () => {
      cardsReqSeq.current++;
      client.stop();
      clientRef.current = null;
    };
  }, [user?.id, refreshCards]);

  async function onSignOut() {
    if (!user || signingOut) return;
    setSigningOut(true);
    clientRef.current?.stop();
    clientRef.current = null;
    await clearCachedBoard(user.id);
    const res = await fetch('/api/v1/auth/logout', { method: 'POST' }).catch(() => null);
    const body = res?.ok
      ? ((await res.json().catch(() => null)) as { logoutUrl?: string } | null)
      : null;
    if (body?.logoutUrl) {
      location.assign(body.logoutUrl);
      return;
    }
    setTodos(null);
    setCards(null);
    setCardsError(null);
    setSigningOut(false);
    setUser(null);
  }

  function onNavClick(event: MouseEvent, next: Route) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
      return;
    }
    event.preventDefault();
    navigate(next);
  }

  const openCardCount = cards?.length ?? 0;

  return (
    <main class={`page${user ? ' has-nav' : ''}`}>
      <header class="app-header">
        <div class="header-row">
          <div class="brand-nav">
            <h1>Do Next</h1>
            {user && (
              <nav class="primary-nav" aria-label="Primary">
                <a
                  href="/"
                  class={`nav-link${route === 'home' ? ' active' : ''}`}
                  aria-current={route === 'home' ? 'page' : undefined}
                  onClick={(e) => onNavClick(e, 'home')}
                >
                  <span class="nav-icon-wrap" aria-hidden="true">
                    <svg
                      class="nav-icon"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.9"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19v-8.5Z" />
                      <path d="M9.5 20.5v-6h5v6" />
                    </svg>
                    {openCardCount > 0 && (
                      <span class="nav-badge mobile-badge">{openCardCount}</span>
                    )}
                  </span>
                  <span class="nav-label">Home</span>
                  {openCardCount > 0 && (
                    <span class="nav-badge desktop-badge" aria-label={`${openCardCount} open`}>
                      {openCardCount}
                    </span>
                  )}
                </a>

                <a
                  href="/todos"
                  class={`nav-link${route === 'todos' ? ' active' : ''}`}
                  aria-current={route === 'todos' ? 'page' : undefined}
                  onClick={(e) => onNavClick(e, 'todos')}
                >
                  <span class="nav-icon-wrap" aria-hidden="true">
                    <svg
                      class="nav-icon"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.9"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <rect x="4" y="4" width="16" height="16" rx="3" />
                      <path d="m8.5 12 2.2 2.2 4.8-4.8" />
                    </svg>
                  </span>
                  <span class="nav-label">To-Dos</span>
                </a>
              </nav>
            )}
          </div>
          {user && (
            <button type="button" class="quiet" onClick={onSignOut} disabled={signingOut}>
              Sign out
            </button>
          )}
        </div>
        {(!user || route === 'todos') && <p class="lead">To-Dos are outcomes you want to reach.</p>}
      </header>

      {user === undefined && <p class="muted">Loading…</p>}

      {user === null && (
        <section class="sign-in" aria-label="Sign in">
          <a class="gsi-material-button" href="/api/v1/auth/login">
            <span class="gsi-material-button-state" aria-hidden="true" />
            <span class="gsi-material-button-content-wrapper">
              <span class="gsi-material-button-icon" aria-hidden="true">
                <svg viewBox="0 0 48 48">
                  <path
                    fill="#EA4335"
                    d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                  />
                  <path
                    fill="#34A853"
                    d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                  />
                </svg>
              </span>
              <span class="gsi-material-button-contents">Continue with Google</span>
            </span>
          </a>
          {authError && (
            <p class="error" role="alert">
              Could not check session: {authError}
            </p>
          )}
        </section>
      )}

      {user && route === 'home' && (
        <HomeView
          cards={cards}
          loadError={cardsError}
          onCardRemoved={(id) =>
            setCards((prev) => (prev ? prev.filter((c) => c.id !== id) : prev))
          }
          onRefreshCards={() => void refreshCards()}
          onViewTodos={() => navigate('todos')}
        />
      )}

      {user && route === 'todos' && (
        <TodosView
          todos={todos}
          loadError={todosError}
          onCreateTodo={(t) =>
            clientRef.current
              ? clientRef.current.createTodo(t)
              : Promise.resolve({ ok: false as const, message: 'Board is still loading.' })
          }
          onDeleteAll={() => clientRef.current?.deleteAllTodos() ?? Promise.resolve()}
        />
      )}
    </main>
  );
}
