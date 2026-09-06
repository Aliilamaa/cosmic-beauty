import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import AdminIcon from "./AdminIcon.jsx";
import AdminModal from "./AdminModal.jsx";
import FormField from "./FormField.jsx";
import ConfirmActionDialog from "./ConfirmActionDialog.jsx";
import {
  availableBrandLogos,
  brandLogoStatus,
  brandLogoUrl,
  brandSlugFor,
} from "../utils/brandLogos.js";
import { adminBrandLogoImageUrl } from "../services/catalogApi.js";

const NAME_LIMIT = 160;

/* Mirrors the server's own ceiling and allowlist so an obviously wrong file
   is refused here rather than after a 3 MB round trip. The server still
   re-checks both -- and checks magic bytes, which the client cannot. */
const LOGO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const LOGO_MAX_BYTES = 3 * 1024 * 1024;
const LOGO_ACCEPT = "image/jpeg,image/png,image/webp";

function logoFileError(file) {
  if (!file) return "";
  if (!LOGO_TYPES.has(file.type))
    return "Choose a JPEG, PNG, or WebP image.";
  if (file.size > LOGO_MAX_BYTES) return "Choose an image under 3 MB.";
  return "";
}

/* The resolution order, in one place.
 *
 *   1. the brand's own uploaded logo, addressed by image id
 *   2. the bundled pack, matched automatically on the derived slug
 *   3. nothing -- the caller falls back to a monogram
 *
 * utils/brandLogos.js is untouched: it still only answers "is there a packed
 * file for this slug", which is exactly the fallback it has always been.
 *
 * The uploaded logo is addressed through the ADMIN read route, not the
 * public one: the public route serves active brands only, so an archived
 * brand's stored logo 404s there and the editor would fall through to the
 * pack or a monogram, making a retained file look lost. */
function resolveBrandLogo(brand, slug = brand?.slug) {
  if (brand?.logo?.id)
    return { kind: "uploaded", url: adminBrandLogoImageUrl(brand.logo.id) };
  const packed = brandLogoUrl(slug);
  return packed ? { kind: "pack", url: packed } : { kind: "none", url: null };
}

/* Twelve fills two rows of six on desktop and divides cleanly into the
   4/3/2/1 column counts the smaller breakpoints fall back to, so no page
   ever ends on a ragged part-row. */
const PAGE_SIZE = 12;

const SORTS = {
  "name-asc": {
    label: "Name A–Z",
    compare: (left, right) => left.name.localeCompare(right.name),
  },
  "name-desc": {
    label: "Name Z–A",
    compare: (left, right) => right.name.localeCompare(left.name),
  },
  "products-desc": {
    label: "Most products",
    compare: (left, right) =>
      itemTotal(right) - itemTotal(left) || left.name.localeCompare(right.name),
  },
  "products-asc": {
    label: "Fewest products",
    compare: (left, right) =>
      itemTotal(left) - itemTotal(right) || left.name.localeCompare(right.name),
  },
};

/* The pack is a build-time constant, so it is resolved once at module load
   rather than on every render of the modal. */
const PACK_LOGOS = availableBrandLogos();

function itemTotal(item) {
  return (
    (item.draftProductCount ?? 0) +
    (item.activeProductCount ?? 0) +
    (item.archivedProductCount ?? 0)
  );
}

function countBreakdown(item) {
  return `${item.draftProductCount ?? 0} draft / ${item.activeProductCount ?? 0} active / ${item.archivedProductCount ?? 0} archived`;
}

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

const BrandEditor = forwardRef(function BrandEditor(
  {
    brands,
    busy = false,
    onSave,
    onToggle,
    onDelete,
    onLogoUpload,
    onLogoRemove,
  },
  ref
) {
  const [editing, setEditing] = useState(null),
    [form, setForm] = useState({ name: "", version: null }),
    [search, setSearch] = useState(""),
    [tab, setTab] = useState("all"),
    [sort, setSort] = useState("name-asc"),
    [view, setView] = useState("grid"),
    [page, setPage] = useState(1),
    [focusRequest, setFocusRequest] = useState(0),
    [pickerOpen, setPickerOpen] = useState(false),
    [pickerSearch, setPickerSearch] = useState(""),
    /* Local to the logo control: an inline reason a chosen file was refused
       before it was ever sent, and a confirmation for removing a stored one.
       Neither touches the name form, so a logo change can never discard an
       unsaved rename. */
    [logoError, setLogoError] = useState(""),
    [removingLogo, setRemovingLogo] = useState(false),
    [deleting, setDeleting] = useState(null);
  const nameInputRef = useRef(null),
    logoInputRef = useRef(null),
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
    setPickerOpen(false);
    setPickerSearch("");
    setLogoError("");
    setRemovingLogo(false);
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

  async function chooseLogo(event) {
    const file = event.target.files?.[0] ?? null;
    /* Cleared unconditionally so picking the same file twice after a failure
       still fires a change event. */
    event.target.value = "";
    if (!file) return;
    const problem = logoFileError(file);
    setLogoError(problem);
    if (problem) return;
    await onLogoUpload?.(editingItem, file);
  }

  async function confirmRemoveLogo() {
    setRemovingLogo(false);
    setLogoError("");
    const result = await onLogoRemove?.(editingItem);
    /* Focus returns to the control that replaces the one just destroyed:
       Remove is gone, and Upload now sits where Replace was. */
    if (result?.ok !== false) logoInputRef.current?.focus();
  }

  async function toggle(item) {
    lastActionRef.current = { kind: "toggle", id: item.id };
    const result = await onToggle(item);
    if (result === true || result?.ok)
      requestFocus({ kind: "toggle", id: result?.item?.id || item.id });
  }

  const normalizedSearch = search.trim().toLocaleLowerCase();

  const counts = useMemo(
    () => ({
      all: brands.length,
      active: brands.filter((brand) => brand.isActive).length,
      archived: brands.filter((brand) => !brand.isActive).length,
    }),
    [brands]
  );

  /* Tab, search and sort are all decided over the brands already in memory:
     listBrands returns the full set in one request, so none of these three
     controls needs a new endpoint, a new query parameter or a new column.
     Nothing here is decorative -- every option changes what is rendered. */
  const visibleBrands = useMemo(() => {
    const matched = brands.filter(
      (brand) =>
        brand.name.toLocaleLowerCase().includes(normalizedSearch) &&
        (tab === "all" || (tab === "active" ? brand.isActive : !brand.isActive))
    );
    return [...matched].sort(SORTS[sort]?.compare ?? SORTS["name-asc"].compare);
  }, [brands, normalizedSearch, sort, tab]);

  const pageCount = Math.max(1, Math.ceil(visibleBrands.length / PAGE_SIZE));
  /* Clamped rather than reset in an effect: a filter that shortens the list
     can leave the current page past the end, and clamping renders the right
     page on the same commit instead of flashing an empty one first. */
  const currentPage = Math.min(page, pageCount);
  const pageStart = (currentPage - 1) * PAGE_SIZE;
  const pageBrands = visibleBrands.slice(pageStart, pageStart + PAGE_SIZE);

  function changeFilter(apply) {
    setPage(1);
    apply();
  }

  const editingItem =
    editing && editing !== "new"
      ? brands.find((brand) => brand.id === editing)
      : null;
  /* The logo follows the name, because the pack is filed under the slug the
     server derives from the name. Deriving it here as the admin types is what
     makes the preview live -- and makes Add Brand able to show a logo before
     the brand exists, which the saved-slug-only version could not. An existing
     brand keeps its authoritative slug until the name is actually edited. */
  const previewSlug =
    editingItem && form.name === editingItem.name
      ? editingItem.slug
      : brandSlugFor(form.name);
  /* An uploaded logo wins over the pack, and unlike the pack it does not
     follow the name -- it belongs to the brand, so it keeps showing while a
     rename is being typed. */
  const resolvedLogo = resolveBrandLogo(editingItem, previewSlug);
  const previewStatus = brandLogoStatus(previewSlug);
  const logoBusy = busy;
  const packLogos = PACK_LOGOS;
  const matchingPackLogos = useMemo(() => {
    const term = pickerSearch.trim().toLowerCase();
    return term
      ? PACK_LOGOS.filter((logo) => logo.slug.includes(term))
      : PACK_LOGOS;
  }, [pickerSearch]);

  return (
    <div className="taxonomy-editor brand-workspace" aria-busy={busy}>
      {/* Hero. The shell's top bar already carries the page <h1>, so this is
          an h2 -- the same visual weight as Categories without a second h1.
          The .category-hero* classes are the shared hero primitives this
          admin already ships; reusing them is what keeps the two screens
          identical rather than merely similar. */}
      <section className="category-hero">
        <span className="category-hero-badge" aria-hidden="true">
          <AdminIcon name="tag" />
        </span>
        <div className="category-hero-text">
          <h2>Brands</h2>
          <p>Manage your product brands. Add, edit and archive brands.</p>
        </div>
        <button
          ref={addButtonRef}
          type="button"
          className="category-hero-action"
          disabled={busy}
          onClick={(event) => edit(null, event.currentTarget)}
        >
          <AdminIcon name="plus" />
          Add brand
        </button>
      </section>

      <div className="brand-toolbar">
        <div className="brand-tabs" role="tablist" aria-label="Brand status">
          {[
            ["all", `All brands (${counts.all})`],
            ["active", `Active (${counts.active})`],
            ["archived", `Archived (${counts.archived})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              className="brand-tab"
              aria-selected={tab === key}
              onClick={() => changeFilter(() => setTab(key))}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="brand-controls">
          {/* Search stays enabled during a mutation: reading the list is not
              a write, and the existing busy-semantics contract depends on
              it. */}
          <label className="brand-search">
            <span className="visually-hidden">Search brands</span>
            <AdminIcon name="search" />
            <input
              type="search"
              placeholder="Search brands..."
              value={search}
              onChange={(event) =>
                changeFilter(() => setSearch(event.target.value))
              }
            />
          </label>
          <label className="brand-sort">
            <span className="visually-hidden">Sort brands</span>
            <select
              value={sort}
              onChange={(event) =>
                changeFilter(() => setSort(event.target.value))
              }
            >
              {Object.entries(SORTS).map(([key, { label }]) => (
                <option key={key} value={key}>
                  Sort: {label}
                </option>
              ))}
            </select>
          </label>
          <div
            className="brand-view-toggle"
            role="group"
            aria-label="Brand layout"
          >
            <button
              type="button"
              className="brand-view-button"
              aria-label="Grid view"
              aria-pressed={view === "grid"}
              onClick={() => setView("grid")}
            >
              <AdminIcon name="categories" />
            </button>
            <button
              type="button"
              className="brand-view-button"
              aria-label="List view"
              aria-pressed={view === "list"}
              onClick={() => setView("list")}
            >
              <AdminIcon name="content" />
            </button>
          </div>
        </div>
      </div>

      {brands.length === 0 ? (
        <p className="panel category-empty-page">
          No brands have been added yet.
        </p>
      ) : visibleBrands.length === 0 ? (
        <p className="panel category-empty-page">
          No brands match your search.
        </p>
      ) : view === "grid" ? (
        <ul className="brand-grid">
          {pageBrands.map((item) => (
            <li key={item.id} className="brand-card">
              <BrandCard
                item={item}
                busy={busy}
                onEdit={edit}
                onToggle={toggle}
                onDelete={setDeleting}
                editButtonRefs={editButtonRefs}
                toggleButtonRefs={toggleButtonRefs}
              />
            </li>
          ))}
        </ul>
      ) : (
        <div className="panel table-wrap brand-list-wrap">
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
              {pageBrands.map((item) => (
                <tr key={item.id}>
                  <td>
                    <span className="brand-identity">
                      <BrandMark item={item} compact />
                      <span className="brand-name">{item.name}</span>
                    </span>
                  </td>
                  <td>{countBreakdown(item)}</td>
                  <td>
                    <StatusPill item={item} />
                  </td>
                  <td>
                    <div className="action-list category-row-actions">
                      <BrandMenu
                        item={item}
                        busy={busy}
                        onEdit={edit}
                        onToggle={toggle}
                        onDelete={setDeleting}
                        editButtonRefs={editButtonRefs}
                        toggleButtonRefs={toggleButtonRefs}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {visibleBrands.length ? (
        <div className="brand-footer">
          <p className="brand-footer-count">
            Showing {pageStart + 1}–{pageStart + pageBrands.length} of{" "}
            {visibleBrands.length} brands
          </p>
          {pageCount > 1 ? (
            <nav className="brand-pagination" aria-label="Brand pages">
              <button
                type="button"
                className="brand-page-button"
                aria-label="Previous page"
                disabled={currentPage === 1}
                onClick={() => setPage(currentPage - 1)}
              >
                ‹
              </button>
              {Array.from({ length: pageCount }, (unused, index) => (
                <button
                  key={index}
                  type="button"
                  className="brand-page-button"
                  aria-label={`Page ${index + 1}`}
                  aria-current={currentPage === index + 1 ? "page" : undefined}
                  onClick={() => setPage(index + 1)}
                >
                  {index + 1}
                </button>
              ))}
              <button
                type="button"
                className="brand-page-button"
                aria-label="Next page"
                disabled={currentPage === pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                ›
              </button>
            </nav>
          ) : null}
        </div>
      ) : null}

      {editing ? (
        <AdminModal
          title={editing === "new" ? "Add brand" : "Edit brand"}
          busy={busy}
          initialFocusRef={nameInputRef}
          onClose={cancel}
          className="category-dialog brand-dialog"
        >
          <form
            onSubmit={submit}
            className="category-form"
            aria-label={editing === "new" ? "Add brand" : "Edit brand"}
            noValidate
          >
            <div className="brand-field">
              <FormField label="Name" required>
                <input
                  ref={nameInputRef}
                  required
                  maxLength={NAME_LIMIT}
                  placeholder="e.g. Rare Beauty"
                  disabled={busy}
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
            {/* Logo.

                Three states, and the copy is what separates them, because
                the difference matters: an uploaded logo belongs to this
                brand and can be replaced or removed, while a pack match is
                automatic and is not the brand's own file. The pack is never
                selectable -- a brand takes the packed logo whose name
                matches its own, and there is nothing to assign.

                A logo needs a brand to hang off, so in Add mode the control
                explains that rather than offering an upload the API would
                have to refuse: the endpoint is addressed by brand id and
                carries the brand's version. */}
            <div className="brand-field brand-logo-field">
              <span className="field-label" id="brand-logo-label">
                Logo
              </span>
              {editing === "new" ? (
                <div className="brand-logo-row">
                  <div className="brand-logo-preview">
                    <span className="brand-monogram" aria-hidden="true">
                      {(form.name.trim() || "?").slice(0, 2).toUpperCase()}
                    </span>
                  </div>
                  <div className="brand-logo-meta">
                    <p className="field-help">
                      Save the brand first, then upload its logo.
                    </p>
                    {previewStatus.state === "matched" ? (
                      <p className="brand-logo-slug">
                        A packed logo already matches{" "}
                        <code>{previewSlug}</code> and will be used until you
                        upload one.
                      </p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <>
                  <div className="brand-logo-row">
                    <div className="brand-logo-preview">
                      {resolvedLogo.url ? (
                        <span className="brand-logo brand-logo-large">
                          <img src={resolvedLogo.url} alt="" />
                        </span>
                      ) : (
                        <span className="brand-monogram" aria-hidden="true">
                          {(form.name.trim() || "?").slice(0, 2).toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="brand-logo-meta">
                      <p className="field-help">
                        {resolvedLogo.kind === "uploaded"
                          ? "This brand's uploaded logo."
                          : resolvedLogo.kind === "pack"
                            ? "No logo uploaded yet, so the matching logo from the built-in pack is used."
                            : previewStatus.state === "unusable"
                              ? `No logo uploaded yet, and the packed file for this name can't be used (${previewStatus.reason}), so its initials are shown.`
                              : "No logo uploaded yet, and nothing in the built-in pack matches this name, so its initials are shown."}
                      </p>
                      {resolvedLogo.kind === "pack" && previewSlug ? (
                        <p className="brand-logo-slug">
                          Matched automatically on <code>{previewSlug}</code>
                        </p>
                      ) : null}
                      <div className="brand-logo-actions">
                        {/* The input is the control, not a hidden input
                            behind a button: a real file input keeps the
                            native keyboard behaviour and the accessible
                            name, and the label styles it. */}
                        <label className="brand-logo-upload">
                          <input
                            ref={logoInputRef}
                            type="file"
                            accept={LOGO_ACCEPT}
                            disabled={logoBusy}
                            onChange={chooseLogo}
                          />
                          <span aria-hidden="true">
                            <AdminIcon name="plus" />
                          </span>
                          <span>
                            {resolvedLogo.kind === "uploaded"
                              ? "Replace logo"
                              : "Upload logo"}
                          </span>
                        </label>
                        {/* Only a stored upload can be removed. A packed
                            match is not this brand's file and there is
                            nothing to delete. */}
                        {editingItem?.logo ? (
                          <button
                            type="button"
                            className="brand-logo-remove"
                            disabled={logoBusy}
                            onClick={() => setRemovingLogo(true)}
                          >
                            Remove logo
                          </button>
                        ) : null}
                      </div>
                      <p className="brand-logo-hint">
                        JPEG, PNG or WebP, up to 3 MB.
                      </p>
                      {logoError ? (
                        <p className="field-error" role="alert">
                          {logoError}
                        </p>
                      ) : null}
                      {/* Inside the content column, not beside the preview
                          tile: every line of copy, the actions and this link
                          then share one left edge instead of the link
                          starting back at the field's own margin. */}
                      <button
                        type="button"
                        className="brand-logo-browse"
                        aria-expanded={pickerOpen}
                        disabled={busy}
                        onClick={() => setPickerOpen((open) => !open)}
                      >
                        {pickerOpen ? "Hide logo pack" : "Browse logo pack"}
                      </button>
                    </div>
                  </div>
                </>
              )}
              {pickerOpen ? (
                <div className="brand-logo-picker">
                  <label className="brand-logo-search">
                    <span className="visually-hidden">
                      Search the logo pack
                    </span>
                    <input
                      type="search"
                      placeholder={`Search ${packLogos.length} logos`}
                      value={pickerSearch}
                      onChange={(event) => setPickerSearch(event.target.value)}
                    />
                  </label>
                  {matchingPackLogos.length ? (
                    <ul className="brand-logo-pack">
                      {matchingPackLogos.map((logo) => (
                        <li
                          key={logo.slug}
                          className={
                            logo.slug === previewSlug
                              ? "brand-logo-pack-item is-current"
                              : "brand-logo-pack-item"
                          }
                        >
                          <img src={logo.url} alt="" loading="lazy" />
                          <code>{logo.slug}</code>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="field-help">
                      No logo in the pack matches that search.
                    </p>
                  )}
                  <p className="field-help">
                    A brand takes the pack logo whose name matches its own. Name
                    this brand to match one of these to give it that logo.
                  </p>
                </div>
              ) : null}
            </div>
            {/* Status. Archive/reactivate is its own optimistic-locked
                endpoint, not part of the save payload, so the switch calls
                that path directly. A brand being created is always active,
                so there the switch is a read-only statement. */}
            <div className="brand-field category-status-field">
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
                Archived brands are not offered in your store.
              </p>
            </div>
            <div className="button-row brand-form-actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={cancel}
              >
                Cancel
              </button>
              <button type="submit" disabled={busy}>
                Save
              </button>
            </div>
          </form>
        </AdminModal>
      ) : null}
      {/* Reversible in effect -- the packed fallback comes back, and a new
          file can be uploaded -- but the stored image is destroyed, so it
          gets the same confirmation as the other destructive brand action.
          Not `danger`: removing a logo does not delete the brand. */}
      {removingLogo && editingItem ? (
        <ConfirmActionDialog
          title={`Remove ${editingItem.name} logo?`}
          message={
            brandLogoUrl(previewSlug)
              ? `Delete the uploaded logo for “${editingItem.name}”? The matching logo from the built-in pack will be used instead.`
              : `Delete the uploaded logo for “${editingItem.name}”? Its initials will be shown until a new logo is uploaded.`
          }
          confirmLabel="Remove logo"
          onCancel={() => {
            setRemovingLogo(false);
            logoInputRef.current?.focus();
          }}
          onConfirm={confirmRemoveLogo}
        />
      ) : null}
      {deleting ? (
        <ConfirmActionDialog
          title={`Delete ${deleting.name}?`}
          message={`Permanently delete the Brand “${deleting.name}”? This cannot be undone.`}
          confirmLabel="Delete Brand"
          danger
          onCancel={() => {
            const id = deleting.id;
            setDeleting(null);
            requestFocus({ kind: "toggle", id });
          }}
          onConfirm={async () => {
            const id = deleting.id;
            const result = await onDelete(deleting);
            if (result === true || result?.ok) {
              setDeleting(null);
              // The card is gone once deletion succeeds, so this falls back
              // to the Add brand button -- there is no trigger left on the
              // page to return focus to.
              requestFocus({ kind: "toggle", id });
            }
          }}
        />
      ) : null}
    </div>
  );
});

/**
 * The brand's mark.
 *
 * The logo is the fastest way to recognise a brand, and the pack the
 * storefront already ships is matched by the same slug, so nothing new has
 * to be uploaded or stored. A brand without artwork gets a monogram rather
 * than an empty hole.
 */
function BrandMark({ item, compact = false }) {
  /* Same resolution order as the editor, so a logo uploaded in the modal is
     immediately what the grid and the table show. */
  const { url: logo } = resolveBrandLogo(item);
  if (!logo)
    return (
      <span className="brand-monogram" aria-hidden="true">
        {item.name.slice(0, 2).toUpperCase()}
      </span>
    );
  return (
    <span className={compact ? "brand-logo" : "brand-logo brand-logo-large"}>
      <img src={logo} alt="" loading="lazy" />
    </span>
  );
}

function StatusPill({ item }) {
  return (
    <span
      className={`status-badge brand-status ${item.isActive ? "badge-success" : "badge-neutral"}`}
    >
      <span className="brand-status-dot" aria-hidden="true" />
      {item.isActive ? "Active" : "Archived"}
    </span>
  );
}

function BrandCard({
  item,
  busy,
  onEdit,
  onToggle,
  onDelete,
  editButtonRefs,
  toggleButtonRefs,
}) {
  return (
    <div
      className="brand-card-inner"
      role="group"
      aria-label={`${item.name} brand`}
    >
      <div
        className="action-list category-row-actions brand-card-actions"
        role="group"
        aria-label={`${item.name} brand actions`}
      >
        <BrandMenu
          item={item}
          busy={busy}
          onEdit={onEdit}
          onToggle={onToggle}
          onDelete={onDelete}
          editButtonRefs={editButtonRefs}
          toggleButtonRefs={toggleButtonRefs}
        />
      </div>
      <div className="brand-card-mark">
        <BrandMark item={item} />
      </div>
      <span className="brand-name">{item.name}</span>
      <span className="brand-card-count">
        {itemTotal(item)} {itemTotal(item) === 1 ? "product" : "products"}
      </span>
      {/* The full lifecycle breakdown stays available to assistive tech and
          to anyone reading the card; the visible line is the single muted
          total the design calls for. */}
      <span className="brand-counts visually-hidden">
        {countBreakdown(item)}
      </span>
      <StatusPill item={item} />
    </div>
  );
}

/**
 * The card's ⋮ actions.
 *
 * Every action Brands has always offered is still here and still carries its
 * original accessible name -- Edit, Archive/Reactivate and Delete. Only the
 * presentation changed. Delete does not wait for an archive first: the guard
 * that actually protects data -- a brand with products attached -- is
 * untouched and still enforced server-side.
 */
function BrandMenu({
  item,
  busy,
  onEdit,
  onToggle,
  onDelete,
  editButtonRefs,
  toggleButtonRefs,
}) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef(null),
    trigger = useRef(null);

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
    <div className="category-menu brand-menu" ref={wrapper}>
      <button
        ref={trigger}
        type="button"
        className="category-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${item.name}`}
        title="Brand actions"
        disabled={busy}
        onClick={() => setOpen((current) => !current)}
      >
        <AdminIcon name="more" />
      </button>
      <div
        className="category-menu-panel"
        data-open={open ? "true" : "false"}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            trigger.current?.focus();
          }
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
        <button
          ref={(node) => setMappedRef(toggleButtonRefs, item.id, node)}
          type="button"
          aria-label={`${item.isActive ? "Archive" : "Reactivate"} ${item.name}`}
          disabled={busy}
          onClick={run(() => onToggle(item))}
        >
          {item.isActive ? "Archive" : "Reactivate"}
        </button>
        <button
          type="button"
          className="category-menu-danger"
          aria-label={`Delete ${item.name} permanently`}
          disabled={busy}
          onClick={run(() => onDelete(item))}
        >
          Delete
        </button>
      </div>
    </div>
  );
}

export default BrandEditor;
