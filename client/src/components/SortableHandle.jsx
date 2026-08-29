import { forwardRef, useState } from "react";

const SortableHandle = forwardRef(function SortableHandle(
  { itemId, index, itemCount, label, listId, disabled = false, onMove },
  ref
) {
  const [grabbed, setGrabbed] = useState(false),
    [announcement, setAnnouncement] = useState("");

  function move(target) {
    if (target === index || target < 0 || target >= itemCount) return;
    onMove(index, target);
    setAnnouncement(`Moved ${label} to position ${target + 1}.`);
  }

  function keyDown(event) {
    if (disabled) return;
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      setGrabbed((current) => !current);
      setAnnouncement(
        `${label} ${grabbed ? "dropped" : "grabbed"}. Position ${index + 1} of ${itemCount}.`
      );
    } else if (event.key === "Escape" && grabbed) {
      event.preventDefault();
      setGrabbed(false);
      setAnnouncement(`${label} reorder cancelled.`);
    } else if (grabbed && ["ArrowUp", "ArrowLeft"].includes(event.key)) {
      event.preventDefault();
      move(index - 1);
    } else if (grabbed && ["ArrowDown", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      move(index + 1);
    }
  }

  function pointerMove(event) {
    if (!grabbed) return;
    const target = document
      .elementFromPoint?.(event.clientX, event.clientY)
      ?.closest?.(`[data-sort-list="${listId}"]`);
    if (target && target.dataset.sortId !== itemId) {
      const targetIndex = Number(target.dataset.index);
      if (Number.isInteger(targetIndex)) move(targetIndex);
    }
  }

  return (
    <>
      <button
        ref={ref}
        type="button"
        className="secondary drag-handle"
        aria-label={`Reorder ${label}`}
        aria-pressed={grabbed}
        title="Drag to reorder. Press Space, then use arrow keys."
        disabled={disabled}
        onKeyDown={keyDown}
        onPointerDown={(event) => {
          if (disabled) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          setGrabbed(true);
          setAnnouncement(
            `${label} grabbed. Position ${index + 1} of ${itemCount}.`
          );
        }}
        onPointerMove={pointerMove}
        onPointerUp={() => {
          if (!grabbed) return;
          setGrabbed(false);
          setAnnouncement(`${label} dropped at position ${index + 1}.`);
        }}
        onPointerCancel={() => setGrabbed(false)}
      >
        <span aria-hidden="true">&#x2630;</span>
      </button>
      <span className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </span>
    </>
  );
});

export default SortableHandle;
