import type { Todo } from '@donext/shared';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { BoardClient, clearCachedBoard } from './board-client';

export interface TodosController {
  items: Todo[] | null;
  loadError: string | null;
  createTodo: (title: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  deleteAllTodos: () => Promise<void>;
  disconnectAndClear: () => Promise<void>;
}

/** Keeps the user's Automerge To-Do board synced live across route switches. */
export function useTodos(userId: string | undefined, onCardsChanged: () => void): TodosController {
  const [items, setItems] = useState<Todo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const clientRef = useRef<BoardClient | null>(null);
  const onCardsChangedRef = useRef(onCardsChanged);
  onCardsChangedRef.current = onCardsChanged;

  useEffect(() => {
    if (!userId) {
      setItems(null);
      setLoadError(null);
      return;
    }
    setItems(null);
    setLoadError(null);
    const client = new BoardClient(userId, setItems, setLoadError, () => {
      onCardsChangedRef.current();
    });
    clientRef.current = client;
    void client.start();
    return () => {
      client.stop();
      clientRef.current = null;
    };
  }, [userId]);

  const createTodo = useCallback(
    (title: string) =>
      clientRef.current
        ? clientRef.current.createTodo(title)
        : Promise.resolve({ ok: false as const, message: 'Board is still loading.' }),
    [],
  );

  const deleteAllTodos = useCallback(
    () => clientRef.current?.deleteAllTodos() ?? Promise.resolve(),
    [],
  );

  const disconnectAndClear = useCallback(async () => {
    clientRef.current?.stop();
    clientRef.current = null;
    if (userId) await clearCachedBoard(userId);
    setItems(null);
    setLoadError(null);
  }, [userId]);

  return { items, loadError, createTodo, deleteAllTodos, disconnectAndClear };
}
