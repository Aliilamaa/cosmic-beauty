import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import SortableHandle from "../components/SortableHandle.jsx";

/* Path through a variable: Vite rewrites a literal new URL(..., import.meta.url)
   into an asset URL, which is not a file: URL. */
const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
const ADMIN = read("../styles/admin.css").replaceAll("\r\n", "\n");

/** The declaration body of a rule, matched on its exact selector text. */
function rule(selector) {
  const start = ADMIN.indexOf(`\n${selector} {`);
  expect(start, `missing rule: ${selector}`).toBeGreaterThan(-1);
  const open = ADMIN.indexOf("{", start);
  return ADMIN.slice(open + 1, ADMIN.indexOf("}", open));
}

/**
 * Regression cover for the Categories drag lock.
 *
 * `.drag-handle-surface` was `position: absolute; inset: 0` unconditionally.
 * Nothing above `.tree-row` was positioned, so the containing block resolved
 * to the viewport and every category row rendered an invisible button the
 * full size of the page -- measured at 1384x805 against a 373x44 row. A
 * click anywhere on the page hit it, grabbed the pointer, and the console
 * stayed unusable until reload.
 *
 * Two independent guards are asserted here: the handle cannot stretch
 * without a declared host, and a grab always ends.
 */
describe("UI-8 regression — the reorder surface cannot trap the page", () => {
  it("does not position the handle absolutely without a host", () => {
    const base = rule(".drag-handle-surface");
    // In flow by default: a host that forgets the class gets a small control
    // in the row, never an element sized against the viewport.
    expect(base).toMatch(/position:\s*static/);
    expect(base).not.toMatch(/position:\s*absolute/);
    expect(base).not.toMatch(/inset:\s*0/);
  });

  it("stretches only inside a declared sortable host", () => {
    const scoped = rule(
      ".sortable-host .drag-handle-surface,\n.tree-row .drag-handle-surface,\n.image-card .drag-handle-surface,\n.option-card .drag-handle-surface,\n.option-value-row .drag-handle-surface,\n.repeat-row .drag-handle-surface,\n.ordered-selection > li .drag-handle-surface,\n.set-choice-card .drag-handle-surface"
    );
    expect(scoped).toMatch(/position:\s*absolute/);
    expect(scoped).toMatch(/inset:\s*0/);
  });

  it("gives every sortable host a positioning context", () => {
    const hosts = rule(
      ".sortable-host,\n.tree-row,\n.image-card,\n.option-card,\n.option-value-row,\n.repeat-row,\n.ordered-selection > li,\n.set-choice-card"
    );
    expect(hosts).toMatch(/position:\s*relative/);
    // The row that actually broke has to be in that list.
    expect(hosts).toBeTruthy();
    expect(ADMIN).toMatch(/\.tree-row,\n\.image-card,/);
  });
});

describe("UI-8 regression — a grab always ends", () => {
  const renderHandle = () =>
    render(
      <SortableHandle
        itemId="a"
        index={0}
        itemCount={3}
        label="Makeup"
        listId="categories-root"
        surface
        onMove={vi.fn()}
      />
    );

  const handle = () => screen.getByRole("button", { name: "Reorder Makeup" });

  it("releases when the pointer is released on the control", () => {
    renderHandle();
    fireEvent.pointerDown(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });

  it("releases when the pointer is released anywhere in the document", () => {
    renderHandle();
    fireEvent.pointerDown(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute("aria-pressed", "true");
    /* The row re-renders after a persisted reorder, so the release often
       never reaches the control that started the drag. */
    fireEvent.pointerUp(window);
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });

  it("releases when the pointer capture is lost mid-drag", () => {
    renderHandle();
    fireEvent.pointerDown(handle(), { pointerId: 1 });
    fireEvent.lostPointerCapture(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });

  it("releases when the pointer interaction is cancelled", () => {
    renderHandle();
    fireEvent.pointerDown(handle(), { pointerId: 1 });
    fireEvent.pointerCancel(handle(), { pointerId: 1 });
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });

  it("releases on blur, so tabbing away cannot leave it lifted", async () => {
    const user = userEvent.setup();
    renderHandle();
    handle().focus();
    await user.keyboard(" ");
    expect(handle()).toHaveAttribute("aria-pressed", "true");
    fireEvent.blur(handle());
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });

  it("releases on Escape", async () => {
    const user = userEvent.setup();
    renderHandle();
    handle().focus();
    await user.keyboard(" ");
    await user.keyboard("{Escape}");
    expect(handle()).toHaveAttribute("aria-pressed", "false");
  });
});
