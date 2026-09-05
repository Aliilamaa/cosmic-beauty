import assert from "node:assert/strict";
import test from "node:test";
import { parseCatalogCsv } from "../utils/catalogCsv.js";

test("catalog CSV parser handles RFC-4180 quoting, CRLF, and embedded newlines", () => {
  const parsed = parseCatalogCsv(
    '\ufeffname,description\r\n"Glow, Set","Line 1\r\nLine 2"\r\n"A ""quote""",ok\r\n'
  );
  assert.deepEqual(parsed.headers, ["name", "description"]);
  assert.deepEqual(
    parsed.rows.map((row) => row.values),
    [
      { name: "Glow, Set", description: "Line 1\r\nLine 2" },
      { name: 'A "quote"', description: "ok" },
    ]
  );
});

test("catalog CSV parser rejects malformed and over-limit input", () => {
  assert.throws(() => parseCatalogCsv('a\n"open'), /unterminated quoted field/);
  assert.throws(
    () => parseCatalogCsv("a\n1234", { maxFieldLength: 3 }),
    /field exceeds/
  );
  assert.throws(() => parseCatalogCsv("a,b\n1", {}), /expected 2 columns/);
});

test("catalog CSV parser ignores trailing blank records", () => {
  for (const source of ["a", "a\n", "a\n\n\n", "a\n  \n\t\n"])
    assert.equal(parseCatalogCsv(source).rows.length, 0);
  assert.equal(parseCatalogCsv("a,b\n1,2\n\n").rows.length, 1);
});
