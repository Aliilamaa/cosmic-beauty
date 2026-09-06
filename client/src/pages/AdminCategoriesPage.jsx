import { useContext, useEffect, useRef, useState } from "react";
import CategoryTreeEditor from "../components/CategoryTreeEditor.jsx";
import {
  createCategory,
  deleteCategory,
  listCategories,
  setCategoryActive,
  updateCategory,
} from "../services/catalogApi.js";
import { isVersionConflict } from "../services/api.js";
import { ToastContext } from "../hooks/useToast.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
} from "../utils/mutationFeedback.js";

function upsertCategory(categories, category) {
  const exists = categories.some((item) => item.id === category.id);
  return exists
    ? categories.map((item) => (item.id === category.id ? category : item))
    : [...categories, category];
}

export default function AdminCategoriesPage() {
  /* Read through the context rather than useToast(), matching Brands: the
     hook throws without a provider, and the status region below is what
     actually announces every outcome, so a missing provider should degrade
     rather than take the page down. announce:false for the same reason --
     the toast repeats a sentence the live region has already spoken. */
  const toast = useContext(ToastContext);
  const showToast = (options) =>
    toast?.showToast?.({ announce: false, ...options });
  const [categories, setCategories] = useState([]),
    [loading, setLoading] = useState(true),
    [hasLoaded, setHasLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [errorKind, setErrorKind] = useState(null),
    [message, setMessage] = useState("");
  const busyRef = useRef(false),
    editorRef = useRef(null);

  async function load({ showLoading = true } = {}) {
    if (showLoading) setLoading(true);
    try {
      const { categories: items } = await listCategories();
      setCategories(items);
      setHasLoaded(true);
      setError("");
      setErrorKind(null);
      return true;
    } catch (loadError) {
      setError(loadError.message);
      setErrorKind("load");
      return false;
    } finally {
      if (showLoading) setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void listCategories().then(
      ({ categories: items }) => {
        if (active) {
          setCategories(items);
          setHasLoaded(true);
          setError("");
          setErrorKind(null);
          setLoading(false);
        }
      },
      (loadError) => {
        if (active) {
          setError(loadError.message);
          setErrorKind("load");
          setLoading(false);
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  function beginMutation() {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setErrorKind(null);
    setMessage("");
    return true;
  }

  function finishMutation() {
    busyRef.current = false;
    setBusy(false);
  }

  async function refreshAfterMutation() {
    try {
      const { categories: items } = await listCategories();
      setCategories(items);
      setHasLoaded(true);
      setError("");
      setErrorKind(null);
      return true;
    } catch (refreshError) {
      setError(
        `The change was saved, but the latest categories could not be refreshed. ${refreshError.message}`
      );
      setErrorKind("refresh");
      return false;
    }
  }

  /* One terminal toast per mutation, raised only once the refresh this flow
     already performs has settled -- so a success is never claimed for a view
     that failed to reload. */
  async function finishWithFeedback(outcome, key) {
    const refreshed = await refreshAfterMutation();
    showToast(
      refreshed
        ? successToast(outcome, { key })
        : refreshWarningToast(outcome, { key })
    );
  }

  async function reloadLatest() {
    if (!beginMutation()) return { ok: false };
    try {
      const loaded = await load({ showLoading: false });
      if (loaded) editorRef.current?.restoreConflictFocus();
      return { ok: loaded };
    } finally {
      finishMutation();
    }
  }

  async function save(id, body) {
    if (!beginMutation()) return { ok: false };
    try {
      const { category } = id
        ? await updateCategory(id, body)
        : await createCategory(body);
      setCategories((current) => upsertCategory(current, category));
      const outcome = id ? "Category updated." : "Category created.";
      setMessage(outcome);
      await finishWithFeedback(outcome, `category:${category.id}:save`);
      return { ok: true, item: category };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(
          id ? "update the category" : "create the category",
          mutationError,
          { key: `category:${id ?? "new"}:save` }
        )
      );
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  async function toggle(item) {
    if (!beginMutation()) return { ok: false };
    try {
      const { category } = await setCategoryActive(
        item.id,
        !item.isActive,
        item.version
      );
      setCategories((current) => upsertCategory(current, category));
      const outcome = `${category.name} ${category.isActive ? "reactivated" : "archived"}.`;
      setMessage(outcome);
      await finishWithFeedback(outcome, `category:${category.id}:active`);
      return { ok: true, item: category };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(
          `${item.isActive ? "archive" : "reactivate"} ${item.name}`,
          mutationError,
          { key: `category:${item.id}:active` }
        )
      );
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  async function remove(item) {
    if (!beginMutation()) return { ok: false };
    try {
      await deleteCategory(item.id, item.version);
      setCategories((current) => current.filter(({ id }) => id !== item.id));
      const outcome = `${item.name} permanently deleted.`;
      setMessage(outcome);
      /* No refresh in this path to make the success conditional on: the row
         is dropped locally and nothing is reloaded. */
      showToast(successToast(outcome, { key: `category:${item.id}:delete` }));
      return { ok: true };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(`delete ${item.name}`, mutationError, {
          key: `category:${item.id}:delete`,
        })
      );
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  return (
    <>
      <div
        className="status-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {loading && !hasLoaded ? <p>Loading categories…</p> : null}
        {message ? <p>{message}</p> : null}
      </div>
      {error ? (
        <div className="form-error" role="alert">
          <p>{error}</p>
          {errorKind === "conflict" ? (
            <button
              className="secondary"
              disabled={busy}
              onClick={reloadLatest}
            >
              Reload latest categories
            </button>
          ) : null}
          {["load", "refresh"].includes(errorKind) ? (
            <button
              className="secondary"
              disabled={busy}
              onClick={reloadLatest}
            >
              Retry loading categories
            </button>
          ) : null}
        </div>
      ) : null}
      {hasLoaded ? (
        <CategoryTreeEditor
          ref={editorRef}
          categories={categories}
          busy={busy}
          onSave={save}
          onToggle={toggle}
          onDelete={remove}
        />
      ) : null}
    </>
  );
}
