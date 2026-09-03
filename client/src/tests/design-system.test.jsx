import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (relative) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const APP = read("../App.css");
const INDEX = read("../index.css");
const TOKENS = read("../styles/tokens.css");
const FONTS = read("../styles/fonts.css");
const BASE = read("../styles/base.css");
const PRIMITIVES = read("../styles/primitives.css");
const ADMIN = read("../styles/admin.css");
const STOREFRONT = read("../styles/storefront.css");
const SHEETS = { TOKENS, FONTS, BASE, PRIMITIVES, ADMIN, STOREFRONT };

/** The .storefront-page block, which is the only storefront-scoped skin. */
function storefrontBlock() {
  const start = TOKENS.indexOf("\n.storefront-page");
  const open = TOKENS.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < TOKENS.length; i++) {
    if (TOKENS[i] === "{") depth++;
    else if (TOKENS[i] === "}" && --depth === 0)
      return TOKENS.slice(open + 1, i);
  }
  throw new Error("unterminated .storefront-page block");
}

describe("stylesheet architecture", () => {
  it("has one intentional entry point rather than an inferred load order", () => {
    // App.css is a manifest and nothing else.
    const statements = APP.replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    expect(statements).toEqual([
      '@import "./styles/fonts.css";',
      '@import "./styles/tokens.css";',
      '@import "./styles/base.css";',
      '@import "./styles/primitives.css";',
      '@import "./styles/admin.css";',
      '@import "./styles/storefront.css";',
    ]);
  });

  it("is loaded from App.jsx alone, not from whichever route ran first", () => {
    const pages = import.meta.glob("../pages/*.jsx", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    for (const [path, source] of Object.entries(pages))
      expect(source, `${path} must not import CSS`).not.toMatch(
        /import\s+["'][^"']+\.css["']/
      );
  });

  it("keeps storefront rules behind the storefront scope", () => {
    // Every selector in storefront.css must name a storefront class, or it
    // would style Admin too. .plain-text-content, the one shared utility,
    // now lives in base.css instead of being declared twice.
    const clean = STOREFRONT.replace(/\/\*[\s\S]*?\*\//g, "");
    const leaks = [];
    for (const [, , selectorList] of clean.matchAll(
      /(^|[}\n])\s*([^{}@][^{}]*?)\s*\{/g
    ))
      for (const part of selectorList.split(",")) {
        const selector = part.trim();
        // At-rules and keyframe stops are not selectors and cannot leak.
        if (!selector || selector.startsWith("@")) continue;
        if (/^(from|to|\d+%)$/.test(selector)) continue;
        if (!selector.includes(".storefront")) leaks.push(selector);
      }
    expect(leaks).toEqual([]);
    expect(STOREFRONT).not.toMatch(/\.plain-text-content\s*\{/);
  });
});

describe("token layer", () => {
  it("defines the semantic roles once, and re-points only what differs", () => {
    for (const role of [
      "--surface",
      "--text",
      "--text-muted",
      "--border",
      "--border-input",
      "--action",
      "--focus-ring",
      "--disabled-text",
    ])
      expect(TOKENS).toContain(`${role}:`);
    // The storefront overrides roles, never redefines the primitive scales.
    const scoped = storefrontBlock();
    expect(scoped).not.toMatch(/--plum-\d00:/);
    expect(scoped).not.toMatch(/--space-\d:/);
    expect(scoped).toContain("--font-display:");
  });

  it("never sets a line height that would overlap lines", () => {
    for (const [, value] of TOKENS.matchAll(/--leading-[a-z]+:\s*([\d.]+);/g))
      expect(Number(value)).toBeGreaterThanOrEqual(1.1);
  });

  it("floors body text at 12px", () => {
    const sizes = [...TOKENS.matchAll(/--text-[a-z0-9]+:\s*([\d.]+)rem;/g)].map(
      ([, value]) => Number(value)
    );
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(0.75);
  });

  it("carries no colour literal in the shared layer", () => {
    // Tokens hold the literals; base and primitives may only reference them.
    for (const sheet of [BASE, PRIMITIVES]) {
      expect(sheet).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(sheet).not.toMatch(/rgba?\(/);
    }
  });
});

describe("fonts", () => {
  it("declares every family against files that exist in the repository", () => {
    expect(FONTS).toContain('font-family: "Inter"');
    expect(FONTS).toContain('font-family: "Cormorant Garamond"');
    expect(FONTS).toContain('font-family: "Pinyon Script"');
    const sources = [...FONTS.matchAll(/url\("([^"]+)"\)/g)].map(([, u]) => u);
    expect(sources).toHaveLength(3);
    // Resolving through Vite proves both that the file is committed and
    // that the production build will emit it.
    const committed = Object.keys(
      import.meta.glob("../assets/fonts/*.woff2", {
        query: "?url",
        import: "default",
        eager: true,
      })
    ).map((path) => path.split("/").pop());
    expect(committed.sort()).toEqual([
      "cormorant-garamond-400-latin.woff2",
      "inter-variable-latin.woff2",
      "pinyon-script-400-latin.woff2",
    ]);
    for (const source of sources) {
      expect(source.startsWith("../assets/fonts/")).toBe(true);
      expect(committed).toContain(source.split("/").pop());
    }
  });

  it("swaps rather than blocking, and never fetches from a third party", () => {
    expect(FONTS.match(/font-display:\s*swap/g)).toHaveLength(3);
    for (const [name, sheet] of Object.entries(SHEETS))
      expect(sheet, `${name} must not reference a font CDN`).not.toMatch(
        /fonts\.(googleapis|gstatic)\.com/
      );
  });

  it("resolves Cormorant only inside the storefront", () => {
    // The requirement is that no Admin element renders with the display face,
    // not that the @font-face is absent from a shared bundle. Cormorant is
    // reachable through --font-display, which is Inter everywhere except the
    // .storefront-page block.
    expect(storefrontBlock()).toContain("Cormorant Garamond");
    const declarations = [
      ...TOKENS.matchAll(/--font-display:\s*([^;]+);/g),
    ].map(([, value]) => value);
    expect(declarations).toHaveLength(2);
    expect(declarations[0]).toBe("var(--font-ui)");
    expect(declarations[1]).toContain("Cormorant Garamond");
    // Nothing outside the token layer names the display face directly.
    for (const sheet of [BASE, PRIMITIVES, ADMIN])
      expect(sheet).not.toMatch(/Cormorant/);
    for (const [, block] of STOREFRONT.matchAll(
      /([^{}]*)\{[^{}]*Cormorant[^{}]*\}/g
    ))
      expect(block).toContain(".storefront");
  });

  it("keeps the script face storefront-scoped and never generically cursive", () => {
    // --font-script is declared once, in the storefront block only, so no
    // Admin element can reach the script face.
    const declarations = [...TOKENS.matchAll(/--font-script:\s*([^;]+);/g)].map(
      ([, value]) => value
    );
    expect(declarations).toHaveLength(1);
    expect(storefrontBlock()).toContain("--font-script");
    expect(declarations[0]).toContain("Pinyon Script");
    // The generic `cursive` keyword resolves to Comic Sans on Windows: a
    // failed load must degrade to the serif stack, not to a joke font.
    expect(declarations[0]).not.toMatch(/\bcursive\b/);
    expect(declarations[0]).toMatch(/serif\s*$/);

    for (const sheet of [BASE, PRIMITIVES, ADMIN])
      expect(sheet).not.toMatch(/Pinyon/);
    // Reached through the token, and only from a storefront selector.
    expect(STOREFRONT).not.toMatch(/Pinyon/);
    for (const [, block] of STOREFRONT.matchAll(
      /([^{}]*)\{[^{}]*--font-script[^{}]*\}/g
    ))
      expect(block).toContain(".storefront");
  });
});

describe("accessibility foundation", () => {
  it("has exactly one focus ring for the whole application", () => {
    expect(BASE.match(/:focus-visible\s*\{/g)).toHaveLength(1);
    expect(BASE).toContain("outline: 3px solid var(--focus-ring)");
    // The competing definition in index.css is gone, so the ring no longer
    // depends on which file the bundler emitted last.
    expect(INDEX).not.toMatch(/focus-visible/);
  });

  it("protects reduced motion across both contexts, not just the storefront", () => {
    const rule = BASE.match(
      /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/
    );
    expect(rule).not.toBeNull();
    expect(rule[1]).toContain("*,");
    expect(rule[1]).not.toContain(".storefront-page");
    expect(STOREFRONT).not.toMatch(/prefers-reduced-motion/);
    // Motion is shortened, never removed: transitionend and Animation.finished
    // still fire, so the drawers that await them still close.
    expect(rule[1]).toContain("transition-duration: 0.01ms");
    expect(rule[1]).not.toMatch(/transition:\s*none/);
    expect(rule[1]).not.toMatch(/animation:\s*none/);
  });

  it("keeps one screen-reader utility behind the three names in use", () => {
    expect(BASE).toContain(".sr-only,");
    expect(BASE).toContain(".visually-hidden,");
    expect(BASE).toContain(".storefront-sr-only");
    expect(STOREFRONT).not.toMatch(/\.storefront-sr-only\s*\{/);
  });
});

describe("shared primitives", () => {
  it("gives a rule to the shared class names that previously had none", () => {
    for (const orphan of [
      ".button-secondary",
      ".field-hint",
      ".form-actions",
      ".inline-actions",
      ".section-heading-row",
      ".admin-panel",
      ".status-chip",
      ".role-badge",
      ".storefront-form-error",
    ])
      expect(PRIMITIVES, `${orphan} is styled`).toContain(orphan);
  });

  it("leaves the modal layer alone for the phase that can verify it", () => {
    // The z-index scale exists, but remapping the dialog here would silently
    // change the Admin modal/top-bar defect that UI-8 owns.
    expect(TOKENS).toContain("--z-modal:");
    expect(PRIMITIVES).toMatch(/\.dialog-backdrop \{[^}]*z-index: 20;/);
  });
});
