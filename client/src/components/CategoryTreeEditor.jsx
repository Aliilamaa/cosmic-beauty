import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import FormField from "./FormField.jsx";
import ConfirmActionDialog from "./ConfirmActionDialog.jsx";

function ordered(items) {
  return [...items].sort(
    (left, right) =>
      left.displayOrder - right.displayOrder ||
      left.name.localeCompare(right.name)
  );
}

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

const CategoryTreeEditor = forwardRef(function CategoryTreeEditor(
  { categories, busy = false, onSave, onToggle, onMove, onDelete },
  ref
) {
  const [editing, setEditing] = useState(null),
    [form, setForm] = useState({
      name: "",
      parentId: "",
      displayOrder: 0,
      version: null,
    }),
    [focusRequest, setFocusRequest] = useState(0),
    [deleting, setDeleting] = useState(null);
  const nameInputRef = useRef(null),
    addButtonRef = useRef(null),
    editorOriginRef = useRef(null),
    lastActionRef = useRef(null),
    pendingFocusRef = useRef(null),
    editButtonRefs = useRef(new Map()),
    toggleButtonRefs = useRef(new Map()),
    moveButtonRefs = useRef(new Map());

  const requestFocus = useCallback((request) => {
    pendingFocusRef.current = request;
    setFocusRequest((current) => current + 1);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      restoreConflictFocus() {
        requestFocus(
          editing
            ? { kind: "name" }
            : lastActionRef.current || {
                kind: "element",
                element: addButtonRef.current,
              }
        );
      },
    }),
    [editing, requestFocus]
  );

  useEffect(() => {
    if (editing) nameInputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    const pendingFocus = pendingFocusRef.current;
    if (!pendingFocus || busy) return;
    let target;
    if (pendingFocus.kind === "name") target = nameInputRef.current;
    if (pendingFocus.kind === "element") target = pendingFocus.element;
    if (pendingFocus.kind === "edit")
      target =
        editButtonRefs.current.get(pendingFocus.id) || addButtonRef.current;
    if (pendingFocus.kind === "toggle")
      target =
        toggleButtonRefs.current.get(pendingFocus.id) || addButtonRef.current;
    if (pendingFocus.kind === "move") {
      const moveButton = moveButtonRefs.current.get(
        `${pendingFocus.id}:${pendingFocus.direction}`
      );
      target =
        moveButton && !moveButton.disabled
          ? moveButton
          : editButtonRefs.current.get(pendingFocus.id) || addButtonRef.current;
    }
    target?.focus();
    pendingFocusRef.current = null;
  }, [busy, categories, editing, focusRequest]);

  function edit(item = null, origin = addButtonRef.current) {
    editorOriginRef.current = origin;
    setEditing(item?.id || "new");
    setForm(
      item
        ? {
            name: item.name,
            parentId: item.parentId || "",
            displayOrder: item.displayOrder,
            version: item.version,
          }
        : { name: "", parentId: "", displayOrder: 0, version: null }
    );
  }

  function cancel() {
    const origin = editorOriginRef.current || addButtonRef.current;
    setEditing(null);
    requestFocus({ kind: "element", element: origin });
  }

  async function submit(event) {
    event.preventDefault();
    const latestVersion = categories.find(
      (category) => category.id === editing
    )?.version;
    const payload = {
      name: form.name,
      parentId: form.parentId || null,
      displayOrder: Number(form.displayOrder),
      ...(editing === "new" ? {} : { version: latestVersion ?? form.version }),
    };
    const result = await onSave(editing === "new" ? null : editing, payload);
    if (result === true || result?.ok) {
      const itemId = result?.item?.id || editing;
      setEditing(null);
      requestFocus({ kind: "edit", id: itemId });
    }
  }

  async function toggle(item) {
    lastActionRef.current = { kind: "toggle", id: item.id };
    const result = await onToggle(item);
    if (result === true || result?.ok)
      requestFocus({ kind: "toggle", id: result?.item?.id || item.id });
  }

  async function move(item, direction) {
    lastActionRef.current = { kind: "move", id: item.id, direction };
    const result = await onMove(item, direction);
    if (result === true || result?.ok)
      requestFocus({ kind: "move", id: item.id, direction });
  }

  const roots = ordered(categories.filter((category) => !category.parentId)),
    canReparent = !categories.some((category) => category.parentId === editing);

  function rows(items) {
    return items.map((item, index) => (
      <li key={item.id}>
        <Category
          item={item}
          busy={busy}
          onEdit={edit}
          onToggle={toggle}
          onMove={move}
          onDelete={setDeleting}
          editButtonRefs={editButtonRefs}
          toggleButtonRefs={toggleButtonRefs}
          moveButtonRefs={moveButtonRefs}
          canMoveEarlier={index > 0}
          canMoveLater={index < items.length - 1}
        />
        {!item.parentId ? (
          <ul>
            {rows(
              ordered(categories.filter((child) => child.parentId === item.id))
            )}
          </ul>
        ) : null}
      </li>
    ));
  }

  return (
    <div className="content-grid taxonomy-editor" aria-busy={busy}>
      <section className="panel wide-panel">
        <div className="section-heading">
          <h2>Categories</h2>
          <button
            ref={addButtonRef}
            type="button"
            disabled={busy}
            onClick={(event) => edit(null, event.currentTarget)}
          >
            Add category
          </button>
        </div>
        {categories.length === 0 ? (
          <p>No categories are available.</p>
        ) : (
          <ul className="category-tree">{rows(roots)}</ul>
        )}
      </section>
      {editing ? (
        <form
          className="panel stack-form"
          aria-labelledby="category-editor-heading"
          onSubmit={submit}
        >
          <h2 id="category-editor-heading">
            {editing === "new" ? "Add" : "Edit"} category
          </h2>
          <FormField label="Name">
            <input
              ref={nameInputRef}
              required
              maxLength="160"
              value={form.name}
              onChange={(event) =>
                setForm({ ...form, name: event.target.value })
              }
            />
          </FormField>
          <FormField label="Parent">
            <select
              value={form.parentId}
              onChange={(event) =>
                setForm({ ...form, parentId: event.target.value })
              }
            >
              <option value="">Top level</option>
              {roots
                .filter((root) => root.id !== editing && canReparent)
                .map((root) => (
                  <option key={root.id} value={root.id}>
                    {root.name}
                  </option>
                ))}
            </select>
          </FormField>
          <FormField label="Display order">
            <input
              type="number"
              min="0"
              required
              value={form.displayOrder}
              onChange={(event) =>
                setForm({ ...form, displayOrder: event.target.value })
              }
            />
          </FormField>
          <div className="button-row">
            <button type="submit" disabled={busy}>
              Save
            </button>
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={cancel}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {deleting ? (
        <ConfirmActionDialog
          title={`Delete ${deleting.name}?`}
          message={`Permanently delete the Category “${deleting.name}”? This cannot be undone.`}
          confirmLabel="Delete Category"
          danger
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const result = await onDelete(deleting);
            if (result === true || result?.ok) setDeleting(null);
          }}
        />
      ) : null}
    </div>
  );
});

function Category({
  item,
  busy,
  onEdit,
  onToggle,
  onMove,
  onDelete,
  editButtonRefs,
  toggleButtonRefs,
  moveButtonRefs,
  canMoveEarlier,
  canMoveLater,
}) {
  return (
    <div className="tree-row" role="group" aria-label={`${item.name} category`}>
      <div className="category-row-content">
        <span className="category-name">
          {item.name} {!item.isActive ? <small>(Archived)</small> : null}
        </span>
        <span className="category-counts">
          {item.draftProductCount ?? 0} draft / {item.activeProductCount ?? 0}{" "}
          active / {item.archivedProductCount ?? 0} archived
        </span>
      </div>
      <div
        className="action-list category-row-actions"
        role="group"
        aria-label={`${item.name} category actions`}
      >
        <button
          ref={(node) => setMappedRef(moveButtonRefs, `${item.id}:-1`, node)}
          type="button"
          className="secondary move-button"
          aria-label={`Move ${item.name} up`}
          title="Move up"
          disabled={busy || !canMoveEarlier}
          onClick={() => onMove(item, -1)}
        >
          <span aria-hidden="true">↑</span>
        </button>
        <button
          ref={(node) => setMappedRef(moveButtonRefs, `${item.id}:1`, node)}
          type="button"
          className="secondary move-button"
          aria-label={`Move ${item.name} down`}
          title="Move down"
          disabled={busy || !canMoveLater}
          onClick={() => onMove(item, 1)}
        >
          <span aria-hidden="true">↓</span>
        </button>
        <button
          ref={(node) => setMappedRef(editButtonRefs, item.id, node)}
          type="button"
          className="secondary"
          aria-label={`Edit ${item.name}`}
          disabled={busy}
          onClick={(event) => onEdit(item, event.currentTarget)}
        >
          Edit
        </button>
        <button
          ref={(node) => setMappedRef(toggleButtonRefs, item.id, node)}
          type="button"
          className="secondary"
          aria-label={`${item.isActive ? "Archive" : "Reactivate"} ${item.name}`}
          disabled={busy}
          onClick={() => onToggle(item)}
        >
          {item.isActive ? "Archive" : "Reactivate"}
        </button>
        {!item.isActive ? (
          <button
            type="button"
            className="danger"
            aria-label={`Delete ${item.name} permanently`}
            disabled={busy}
            onClick={() => onDelete(item)}
          >
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default CategoryTreeEditor;
