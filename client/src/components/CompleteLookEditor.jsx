import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { listProducts } from "../services/catalogApi.js";
import ProductThumbnail from "./ProductThumbnail.jsx";
import SortableHandle from "./SortableHandle.jsx";

function setMappedRef(map, key, node) {
  if (node) map.current.set(key, node);
  else map.current.delete(key);
}

const CompleteLookEditor = forwardRef(function CompleteLookEditor(
  {
    product,
    onSave,
    selected: controlledSelected,
    setSelected: setControlledSelected,
  },
  ref
) {
  const [choices, setChoices] = useState([]),
    [localSelected, setLocalSelected] = useState(() => product.completeLook),
    [search, setSearch] = useState(""),
    [candidateLoading, setCandidateLoading] = useState(true),
    [candidateError, setCandidateError] = useState(""),
    [saveError, setSaveError] = useState(""),
    [announcement, setAnnouncement] = useState(
      "Candidate status: Loading eligible products…"
    ),
    [retryVersion, setRetryVersion] = useState(0),
    [saving, setSaving] = useState(false),
    [focusRequest, setFocusRequest] = useState(0),
    requestSequence = useRef(0),
    savingRef = useRef(false),
    pendingFocusRef = useRef(null),
    searchRef = useRef(null),
    retryRef = useRef(null),
    saveRef = useRef(null),
    addButtonRefs = useRef(new Map()),
    removeButtonRefs = useRef(new Map()),
    moveButtonRefs = useRef(new Map());
  const selected = controlledSelected ?? localSelected,
    setSelected = setControlledSelected ?? setLocalSelected,
    globallySaved = !onSave;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  function requestFocus(request) {
    pendingFocusRef.current = request;
    setFocusRequest((current) => current + 1);
  }

  useImperativeHandle(
    ref,
    () => ({
      focusSave() {
        saveRef.current?.focus();
      },
    }),
    []
  );

  useEffect(() => {
    const sequence = ++requestSequence.current;
    const timer = setTimeout(() => {
      void listProducts({ search, page: 1, pageSize: 100 }).then(
        (response) => {
          if (sequence !== requestSequence.current) return;
          const eligible = response.products.filter(
            (item) =>
              item.id !== product.id &&
              String(item.status).toLowerCase() !== "archived"
          );
          const selectedIds = new Set(selectedRef.current.map(({ id }) => id)),
            availableCount = eligible.filter(
              ({ id }) => !selectedIds.has(id)
            ).length;
          setChoices(eligible);
          setCandidateError("");
          setCandidateLoading(false);
          setAnnouncement(
            availableCount === 0
              ? search.trim()
                ? "Candidate status: No eligible products match your search."
                : "Candidate status: No eligible products are available."
              : `${availableCount} eligible product${availableCount === 1 ? "" : "s"} available.`
          );
        },
        () => {
          if (sequence !== requestSequence.current) return;
          setChoices([]);
          setCandidateError("Eligible products could not be loaded.");
          setCandidateLoading(false);
          setAnnouncement("");
        }
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [product.id, retryVersion, search]);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    let target = null;
    if (pending.kind === "add") {
      target = [...pending.nextIds, ...pending.previousIds]
        .map((id) => addButtonRefs.current.get(id))
        .find((button) => button && !button.disabled);
      target ||= removeButtonRefs.current.get(pending.selectedId);
      target ||= searchRef.current;
    } else if (pending.kind === "remove") {
      const removedAdd = addButtonRefs.current.get(pending.removedId);
      target = removedAdd && !removedAdd.disabled ? removedAdd : null;
      target ||= pending.fallbackIds
        .map((id) => removeButtonRefs.current.get(id))
        .find(Boolean);
      target ||= searchRef.current;
    } else if (pending.kind === "move") {
      const requested = moveButtonRefs.current.get(
          `${pending.id}:${pending.direction}`
        ),
        alternate = moveButtonRefs.current.get(
          `${pending.id}:${pending.direction * -1}`
        );
      target = requested && !requested.disabled ? requested : null;
      target ||= alternate && !alternate.disabled ? alternate : null;
      target ||= removeButtonRefs.current.get(pending.id);
    } else if (pending.kind === "retry") {
      if (candidateLoading) return;
      if (candidateError) target = retryRef.current;
      else {
        target = choices
          .map((item) => addButtonRefs.current.get(item.id))
          .find((button) => button && !button.disabled);
        target ||= searchRef.current;
      }
    } else if (pending.kind === "save") {
      if (saving) return;
      target = saveRef.current;
    }
    target?.focus();
    pendingFocusRef.current = null;
  }, [
    candidateError,
    candidateLoading,
    choices,
    focusRequest,
    saving,
    selected,
  ]);

  function changeSearch(event) {
    requestSequence.current += 1;
    setCandidateLoading(true);
    setCandidateError("");
    setAnnouncement("Candidate status: Loading eligible products…");
    setSearch(event.target.value);
  }

  function retryCandidates() {
    requestSequence.current += 1;
    setCandidateLoading(true);
    setCandidateError("");
    setAnnouncement("Candidate status: Loading eligible products…");
    requestFocus({ kind: "retry" });
    setRetryVersion((current) => current + 1);
  }

  function add(item) {
    if (
      selected.length >= 12 ||
      String(item.status).toLowerCase() === "archived" ||
      selected.some((entry) => entry.id === item.id)
    )
      return;
    const itemIndex = choices.findIndex((choice) => choice.id === item.id),
      selectedIds = new Set([...selected.map((entry) => entry.id), item.id]),
      availableIds = choices
        .filter((choice) => !selectedIds.has(choice.id))
        .map((choice) => choice.id),
      nextIds = availableIds.filter(
        (id) => choices.findIndex((choice) => choice.id === id) > itemIndex
      ),
      previousIds = availableIds
        .filter(
          (id) => choices.findIndex((choice) => choice.id === id) < itemIndex
        )
        .reverse(),
      nextCount = selected.length + 1;
    setSelected((current) => [...current, item]);
    setAnnouncement(
      `Added ${item.name}. ${nextCount} of 12 products selected.${nextCount === 12 ? " Maximum reached." : ""}`
    );
    requestFocus({ kind: "add", nextIds, previousIds, selectedId: item.id });
  }

  function remove(id) {
    const index = selected.findIndex((item) => item.id === id),
      item = selected[index],
      fallbackIds = [selected[index + 1]?.id, selected[index - 1]?.id].filter(
        Boolean
      ),
      nextCount = selected.length - 1;
    setSelected((current) => current.filter((entry) => entry.id !== id));
    setAnnouncement(
      `Removed ${item.name}. ${nextCount} of 12 products selected.`
    );
    requestFocus({ kind: "remove", removedId: id, fallbackIds });
  }

  function move(index, direction) {
    const item = selected[index];
    setSelected((current) => {
      const next = [...current],
        target = index + direction;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
    setAnnouncement(`Moved ${item.name} ${direction < 0 ? "up" : "down"}.`);
    requestFocus({ kind: "move", id: item.id, direction });
  }

  function moveTo(index, target) {
    const item = selected[index];
    setSelected((current) => {
      const next = [...current],
        [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setAnnouncement(`Moved ${item.name} to position ${target + 1}.`);
  }

  async function save() {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const succeeded = await onSave(selected.map((item) => item.id));
      if (succeeded !== true) requestFocus({ kind: "save" });
    } catch (requestError) {
      setSaveError(requestError.message);
      requestFocus({ kind: "save" });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const selectedIds = new Set(selected.map((item) => item.id)),
    eligibleChoices = choices.filter((item) => !selectedIds.has(item.id)),
    hasSearch = search.trim().length > 0;
  return (
    <section
      className="panel complete-look-editor"
      aria-labelledby="complete-look-heading"
    >
      <h2 id="complete-look-heading">
        Complete the Look{" "}
        <small className="complete-look-count">
          <span aria-hidden="true">({selected.length}/12)</span>
          <span className="visually-hidden">
            {selected.length} of 12 products selected
          </span>
        </small>
      </h2>
      <p
        className="visually-hidden"
        role="status"
        aria-label="Complete the Look updates"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </p>
      {saveError ? (
        <p className="form-error" role="alert">
          {saveError}
        </p>
      ) : null}
      <h3 id="complete-look-selected-heading">Selected order</h3>
      <ol
        className="ordered-selection"
        aria-labelledby="complete-look-selected-heading"
      >
        {selected.map((item, index) => (
          <li
            key={item.id}
            data-sort-list="complete-look"
            data-sort-id={item.id}
            data-index={index}
          >
            {globallySaved ? (
              <SortableHandle
                itemId={item.id}
                index={index}
                itemCount={selected.length}
                label={item.name}
                listId="complete-look"
                surface
                onMove={moveTo}
              />
            ) : null}
            <ProductThumbnail
              image={item.primaryImage}
              productName={item.name}
            />
            <span className="complete-look-product-label">
              {item.name} <small>({item.status})</small>
            </span>
            <div className="action-list complete-look-actions">
              {!globallySaved ? (
                <button
                  ref={(node) =>
                    setMappedRef(moveButtonRefs, `${item.id}:-1`, node)
                  }
                  type="button"
                  className="secondary move-button"
                  aria-label={`Move ${item.name} up`}
                  title="Move up"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <span aria-hidden="true">↑</span>
                </button>
              ) : null}
              {!globallySaved ? (
                <button
                  ref={(node) =>
                    setMappedRef(moveButtonRefs, `${item.id}:1`, node)
                  }
                  type="button"
                  className="secondary move-button"
                  aria-label={`Move ${item.name} down`}
                  title="Move down"
                  disabled={index === selected.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <span aria-hidden="true">↓</span>
                </button>
              ) : null}
              <button
                ref={(node) => setMappedRef(removeButtonRefs, item.id, node)}
                type="button"
                className="danger"
                aria-label={`Remove ${item.name}`}
                onClick={() => remove(item.id)}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ol>
      {selected.length === 0 ? <p>No related products selected.</p> : null}
      <section
        className="complete-look-candidates"
        aria-labelledby="complete-look-candidates-heading"
      >
        <h3 id="complete-look-candidates-heading">Eligible products</h3>
        <label className="search-field" htmlFor="complete-look-search">
          Search products...
          <input
            ref={searchRef}
            id="complete-look-search"
            type="search"
            aria-label={
              onSave ? "Search products to add" : "Search products..."
            }
            placeholder="Search products..."
            value={search}
            onChange={changeSearch}
          />
        </label>
        <div
          className="complete-look-candidate-results"
          role="region"
          aria-label="Eligible product results"
          aria-busy={candidateLoading}
        >
          {candidateLoading ? <p>Loading eligible products…</p> : null}
          {!candidateLoading && candidateError ? (
            <div className="form-error" role="alert">
              <p>{candidateError}</p>
              <button
                ref={retryRef}
                type="button"
                className="secondary"
                onClick={retryCandidates}
              >
                Retry
              </button>
            </div>
          ) : null}
          {!candidateLoading &&
          !candidateError &&
          eligibleChoices.length === 0 ? (
            <p>
              {hasSearch
                ? "No eligible products match your search."
                : "No eligible products are available."}
            </p>
          ) : null}
          {!candidateLoading &&
          !candidateError &&
          eligibleChoices.length > 0 ? (
            <ul
              className="choice-list complete-look-candidate-list"
              aria-labelledby="complete-look-candidates-heading"
            >
              {eligibleChoices.map((item) => {
                return (
                  <li key={item.id}>
                    <ProductThumbnail
                      image={item.primaryImage}
                      productName={item.name}
                    />
                    <span className="complete-look-product-label">
                      {item.name} <small>({item.status})</small>
                    </span>
                    <button
                      ref={(node) => setMappedRef(addButtonRefs, item.id, node)}
                      type="button"
                      className="secondary complete-look-candidate-action"
                      disabled={selected.length >= 12}
                      aria-label={
                        globallySaved
                          ? `Add ${item.name} to Complete the Look`
                          : `Add ${item.name}`
                      }
                      onClick={() => add(item)}
                    >
                      {globallySaved ? (
                        <span aria-hidden="true">+</span>
                      ) : (
                        "Add"
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </section>
      {!globallySaved ? (
        <button
          ref={saveRef}
          type="button"
          aria-busy={saving}
          disabled={saving}
          onClick={save}
        >
          {saving ? "Saving…" : "Save Complete the Look"}
        </button>
      ) : null}
    </section>
  );
});

export default CompleteLookEditor;
