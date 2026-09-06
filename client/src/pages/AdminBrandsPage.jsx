import { useContext, useEffect, useRef, useState } from "react";
import BrandEditor from "../components/BrandEditor.jsx";
import { ToastContext } from "../hooks/useToast.js";
import {
  createBrand,
  deleteBrand,
  listBrands,
  removeBrandLogo,
  setBrandActive,
  updateBrand,
  uploadBrandLogo,
} from "../services/catalogApi.js";
import { isVersionConflict } from "../services/api.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
} from "../utils/mutationFeedback.js";

function upsertBrand(brands, brand) {
  const exists = brands.some((item) => item.id === brand.id);
  return exists
    ? brands.map((item) => (item.id === brand.id ? brand : item))
    : [...brands, brand];
}

/* Logo mutations return the authoritative brand, but a logo response is not
   a whole client-side brand: `slug` is derived across the entire set by
   listBrands and is absent from a single-row response, and it is what the
   bundled pack fallback is looked up by. Replacing the row outright would
   blank the slug and make an unrelated brand appear to lose its fallback
   logo until the next full refresh.

   So the server's fields are merged over the row already in state, and any
   key the response does not carry is kept. */
function mergeBrand(brands, updated) {
  return brands.map((item) =>
    item.id === updated.id ? { ...item, ...updated } : item
  );
}

/* Codes the logo endpoints can raise, mapped to something a merchant can act
   on. Anything else -- including a storage failure, which deliberately
   surfaces as a bare 500 with no code so no path can leak -- falls through to
   the generic sentence in mutationErrorToast. */
const LOGO_MESSAGES = {
  BRAND_LOGO_UPLOAD_LIMIT: "The image is larger than 3 MB.",
  BRAND_LOGO_TOO_LARGE: "That image could not be compressed enough to store.",
  INVALID_BRAND_LOGO: "Choose a JPEG, PNG, or WebP image.",
  INVALID_BRAND_LOGO_UPLOAD: "Choose a JPEG, PNG, or WebP image.",
  BRAND_LOGO_TYPE_MISMATCH:
    "That file's contents do not match its type. Re-export it and try again.",
  BRAND_LOGO_REQUIRED: "Choose an image first.",
  BRAND_LOGO_NOT_FOUND: "This brand has no uploaded logo to remove.",
};

export default function AdminBrandsPage() {
  /* Read through the context rather than useToast(): the hook throws when no
     ToastProvider is mounted, which made this page impossible to render on
     its own. The toast is a courtesy on top of the status region below --
     the region is what actually announces every outcome -- so a missing
     provider degrades instead of crashing. */
  const toast = useContext(ToastContext);
  /* Every outcome below is already spoken by the status region or the
     role="alert" block, so each toast is raised with announce:false. It is
     the same sentence: the toast is the glance-able copy of it, not a second
     announcement. */
  const showToast = (options) =>
    toast?.showToast?.({ announce: false, ...options });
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
      return true;
    } catch (refreshError) {
      setError(
        `The change was saved, but the latest brands could not be refreshed. ${refreshError.message}`
      );
      setErrorKind("refresh");
      return false;
    }
  }

  /* The single point where a brand mutation reports its terminal outcome.
     The refresh is part of this flow already, so the toast waits for it:
     a success raised before the reload had settled would claim a state the
     page had not actually reached. */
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
      const { brand } = id
        ? await updateBrand(id, body)
        : await createBrand(body);
      setBrands((current) => upsertBrand(current, brand));
      const outcome = id ? "Brand updated." : "Brand created.";
      setMessage(outcome);
      await finishWithFeedback(outcome, `brand:${brand.id}:save`);
      return { ok: true, item: brand };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(id ? "update the brand" : "create the brand", mutationError, {
          key: `brand:${id ?? "new"}:save`,
        })
      );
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
      const outcome = `${brand.name} ${brand.isActive ? "reactivated" : "archived"}.`;
      setMessage(outcome);
      await finishWithFeedback(outcome, `brand:${brand.id}:active`);
      return { ok: true, item: brand };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(
          `${item.isActive ? "archive" : "reactivate"} ${item.name}`,
          mutationError,
          { key: `brand:${item.id}:active` }
        )
      );
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  /* Upload, replace and remove all land here. One terminal toast each,
     raised after the refresh this page already performs, so a success is
     never claimed over a list that failed to reload. The merge above runs
     first, so even a failed refresh leaves the row correct. */
  async function mutateLogo(item, work, outcome, action) {
    if (!beginMutation()) return { ok: false };
    const key = `brand:${item.id}:logo`;
    try {
      const { brand } = await work();
      setBrands((current) => mergeBrand(current, brand));
      setMessage(outcome);
      await finishWithFeedback(outcome, key);
      return { ok: true, item: brand };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      const known = LOGO_MESSAGES[mutationError.code];
      showToast(
        known && !isVersionConflict(mutationError)
          ? { tone: "error", message: `Couldn't ${action}. ${known}`, key }
          : mutationErrorToast(action, mutationError, { key })
      );
      return { ok: false };
    } finally {
      finishMutation();
    }
  }

  function saveLogo(item, file) {
    return mutateLogo(
      item,
      () =>
        uploadBrandLogo(item.id, {
          file,
          /* The logo is decorative beside the brand name it sits next to,
             everywhere it is rendered, so it is stored with empty alt text
             rather than a duplicated name. */
          altText: "",
          expectedVersion: item.version,
        }),
      item.logo ? `${item.name} logo replaced.` : `${item.name} logo uploaded.`,
      item.logo ? `replace the ${item.name} logo` : `upload the ${item.name} logo`
    );
  }

  function clearLogo(item) {
    return mutateLogo(
      item,
      () => removeBrandLogo(item.id, item.version),
      `${item.name} logo removed.`,
      `remove the ${item.name} logo`
    );
  }

  async function remove(item) {
    if (!beginMutation()) return { ok: false };
    try {
      await deleteBrand(item.id, item.version);
      setBrands((current) => current.filter(({ id }) => id !== item.id));
      const outcome = `${item.name} permanently deleted.`;
      setMessage(outcome);
      /* No refresh to wait on: the row is removed locally and there is no
         reload in this path to make the success conditional on. */
      showToast(successToast(outcome, { key: `brand:${item.id}:delete` }));
      return { ok: true };
    } catch (mutationError) {
      setError(mutationError.message);
      setErrorKind(isVersionConflict(mutationError) ? "conflict" : "mutation");
      showToast(
        mutationErrorToast(`delete ${item.name}`, mutationError, {
          key: `brand:${item.id}:delete`,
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
          onLogoUpload={saveLogo}
          onLogoRemove={clearLogo}
        />
      ) : null}
    </>
  );
}
