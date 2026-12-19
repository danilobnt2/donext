import type { ActionCard, CardMutation, CardOption } from '@donext/shared';

interface ActionCardItemProps {
  card: ActionCard;
  busy: boolean;
  error?: string | undefined;
  onApplyOption: (cardId: string, option: CardOption) => void;
  onDismiss: (cardId: string) => void;
}

function describeMutation(mutation: CardMutation): string {
  switch (mutation.kind) {
    case 'add_todo':
      return mutation.title;
  }
}

export function ActionCardItem({
  card,
  busy,
  error,
  onApplyOption,
  onDismiss,
}: ActionCardItemProps) {
  const latestRound = card.rounds[card.rounds.length - 1];
  if (!latestRound) return null;

  const options = latestRound.input.options;
  const mutatingOptions = options.filter((o) => o.mutations.length > 0);
  const primaryOptionId = mutatingOptions[0]?.id ?? options[0]?.id;

  return (
    <article class="card">
      <div class="card-meta">
        <span class="actor-chip">{card.actor}</span>
        <button
          type="button"
          class="link-btn subtle"
          onClick={() => onDismiss(card.id)}
          disabled={busy}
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
                <strong>{opt.label}:</strong> {opt.mutations.map(describeMutation).join(', ')}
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
            disabled={busy}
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
}
