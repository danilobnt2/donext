import type { ActionCard, ApiError, CardOption, Todo } from '@donext/shared';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

export interface CardNotice {
  message: string;
  showTodosLink: boolean;
}

export interface CardsController {
  items: ActionCard[] | null;
  openCount: number;
  loadError: string | null;
  busyCardId: string | null;
  cardErrors: Record<string, string>;
  notice: CardNotice | null;
  refresh: () => void;
  applyOption: (cardId: string, option: CardOption) => Promise<void>;
  dismissCard: (cardId: string) => Promise<void>;
  clearNotice: () => void;
}

/** Manages live Action Cards fetching, option confirmation, and dismissal for a signed-in user. */
export function useCards(userId: string | undefined): CardsController {
  const [items, setItems] = useState<ActionCard[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyCardId, setBusyCardId] = useState<string | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<CardNotice | null>(null);
  const reqSeq = useRef(0);

  const refresh = useCallback(() => {
    const seq = ++reqSeq.current;
    void (async () => {
      try {
        const res = await fetch('/api/v1/cards', { cache: 'no-store' });
        if (seq !== reqSeq.current) return;
        if (res.status === 401) {
          setItems([]);
          return;
        }
        if (!res.ok) throw new Error(`Request failed (${res.status}).`);
        const body = (await res.json()) as { cards: ActionCard[] };
        if (seq !== reqSeq.current) return;
        setItems(body.cards);
        setLoadError(null);
      } catch (e) {
        if (seq === reqSeq.current) setLoadError((e as Error).message);
      }
    })();
  }, []);

  useEffect(() => {
    reqSeq.current++;
    setItems(null);
    setLoadError(null);
    setCardErrors({});
    setNotice(null);
    if (userId) refresh();
    return () => {
      reqSeq.current++;
    };
  }, [userId, refresh]);

  const clearCardError = useCallback((cardId: string) => {
    setCardErrors((prev) => {
      if (!(cardId in prev)) return prev;
      const next = { ...prev };
      delete next[cardId];
      return next;
    });
  }, []);

  const applyOption = useCallback(
    async (cardId: string, option: CardOption) => {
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
        setItems((prev) => (prev ? prev.filter((c) => c.id !== cardId) : prev));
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
        refresh();
      } catch (e) {
        setCardErrors((prev) => ({ ...prev, [cardId]: (e as Error).message }));
        refresh();
      } finally {
        setBusyCardId(null);
      }
    },
    [busyCardId, clearCardError, refresh],
  );

  const dismissCard = useCallback(
    async (cardId: string) => {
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
        setItems((prev) => (prev ? prev.filter((c) => c.id !== cardId) : prev));
        setNotice({ message: 'Card dismissed.', showTodosLink: false });
        refresh();
      } catch (e) {
        setCardErrors((prev) => ({ ...prev, [cardId]: (e as Error).message }));
        refresh();
      } finally {
        setBusyCardId(null);
      }
    },
    [busyCardId, clearCardError, refresh],
  );

  const clearNotice = useCallback(() => setNotice(null), []);

  return {
    items,
    openCount: items?.length ?? 0,
    loadError,
    busyCardId,
    cardErrors,
    notice,
    refresh,
    applyOption,
    dismissCard,
    clearNotice,
  };
}
