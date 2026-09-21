import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import AdminIcon from "../components/AdminIcon.jsx";
import AdminModal from "../components/AdminModal.jsx";
import BackToOverviewLink from "../components/BackToOverviewLink.jsx";
import CatalogFilters from "../components/CatalogFilters.jsx";
import InventoryAdjustmentDialog from "../components/InventoryAdjustmentDialog.jsx";
import InventoryHistoryDialog from "../components/InventoryHistoryDialog.jsx";
import ProductThumbnail from "../components/ProductThumbnail.jsx";
import { useRealtime } from "../hooks/useRealtime.js";
import { PASSIVE_REQUEST } from "../services/api.js";
import { ToastContext } from "../hooks/useToast.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
  validationToast,
} from "../utils/mutationFeedback.js";
import {
  adjustInventory,
  getInventoryHistory,
  listInventory,
  updateLowStockThreshold,
} from "../services/inventoryApi.js";

const PAGE_SIZE = 10;
const MAXIMUM_THRESHOLD = 2_147_483_647;
const URL_STOCK_STATES = new Set(["low_stock", "sold_out"]);

function stockStateLabel(stockState) {
  if (stockState === "sold_out") return "Sold Out";
  if (stockState === "low_stock") return "Low Stock";
  return "In Stock";
}

function stockStateFor(availableQuantity, effectiveLowStockThreshold) {
  if (availableQuantity === 0) return "sold_out";
  if (
    effectiveLowStockThreshold !== null &&
    availableQuantity <= effectiveLowStockThreshold
  )
    return "low_stock";
  return "in_stock";
}

function isAmbiguousRequestError(error) {
  return !Number.isInteger(error?.status);
}

function inventoryItemLabel(item) {
  return [item.productName, item.variantDescription, `SKU ${item.sku}`]
    .filter(Boolean)
    .join(", ");
}

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

export default function AdminInventoryPage() {
  /* Read through the context rather than useToast(): the hook throws when no
     ToastProvider is mounted, which made this page impossible to render on
     its own. The announcement region below is what actually announces every
     outcome, so a missing provider degrades instead of crashing -- and for
     the same reason every toast here is announce:false, a visual copy of a
     sentence the live region has already spoken. */
  const toast = useContext(ToastContext);
  const showToast = useCallback(
    (options) => toast?.showToast?.({ announce: false, ...options }),
    [toast]
  );
  const { subscribe } = useRealtime();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlStockState = searchParams.get("stockState");
  const [items, setItems] = useState([]),
    [search, setSearch] = useState(""),
    [stockState, setStockState] = useState(() =>
      URL_STOCK_STATES.has(urlStockState) ? urlStockState : ""
    ),
    [page, setPage] = useState(1),
    [pagination, setPagination] = useState({ page: 1, totalPages: 1 }),
    [loaded, setLoaded] = useState(false),
    [loading, setLoading] = useState(true),
    [adjusting, setAdjusting] = useState(null),
    [history, setHistory] = useState(null),
    [thresholdEditor, setThresholdEditor] = useState(null),
    [thresholdError, setThresholdError] = useState(""),
    [thresholdBusy, setThresholdBusy] = useState(false),
    [thresholdAmbiguous, setThresholdAmbiguous] = useState(false),
    [listError, setListError] = useState(""),
    [refreshError, setRefreshError] = useState(""),
    [announcement, setAnnouncement] = useState("Loading inventory…"),
    [focusRevision, setFocusRevision] = useState(0),
    [actionMenu, setActionMenu] = useState(null),
    requestSequence = useRef(0),
    historyRequestSequence = useRef(0),
    loadedRef = useRef(loaded),
    thresholdSubmitting = useRef(false),
    focusToken = useRef(0),
    pendingFocus = useRef(null),
    headingRef = useRef(null),
    thresholdModeRef = useRef(null),
    thresholdCustomRef = useRef(null),
    thresholdSaveRef = useRef(null),
    thresholdRecoveryRef = useRef(null),
    actionMenuRefs = useRef(new Map()),
    actionMenuRef = useRef(null);

  loadedRef.current = loaded;

  // Consume the URL's stockState once: it seeds the initial filter (from the
  // Overview Restock/Low stock cards) but must not fight the CatalogFilters
  // dropdown the moment the admin changes it locally.
  useEffect(() => {
    if (!searchParams.has("stockState")) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("stockState");
        return next;
      },
      // This is itself a navigation (a replace), which by default drops
      // location.state -- carrying it forward keeps fromOverview alive so
      // BackToOverviewLink still renders after the URL is cleaned up.
      { replace: true, state: location.state }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = useCallback(
    async ({
      sequence = ++requestSequence.current,
      preserve,
      announce = true,
      silent = false,
      passive = false,
    } = {}) => {
      const preserveRows = preserve ?? loadedRef.current;
      if (!silent) setLoading(true);
      if (announce)
        setAnnouncement(
          preserveRows ? "Loading inventory results…" : "Loading inventory…"
        );
      if (!preserveRows) setListError("");
      try {
        const response = await listInventory(
          {
            search,
            stockState,
            page,
            pageSize: PAGE_SIZE,
          },
          passive ? PASSIVE_REQUEST : undefined
        );
        if (sequence !== requestSequence.current) return "stale";
        setItems(
          response.inventory.map((item) => ({
            ...item,
            variantId: item.sellableId ?? item.variantId,
            variantVersion:
              item.sellableType === "simple"
                ? item.productVersion
                : item.variantVersion,
          }))
        );
        setPagination(
          response.pagination || {
            page,
            totalPages: 1,
            totalCount: response.inventory.length,
          }
        );
        setLoaded(true);
        setListError("");
        setRefreshError("");
        setThresholdAmbiguous(false);
        setLoading(false);
        if (announce) {
          const count = response.inventory.length;
          setAnnouncement(
            `Inventory results loaded. ${count} sellable item${count === 1 ? "" : "s"} on page ${response.pagination?.page || page}.`
          );
        }
        return "success";
      } catch (requestError) {
        if (sequence !== requestSequence.current) return "stale";
        if (preserveRows) setRefreshError(requestError.message);
        else setListError(requestError.message);
        if (announce) setAnnouncement("");
        setLoading(false);
        return "failed";
      }
    },
    [page, search, stockState]
  );

  useEffect(() => {
    const sequence = ++requestSequence.current,
      timer = setTimeout(() => {
        void load({ sequence, preserve: loadedRef.current, announce: true });
      }, 200);
    return () => clearTimeout(timer);
  }, [load]);

  // The event carries no inventory data -- it only means "reload quietly",
  // reusing the same preserve-rows path a background refresh already takes,
  // and skipping the loading flag entirely so nothing visibly flashes.
  useEffect(
    () =>
      subscribe("inventory.updated", () => {
        void load({
          preserve: true,
          announce: false,
          silent: true,
          passive: true,
        });
      }),
    [subscribe, load]
  );

  function updateRow(variantId, updater) {
    setItems((current) =>
      current.map((item) =>
        item.variantId === variantId ? updater(item) : item
      )
    );
  }

  function requestFocus(request) {
    pendingFocus.current = request;
    setFocusRevision((current) => current + 1);
  }

  useEffect(() => {
    const request = pendingFocus.current;
    if (!request) return;
    let target = null;
    if (request.kind === "heading") target = headingRef.current;
    if (request.kind === "threshold-mode") target = thresholdModeRef.current;
    if (request.kind === "threshold-custom")
      target = thresholdCustomRef.current;
    if (request.kind === "threshold-save") target = thresholdSaveRef.current;
    if (request.kind === "threshold-recovery")
      target = thresholdRecoveryRef.current;
    if (["threshold-edit", "adjust", "history"].includes(request.kind))
      target = actionMenuRefs.current.get(request.variantId);
    target ||= headingRef.current;
    if (!target?.isConnected) return;
    target.focus();
    if (document.activeElement === target) pendingFocus.current = null;
  }, [
    focusRevision,
    items,
    loading,
    thresholdAmbiguous,
    thresholdBusy,
    thresholdEditor,
  ]);

  useEffect(() => {
    if (!actionMenu) return undefined;
    function close(event) {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (
        event.type === "pointerdown" &&
        (actionMenuRef.current?.contains(event.target) ||
          actionMenuRefs.current
            .get(actionMenu.variantId)
            ?.contains(event.target))
      )
        return;
      setActionMenu(null);
      if (event.type === "keydown")
        actionMenuRefs.current.get(actionMenu.variantId)?.focus();
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [actionMenu]);

  function toggleActionMenu(event, item) {
    if (actionMenu?.variantId === item.variantId) {
      setActionMenu(null);
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect(),
      width = 180,
      estimatedHeight = 176,
      left = Math.max(
        8,
        Math.min(bounds.right - width, window.innerWidth - width - 8)
      ),
      top =
        bounds.bottom + estimatedHeight <= window.innerHeight - 8
          ? bounds.bottom + 4
          : Math.max(8, bounds.top - estimatedHeight - 4);
    setActionMenu({ variantId: item.variantId, item, left, top });
  }

  function chooseAction(callback) {
    setActionMenu(null);
    callback();
  }

  async function refreshInventory({ announce = false } = {}) {
    return load({ preserve: true, announce });
  }

  async function adjust(body) {
    const currentItem = adjusting;
    const operationToken = ++focusToken.current;
    setAnnouncement("");
    try {
      const response = await adjustInventory(currentItem.variantId, body);
      updateRow(currentItem.variantId, (item) => {
        const onHandQuantity = Number(response.quantityAfter),
          availableQuantity = Number(response.availableQuantity),
          nextStockState = stockStateFor(
            availableQuantity,
            item.effectiveLowStockThreshold
          );
        return {
          ...item,
          onHandQuantity,
          availableQuantity,
          stockState: nextStockState,
          isLowStock: nextStockState === "low_stock",
          inventoryVersion: item.inventoryVersion + 1,
        };
      });
      const outcome = `Inventory for ${currentItem.sku} was updated.`;
      setAnnouncement(outcome);
      setAdjusting(null);
      const refreshResult = await refreshInventory();
      /* The write landed; the toast now reports whether the list the user is
         looking at actually caught up. "stale" is not a failure -- it means a
         newer load superseded this one, which will report for itself. */
      const key = `inventory:${currentItem.variantId}:adjust`;
      showToast(
        refreshResult === "failed"
          ? refreshWarningToast(outcome, { key })
          : successToast(outcome, { key })
      );
      if (operationToken === focusToken.current && refreshResult !== "stale")
        requestFocus({ kind: "adjust", variantId: currentItem.variantId });
    } catch (requestError) {
      const key = `inventory:${currentItem.variantId}:adjust`;
      if (isAmbiguousRequestError(requestError)) {
        const ambiguousError = new Error(
          "The adjustment result could not be confirmed. Retry from this dialog to reuse the same protected request.",
          { cause: requestError }
        );
        ambiguousError.ambiguous = true;
        /* Ambiguous, not failed: the adjustment may well have committed, so
           this must not say it did not. The dialog keeps the retry path. */
        showToast({
          tone: "warning",
          message: `Couldn't confirm the stock adjustment for ${currentItem.sku}. Retry from the dialog before adjusting again.`,
          key,
        });
        throw ambiguousError;
      }
      showToast(
        mutationErrorToast(
          `adjust stock for ${currentItem.sku}`,
          requestError,
          {
            key,
          }
        )
      );
      throw requestError;
    }
  }

  function beginThresholdEdit(item) {
    focusToken.current += 1;
    setThresholdEditor({
      variantId: item.variantId,
      mode: item.lowStockThreshold === null ? "default" : "custom",
      value:
        item.lowStockThreshold === null ? "" : String(item.lowStockThreshold),
    });
    setThresholdError("");
    setThresholdAmbiguous(false);
    requestFocus({ kind: "threshold-mode" });
  }

  function cancelThresholdEdit(item) {
    focusToken.current += 1;
    setThresholdEditor(null);
    setThresholdError("");
    setThresholdAmbiguous(false);
    requestFocus({ kind: "threshold-edit", variantId: item.variantId });
  }

  async function recoverThreshold(item) {
    const operationToken = ++focusToken.current;
    setAnnouncement("Refreshing inventory…");
    const result = await refreshInventory();
    if (operationToken !== focusToken.current || result === "stale") return;
    if (result === "success") {
      setThresholdError("");
      setAnnouncement("Inventory refreshed.");
      requestFocus({ kind: "threshold-mode", variantId: item.variantId });
    } else {
      setAnnouncement("");
      requestFocus({ kind: "threshold-recovery", variantId: item.variantId });
    }
  }

  async function saveThreshold(event, item) {
    event.preventDefault();
    if (thresholdSubmitting.current) return;
    let lowStockThreshold = null;
    if (thresholdEditor.mode === "custom") {
      lowStockThreshold = Number(thresholdEditor.value);
      if (
        thresholdEditor.value.trim() === "" ||
        !Number.isInteger(lowStockThreshold) ||
        lowStockThreshold < 0 ||
        lowStockThreshold > MAXIMUM_THRESHOLD
      ) {
        setThresholdError(
          "Custom threshold must be a non-negative whole number."
        );
        showToast(
          validationToast(`update the low-stock threshold for ${item.sku}`, {
            key: `inventory:${item.variantId}:threshold`,
          })
        );
        requestFocus({ kind: "threshold-custom" });
        return;
      }
    }

    const operationToken = ++focusToken.current;
    thresholdSubmitting.current = true;
    setThresholdBusy(true);
    setThresholdError("");
    setThresholdAmbiguous(false);
    setAnnouncement("");
    try {
      const response = await updateLowStockThreshold(item.variantId, {
        lowStockThreshold,
        version: item.variantVersion,
        productVersion: item.productVersion,
      });
      updateRow(item.variantId, (current) => ({
        ...current,
        lowStockThreshold: response.lowStockThreshold,
        effectiveLowStockThreshold: response.effectiveLowStockThreshold,
        stockState: response.stockState,
        isLowStock: response.isLowStock,
        variantVersion: response.version,
        productVersion: response.productVersion,
      }));
      const outcome = `Low-stock threshold for ${item.sku} was updated.`;
      if (response.changed) setAnnouncement(outcome);
      setThresholdEditor(null);
      const refreshResult = await refreshInventory();
      const key = `inventory:${item.variantId}:threshold`;
      if (!response.changed) {
        /* Submitting the value that was already stored is not a failure and
           not a change. Saying so is more useful than silence, which would
           read as the save having been dropped. */
        showToast({
          tone: "info",
          message: `Low-stock threshold for ${item.sku} was already set to that value.`,
          key,
        });
      } else {
        showToast(
          refreshResult === "failed"
            ? refreshWarningToast(outcome, { key })
            : successToast(outcome, { key })
        );
      }
      if (operationToken === focusToken.current && refreshResult !== "stale")
        requestFocus({ kind: "threshold-edit", variantId: item.variantId });
    } catch (requestError) {
      setThresholdError(requestError.message);
      const key = `inventory:${item.variantId}:threshold`;
      if (isAmbiguousRequestError(requestError)) {
        setThresholdAmbiguous(true);
        showToast({
          tone: "warning",
          message: `Couldn't confirm the low-stock threshold for ${item.sku}. Refresh to check the saved value.`,
          key,
        });
        requestFocus({ kind: "threshold-recovery" });
      } else {
        showToast(
          mutationErrorToast(
            `update the low-stock threshold for ${item.sku}`,
            requestError,
            { key }
          )
        );
        requestFocus({ kind: "threshold-save" });
      }
    } finally {
      thresholdSubmitting.current = false;
      setThresholdBusy(false);
    }
  }

  async function loadHistory(item, { retry = false } = {}) {
    const sequence = ++historyRequestSequence.current;
    setHistory({
      item,
      rows: [],
      nextCursor: null,
      loading: true,
      initialError: "",
      loadMoreError: "",
      announcement: "Loading inventory history…",
      focusRequest: null,
    });
    try {
      const response = await getInventoryHistory(item.variantId);
      if (sequence !== historyRequestSequence.current) return;
      setHistory({
        item,
        rows: response.history,
        nextCursor: response.nextCursor,
        loading: false,
        initialError: "",
        loadMoreError: "",
        announcement: response.history.length
          ? `${response.history.length} inventory history entr${response.history.length === 1 ? "y" : "ies"} loaded.`
          : "Inventory history loaded.",
        focusRequest: retry ? { target: "heading", revision: sequence } : null,
      });
    } catch (requestError) {
      if (sequence !== historyRequestSequence.current) return;
      setHistory({
        item,
        rows: [],
        nextCursor: null,
        loading: false,
        initialError: requestError.message,
        loadMoreError: "",
        announcement: "",
        focusRequest: { target: "retry", revision: sequence },
      });
    }
  }

  async function loadMoreHistory() {
    if (!history?.nextCursor || history.loading) return;
    const sequence = ++historyRequestSequence.current,
      variantId = history.item.variantId,
      cursor = history.nextCursor;
    setHistory((current) => ({
      ...current,
      loading: true,
      loadMoreError: "",
      announcement: "Loading older inventory history…",
      focusRequest: null,
    }));
    try {
      const response = await getInventoryHistory(variantId, cursor);
      if (sequence !== historyRequestSequence.current) return;
      setHistory((current) =>
        current?.item.variantId === variantId
          ? {
              ...current,
              rows: [...current.rows, ...response.history],
              nextCursor: response.nextCursor,
              loading: false,
              announcement: `${response.history.length} older inventory history entr${response.history.length === 1 ? "y" : "ies"} loaded.`,
              focusRequest: {
                target: response.nextCursor ? "load-more" : "last-row",
                revision: sequence,
              },
            }
          : current
      );
    } catch (requestError) {
      if (sequence !== historyRequestSequence.current) return;
      setHistory((current) =>
        current?.item.variantId === variantId
          ? {
              ...current,
              loading: false,
              loadMoreError: requestError.message,
              announcement: "",
              focusRequest: { target: "load-more", revision: sequence },
            }
          : current
      );
    }
  }

  function closeHistory() {
    const variantId = history?.item.variantId;
    historyRequestSequence.current += 1;
    setHistory(null);
    if (variantId) requestFocus({ kind: "history", variantId });
  }

  function cancelAdjustment() {
    const variantId = adjusting?.variantId;
    focusToken.current += 1;
    setAdjusting(null);
    if (variantId) requestFocus({ kind: "adjust", variantId });
  }

  const hasFilters = Boolean(search.trim() || stockState);

  return (
    <section
      className="panel inventory-page admin-wide"
      aria-labelledby="inventory-title"
    >
      <BackToOverviewLink />
      <h2 ref={headingRef} id="inventory-title" tabIndex="-1">
        Inventory
      </h2>
      <p>
        Available quantity is on hand minus reserved. A product only counts as
        Low Stock once it has an explicitly saved threshold.
      </p>
      <CatalogFilters
        search={search}
        searchPlaceholder="Product name, SKU, or variation description"
        onSearch={(value) => {
          setSearch(value);
          setPage(1);
        }}
        stockState={stockState}
        onStockState={(value) => {
          setStockState(value);
          setPage(1);
        }}
      />
      <div
        className="status-region"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label="Inventory updates"
      >
        {announcement ? <p>{announcement}</p> : null}
      </div>
      {listError ? (
        <div>
          <p className="form-error" role="alert">
            {listError}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={async () => {
              const token = ++focusToken.current,
                result = await load({ preserve: false, announce: true });
              if (token === focusToken.current && result === "success")
                requestFocus({ kind: "heading" });
            }}
          >
            Retry
          </button>
        </div>
      ) : null}
      {refreshError ? (
        <div>
          <p className="form-error" role="alert">
            The latest inventory could not be refreshed: {refreshError}
          </p>
          <button
            type="button"
            className="secondary"
            disabled={loading}
            onClick={async () => {
              const token = ++focusToken.current,
                result = await refreshInventory({ announce: true });
              if (token === focusToken.current && result !== "stale")
                requestFocus({ kind: "heading" });
            }}
          >
            Refresh Inventory
          </button>
        </div>
      ) : null}
      <div
        className="inventory-results"
        role="region"
        aria-label="Inventory results"
        aria-busy={loading}
      >
        <div className="table-wrap inventory-table-wrap">
          {loaded && items.length ? (
            <table className="inventory-table">
              <caption className="visually-hidden">
                Inventory quantities, thresholds, stock states, and actions
              </caption>
              <thead>
                <tr>
                  <th scope="col">Product / Variation / SKU</th>
                  <th scope="col">On hand</th>
                  <th scope="col">Reserved</th>
                  <th scope="col">Available</th>
                  <th scope="col">Threshold</th>
                  <th scope="col">State</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  return (
                    <tr
                      key={item.variantId}
                      className={item.isLowStock ? "low-stock-row" : ""}
                    >
                      <td className="inventory-identity">
                        <ProductThumbnail
                          image={item.primaryImage}
                          productName={item.productName}
                        />
                        <span className="inventory-identity-text">
                          {item.productName}
                          {item.variantDescription ? (
                            <small className="block-muted">
                              {item.variantDescription}
                            </small>
                          ) : null}
                          <small className="block-muted">SKU: {item.sku}</small>
                        </span>
                      </td>
                      <td>{item.onHandQuantity}</td>
                      <td>{item.reservedQuantity}</td>
                      <td>{item.availableQuantity}</td>
                      <td>
                        <span>
                          {item.lowStockThreshold === null
                            ? "Not set"
                            : item.lowStockThreshold}
                        </span>
                      </td>
                      <td>
                        <span className={`inventory-state ${item.stockState}`}>
                          {stockStateLabel(item.stockState)}
                        </span>
                      </td>
                      <td>
                        <button
                          ref={(node) =>
                            setMappedRef(actionMenuRefs, item.variantId, node)
                          }
                          type="button"
                          className="admin-menu-trigger inventory-actions-trigger"
                          aria-label={`Inventory actions for ${item.productName}`}
                          aria-haspopup="menu"
                          aria-expanded={
                            actionMenu?.variantId === item.variantId
                          }
                          onClick={(event) => toggleActionMenu(event, item)}
                        >
                          <AdminIcon name="more" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
          {loaded && !loading && items.length === 0 ? (
            <p>
              {hasFilters
                ? "No inventory matches your search or filters."
                : "No inventory is available."}
            </p>
          ) : null}
        </div>
        {loaded ? (
          <nav className="pagination" aria-label="Inventory pagination">
            <button
              type="button"
              className="secondary"
              disabled={loading || page <= 1}
              onClick={() => setPage((current) => current - 1)}
            >
              Previous
            </button>
            <span>
              Page {pagination.page || page} of{" "}
              {Math.max(pagination.totalPages || 1, 1)}
            </span>
            <button
              type="button"
              className="secondary"
              disabled={loading || page >= (pagination.totalPages || 1)}
              onClick={() => setPage((current) => current + 1)}
            >
              Next
            </button>
          </nav>
        ) : null}
      </div>
      {actionMenu ? (
        <div
          ref={actionMenuRef}
          className="inventory-actions-menu admin-menu"
          role="menu"
          aria-label={`Inventory actions for ${actionMenu.item.productName}`}
          style={{ left: actionMenu.left, top: actionMenu.top }}
        >
          {/* "Edit" used to lead this menu. It was a raw <a href> that left
              Inventory entirely for the product editor -- the same
              destination the Products list already links to -- so it was a
              duplicate wearing the clothes of an inventory action. Gone.
              What remains is the three things you can actually do to stock
              from here. */}
          <button
            role="menuitem"
            onClick={() =>
              chooseAction(() => beginThresholdEdit(actionMenu.item))
            }
          >
            <AdminIcon name="alert" />
            Threshold
          </button>
          <button
            role="menuitem"
            onClick={() =>
              chooseAction(() => void loadHistory(actionMenu.item))
            }
          >
            <AdminIcon name="transactions" />
            History
          </button>
          <button
            role="menuitem"
            onClick={() =>
              chooseAction(() => {
                focusToken.current += 1;
                setAdjusting(actionMenu.item);
              })
            }
          >
            <AdminIcon name="inventory" />
            Adjust
          </button>
        </div>
      ) : null}
      {adjusting ? (
        <InventoryAdjustmentDialog
          item={adjusting}
          onSubmit={adjust}
          onCancel={cancelAdjustment}
        />
      ) : null}
      {history ? (
        <InventoryHistoryDialog
          item={history.item}
          history={history.rows}
          nextCursor={history.nextCursor}
          loading={history.loading}
          initialError={history.initialError}
          loadMoreError={history.loadMoreError}
          announcement={history.announcement}
          focusRequest={history.focusRequest}
          onRetry={() => void loadHistory(history.item, { retry: true })}
          onLoadMore={loadMoreHistory}
          onClose={closeHistory}
        />
      ) : null}
      {thresholdEditor
        ? (() => {
            const thresholdItem = items.find(
              (item) => item.variantId === thresholdEditor.variantId
            );
            if (!thresholdItem) return null;
            const accessibleLabel = inventoryItemLabel(thresholdItem);
            return (
              <AdminModal
                title={`Low-stock threshold: ${accessibleLabel}`}
                busy={thresholdBusy}
                initialFocusRef={thresholdModeRef}
                describedBy={
                  thresholdError
                    ? "inventory-threshold-help inventory-threshold-error"
                    : "inventory-threshold-help"
                }
                onClose={() => cancelThresholdEdit(thresholdItem)}
              >
                <form
                  noValidate
                  onSubmit={(event) => saveThreshold(event, thresholdItem)}
                >
                  <p id="inventory-threshold-help">
                    Not set means this item is never flagged Low Stock. Custom
                    must be a non-negative whole number.
                  </p>
                  <label>
                    Threshold mode for {thresholdItem.sku}
                    <select
                      ref={thresholdModeRef}
                      value={thresholdEditor.mode}
                      disabled={thresholdBusy}
                      onChange={(event) =>
                        setThresholdEditor((current) => ({
                          ...current,
                          mode: event.target.value,
                          value:
                            event.target.value === "default"
                              ? ""
                              : current.value,
                        }))
                      }
                    >
                      <option value="default">Not set</option>
                      <option value="custom">Custom</option>
                    </select>
                  </label>
                  {thresholdEditor.mode === "custom" ? (
                    <label>
                      Custom threshold for {thresholdItem.sku}
                      <input
                        ref={thresholdCustomRef}
                        type="number"
                        min="0"
                        max={MAXIMUM_THRESHOLD}
                        step="1"
                        required
                        aria-invalid={Boolean(thresholdError)}
                        aria-describedby={
                          thresholdError
                            ? "inventory-threshold-help inventory-threshold-error"
                            : "inventory-threshold-help"
                        }
                        disabled={thresholdBusy}
                        value={thresholdEditor.value}
                        onChange={(event) =>
                          setThresholdEditor((current) => ({
                            ...current,
                            value: event.target.value,
                          }))
                        }
                      />
                    </label>
                  ) : null}
                  {thresholdError ? (
                    <p
                      id="inventory-threshold-error"
                      className="form-error"
                      role="alert"
                    >
                      {thresholdError}
                    </p>
                  ) : null}
                  <div className="button-row">
                    <button
                      ref={thresholdSaveRef}
                      type="submit"
                      aria-label={`Save low-stock threshold for ${accessibleLabel}`}
                      disabled={thresholdBusy}
                    >
                      {thresholdBusy ? "Saving..." : "Save threshold"}
                    </button>
                    <button
                      type="button"
                      className="secondary"
                      aria-label={`Cancel low-stock threshold editing for ${accessibleLabel}`}
                      disabled={thresholdBusy}
                      onClick={() => cancelThresholdEdit(thresholdItem)}
                    >
                      Cancel
                    </button>
                    {thresholdAmbiguous ? (
                      <button
                        ref={thresholdRecoveryRef}
                        type="button"
                        className="secondary"
                        aria-label={`Refresh inventory after an uncertain threshold update for ${accessibleLabel}`}
                        disabled={loading || thresholdBusy}
                        onClick={() => void recoverThreshold(thresholdItem)}
                      >
                        Refresh Inventory
                      </button>
                    ) : null}
                  </div>
                </form>
              </AdminModal>
            );
          })()
        : null}
    </section>
  );
}
