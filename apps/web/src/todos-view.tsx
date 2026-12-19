import { checkTitle, type TodoState } from '@donext/shared';
import { useState } from 'preact/hooks';
import type { TodosController } from './use-todos';

const STATE_LABELS: Record<TodoState, string> = {
  new: 'New',
  active: 'Active',
  pending: 'Pending',
  done: 'Done',
};

interface TodosViewProps {
  todos: TodosController;
}

export function TodosView({ todos }: TodosViewProps) {
  const { items, loadError, createTodo, deleteAllTodos } = todos;
  const [title, setTitle] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function onSubmit(event: Event) {
    event.preventDefault();
    const check = checkTitle(title);
    if (!check.ok) return setFormError(check.message);
    setSaving(true);
    setFormError(null);
    try {
      const res = await createTodo(check.title);
      if (!res.ok) return setFormError(res.message);
      setTitle('');
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function confirmDeleteAll() {
    setDeleteError(null);
    try {
      await deleteAllTodos();
      setConfirmingDelete(false);
    } catch (e) {
      setDeleteError((e as Error).message);
    }
  }

  return (
    <>
      <form class="new-todo" onSubmit={onSubmit} noValidate>
        <label for="title">New To-Do</label>
        <div class="row">
          <input
            id="title"
            name="title"
            value={title}
            onInput={(e) => setTitle(e.currentTarget.value)}
            placeholder="Plan dad's 70th birthday"
            autocomplete="off"
            aria-invalid={formError !== null}
            aria-describedby={formError ? 'title-error' : undefined}
          />
          <button type="submit" disabled={saving || items === null}>
            Add
          </button>
        </div>
        {formError && (
          <p id="title-error" class="error" role="alert">
            {formError}
          </p>
        )}
      </form>

      <section aria-labelledby="todos-heading">
        <div class="section-head">
          <h2 id="todos-heading">To-Dos</h2>
          {items && items.length > 0 && !confirmingDelete && (
            <button type="button" class="quiet" onClick={() => setConfirmingDelete(true)}>
              Delete all
            </button>
          )}
        </div>
        {confirmingDelete && (
          <div class="confirm" role="group" aria-labelledby="confirm-text">
            <p id="confirm-text">Delete all {items?.length} To-Dos? This can't be undone.</p>
            <div class="row">
              <button type="button" class="danger" onClick={confirmDeleteAll}>
                Delete all
              </button>
              <button type="button" class="quiet" onClick={() => setConfirmingDelete(false)}>
                Cancel
              </button>
            </div>
            {deleteError && (
              <p class="error" role="alert">
                {deleteError}
              </p>
            )}
          </div>
        )}
        {loadError && (
          <p class="error" role="alert">
            Could not load To-Dos: {loadError}
          </p>
        )}
        {items === null && !loadError && <p class="muted">Loading…</p>}
        {items?.length === 0 && <p class="muted">Nothing yet. Add your first To-Do above.</p>}
        {items && items.length > 0 && (
          <ul class="todos">
            {items.map((todo) => (
              <li key={todo.id}>
                <span class="title">{todo.title}</span>
                <span class={`state state-${todo.state}`}>{STATE_LABELS[todo.state]}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
