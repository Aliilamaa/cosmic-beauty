import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after } from "node:test";
import { TABLE_GRANTS } from "./schemaBootstrap.js";
import { EXPECTED, installNoOutboundGuards } from "./testEnvironment.js";

// Importing the live module registers its three tests as skipped. Block all
// sockets as well, so these checks cannot access even the isolated database.
assert.notEqual(
  process.env.SEC3_LIVE_AUTHORIZED,
  "1",
  "Run offline without live opt-in"
);
const restoreOutbound = installNoOutboundGuards();
after(restoreOutbound);
const { sec3ConnectionConfig, withSafeFailure } =
  await import("./sec3IntegrityLive.test.js");
// Normalized once here so every exact-text assertion below is checkout-
// independent: a Windows clone with core.autocrlf can check these files out
// as CRLF, which would otherwise break a literal "\n" adjacency match.
const source = (
  await readFile(
    new URL("./sec3IntegrityLive.test.js", import.meta.url),
    "utf8"
  )
).replace(/\r\n/g, "\n");
const orderServiceSource = (
  await readFile(
    new URL("../services/orderService.js", import.meta.url),
    "utf8"
  )
).replace(/\r\n/g, "\n");
const sentinel = "OFFLINE_ONLY_SECRET_SENTINEL";
const dedicatedText = (overrides = {}) =>
  Object.entries({
    ...EXPECTED,
    SECURITY_TEST_DB_PASSWORD: sentinel,
    ...overrides,
  })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

test("SEC3 accepts only the dedicated isolated application target", () => {
  assert.deepEqual(sec3ConnectionConfig(dedicatedText(), {}), {
    host: "127.0.0.1",
    port: 55432,
    database: "cosmic_beauty_test",
    user: "cosmic_beauty_test_app",
    password: sentinel,
    ssl: false,
  });
  for (const overrides of [
    { SECURITY_TEST_DB_HOST: "localhost", SECURITY_TEST_DB_PORT: "5432" },
    { SECURITY_TEST_DB_HOST: "localhost" },
    { SECURITY_TEST_DB_HOST: "::1" },
    { SECURITY_TEST_DB_HOST: "192.0.2.1" },
    { SECURITY_TEST_DB_PORT: "5432" },
    { SECURITY_TEST_DB_PORT: "55433" },
    { SECURITY_TEST_DB_NAME: "cosmic_beauty" },
    { SECURITY_TEST_DB_NAME: "other_test" },
    { SECURITY_TEST_DB_USER: "cosmic_beauty_app" },
    { SECURITY_TEST_DB_USER: "cosmic_beauty_test_migrator" },
    { SECURITY_TEST_DB_USER: "postgres" },
    { SECURITY_TEST_DB_USER: "other_app" },
  ])
    assert.throws(() => sec3ConnectionConfig(dedicatedText(overrides), {}));
});

test("SEC3 rejects inherited connection overrides and malformed dedicated config", () => {
  for (const key of [
    "PGHOST",
    "PGPORT",
    "PGDATABASE",
    "PGUSER",
    "PGPASSWORD",
    "PGSERVICE",
    "PGSERVICEFILE",
    "PGPASSFILE",
    "PGOPTIONS",
    "PGSSLMODE",
    "PGSSLNEGOTIATION",
    "DATABASE_URL",
  ])
    assert.throws(() =>
      sec3ConnectionConfig(dedicatedText(), { [key]: sentinel })
    );
  assert.throws(() =>
    sec3ConnectionConfig(dedicatedText(), { NODE_ENV: "production" })
  );
  for (const text of [
    "",
    dedicatedText({ SECURITY_TEST_DB_PASSWORD: "" }),
    dedicatedText({ SECURITY_TEST_DB_PASSWORD: "replace_with_password" }),
    dedicatedText() + "\nSECURITY_TEST_DB_HOST=127.0.0.1",
    dedicatedText() + "\nDATABASE_URL=" + sentinel,
  ])
    assert.throws(() => sec3ConnectionConfig(text, {}));
});

test("SEC3 errors discard private values, original causes and driver details", async () => {
  const rejectSecret = (error) => {
    assert.equal(error.cause, undefined);
    assert.ok(!error.stack.includes(sentinel));
    assert.ok(!JSON.stringify(error).includes(sentinel));
    assert.match(error.message, /underlying details withheld/);
    return true;
  };
  assert.throws(
    () => sec3ConnectionConfig(dedicatedText({ [sentinel]: sentinel }), {}),
    rejectSecret
  );
  assert.throws(
    () => sec3ConnectionConfig(dedicatedText(), { PGHOST: sentinel }),
    rejectSecret
  );
  await assert.rejects(
    withSafeFailure(async () => {
      throw new Error(sentinel, { cause: new Error(sentinel) });
    }),
    rejectSecret
  );
  assert.equal(await withSafeFailure(async () => 42), 42);
  assert.doesNotMatch(
    source,
    /console\.|process\.(?:stdout|stderr)|\.diagnostic\(/
  );
});

test("SEC3 live entry contains exactly three guarded tests and no reset or migration path", () => {
  const names = [...source.matchAll(/^test\(\s*"(SEC3 [^"]+)"/gm)].map(
    (match) => match[1]
  );
  assert.deepEqual(names, [
    "SEC3 custom-set price race rejects a pre-lock price snapshot",
    "SEC3 concurrent refunds persist one reversal and one revenue subtraction",
    "SEC3 refund rollback preserves order ledger history revenue and inventory",
  ]);
  assert.equal([...source.matchAll(/\btest\(/g)].length, 3);
  assert.equal(
    [...source.matchAll(/liveOptions,\s*\(\) =>\s*withSafeFailure\(/g)].length,
    3
  );
  assert.match(
    source,
    /const live = process\.env\.SEC3_LIVE_AUTHORIZED === "1"/
  );
  assert.match(source, /skip: !live/);
  assert.equal([...source.matchAll(/if \(!live\) return/g)].length, 2);
  assert.match(
    source,
    /new URL\("\.\.\/\.env\.security-test", import\.meta\.url\)/
  );
  assert.doesNotMatch(
    source,
    /\.env\.test|dotenv|process\.env\.(?:TEST_DB|DB_|PG)/
  );
  assert.doesNotMatch(
    source,
    /DROP\s|CREATE\s+SCHEMA|TRUNCATE\s|pgmigrations|node-pg-migrate|schemaBootstrap|assertIsolatedTargetReady|verifyBootstrap|runLiveVerification|resetDisposableSchema|SET\s+ROLE|GRANT\s|REVOKE\s/i
  );
  assert.match(source, /pool = createVerifiedPool\(rawPool,/);
  assert.match(source, /await assertConnectedIdentity\(client,/);
  assert.match(source, /role: EXPECTED\.SECURITY_TEST_DB_USER/);
  assert.match(source, /await verifyDatabaseIdentity\(client\)/);
  assert.match(source, /restoreOutbound = installOutboundGuards\(\)/);
  assert.doesNotMatch(source, /rawPool\.(?:query|connect)\(/);
  assert.equal([...source.matchAll(/new pg\.Pool\(/g)].length, 1);
});

test("SEC3 guards least privilege on the custom-set tables before fixtures", () => {
  for (const table of [
    "custom_set_component_groups",
    "custom_set_group_choices",
  ]) {
    assert.deepEqual(TABLE_GRANTS[table], ["SELECT", "INSERT", "DELETE"]);
    assert.ok(
      source.includes(
        `has_any_column_privilege(current_user,'public.${table}','UPDATE')`
      )
    );
  }
  assert.match(source, /'UPDATE'\)\n\s*OR has_any_column_privilege/u);
  assert.match(source, /assert\.equal\(locking\.rows\[0\]\.allowed, false\)/u);
  const check = source.indexOf("const locking = await client.query(");
  assert.ok(check > source.indexOf('await client.query("BEGIN READ ONLY")'));
  assert.ok(check < source.indexOf('await client.query("ROLLBACK")'));
  assert.ok(check < source.indexOf("orderService = createOrderService("));
});

test("checkout row-locks only the registry, leaving the custom-set tables unlocked", () => {
  assert.deepEqual(
    [...orderServiceSource.matchAll(/FOR SHARE OF ([^\n`]+)/gu)].map(
      ([, relations]) => relations.trim()
    ),
    ["registry"]
  );
  // The locks that make dropping the group/choice locks safe.
  assert.match(
    orderServiceSource,
    /FROM catalog_products WHERE slug=\$1 AND status='active' FOR UPDATE/u
  );
  assert.match(
    orderServiceSource,
    /SELECT id FROM catalog_products WHERE id=\$1 AND status='active' FOR SHARE/u
  );
});

test("the live price race interleaves on SQL that production still issues", () => {
  // The race hooks production by substring. If that text drifts the hook silently
  // never fires and the test passes a placement it was written to reject.
  const matchers = [...source.matchAll(/sql\.includes\("([^"]+)"\)/gu)].map(
    ([, text]) => text
  );
  assert.equal(matchers.length, 1);
  for (const matcher of matchers)
    assert.ok(
      orderServiceSource.includes(matcher),
      `live interleaving matcher is absent from orderService: ${matcher}`
    );
});
