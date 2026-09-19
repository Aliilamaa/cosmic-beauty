/* SEC2-PERM fixture lifecycle.
 *
 * Identity fixtures (one Admin, one Staff, one second Staff for the
 * cross-Staff notification-denial proof) and notification fixtures are
 * created as direct INSERTs against the verified application-role client --
 * the same technique sec2AuthFixtures.js#createFixture already uses for
 * admin_users rows, kept intentionally lighter here since Permissions needs
 * three accounts, not twenty-nine, so no worker-thread bcrypt offload is
 * warranted (see sec2AuthFixtureHashWorker.js, which this module does not
 * need).
 *
 * Order fixtures are created through the real public checkout HTTP path
 * (via the same in-process transport the scenarios use) rather than by hand-
 * assembling an `orders` row: that keeps the fixture schema-proof by
 * construction, the same reasoning createProduct-style API fixtures get
 * elsewhere in this harness.
 *
 * Baseline capture and cleanup are NOT reimplemented here: this module
 * re-exports sec2AuthFixtures.js's own captureBaseline and runCleanup
 * unchanged. Both are already fully generic (they only reference
 * sec2Harness.js's relation-agnostic machinery, never anything C2B-specific),
 * so importing them is reuse, not duplication -- exactly what the task asks
 * for.
 */
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { createId } from "../utils/authTokens.js";
import { captureBaseline, runCleanup } from "./sec2AuthFixtures.js";

export { captureBaseline, runCleanup };

export const PERM_KNOWN_PASSWORD = "Sec2Perm!Password123";

export const PERM_IDENTITY_FIXTURE_IDS = Object.freeze([
  "perm-admin-user",
  "perm-staff-user",
  "perm-staff-b-user",
]);

const IDENTITY_PROFILES = Object.freeze({
  "perm-admin-user": { role: "admin", username: "sec2permadmin" },
  "perm-staff-user": { role: "staff", username: "sec2permstaff" },
  "perm-staff-b-user": { role: "staff", username: "sec2permstaffb" },
});

/*
 * Creates the three admin_users fixture rows in one round trip each, mirroring
 * sec2AuthFixtures.js#createFixture's one-INSERT-per-fixture shape. Returns a
 * registry keyed by fixture id so the runner and scenarios never re-derive
 * ids or usernames.
 */
export async function createIdentityFixtures(
  client,
  { bcryptCost = 4, now = () => new Date(), onOperation = () => {} } = {}
) {
  const passwordHash = await bcrypt.hash(PERM_KNOWN_PASSWORD, bcryptCost);
  const registry = new Map();
  for (const fixtureId of PERM_IDENTITY_FIXTURE_IDS) {
    const profile = IDENTITY_PROFILES[fixtureId];
    const id = createId();
    onOperation();
    await client.query(
      `INSERT INTO admin_users
        (id,name,username,email,role,password_hash,password_set_at,is_active,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8,$8)`,
      [
        id,
        `SEC2 Perm ${profile.role}`,
        profile.username,
        `${profile.username}@sec2-perm.invalid`,
        profile.role,
        passwordHash,
        now(),
        now(),
      ]
    );
    registry.set(fixtureId, {
      id,
      username: profile.username,
      role: profile.role,
      password: PERM_KNOWN_PASSWORD,
    });
  }
  return registry;
}

/*
 * Notifications have no client-facing create route by design (see
 * adminNotificationRoutes.js's own comment), so the only correct way to seed
 * one is a direct INSERT against the verified application-role client --
 * exactly like the login-adjacent rows sec2AuthFixtures.js writes directly.
 */
export async function createNotificationFixtures(
  client,
  {
    adminUserId,
    staffUserId,
    staffBUserId,
    now = () => new Date(),
    onOperation = () => {},
  }
) {
  const registry = new Map();
  const rows = [
    ["perm-notification-admin", adminUserId],
    ["perm-notification-staff", staffUserId],
    ["perm-notification-staff-b", staffBUserId],
  ];
  for (const [fixtureId, recipientUserId] of rows) {
    const id = createId();
    onOperation();
    await client.query(
      `INSERT INTO admin_notifications
        (id,recipient_user_id,type,title,body,created_at)
       VALUES ($1,$2,'new_login','SEC2 Perm fixture notification','',$3)`,
      [id, recipientUserId, now()]
    );
    registry.set(fixtureId, { id, recipientUserId });
  }
  return registry;
}

const CHECKOUT_TEMPLATE = Object.freeze({
  items: [{ slug: null, quantity: 1, selections: [] }],
  customer: {
    fullName: "SEC2 Perm Customer",
    phone: "70123456",
    email: "sec2-perm-customer@example.test",
    address: "SEC2 Perm Test Street 1",
    area: "Beirut",
    notes: "SEC2 Perm fixture order",
  },
  deliveryArea: "beirut",
  paymentMethod: "cash_on_delivery",
});

export const PERM_STORE_DETAILS = Object.freeze({
  supportEmail: "support@sec2-perm.invalid",
  businessPhone: "+96170123456",
  instagramUrl: "https://www.instagram.com/sec2perm",
  orderNotificationEmail: "orders@sec2-perm.invalid",
  beirutDeliveryFeeCents: 0,
  outsideBeirutDeliveryFeeCents: 0,
});

/*
 * Places one real Order through the public checkout HTTP path (unauthenticated,
 * exactly like a real customer) so the fixture is schema-proof by construction
 * instead of a hand-assembled `orders` row. Requires a real, active,
 * purchasable Product slug -- passed in by the caller once the catalog
 * fixture Product exists.
 */
export async function createOrderFixture(transport, { productSlug, sql }) {
  assert.ok(productSlug, "an active Product slug is required for checkout");
  const response = await transport.request({
    method: "POST",
    path: "/api/storefront/orders",
    headers: { "idempotency-key": randomUUID() },
    body: {
      ...CHECKOUT_TEMPLATE,
      items: [{ ...CHECKOUT_TEMPLATE.items[0], slug: productSlug }],
    },
  });
  assert.equal(
    response.status,
    201,
    `SEC2 Perm order fixture checkout failed: ${response.body}`
  );
  const body = JSON.parse(response.body);
  // Public checkout intentionally omits the internal fields used by Admin APIs.
  assert.ok(body.order?.trackingId, "checkout must return an Order reference");
  const internal = await sql.query(
    "SELECT id,version FROM orders WHERE tracking_id=$1",
    [body.order.trackingId]
  );
  assert.equal(internal.rowCount, 1, "checkout fixture Order must exist");
  assert.ok(internal.rows[0].id, "checkout fixture Order must have an id");
  assert.ok(Number.isInteger(internal.rows[0].version));
  return { ...body.order, ...internal.rows[0] };
}
