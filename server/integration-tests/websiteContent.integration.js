import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { config as loadEnvironment } from "dotenv";
import pg from "pg";
import { runner } from "node-pg-migrate";
import { createContentService } from "../services/contentService.js";
import { createId } from "../utils/authTokens.js";

loadEnvironment({
  path: fileURLToPath(new URL("../.env.test", import.meta.url)),
  quiet: true,
});

const REQUIRED_DATABASE = "cosmic_beauty_test";
const REQUIRED_ROLE = "cosmic_beauty_app";
if (
  process.env.NODE_ENV !== "test" ||
  process.env.TEST_DB_NAME !== REQUIRED_DATABASE ||
  process.env.CONFIRM_DISPOSABLE_DATABASE !== REQUIRED_DATABASE ||
  process.env.TEST_DB_USER !== REQUIRED_ROLE
) {
  throw new Error("Disposable database safety identity is missing or invalid");
}

const databaseUrl = {
  host: process.env.TEST_DB_HOST,
  port: Number(process.env.TEST_DB_PORT),
  database: process.env.TEST_DB_NAME,
  user: process.env.TEST_DB_USER,
  password: process.env.TEST_DB_PASSWORD,
};
const migrationsDirectory = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
const pool = new pg.Pool(databaseUrl);

async function migrate(direction, count) {
  await runner({
    databaseUrl,
    dir: migrationsDirectory,
    migrationsTable: "pgmigrations",
    direction,
    count,
    checkOrder: true,
    verbose: false,
  });
}

async function verifyTarget() {
  const identity = await pool.query(
    "SELECT current_database() database_name,current_user role_name"
  );
  assert.equal(identity.rows[0].database_name, REQUIRED_DATABASE);
  assert.equal(identity.rows[0].role_name, REQUIRED_ROLE);
  assert.equal(process.env.TEST_DB_NAME, REQUIRED_DATABASE);
  assert.equal(process.env.CONFIRM_DISPOSABLE_DATABASE, REQUIRED_DATABASE);
}

async function resetDisposableSchema() {
  await verifyTarget();
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate("up");
}

// Head-agnostic: the head is whatever is on disk, so a new migration never
// requires editing this suite.
async function migrationFileCount() {
  return (await readdir(migrationsDirectory, { withFileTypes: true })).filter(
    (entry) => entry.isFile() && /^\d+_[a-z0-9_]+[.]js$/i.test(entry.name)
  ).length;
}

test("migration 017 and Website Content concurrency are guarded end to end", async () => {
  try {
    await resetDisposableSchema();
    assert.equal(
      (await pool.query("SELECT count(*)::integer count FROM pgmigrations"))
        .rows[0].count,
      await migrationFileCount()
    );
    const empty = await pool.query(`SELECT
      (SELECT count(*)::integer FROM content_homepage) homepage,
      (SELECT count(*)::integer FROM content_about) about,
      (SELECT count(*)::integer FROM content_policies) policies,
      (SELECT count(*)::integer FROM content_images) images,
      (SELECT count(*)::integer FROM content_image_cleanup_queue) cleanup`);
    assert.deepEqual(empty.rows[0], {
      homepage: 0,
      about: 0,
      policies: 0,
      images: 0,
      cleanup: 0,
    });

    // Later migrations sit on top of 017, so they are peeled off first to
    // exercise 017's own down/up lifecycle. Counting back from the head keeps
    // this correct as migrations are added.
    await migrate("down", (await migrationFileCount()) - 16);
    assert.equal(
      (await pool.query("SELECT to_regclass('content_homepage') value")).rows[0]
        .value,
      null
    );
    await migrate("up");

    const actorId = createId();
    await pool.query(
      `INSERT INTO admin_users(id,name,username,email,role)
       VALUES($1,'Content Admin','content-admin','content-admin@example.test','admin')`,
      [actorId]
    );
    const service = createContentService({ pool });
    const homepageInput = {
      kicker: "Curated",
      heading: "Cosmic Beauty",
      supportingText: "Plain\nmultiline",
      ctaLabel: "Shop",
      ctaPath: "/shop",
      expectedVersion: 0,
    };
    const homepageRace = await Promise.allSettled([
      service.saveHomepage(homepageInput, actorId),
      service.saveHomepage(homepageInput, actorId),
    ]);
    assert.equal(
      homepageRace.filter(({ status }) => status === "fulfilled").length,
      1
    );
    const homepageFailure = homepageRace.find(
      ({ status }) => status === "rejected"
    );
    assert.equal(homepageFailure.reason.code, "CONTENT_CONFLICT");
    const homepage = await service.getHomepage();
    assert.equal(homepage.version, 1);
    await assert.rejects(
      service.saveHomepage({ ...homepageInput, expectedVersion: 0 }, actorId),
      { code: "CONTENT_CONFLICT" }
    );

    const aboutRace = await Promise.allSettled([
      service.saveAbout(
        { heading: "About", body: "Our story", expectedVersion: 0 },
        actorId
      ),
      service.saveAbout(
        { heading: "About", body: "Competing story", expectedVersion: 0 },
        actorId
      ),
    ]);
    assert.equal(
      aboutRace.filter(({ status }) => status === "fulfilled").length,
      1
    );
    assert.equal(
      aboutRace.find(({ status }) => status === "rejected").reason.code,
      "CONTENT_CONFLICT"
    );

    const policyRace = await Promise.allSettled([
      service.publishPolicy(
        "privacy",
        { title: "Privacy", body: "Version one", expectedVersion: 0 },
        actorId
      ),
      service.publishPolicy(
        "privacy",
        { title: "Privacy", body: "Competing version", expectedVersion: 0 },
        actorId
      ),
    ]);
    assert.equal(
      policyRace.filter(({ status }) => status === "fulfilled").length,
      1
    );
    assert.equal(
      policyRace.find(({ status }) => status === "rejected").reason.code,
      "CONTENT_CONFLICT"
    );
    await assert.rejects(
      pool.query(
        "UPDATE content_policies SET title='Changed' WHERE slug='privacy'"
      ),
      /immutable/i
    );
    await assert.rejects(
      pool.query("DELETE FROM content_policies WHERE slug='privacy'"),
      /immutable/i
    );
    // Peel everything above 017 off first; 017 must then refuse while content
    // exists, wherever the head happens to be.
    await migrate("down", (await migrationFileCount()) - 17);
    await assert.rejects(migrate("down", 1), /would delete Website Content/i);

    const audit = await pool.query(
      `SELECT action,metadata FROM audit_events WHERE action LIKE 'content.%' ORDER BY occurred_at`
    );
    assert.deepEqual(
      audit.rows.map(({ action }) => action).sort(),
      [
        "content.about_updated",
        "content.homepage_updated",
        "content.policy_version_created",
      ].sort()
    );
    assert.ok(
      audit.rows.every(
        ({ metadata }) =>
          !JSON.stringify(metadata).includes("Our story") &&
          !JSON.stringify(metadata).includes("Version one")
      )
    );
  } finally {
    await resetDisposableSchema().catch(() => {});
    await pool.end();
  }
});
