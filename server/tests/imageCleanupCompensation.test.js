import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { createBrandImageService } from "../services/brandImageService.js";
import { createCategoryImageService } from "../services/categoryImageService.js";

/* Ambiguous COMMIT compensation, brand and category.
 *
 * A COMMIT whose acknowledgement never arrives still committed. The service
 * only sees a rejected query, so its catch path runs over keys that are, by
 * that moment, named by a live row. Compensation therefore has to consult
 * durable state before deleting anything -- guessing the transaction failed
 * would destroy the image that was just committed, and the reservation rows
 * were dropped by that same committed transaction, so no sweeper would ever
 * notice.
 *
 * These drive the real exported replace() of each service and make COMMIT
 * itself reject, which is the exact shape of a connection lost at the worst
 * possible moment. The fakes stand in for PostgreSQL and the storage adapter
 * only; the reservation, transaction, attachment-guard and cleanup logic under
 * test is the service's own.
 */

const BRAND_ID = "00000000-0000-4000-8000-00000000b000";
const CATEGORY_ID = "00000000-0000-4000-8000-00000000c000";
const ACTOR_ID = "00000000-0000-4000-8000-000000000001";
const VERSION = 3;

function uploadBuffer() {
  return sharp({
    create: { width: 40, height: 40, channels: 3, background: "#402030" },
  })
    .png()
    .toBuffer();
}

/* One harness for both families. `imageTable` is the table the attachment
   guard consults, `queueTable` the reservation queue, and `referenceColumn`
   the column the owning row points through. */
function harness({
  imageTable,
  queueTable,
  referenceColumn,
  ownerTable,
  committed,
  guardFails = false,
}) {
  const deleted = [];
  const stored = [];
  const poolQueries = [];
  const clientQueries = [];
  const durable = { row: null };

  const guardSql = `FROM ${imageTable}`;

  const pool = {
    // Everything here runs OUTSIDE the transaction: the reservation before the
    // upload, and the attachment guard after the transaction has settled.
    async query(sql, values) {
      poolQueries.push({ sql, values });
      if (sql.includes(guardSql)) {
        if (guardFails) {
          throw new Error("Connection terminated unexpectedly");
        }
        return durable.row
          ? { rowCount: 1, rows: [durable.row] }
          : { rowCount: 0, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    },
    async connect() {
      return {
        async query(sql, values) {
          clientQueries.push({ sql, values });
          if (sql === "COMMIT") {
            /* The server committed. Only the acknowledgement was lost, so the
               caller is about to be told this failed. */
            throw new Error("Connection terminated unexpectedly");
          }
          if (sql.includes(`INSERT INTO ${imageTable}`)) {
            // The durable write the lost COMMIT either persisted or did not.
            if (committed) {
              durable.row = {
                id: values[0],
                main_storage_key: values[1],
                thumbnail_storage_key: values[2],
              };
            }
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes("SELECT version")) {
            return {
              rowCount: 1,
              rows: [{ version: VERSION, [referenceColumn]: null }],
            };
          }
          if (sql.includes(`UPDATE ${ownerTable}`)) {
            return {
              rowCount: 1,
              rows: [
                {
                  id: ownerTable === "catalog_brands" ? BRAND_ID : CATEGORY_ID,
                  version: VERSION + 1,
                  updated_at: new Date(),
                  name: "Fixture",
                  parent_id: null,
                  display_order: 1,
                  is_active: true,
                  archived_at: null,
                  image_id: null,
                },
              ],
            };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };

  const imageStorage = {
    initialize: async () => {},
    read: async () => Buffer.alloc(0),
    exists: async () => true,
    put: async (key) => {
      stored.push(key);
    },
    delete: async (key) => {
      deleted.push(key);
    },
  };

  return {
    deleted,
    stored,
    poolQueries,
    clientQueries,
    durable,
    imageTable,
    queueTable,
    pool,
    imageStorage,
  };
}

const BRAND = {
  imageTable: "brand_images",
  queueTable: "brand_image_cleanup_queue",
  referenceColumn: "logo_image_id",
  ownerTable: "catalog_brands",
};

const CATEGORY = {
  imageTable: "category_images",
  queueTable: "category_image_cleanup_queue",
  referenceColumn: "image_id",
  ownerTable: "catalog_categories",
};

async function runBrandReplace(context) {
  const service = createBrandImageService({
    pool: context.pool,
    imageStorage: context.imageStorage,
  });
  await assert.rejects(() =>
    service.replace(
      BRAND_ID,
      { path: context.upload, mimetype: "image/png" },
      { altText: "Logo", expectedVersion: VERSION },
      ACTOR_ID
    )
  );
}

async function runCategoryReplace(context) {
  const service = createCategoryImageService({
    pool: context.pool,
    imageStorage: context.imageStorage,
  });
  await assert.rejects(() =>
    service.replace(
      CATEGORY_ID,
      { path: context.upload, mimetype: "image/png" },
      { expectedVersion: VERSION },
      ACTOR_ID
    )
  );
}

const FAMILIES = [
  { label: "brand", fixture: BRAND, run: runBrandReplace },
  { label: "category", fixture: CATEGORY, run: runCategoryReplace },
];

function queueTouches(context) {
  return context.poolQueries.filter(
    (entry) =>
      entry.sql.includes(context.queueTable) &&
      !entry.sql.includes("INSERT INTO")
  );
}

for (const { label, fixture, run } of FAMILIES) {
  test(`${label}: a committed image survives a COMMIT whose result was lost`, async () => {
    const context = harness({ ...fixture, committed: true });
    context.upload = await uploadBuffer();
    await run(context);

    assert.equal(context.stored.length, 2, "both renditions were uploaded");
    const [mainKey, thumbnailKey] = context.stored;

    // Durable metadata really does reference the new image.
    assert.ok(context.durable.row, "the transaction committed its metadata");
    assert.equal(context.durable.row.main_storage_key, mainKey);
    assert.equal(context.durable.row.thumbnail_storage_key, thumbnailKey);

    // The reservation was cleared inside the transaction that committed, so
    // nothing but this guard stands between the catch path and the objects.
    assert.ok(
      context.clientQueries.some(
        (entry) =>
          entry.sql.includes(`DELETE FROM ${fixture.queueTable}`) &&
          !entry.sql.includes("INSERT")
      ),
      "the reservation is surrendered as part of the commit"
    );

    /* The guard must actually have been consulted. Without this the test would
       still pass against a service that simply never compensates, so it is
       what makes "nothing was deleted" evidence of the guard rather than of
       missing cleanup. */
    const guard = context.poolQueries.find((entry) =>
      entry.sql.includes(`FROM ${fixture.imageTable}`)
    );
    assert.ok(guard, "compensation consulted durable state before deleting");
    assert.deepEqual(
      guard.values,
      [[mainKey, thumbnailKey]],
      "the guard asks about exactly the keys it is about to consider"
    );

    // The invariant.
    assert.deepEqual(
      context.deleted,
      [],
      "committed metadata must never be compensated away"
    );
    for (const key of [mainKey, thumbnailKey]) {
      assert.equal(
        context.deleted.includes(key),
        false,
        `${key} was physically deleted while a committed row still named it`
      );
    }

    // And the queue was not falsely told these keys are collectable.
    assert.deepEqual(
      queueTouches(context),
      [],
      "an attached key must not be released or backed off"
    );
  });

  test(`${label}: a genuinely failed COMMIT still leaves the upload collectable`, async () => {
    const context = harness({ ...fixture, committed: false });
    context.upload = await uploadBuffer();
    await run(context);

    assert.equal(context.stored.length, 2);
    assert.equal(
      context.durable.row,
      null,
      "nothing became durable, so no row references these keys"
    );
    assert.deepEqual(
      context.deleted.slice().sort(),
      context.stored.slice().sort(),
      "an unattached upload is exactly what compensation exists for"
    );

    const released = context.poolQueries.find(
      (entry) =>
        entry.sql.includes(`DELETE FROM ${fixture.queueTable}`) &&
        !entry.sql.includes("INSERT INTO")
    );
    assert.ok(released, "the queue releases keys once their objects are gone");
    assert.deepEqual(released.values, [context.stored]);
  });

  test(`${label}: a failing attachment guard deletes nothing and keeps the reservation`, async () => {
    const context = harness({
      ...fixture,
      committed: true,
      guardFails: true,
    });
    context.upload = await uploadBuffer();
    await run(context);

    assert.equal(context.stored.length, 2);
    assert.ok(
      context.poolQueries.some((entry) =>
        entry.sql.includes(`FROM ${fixture.imageTable}`)
      ),
      "the guard was attempted, and its failure is why nothing was deleted"
    );
    assert.deepEqual(
      context.deleted,
      [],
      "unprovable is not the same as unreferenced"
    );
    assert.deepEqual(
      queueTouches(context),
      [],
      "durable cleanup ownership must not be cleared on an unknown answer"
    );
  });

  test(`${label}: one committed column protects both keys of that row`, async () => {
    const context = harness({ ...fixture, committed: true });
    context.upload = await uploadBuffer();
    await run(context);
    const [mainKey, thumbnailKey] = context.stored;

    /* The guard matches on either column and protects both keys of any row it
       finds, so a pair can never be half destroyed. Re-running compensation
       with only the main key still has to spare the thumbnail. */
    const service = createBrandImageService({
      pool: context.pool,
      imageStorage: context.imageStorage,
    });
    const cleanup =
      label === "brand"
        ? service.cleanupNow
        : createCategoryImageService({
            pool: context.pool,
            imageStorage: context.imageStorage,
          }).cleanupNow;

    await cleanup([mainKey]);
    await cleanup([thumbnailKey]);
    assert.deepEqual(
      context.deleted,
      [],
      "matching one column must protect the whole pair"
    );
  });
}
