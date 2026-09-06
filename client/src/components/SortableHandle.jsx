import { forwardRef, useEffect, useState } from "react";

const SortableHandle = forwardRef(function SortableHandle(
  {
    itemId,
    index,
    itemCount,
    label,
    listId,
    disabled = false,
    /* Surface mode drops the glyph and lets the row or tile around this
       control be the thing you grab. Opt-in, because the other sortable
       lists still render the button as a visible handle and are not part
       of this slice. Every behaviour below is identical either way -- the
       pointer drag, the click-to-lift, the keyboard and the announcements
       are what make removing the icon safe rather than a regression. */
    surface = false,
    onMove,
  },
  ref
) {
  const [grabbed, setGrabbed] = useState(false),
    [announcement, setAnnouncement] = useState("");

  /* Last line of defence. If a pointer is released anywhere in the document
     while this control still thinks it is grabbed -- over a scrollbar, in
     another frame, after the row re-rendered -- the lift ends. A stuck
     grab is worse than a cancelled one: it leaves the whole surface
     swallowing clicks. */
  useEffect(() => {
    if (!grabbed) return undefined;
    const release = () => setGrabbed(false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [grabbed]);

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
        className={
          surface ? "drag-handle drag-handle-surface" : "secondary drag-handle"
        }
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
        /* Every way a drag can end, not just the happy one. Pointer capture
           is released when the element re-renders or is removed mid-drag --
           which is exactly what a server-persisted reorder does -- and
           without this the control would stay grabbed with no pointer
           attached to it. Blur covers tabbing away mid-lift. */
        onLostPointerCapture={() => setGrabbed(false)}
        onBlur={() => setGrabbed(false)}
      >
        {surface ? null : <span aria-hidden="true">&#x2630;</span>}
      </button>
      {/* Only while this row is actually in play. One always-present live
          region per sortable row means a list of twenty ships twenty
          competing regions, which both drowns the page's own status
          messages and is a lot of noise for a screen reader to arbitrate.
          The region is inserted on grab -- before any move text lands in
          it -- so announcements still register. */}
      {grabbed || announcement ? (
        <span className="visually-hidden" role="status" aria-live="polite">
          {announcement}
        </span>
      ) : null}
    </>
  );
});

export default SortableHandle;
