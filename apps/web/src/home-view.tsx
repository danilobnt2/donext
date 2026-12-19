import type { ActionCard, CardMutation, CardOption } from '@donext/shared';

export interface HomeStatusNotice {
  message: string;
  showTodosLink: boolean;
}

interface HomeViewProps {
  cards: ActionCard[] | null;
  loadError: string | null;
  busyCardId: string | null;
  cardErrors: Record<string, string>;
  notice: HomeStatusNotice | null;
  onApplyOption: (cardId: string, option: CardOption) => void;
  onDismissCard: (cardId: string) => void;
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
  busyCardId,
  cardErrors,
  notice,
  onApplyOption,
  onDismissCard,
  onViewTodos,
}: HomeViewProps) {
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
                    onClick={() => onDismissCard(card.id)}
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
                      onClick={() => onApplyOption(card.id, option)}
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
