import assert from "node:assert/strict";
import test from "node:test";
import {
  LEDGER_TABLE_PRIVILEGES,
  RUNTIME_TABLE_PRIVILEGES,
  RUNTIME_VIEW_PRIVILEGES,
} from "../config/readinessManifest.js";
import { TABLE_GRANTS } from "./schemaBootstrap.js";

/* readinessManifest is the certified production privilege contract; TABLE_GRANTS
 * is the isolated baseline that must mirror it. Drift between the two is silent
 * and has already cost two investigations: SEC3's custom-set FOR SHARE blocker,
 * where the baseline was narrower than the running code, and SEC4's four missing
 * [L] UPDATE grants. Neither file is authoritative over the other here -- this
 * fails on a difference in either direction.
 */

/* The only relations the baseline deliberately does not mirror:
   - pgmigrations: production readiness verifies the ledger with SELECT, while the
     isolated application role is denied every privilege so it has no path into
     the migration ledger at all.
   - the two migration-020 orphans: neither role gets anything, which
     readinessManifest spells as an empty list and TABLE_GRANTS spells as
     absence. */
const NOT_MIRRORED = new Set([
  "pgmigrations",
  "migration_020_legacy_product_set_components",
  "migration_020_custom_set_legacy_state",
]);

const mirrored = (entries) =>
  Object.fromEntries(
    Object.entries(entries)
      .filter(([relation]) => !NOT_MIRRORED.has(relation))
      .map(([relation, privileges]) => [relation, [...privileges].sort()])
  );

test("the isolated grant baseline mirrors the certified production contract", () => {
  assert.deepEqual(
    mirrored(TABLE_GRANTS),
    mirrored({ ...RUNTIME_TABLE_PRIVILEGES, ...RUNTIME_VIEW_PRIVILEGES })
  );
});

test("the deliberate baseline exceptions still hold their stated shape", () => {
  assert.equal(TABLE_GRANTS.pgmigrations, undefined);
  assert.deepEqual(LEDGER_TABLE_PRIVILEGES.pgmigrations, ["SELECT"]);
  for (const orphan of [
    "migration_020_legacy_product_set_components",
    "migration_020_custom_set_legacy_state",
  ]) {
    assert.deepEqual(RUNTIME_TABLE_PRIVILEGES[orphan], []);
    assert.equal(TABLE_GRANTS[orphan], undefined);
  }
});
