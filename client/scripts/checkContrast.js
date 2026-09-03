/**
 * Contrast check for the Cosmic Beauty design system.
 *
 * Reads the primitive values straight out of src/styles/tokens.css, resolves
 * the semantic roles for both presentation contexts, and checks the pairs the
 * interface actually renders -- body text on the page, a primary button's
 * label on its own fill, a badge's ink on its own surface -- rather than
 * arbitrary swatch combinations.
 *
 * Pairs are split in two. REQUIRED pairs carry a WCAG 2.1 AA obligation:
 * 4.5:1 for body text (1.4.3) and 3:1 for the boundary of a user interface
 * component (1.4.11). ADVISORY pairs are measured and printed but do not
 * fail the run -- a hairline between table rows is decoration rather than a
 * 1.4.11 target, and a disabled control is explicitly exempt from 1.4.3.
 * They are still measured, because "decorative" must not mean "invisible".
 *
 * No dependencies. Run with: node scripts/checkContrast.js
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const TOKENS = readFileSync(
  fileURLToPath(new URL("../src/styles/tokens.css", import.meta.url)),
  "utf8"
);

/** Every `--name: value;` declaration, in source order. */
function declarations(css) {
  const map = new Map();
  for (const [, name, value] of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g))
    map.set(name, value.trim());
  return map;
}

/** tokens.css has one :root block and one .storefront-page block. */
function blockAfter(selector) {
  const start = TOKENS.indexOf(selector);
  if (start < 0) throw new Error(`missing block: ${selector}`);
  const open = TOKENS.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < TOKENS.length; i++) {
    if (TOKENS[i] === "{") depth++;
    else if (TOKENS[i] === "}" && --depth === 0)
      return TOKENS.slice(open + 1, i);
  }
  throw new Error(`unterminated block: ${selector}`);
}

const root = declarations(blockAfter("\n:root"));
const storefront = new Map([
  ...root,
  ...declarations(blockAfter("\n.storefront-page")),
]);

/** Follows var() indirection down to a literal colour. */
function resolve(scope, token, seen = new Set()) {
  const value = scope.get(token);
  if (value === undefined) throw new Error(`undefined token: ${token}`);
  const reference = value.match(/^var\((--[a-z0-9-]+)\)$/);
  if (!reference) return value;
  if (seen.has(token)) throw new Error(`circular token: ${token}`);
  seen.add(token);
  return resolve(scope, reference[1], seen);
}

function channels(hex) {
  const raw = hex.trim().replace("#", "");
  const full =
    raw.length === 3
      ? raw
          .split("")
          .map((c) => c + c)
          .join("")
      : raw;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`not a colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

function relativeLuminance(hex) {
  const [r, g, b] = channels(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(foreground, background) {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Real interface combinations, named by where they appear. */
const REQUIRED = [
  // Reading the interface at all.
  ["Body text on the page", "--text", "--page", 4.5, "1.4.3"],
  ["Body text on a panel", "--text", "--surface", 4.5, "1.4.3"],
  ["Muted text on a panel", "--text-muted", "--surface", 4.5, "1.4.3"],
  [
    "Muted text on a sunk surface",
    "--text-muted",
    "--surface-sunk",
    4.5,
    "1.4.3",
  ],

  // Boundaries of interactive components.
  ["Input border against a panel", "--border-input", "--surface", 3, "1.4.11"],
  [
    "Input border on a sunk surface",
    "--border-input",
    "--surface-sunk",
    3,
    "1.4.11",
  ],
  ["Focus ring against a panel", "--focus-ring", "--surface", 3, "1.4.11"],
  ["Focus ring against the page", "--focus-ring", "--page", 3, "1.4.11"],

  // Controls.
  [
    "Primary button label on its fill",
    "--action-text",
    "--action",
    4.5,
    "1.4.3",
  ],
  [
    "Primary button label on hover fill",
    "--action-text",
    "--action-hover",
    4.5,
    "1.4.3",
  ],
  [
    "Secondary button label on its fill",
    "--text",
    "--action-quiet-surface",
    4.5,
    "1.4.3",
  ],
  [
    "Danger button label on its fill",
    "--action-text",
    "--danger-600",
    4.5,
    "1.4.3",
  ],

  // Status, as rendered by .status-badge, .form-error and .success-message.
  [
    "Success text on the success surface",
    "--success-600",
    "--success-surface",
    4.5,
    "1.4.3",
  ],
  [
    "Warning text on the warning surface",
    "--warning-700",
    "--warning-surface",
    4.5,
    "1.4.3",
  ],
  [
    "Danger text on the danger surface",
    "--danger-700",
    "--danger-surface",
    4.5,
    "1.4.3",
  ],
  [
    "Info text on the info surface",
    "--info-600",
    "--info-surface",
    4.5,
    "1.4.3",
  ],

  // Inverse surfaces: the Admin sidebar and the storefront footer.
  [
    "Inverse text on the inverse surface",
    "--text-inverse",
    "--surface-inverse",
    4.5,
    "1.4.3",
  ],
];

/** Measured and printed, but not enforced. See the note at the top. */
const ADVISORY = [
  ["Table rule against a panel", "--border", "--surface", 1.2, "decorative"],
  [
    "Success border on its surface",
    "--success-border",
    "--success-surface",
    1.1,
    "decorative",
  ],
  [
    "Danger border on its surface",
    "--danger-border",
    "--danger-surface",
    1.1,
    "decorative",
  ],
  [
    "Disabled text on a disabled field",
    "--disabled-text",
    "--disabled-surface",
    3,
    "1.4.3 exempt",
  ],
];

/**
 * Required pairs that exist in one context only, so they are checked there
 * rather than being forced into every skin. The navbar is a storefront
 * construct: Admin has no plum bar and defines none of these roles.
 *
 * The focus ring is why this set is enforced rather than assumed. The general
 * --focus-ring is plum-500, which scores 1.94:1 against the plum bar -- the
 * whole of navigation would have lost its visible keyboard indicator.
 */
const STOREFRONT_REQUIRED = [
  ["Navbar text on the navbar", "--nav-text", "--nav-surface", 4.5, "1.4.3"],
  [
    "Navbar muted text on the navbar",
    "--nav-text-muted",
    "--nav-surface",
    4.5,
    "1.4.3",
  ],
  [
    "Navbar focus ring on the navbar",
    "--nav-focus-ring",
    "--nav-surface",
    3,
    "1.4.11",
  ],
  [
    "Cart badge count on its fill",
    "--nav-badge-text",
    "--nav-badge-surface",
    4.5,
    "1.4.3",
  ],
];

const CONTEXTS = [
  ["Admin (:root)", root, []],
  ["Storefront (.storefront-page)", storefront, STOREFRONT_REQUIRED],
];

let failures = 0;
let advisories = 0;
let checked = 0;

function report(scope, pairs, enforced) {
  for (const [label, fg, bg, min, kind] of pairs) {
    checked++;
    const value = ratio(resolve(scope, fg), resolve(scope, bg));
    const ok = value >= min;
    if (!ok) {
      if (enforced) failures++;
      else advisories++;
    }
    const mark = ok ? "pass" : enforced ? "FAIL" : "note";
    const shown = value.toFixed(2).padStart(6);
    console.log(`  ${mark}  ${shown}:1  (min ${min}, ${kind})  ${label}`);
  }
}

for (const [contextName, scope, extra] of CONTEXTS) {
  console.log(`\n${contextName}`);
  console.log("-".repeat(contextName.length));
  report(scope, [...REQUIRED, ...extra], true);
  console.log("  -- advisory --");
  report(scope, ADVISORY, false);
}

console.log(
  `\n${checked} combinations across ${CONTEXTS.length} contexts: ` +
    `${failures} required failing, ${advisories} advisory below target.`
);
process.exit(failures ? 1 : 0);
