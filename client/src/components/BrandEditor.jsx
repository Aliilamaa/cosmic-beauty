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

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

const BrandEditor = forwardRef(function BrandEditor(
  { brands, busy = false, onSave, onToggle, onDelete },
  ref
) {
  const [editing, setEditing] = useState(null),
    [form, setForm] = useState({ name: "", version: null }),
    [search, setSearch] = useState(""),
    [focusRequest, setFocusRequest] = useState(0),
    [deleting, setDeleting] = useState(null);
  const nameInputRef = useRef(null),
    addButtonRef = useRef(null),
    editorOriginRef = useRef(null),
    lastActionRef = useRef(null),
    pendingFocusRef = useRef(null),
    editButtonRefs = useRef(new Map()),
    toggleButtonRefs = useRef(new Map());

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
    target?.focus();
    pendingFocusRef.current = null;
  }, [brands, busy, editing, focusRequest]);

  function edit(item = null, origin = addButtonRef.current) {
    editorOriginRef.current = origin;
    setEditing(item?.id || "new");
    setForm(
      item
        ? { name: item.name, version: item.version }
        : { name: "", version: null }
    );
  }

  function cancel() {
    const origin = editorOriginRef.current || addButtonRef.current;
    setEditing(null);
    requestFocus({ kind: "element", element: origin });
  }

  async function submit(event) {
    event.preventDefault();
    const latestVersion = brands.find((brand) => brand.id === editing)?.version;
    const payload = {
      name: form.name,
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

  const normalizedSearch = search.trim().toLocaleLowerCase(),
    filteredBrands = brands.filter((brand) =>
      brand.name.toLocaleLowerCase().includes(normalizedSearch)
    );

  return (
    <div className="content-grid taxonomy-editor" aria-busy={busy}>
      <section className="panel wide-panel">
        <div className="section-heading">
          <h2>Brands</h2>
          <button
            ref={addButtonRef}
            type="button"
            disabled={busy}
            onClick={(event) => edit(null, event.currentTarget)}
          >
            Add brand
          </button>
        </div>
        <label className="search-field">
          Search brands
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="table-wrap taxonomy-table-wrap">
          <table className="brand-table">
            <caption className="visually-hidden">
              Brand names, product counts, statuses, and actions
            </caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Products</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredBrands.map((item) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>
                    {item.draftProductCount ?? 0} draft /{" "}
                    {item.activeProductCount ?? 0} active /{" "}
                    {item.archivedProductCount ?? 0} archived
                  </td>
                  <td>{item.isActive ? "Active" : "Archived"}</td>
                  <td>
                    <div className="action-list">
                      <button
                        ref={(node) =>
                          setMappedRef(editButtonRefs, item.id, node)
                        }
                        type="button"
                        className="secondary"
                        aria-label={`Edit ${item.name}`}
                        disabled={busy}
                        onClick={(event) => edit(item, event.currentTarget)}
                      >
                        Edit
                      </button>
                      <button
                        ref={(node) =>
                          setMappedRef(toggleButtonRefs, item.id, node)
                        }
                        type="button"
                        className="secondary"
                        aria-label={`${item.isActive ? "Archive" : "Reactivate"} ${item.name}`}
                        disabled={busy}
                        onClick={() => toggle(item)}
                      >
                        {item.isActive ? "Archive" : "Reactivate"}
                      </button>
                      {!item.isActive ? (
                        <button
                          type="button"
                          className="danger"
                          aria-label={`Delete ${item.name} permanently`}
                          disabled={busy}
                          onClick={() => setDeleting(item)}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {brands.length === 0 ? (
            <p>No brands have been added yet.</p>
          ) : filteredBrands.length === 0 ? (
            <p>No brands match your search.</p>
          ) : null}
        </div>
      </section>
      {editing ? (
        <form
          className="panel stack-form"
          aria-labelledby="brand-editor-heading"
          onSubmit={submit}
        >
          <h2 id="brand-editor-heading">
            {editing === "new" ? "Add" : "Edit"} brand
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
          message={`Permanently delete the Brand “${deleting.name}”? This cannot be undone.`}
          confirmLabel="Delete Brand"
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

export default BrandEditor;
