import { useEffect, useRef, useState } from "react";
import BrandEditor from "../components/BrandEditor.jsx";
import {
  createBrand,
  deleteBrand,
  listBrands,
  setBrandActive,
  updateBrand,
} from "../services/catalogApi.js";
import { isVersionConflict } from "../services/api.js";

function upsertBrand(brands, brand) {
  const exists = brands.some((item) => item.id === brand.id);
  return exists
    ? brands.map((item) => (item.id === brand.id ? brand : item))
    : [...brands, brand];
}

export default function AdminBrandsPage() {
  const [brands, setBrands] = useState([]),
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
      const { brands: items } = await listBrands();
      setBrands(items);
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
    void listBrands().then(
      ({ brands: items }) => {
        if (active) {
          setBrands(items);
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
      const { brands: items } = await listBrands();
      setBrands(items);
      setHasLoaded(true);
      setError("");
      setErrorKind(null);
    } catch (refreshError) {
      setError(
        `The change was saved, but the latest brands could not be refreshed. ${refreshError.message}`
      );
      setErrorKind("refresh");
    }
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
      const { brand } = id
        ? await updateBrand(id, body)
        : await createBrand(body);
      setBrands((current) => upsertBrand(current, brand));
      setMessage(id ? "Brand updated." : "Brand created.");
      await refreshAfterMutation();
      return { ok: true, item: brand };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  async function toggle(item) {
    if (!beginMutation()) return { ok: false };
    try {
      const { brand } = await setBrandActive(
        item.id,
        !item.isActive,
        item.version
      );
      setBrands((current) => upsertBrand(current, brand));
      setMessage(
        `${brand.name} ${brand.isActive ? "reactivated" : "archived"}.`
      );
      await refreshAfterMutation();
      return { ok: true, item: brand };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  async function remove(item) {
    if (!beginMutation()) return { ok: false };
    try {
      await deleteBrand(item.id, item.version);
      setBrands((current) => current.filter(({ id }) => id !== item.id));
      setMessage(`${item.name} permanently deleted.`);
      return { ok: true };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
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
        {loading && !hasLoaded ? <p>Loading brands…</p> : null}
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
              Reload latest brands
            </button>
          ) : null}
          {["load", "refresh"].includes(errorKind) ? (
            <button
              className="secondary"
              disabled={busy}
              onClick={reloadLatest}
            >
              Retry loading brands
            </button>
          ) : null}
        </div>
      ) : null}
      {hasLoaded ? (
        <BrandEditor
          ref={editorRef}
          brands={brands}
          busy={busy}
          onSave={save}
          onToggle={toggle}
          onDelete={remove}
        />
      ) : null}
    </>
  );
}
