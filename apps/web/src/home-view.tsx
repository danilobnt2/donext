import { ActionCardItem } from './action-card';
import type { CardsController } from './use-cards';

interface HomeViewProps {
  cards: CardsController;
  onViewTodos: () => void;
}

export function HomeView({ cards, onViewTodos }: HomeViewProps) {
  const { items, loadError, busyCardId, cardErrors, notice, applyOption, dismissCard } = cards;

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
          Action Cards{items && items.length > 0 ? ` · ${items.length}` : ''}
        </h2>
        <span class="section-meta">Cap 10</span>
      </div>

      {loadError && (
        <p class="error" role="alert">
          Could not load Action Cards: {loadError}
        </p>
      )}
      {items === null && !loadError && <p class="muted">Loading…</p>}
      {items?.length === 0 && (
        <div class="empty-card">
          <p class="empty-title">All caught up</p>
          <p class="muted">
            No Action Cards need a decision right now. Assistants will surface cards here when
            something needs your input.
          </p>
        </div>
      )}

      {items && items.length > 0 && (
        <div class="cards">
          {items.map((card) => (
            <ActionCardItem
              key={card.id}
              card={card}
              busy={busyCardId === card.id}
              error={cardErrors[card.id]}
              onApplyOption={(id, option) => void applyOption(id, option)}
              onDismiss={(id) => void dismissCard(id)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
