import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import FormField from "./FormField.jsx";
import ConfirmActionDialog from "./ConfirmActionDialog.jsx";
import AdminIcon from "./AdminIcon.jsx";
import AdminModal from "./AdminModal.jsx";
import CategoryCoverArt from "./CategoryCoverArt.jsx";

const NAME_LIMIT = 160;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const IMAGE_MAX_BYTES = 3 * 1024 * 1024;
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";

function imageFileError(file) {
  if (!file) return "";
  if (!IMAGE_TYPES.has(file.type)) return "Choose a JPEG, PNG, or WebP image.";
  if (file.size > IMAGE_MAX_BYTES) return "Choose an image under 3 MB.";
  return "";
}

// The id a disclosure control points aria-controls at.
function branchId(id) {
  return `category-branch-${id}`;
}

function subcategoryLabel(count) {
  return `${count} ${count === 1 ? "subcategory" : "subcategories"}`;
}

function itemTotal(item) {
  return (
    (item.draftProductCount ?? 0) +
    (item.activeProductCount ?? 0) +
    (item.archivedProductCount ?? 0)
  );
}

// A traversal guard against corrupt or malicious parent chains, never a
// business limit: a real beauty taxonomy is a handful of levels deep, so
// nothing legitimate can reach it.
const MAX_TREE_DEPTH = 64;

// Indentation stops growing past this depth; the textual path on every nested
// row carries the meaning from there, so deep trees stay readable at 390px.
const MAX_INDENT_DEPTH = 3;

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

// One pass over the flat rows the API returns. Produces sibling groups in
// server order plus a depth-first listing carrying each category depth and its
// ancestor names, which the parent picker and the rows both read.
function buildTree(categories) {
  const childrenByParent = new Map();
  for (const category of categories) {
    const key = category.parentId || "";
    childrenByParent.set(key, [...(childrenByParent.get(key) || []), category]);
  }
  for (const [key, siblings] of childrenByParent)
    childrenByParent.set(key, ordered(siblings));

  const nodes = [],
    visited = new Set();
  function descend(parentKey, depth, path) {
    if (depth >= MAX_TREE_DEPTH) return;
    for (const item of childrenByParent.get(parentKey) || []) {
      // Visiting once means a corrupt chain can neither loop nor duplicate.
      if (visited.has(item.id)) continue;
      visited.add(item.id);
      nodes.push({ item, depth, path });
      descend(item.id, depth + 1, [...path, item.name]);
    }
  }
  descend("", 0, []);
  return { childrenByParent, nodes };
}

function descendantIds(childrenByParent, id) {
  const found = new Set(),
    pending = [id];
  while (pending.length)
    for (const child of childrenByParent.get(pending.pop()) || [])
      if (!found.has(child.id)) {
        found.add(child.id);
        pending.push(child.id);
      }
  return found;
}

const CategoryTreeEditor = forwardRef(function CategoryTreeEditor(
  {
    categories,
    busy = false,
    onSave,
    onToggle,
    onDelete,
    onImageUpload,
    onImageRemove,
  },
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
    /* Ids whose subcategories are shown. Collapsed is the resting state at
       every depth, so a card states how many subcategories it has and opens
       them on demand rather than dumping the whole subtree on the page. */
    [expanded, setExpanded] = useState(() => new Set()),
    [deleting, setDeleting] = useState(null),
    [imageError, setImageError] = useState(""),
    [imageAction, setImageAction] = useState(null);
  const nameInputRef = useRef(null),
    imageInputRef = useRef(null),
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
  }, [busy, categories, editing, focusRequest]);

  function edit(item = null, origin = addButtonRef.current) {
    editorOriginRef.current = origin;
    setEditing(item?.id || "new");
    setImageError("");
    setImageAction(null);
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

  function expand(id, open) {
    setExpanded((current) => {
      const next = new Set(current);
      if (open === false) next.delete(id);
      else if (open === true) next.add(id);
      else if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function addChild(item, origin) {
    editorOriginRef.current = origin;
    setEditing("new");
    setForm({ name: "", parentId: item.id, displayOrder: 0, version: null });
    // The new child has to land somewhere visible once it saves.
    expand(item.id, true);
  }

  function cancel() {
    const origin = editorOriginRef.current || addButtonRef.current;
    setEditing(null);
    setImageError("");
    setImageAction(null);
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
      if (payload.parentId) expand(payload.parentId, true);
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

  async function chooseImage(event) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    if (!file) return;
    const problem = imageFileError(file);
    setImageError(problem);
    if (problem) return;
    setImageAction("uploading");
    try {
      const result = await onImageUpload?.(editingItem, file);
      if (result?.ok === false)
        setImageError(result.error || "Image upload failed.");
    } finally {
      setImageAction(null);
      imageInputRef.current?.focus();
    }
  }

  async function removeImage() {
    setImageError("");
    setImageAction("removing");
    try {
      const result = await onImageRemove?.(editingItem);
      if (result?.ok === false)
        setImageError(result.error || "Image removal failed.");
    } finally {
      setImageAction(null);
      imageInputRef.current?.focus();
    }
  }

  /* Reordering by dragging is gone. Ordering is still fully supported and
     unchanged on the server: the edit form carries the Display order field,
     which is now the only way the tree is reordered. */

  const { childrenByParent, nodes } = useMemo(
    () => buildTree(categories),
    [categories]
  );
  // A category may not become its own parent or descend beneath its own
  // subtree. The database refuses either way; excluding them here keeps the
  // picker from offering a move that can only fail.
  const unavailableParents = useMemo(
    () =>
      !editing || editing === "new"
        ? new Set()
        : new Set([editing, ...descendantIds(childrenByParent, editing)]),
    [childrenByParent, editing]
  );

  const topLevel = childrenByParent.get("") || [];

  /* Nested rows. Depth 0 is handled by the card shell below, which needs to
     interleave the cover and the footer around this list -- the recursion
     itself, the per-level list labelling and the indent cap are unchanged. */
  function rows(items, depth, path) {
    if (depth >= MAX_TREE_DEPTH) return null;
    return items.map((item) => {
      const children = childrenByParent.get(item.id) || [],
        open = expanded.has(item.id);
      return (
        <li key={item.id}>
          <Category
            item={item}
            path={path}
            depth={depth}
            busy={busy}
            childCount={children.length}
            open={open}
            onExpand={expand}
            onEdit={edit}
            onAddChild={addChild}
            onToggle={toggle}
            onDelete={setDeleting}
            editButtonRefs={editButtonRefs}
            toggleButtonRefs={toggleButtonRefs}
          />
          {children.length ? (
            <ul
              id={branchId(item.id)}
              hidden={!open}
              className={
                depth + 1 > MAX_INDENT_DEPTH
                  ? "tree-branch tree-branch-flat"
                  : "tree-branch"
              }
              aria-label={`Subcategories of ${item.name}`}
            >
              {rows(children, depth + 1, [...path, item.name])}
            </ul>
          ) : null}
        </li>
      );
    });
  }

  const editingItem =
    editing && editing !== "new"
      ? categories.find((category) => category.id === editing)
      : null;

  /* `category-workspace` is the scoping hook for everything this page
     restyles. `taxonomy-editor`, `category-hero*`, `category-menu*`,
     `category-switch*` and `category-form` are shared primitives that Brands
     and Revenue also mount, so the Categories look is layered on top of them
     here rather than edited into them. */
  return (
    <div className="taxonomy-editor category-workspace" aria-busy={busy}>
      {/* Hero. The top bar already carries the page <h1>, so this is an h2:
          the same visual weight as the reference without a second h1. */}
      <section className="category-hero">
        <span className="category-hero-badge" aria-hidden="true">
          <AdminIcon name="tag" />
        </span>
        <div className="category-hero-text">
          <h2>Categories</h2>
          <p>Organize your store with beautiful categories</p>
        </div>
        <button
          ref={addButtonRef}
          type="button"
          className="category-hero-action"
          disabled={busy}
          onClick={(event) => edit(null, event.currentTarget)}
        >
          <AdminIcon name="plus" />
          Add category
        </button>
      </section>
      {topLevel.length === 0 ? (
        <p className="panel category-empty-page">
          No categories are available.
        </p>
      ) : (
        <ul className="category-tree category-grid">
          {topLevel.map((item) => {
            const children = childrenByParent.get(item.id) || [],
              open = expanded.has(item.id);
            return (
              <li key={item.id} className="category-card">
                <Category
                  item={item}
                  path={[]}
                  depth={0}
                  busy={busy}
                  onEdit={edit}
                  onAddChild={addChild}
                  onToggle={toggle}
                  onDelete={setDeleting}
                  editButtonRefs={editButtonRefs}
                  toggleButtonRefs={toggleButtonRefs}
                />
                {/* Top-level cards carry the category-owned image; nested
                    rows stay compact and do not render this cover slot. */}
                <CategoryCoverArt category={item} />
                {children.length ? (
                  <>
                    <button
                      type="button"
                      className="category-disclosure"
                      aria-expanded={open}
                      aria-controls={branchId(item.id)}
                      onClick={() => expand(item.id)}
                    >
                      <AdminIcon
                        name="chevron"
                        className="category-disclosure-chevron"
                      />
                      {subcategoryLabel(children.length)}
                    </button>
                    <ul
                      id={branchId(item.id)}
                      hidden={!open}
                      className="tree-branch"
                      aria-label={`Subcategories of ${item.name}`}
                    >
                      {rows(children, 1, [item.name])}
                    </ul>
                  </>
                ) : (
                  <p className="category-card-empty">No subcategories yet.</p>
                )}
                <div className="category-card-footer">
                  <button
                    type="button"
                    className="category-add-link"
                    aria-label={`Add subcategory under ${item.name}`}
                    disabled={busy}
                    onClick={(event) => addChild(item, event.currentTarget)}
                  >
                    <AdminIcon name="plus" />
                    Add subcategory
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {editing ? (
        <AdminModal
          title={`${editing === "new" ? "Add" : "Edit"} Category`}
          busy={busy}
          initialFocusRef={nameInputRef}
          onClose={cancel}
          className="category-dialog"
        >
          <form className="category-form" onSubmit={submit}>
            <div className="category-field">
              <FormField label="Category name" required>
                <input
                  ref={nameInputRef}
                  required
                  maxLength={NAME_LIMIT}
                  placeholder="e.g. Skincare"
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                />
              </FormField>
              <p className="field-counter">
                {form.name.length}/{NAME_LIMIT}
              </p>
            </div>
            <div className="category-field category-image-field">
              <span className="field-label">Image</span>
              {editing === "new" ? (
                <p className="field-help">
                  Save the category first, then add its image from Edit Category.
                </p>
              ) : (
                <div
                  className="category-image-editor"
                  aria-busy={Boolean(imageAction)}
                >
                  <CategoryCoverArt category={editingItem} />
                  <div className="category-image-controls">
                    <div className="category-image-actions">
                      <label className="brand-logo-upload">
                        <input
                          ref={imageInputRef}
                          type="file"
                          accept={IMAGE_ACCEPT}
                          disabled={busy || Boolean(imageAction)}
                          onChange={chooseImage}
                        />
                        <span aria-hidden="true">
                          <AdminIcon name="plus" />
                        </span>
                        <span>
                          {imageAction === "uploading"
                            ? "Uploading…"
                            : editingItem?.image
                              ? "Replace image"
                              : "Upload image"}
                        </span>
                      </label>
                      {editingItem?.image ? (
                        <button
                          type="button"
                          className="secondary category-image-remove"
                          disabled={busy || Boolean(imageAction)}
                          onClick={removeImage}
                        >
                          {imageAction === "removing" ? "Removing…" : "Remove image"}
                        </button>
                      ) : null}
                    </div>
                    <p className="brand-logo-hint">JPEG, PNG or WebP, up to 3 MB.</p>
                    {imageError ? (
                      <p className="field-error" role="alert">{imageError}</p>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
            <div className="category-field">
              <FormField label="Parent category">
                <select
                  value={form.parentId}
                  onChange={(event) =>
                    setForm({ ...form, parentId: event.target.value })
                  }
                >
                  <option value="">None (Top level category)</option>
                  {nodes
                    .filter(({ item }) => !unavailableParents.has(item.id))
                    .map(({ item, depth, path }) => (
                      // The dashes are decoration; the parenthesised path is
                      // what actually states where the option sits.
                      <option key={item.id} value={item.id}>
                        {"— ".repeat(Math.min(depth, MAX_INDENT_DEPTH))}
                        {item.name}
                        {path.length ? ` (in ${path.join(" › ")})` : ""}
                      </option>
                    ))}
                </select>
              </FormField>
              <p className="field-help">
                Top level categories get their own card in the grid.
              </p>
            </div>
            <div className="category-field">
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
              <p className="field-help">
                Lower numbers appear first among categories sharing a parent.
              </p>
            </div>
            {/* Status. Archive/reactivate is its own optimistic-locked
                endpoint, not part of the save payload, so the switch calls
                that path directly. A category being created is always
                active, so there the switch is a read-only statement. */}
            <div className="category-status-field">
              <span className="field-label">Status</span>
              <div className="category-status-control">
                <button
                  type="button"
                  role="switch"
                  className="category-switch"
                  aria-checked={editingItem ? editingItem.isActive : true}
                  aria-label={
                    editingItem
                      ? `${editingItem.isActive ? "Archive" : "Reactivate"} ${editingItem.name}`
                      : "Status"
                  }
                  disabled={busy || !editingItem}
                  onClick={() => editingItem && toggle(editingItem)}
                >
                  <span className="category-switch-knob" />
                </button>
                <span>
                  {editingItem && !editingItem.isActive ? "Archived" : "Active"}
                </span>
              </div>
              <p className="field-help">
                Archived categories won&apos;t be visible in your store.
              </p>
            </div>
            <div className="button-row category-form-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={cancel}
              >
                Cancel
              </button>
              <button type="submit" disabled={busy}>
                Save category
              </button>
            </div>
          </form>
        </AdminModal>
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
  path,
  depth,
  busy,
  childCount = 0,
  open = false,
  onExpand,
  onEdit,
  onAddChild,
  onToggle,
  onDelete,
  editButtonRefs,
  toggleButtonRefs,
}) {
  const isCard = depth === 0;
  const total = itemTotal(item);
  return (
    <div
      className={isCard ? "tree-row tree-row-card" : "tree-row tree-row-leaf"}
      role="group"
      aria-label={`${item.name} category`}
      data-depth={Math.min(depth, MAX_INDENT_DEPTH)}
    >
      {/* A nested row keeps a fixed slot whether or not it has children, so
          names line up down the branch. Depth 0 discloses from the card. */}
      {isCard ? null : childCount ? (
        <button
          type="button"
          className="category-twist"
          aria-expanded={open}
          aria-controls={branchId(item.id)}
          aria-label={`${open ? "Hide" : "Show"} ${subcategoryLabel(childCount)} of ${item.name}`}
          onClick={() => onExpand(item.id)}
        >
          <AdminIcon name="chevron" className="category-disclosure-chevron" />
        </button>
      ) : (
        <span className="category-twist category-twist-empty" />
      )}
      <div className="category-row-content">
        <span className="category-name">
          {item.name} {!item.isActive ? <small>(Archived)</small> : null}
        </span>
        {path.length ? (
          <span className="category-path">in {path.join(" › ")}</span>
        ) : null}
        {isCard ? (
          <span className="category-item-count">{total} items</span>
        ) : null}
        {/* The full lifecycle breakdown stays available to assistive tech and
            to anyone reading the row; the visible line is the single muted
            count the design calls for. */}
        <span className="category-counts visually-hidden">
          {item.draftProductCount ?? 0} draft / {item.activeProductCount ?? 0}{" "}
          active / {item.archivedProductCount ?? 0} archived
        </span>
      </div>
      {!isCard ? <span className="category-leaf-count">{total}</span> : null}
      <div
        className="action-list category-row-actions"
        role="group"
        aria-label={`${item.name} category actions`}
      >
        <CategoryMenu
          item={item}
          isCard={isCard}
          busy={busy}
          onEdit={onEdit}
          onAddChild={onAddChild}
          onToggle={onToggle}
          onDelete={onDelete}
          editButtonRefs={editButtonRefs}
          toggleButtonRefs={toggleButtonRefs}
        />
      </div>
    </div>
  );
}

/**
 * The row's ⋮ actions.
 *
 * Every action the tree has always offered is still here and still carries
 * its original accessible name -- Edit, Add subcategory, Archive/Reactivate
 * and Delete for an archived category. Only the presentation changed: four
 * permanent buttons repeated down every branch became one compact trigger
 * with a menu behind it. Top-level cards render Add subcategory as their own
 * footer link instead, so it is not duplicated here.
 */
function CategoryMenu({
  item,
  isCard,
  busy,
  onEdit,
  onAddChild,
  onToggle,
  onDelete,
  editButtonRefs,
  toggleButtonRefs,
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (!wrapper.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  // Any action closes the menu; none of them change what the action does.
  const run = (action) => (event) => {
    setOpen(false);
    action(event);
  };

  return (
    <div className="category-menu" ref={wrapper}>
      <button
        type="button"
        className="category-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${item.name}`}
        title="Category actions"
        disabled={busy}
        onClick={() => setOpen((current) => !current)}
      >
        <AdminIcon name="more-vertical" />
      </button>
      <div
        className="category-menu-panel"
        data-open={open ? "true" : "false"}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        <button
          ref={(node) => setMappedRef(editButtonRefs, item.id, node)}
          type="button"
          aria-label={`Edit ${item.name}`}
          disabled={busy}
          onClick={run((event) => onEdit(item, event.currentTarget))}
        >
          Edit
        </button>
        {isCard ? null : (
          <button
            type="button"
            aria-label={`Add subcategory under ${item.name}`}
            disabled={busy}
            onClick={run((event) => onAddChild(item, event.currentTarget))}
          >
            Add subcategory
          </button>
        )}
        <button
          ref={(node) => setMappedRef(toggleButtonRefs, item.id, node)}
          type="button"
          aria-label={`${item.isActive ? "Archive" : "Reactivate"} ${item.name}`}
          disabled={busy}
          onClick={run(() => onToggle(item))}
        >
          {item.isActive ? "Archive" : "Reactivate"}
        </button>
        {!item.isActive ? (
          <button
            type="button"
            className="category-menu-danger"
            aria-label={`Delete ${item.name} permanently`}
            disabled={busy}
            onClick={run(() => onDelete(item))}
          >
            Delete
          </button>
        ) : null}
      </div>
    </div>
  );
}

export default CategoryTreeEditor;
