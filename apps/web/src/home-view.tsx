import type { ActionCard, ApiError, CardMutation, CardOption, Todo } from '@donext/shared';
import { useState } from 'preact/hooks';

interface StatusNotice {
  message: string;
  showTodosLink: boolean;
}

interface HomeViewProps {
  cards: ActionCard[] | null;
  loadError: string | null;
  onCardRemoved: (cardId: string) => void;
  onRefreshCards: () => void;
  onViewTodos: () => void;
}

function describeMutation(mutation: CardMutation): string {
  switch (mutation.kind) {
    case 'add_todo':
      return mutation.title;
  }
}

export function HomeView({
  cards,
  loadError,
  onCardRemoved,
  onRefreshCards,
  onViewTodos,
}: HomeViewProps) {
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<StatusNotice | null>(null);

  function clearCardError(cardId: string) {
    setCardErrors((prev) => {
      if (!(cardId in prev)) return prev;
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
  }

  async function applyOption(cardId: string, option: CardOption) {
    if (busyCardId) return;
    setBusyCardId(cardId);
    clearCardError(cardId);
    try {
      const res = await fetch(`/api/v1/cards/${encodeURIComponent(cardId)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ optionId: option.id }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as ApiError | null;
        throw new Error(body?.error.message ?? `Request failed (${res.status}).`);
      }
      const data = (await res.json()) as { addedTodos: Todo[] };
      onCardRemoved(cardId);
      if (data.addedTodos.length === 1) {
        setNotice({
          message: `Added "${data.addedTodos[0]!.title}" to To-Dos.`,
          showTodosLink: true,
        });
      } else if (data.addedTodos.length > 1) {
        setNotice({ message: `Added ${data.addedTodos.length} To-Dos.`, showTodosLink: true });
      } else {
        setNotice({ message: 'Card resolved.', showTodosLink: false });
      }
      onRefreshCards();
    } catch (e) {
      setCardErrors((prev) => ({ ...prev, [cardId]: (e as Error).message }));
      onRefreshCards();
    } finally {
      setBusyCardId(null);
    }
  }

  async function dismissCard(cardId: string) {
    if (busyCardId) return;
    setBusyCardId(cardId);
    clearCardError(cardId);
    try {
      const res = await fetch(`/api/v1/cards/${encodeURIComponent(cardId)}/dismiss`, {
        method: 'POST',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as ApiError | null;
        throw new Error(body?.error.message ?? `Request failed (${res.status}).`);
      }
      onCardRemoved(cardId);
      setNotice({ message: 'Card dismissed.', showTodosLink: false });
      onRefreshCards();
    } catch (e) {
      setCardErrors((prev) => ({ ...prev, [cardId]: (e as Error).message }));
      onRefreshCards();
    } finally {
      setBusyCardId(null);
    }
  }

  return (
    <section class="home-section" aria-labelledby="cards-heading">
      {notice && (
        <div class="status-banner" role="status">
          <span>{notice.message}</span>
          {notice.showTodosLink && (
            <button type="button" class="link-btn" onClick={onViewTodos}>
              View To-Dos
            </button>
          )}
        </div>
      )}

      <div class="section-head">
        <h2 id="cards-heading">
          Action Cards{cards && cards.length > 0 ? ` · ${cards.length}` : ''}
        </h2>
        <span class="section-meta">Cap 10</span>
      </div>

      {loadError && (
        <p class="error" role="alert">
          Could not load Action Cards: {loadError}
        </p>
      )}
      {cards === null && !loadError && <p class="muted">Loading…</p>}
      {cards?.length === 0 && (
        <div class="empty-card">
          <p class="empty-title">All caught up</p>
          <p class="muted">
            No Action Cards need a decision right now. Assistants will surface cards here when
            something needs your input.
          </p>
        </div>
      )}

      {cards && cards.length > 0 && (
        <div class="cards">
          {cards.map((card) => {
            const latestRound = card.rounds[card.rounds.length - 1];
            if (!latestRound) return null;
            const options = latestRound.input.options;
            const mutatingOptions = options.filter((o) => o.mutations.length > 0);
            const primaryOptionId = mutatingOptions[0]?.id ?? options[0]?.id;
            const isBusy = busyCardId === card.id;
            const error = cardErrors[card.id];

            return (
              <article key={card.id} class="card">
                <div class="card-meta">
                  <span class="actor-chip">{card.actor}</span>
                  <button
                    type="button"
                    class="link-btn subtle"
                    onClick={() => void dismissCard(card.id)}
                    disabled={isBusy}
                  >
                    Dismiss
                  </button>
                </div>

                <p class="card-message">{latestRound.message}</p>

                {mutatingOptions.length === 1 && (
                  <div class="mutation-preview">
                    <span class="preview-label">
                      {mutatingOptions[0]!.mutations.length === 1
                        ? 'Will add To-Do'
                        : `Will add ${mutatingOptions[0]!.mutations.length} To-Dos`}
                    </span>
                    <ul class="preview-list">
                      {mutatingOptions[0]!.mutations.map((m, i) => (
                        <li key={i}>{describeMutation(m)}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {mutatingOptions.length > 1 && (
                  <div class="mutation-preview">
                    <span class="preview-label">Proposed board updates</span>
                    <ul class="preview-list">
                      {mutatingOptions.map((opt) => (
                        <li key={opt.id}>
                          <strong>{opt.label}:</strong>{' '}
                          {opt.mutations.map(describeMutation).join(', ')}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div class="card-actions">
                  {options.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      class={option.id === primaryOptionId ? '' : 'quiet'}
                      disabled={isBusy}
                      onClick={() => void applyOption(card.id, option)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>

                {error && (
                  <p class="error" role="alert">
                    {error}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
