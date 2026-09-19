/* SEC2-PERM scenario executors: one function per executable PERM_SCENARIOS
 * row, driving the real application through the pre-authenticated Admin and
 * Staff sessions the runner establishes once (see sec2PermRunner.js's
 * SESSION_ESTABLISHMENT phase). Every executor self-tallies its own
 * HTTP/attempt/operation counts so they can be compared against its
 * PERM_SCENARIOS row directly -- the same contract sec2AuthScenarios.js uses.
 *
 * Every DENIED-outcome scenario proves its own zero-side-effect claim with a
 * direct SQL read against the isolated database (context.sql.query), never
 * status code alone -- see each function's own comment for what it reads.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";
import { createCookieJar } from "./sec2AuthTransport.js";

// Only harness-authored metadata enters result evidence; never assertion values,
// response bodies, request headers, concrete IDs, or arbitrary error properties.
const permFailureEvidence = new WeakMap();
export const getPermFailureEvidence = (error) => permFailureEvidence.get(error);
const SAFE_RESPONSE_CODES = new Set([
  "FORBIDDEN",
  "AUTHENTICATION_REQUIRED",
  "INVALID_CSRF_TOKEN",
  "UNTRUSTED_ORIGIN",
  "NOT_FOUND",
  "USER_NOT_FOUND",
  "ORDER_CONFLICT",
]);
function permFailure(check, classification, response = null) {
  const error = Object.assign(new Error("SEC2 Permissions check failed"), {
    code:
      classification === "RESPONSE_MISMATCH" ||
      classification === "RESPONSE_BODY_MISMATCH"
        ? "SCENARIO_FINDING"
        : "SCENARIO_EXECUTION_FAILED",
  });
  const actualCode = jsonBody(response ?? {})?.code;
  permFailureEvidence.set(
    error,
    Object.freeze({
      ...check,
      actualStatus: Number.isInteger(response?.status) ? response.status : null,
      actualCode:
        actualCode == null
          ? null
          : SAFE_RESPONSE_CODES.has(actualCode)
            ? actualCode
            : "OTHER",
      classification,
    })
  );
  return error;
}
async function permRequest(context, meter, check, request) {
  let response;
  try {
    response = await httpCall(context, meter, request);
  } catch {
    throw permFailure(check, "INFRASTRUCTURE_FAILURE");
  }
  if (!Number.isInteger(response?.status) || response.status >= 500)
    throw permFailure(check, "INFRASTRUCTURE_FAILURE", response);
  if (
    response.status !== check.expectedStatus ||
    (check.expectedCode !== null &&
      jsonBody(response)?.code !== check.expectedCode)
  )
    throw permFailure(check, "RESPONSE_MISMATCH", response);
  return response;
}

function createMeter() {
  let httpRequests = 0;
  let serviceOperations = 0;
  return {
    get counts() {
      return { httpRequests, authAttempts: 0, serviceOperations };
    },
    countHttp() {
      httpRequests += 1;
    },
    countOp() {
      serviceOperations += 1;
    },
  };
}

async function op(meter, fn) {
  meter.countOp();
  return fn();
}

function jsonBody(response) {
  if (!response.body) return null;
  try {
    return JSON.parse(response.body);
  } catch {
    return null;
  }
}

async function httpCall(
  context,
  meter,
  { method, path, body, headers = {}, remoteAddress = "127.0.0.1", jar = null }
) {
  meter.countHttp();
  const finalHeaders = { origin: context.clientUrl, ...headers };
  if (finalHeaders.origin === null) delete finalHeaders.origin;
  return context.transport.request({
    method,
    path,
    body,
    headers: finalHeaders,
    remoteAddress,
    jar,
  });
}

/*
 * sec2AuthTransport.js#createInProcessTransport only carries string/JSON
 * bodies (serializeBody -> Buffer.from(str,"utf8")), which corrupts arbitrary
 * binary content -- fine for every C2B scenario (none of them upload a file),
 * but wrong for a multipart image upload. Rather than editing the shared
 * transport (risking a regression C2B depends on) or hand-rolling a second
 * full transport module, this reuses the exact same fake-socket technique on
 * a narrow path that accepts a raw Buffer body. createCookieJar is still the
 * shared one.
 */
function buildFakeSocket(remoteAddress) {
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  socket.remoteAddress = remoteAddress;
  socket.remotePort = 0;
  socket.encrypted = false;
  return socket;
}

async function multipartRequest(
  app,
  {
    method = "POST",
    path,
    headers,
    bodyBuffer,
    remoteAddress = "127.0.0.1",
    jar,
    timeoutMs = 5000,
  }
) {
  const socket = buildFakeSocket(remoteAddress);
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = path;
  req.httpVersion = "1.1";
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  const outgoing = { ...headers };
  if (jar) {
    const cookieHeader = jar.header();
    if (cookieHeader) outgoing.cookie = cookieHeader;
  }
  outgoing["content-length"] = String(bodyBuffer.length);
  req.headers = Object.fromEntries(
    Object.entries(outgoing).map(([key, value]) => [key.toLowerCase(), value])
  );
  req.connection = socket;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => {
        req.destroy(new Error("SEC2 Perm: multipart request timed out"));
        socket.destroy();
        reject(
          new Error(`SEC2 Perm: request to ${path} exceeded ${timeoutMs}ms`)
        );
      });
    }, timeoutMs);

    const res = new ServerResponse(req);
    res.assignSocket(socket);
    const chunks = [];
    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);
    res.write = (...args) => {
      if (args[0] != null && typeof args[0] !== "function") {
        chunks.push(Buffer.isBuffer(args[0]) ? args[0] : Buffer.from(args[0]));
      }
      return originalWrite(...args);
    };
    res.end = (...args) => {
      if (args[0] != null && typeof args[0] !== "function") {
        chunks.push(Buffer.isBuffer(args[0]) ? args[0] : Buffer.from(args[0]));
      }
      const result = originalEnd(...args);
      finish(() => {
        const raw = res.getHeader("set-cookie");
        const setCookie = raw ? (Array.isArray(raw) ? raw : [raw]) : [];
        if (jar) jar.absorb(setCookie);
        resolve({
          status: res.statusCode,
          headers: { ...res.getHeaders() },
          setCookie,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
      return result;
    };
    res.once("error", (error) => finish(() => reject(error)));
    req.once("error", () => {});

    try {
      app(req, res);
    } catch (error) {
      finish(() => reject(error));
      return;
    }
    req.push(bodyBuffer);
    // Match the HTTP parser's completed-message state before ending the stream.
    req.complete = true;
    req.push(null);
  });
}

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return ~crc >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

/* A minimal, genuinely valid, uncompressed-content 8x8 RGB PNG -- built with
 * node:zlib (already stdlib) rather than pulling in an image-fixture
 * dependency for a single flat-color test swatch. */
export function buildTestPng(size = 8, rgb = [200, 60, 60]) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowBytes = size * 3 + 1;
  const raw = Buffer.alloc(rowBytes * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * rowBytes] = 0;
    for (let x = 0; x < size; x += 1) {
      const offset = y * rowBytes + 1 + x * 3;
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function buildMultipartBody({
  fieldName = "image",
  filename = "sec2-perm-fixture.png",
  contentType = "image/png",
  data,
  fields = {},
}) {
  const boundary = `SEC2Perm${randomUUID().replace(/-/g, "")}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        "ascii"
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      "ascii"
    )
  );
  parts.push(data);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, "ascii"));
  return { boundary, buffer: Buffer.concat(parts) };
}

// multer parses non-file multipart text fields into req.body just like a
// JSON body would populate it, so expectedVersion travels as a plain
// form-data field alongside the file part -- addImage/replaceImage both
// require it (see catalogImageService.js's expectedVersion(...) guard).
export async function uploadImage(
  context,
  meter,
  {
    method = "POST",
    path,
    jar,
    csrfToken,
    expectedVersion,
    remoteAddress = "127.0.0.1",
  }
) {
  meter.countHttp();
  const { boundary, buffer } = buildMultipartBody({
    data: buildTestPng(),
    fields: {
      expectedVersion: String(expectedVersion),
      altText: "SEC2 Permissions fixture image",
    },
  });
  return multipartRequest(context.app, {
    method,
    path,
    headers: {
      origin: context.clientUrl,
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "x-csrf-token": csrfToken,
    },
    bodyBuffer: buffer,
    remoteAddress,
    jar,
  });
}

async function deniedCheckpoint(context, meter, ids = {}) {
  const database = await op(meter, () =>
    context.observationSql.query(
      `SELECT
         (SELECT row_to_json(u) FROM (SELECT is_active,deactivated_at FROM admin_users WHERE id=$1) u) admin_user,
         (SELECT row_to_json(o) FROM (SELECT status,payment_status,version FROM orders WHERE id=$2) o) target_order,
         (SELECT row_to_json(p) FROM catalog_products p WHERE id=$3) product,
         (SELECT row_to_json(c) FROM catalog_categories c WHERE id=$4) category,
         (SELECT row_to_json(b) FROM catalog_brands b WHERE id=$5) brand,
         (SELECT row_to_json(n) FROM (SELECT read_at,dismissed_at FROM admin_notifications WHERE id=$6) n) notification,
         (SELECT row_to_json(i) FROM (SELECT on_hand_quantity,reserved_quantity,version FROM simple_inventory_levels WHERE product_id=$3) i) inventory,
         (SELECT count(*)::integer FROM audit_events) audit_count,
         (SELECT count(*)::integer FROM order_status_history) order_history_count,
         (SELECT count(*)::integer FROM inventory_history) inventory_history_count,
         (SELECT count(*)::integer FROM transactions) transaction_count,
         (SELECT count(*)::integer FROM admin_notifications) notification_count,
         (SELECT count(*)::integer FROM email_deliveries) email_count,
         (SELECT count(*)::integer FROM catalog_image_cleanup_queue) image_cleanup_count,
         (SELECT count(*)::integer FROM brand_image_cleanup_queue) brand_cleanup_count`,
      [
        ids.userId ?? null,
        ids.orderId ?? null,
        ids.productId ?? null,
        ids.categoryId ?? null,
        ids.brandId ?? null,
        ids.notificationId ?? null,
      ]
    )
  );
  return {
    database: database.rows[0],
    realtime: context.sideEffects.realtime.checkpoint(),
    storage: context.sideEffects.storage.checkpoint(),
  };
}

async function assertDeniedUnchanged(context, meter, before, ids) {
  const after = await deniedCheckpoint(context, meter, ids);
  assert.deepEqual(after.database, before.database);
  assert.deepEqual(context.sideEffects.realtime.since(before.realtime), []);
  assert.deepEqual(context.sideEffects.storage.since(before.storage), []);
}

export function createSharedState() {
  const store = new Map();
  return Object.freeze({
    set(key, value) {
      store.set(key, value);
    },
    get(key) {
      assert.ok(store.has(key), `shared state ${key} was not set before use`);
      return store.get(key);
    },
  });
}

/* ---- staff-denied-admin-only-modules ------------------------------------ */
async function staffDeniedAdminOnlyModules(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const reads = [
    ["/api/admin/transactions", "GET"],
    ["/api/admin/revenue", "GET"],
    ["/api/admin/users", "GET"],
    ["/api/admin/store-details", "GET"],
    ["/api/admin/content/homepage", "GET"],
  ];
  for (const [path, method] of reads) {
    const response = await httpCall(context, meter, {
      method,
      path,
      jar: staff.jar,
    });
    assert.equal(response.status, 403, `${path} must reject Staff`);
    assert.equal(jsonBody(response)?.code, "FORBIDDEN");
  }
  return { ...meter.counts, evidence: { allFiveRejected: true } };
}

/* ---- staff-denied-id-bearing-no-oracle ---------------------------------- */
export async function staffDeniedIdBearingNoOracle(
  context,
  targetUserId = context.sessions.admin.userId
) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const order = context.shared.get("perm-order-a");
  const nonexistentUser = randomUUID();
  const nonexistentOrder = randomUUID();
  const ids = { userId: targetUserId, orderId: order.id };
  const checkpointCheck = {
    step: "denied-checkpoint-before",
    method: null,
    route: null,
    expectedStatus: null,
    expectedCode: null,
  };
  let before;
  try {
    before = await deniedCheckpoint(context, meter, ids);
  } catch {
    throw permFailure(checkpointCheck, "INFRASTRUCTURE_FAILURE");
  }
  for (const [family, method, route, existing, missing] of [
    [
      "user",
      "POST",
      "/api/admin/users/:id/deactivate",
      targetUserId,
      nonexistentUser,
    ],
    [
      "order",
      "PATCH",
      "/api/admin/orders/:id/payment",
      order.id,
      nonexistentOrder,
    ],
  ]) {
    const check = {
      method,
      route,
      expectedStatus: 403,
      expectedCode: "FORBIDDEN",
    };
    const responses = [];
    for (const [label, id] of [
      ["existing", existing],
      ["missing", missing],
    ]) {
      responses.push(
        await permRequest(
          context,
          meter,
          { ...check, step: `${family}-${label}-denied` },
          {
            method,
            path: route.replace(":id", id),
            jar: staff.jar,
            headers: { "x-csrf-token": staff.csrfToken },
            ...(family === "order"
              ? { body: { expectedVersion: order.version, status: "paid" } }
              : {}),
          }
        )
      );
    }
    try {
      assert.deepEqual(jsonBody(responses[0]), jsonBody(responses[1]));
    } catch {
      throw permFailure(
        { ...check, step: `${family}-no-oracle` },
        "RESPONSE_BODY_MISMATCH",
        responses[1]
      );
    }
  }
  try {
    await assertDeniedUnchanged(context, meter, before, ids);
  } catch {
    throw permFailure(
      { ...checkpointCheck, step: "denied-checkpoint-after" },
      "UNSAFE_OR_UNVERIFIED_STATE"
    );
  }

  return { ...meter.counts, evidence: { noOracle: true } };
}

export async function criticalPermissionsSmoke(context) {
  const meter = createMeter();
  const { admin, staff, staffB } = context.sessions;
  const order = context.shared.get("perm-order-a");
  const request = (
    step,
    method,
    route,
    path,
    session,
    body,
    expectedStatus,
    expectedCode = null,
    csrf = true
  ) =>
    permRequest(
      context,
      meter,
      { step, method, route, expectedStatus, expectedCode },
      {
        method,
        path,
        jar: session?.jar,
        body,
        headers: session && csrf ? { "x-csrf-token": session.csrfToken } : {},
      }
    );
  await request(
    "unauthenticated-denied",
    "GET",
    "/api/admin/orders",
    "/api/admin/orders",
    null,
    undefined,
    401,
    "AUTHENTICATION_REQUIRED"
  );
  const allowed = await request(
    "staff-order-confirm",
    "PATCH",
    "/api/admin/orders/:id/status",
    `/api/admin/orders/${order.id}/status`,
    staff,
    { expectedVersion: order.version, status: "confirmed" },
    200
  );
  const confirmed = jsonBody(allowed)?.order;
  if (!Number.isInteger(confirmed?.version) || confirmed.status !== "confirmed")
    throw permFailure(
      {
        step: "staff-order-confirm-state",
        method: "PATCH",
        route: "/api/admin/orders/:id/status",
        expectedStatus: 200,
        expectedCode: null,
      },
      "INVALID_RESPONSE_STATE",
      allowed
    );
  context.shared.set("perm-order-a", { ...order, version: confirmed.version });
  await request(
    "staff-users-denied",
    "GET",
    "/api/admin/users",
    "/api/admin/users",
    staff,
    undefined,
    403,
    "FORBIDDEN"
  );
  const denied = await staffDeniedIdBearingNoOracle(context, staffB.userId);
  await request(
    "missing-csrf-denied",
    "PATCH",
    "/api/admin/orders/:id/status",
    `/api/admin/orders/${order.id}/status`,
    staff,
    { expectedVersion: confirmed.version, status: "cancelled" },
    403,
    "INVALID_CSRF_TOKEN",
    false
  );
  // Staff-B is no longer needed after this final check; Admin must not target self.
  const privileged = await request(
    "admin-user-deactivate",
    "POST",
    "/api/admin/users/:id/deactivate",
    `/api/admin/users/${staffB.userId}/deactivate`,
    admin,
    undefined,
    200
  );
  if (jsonBody(privileged)?.user?.isActive !== false)
    throw permFailure(
      {
        step: "admin-user-deactivate-state",
        method: "POST",
        route: "/api/admin/users/:id/deactivate",
        expectedStatus: 200,
        expectedCode: null,
      },
      "INVALID_RESPONSE_STATE",
      privileged
    );
  return {
    httpRequests: meter.counts.httpRequests + denied.httpRequests,
    authAttempts: 0,
    serviceOperations: denied.serviceOperations,
    evidence: { criticalSmokePassed: true },
  };
}

export const SMOKE_EXECUTORS = Object.freeze({
  "critical-permissions-smoke": criticalPermissionsSmoke,
});

/* ---- staff-orders-read-allowed ------------------------------------------ */
async function staffOrdersReadAllowed(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const order = context.shared.get("perm-order-a");

  const list = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/orders",
    jar: staff.jar,
  });
  assert.equal(list.status, 200);

  const detail = await httpCall(context, meter, {
    method: "GET",
    path: `/api/admin/orders/${order.id}`,
    jar: staff.jar,
  });
  assert.equal(detail.status, 200);
  const body = jsonBody(detail)?.order;
  for (const field of [
    "customerName",
    "customerPhone",
    "customerEmail",
    "customerAddress",
    "customerArea",
    "customerNotes",
  ]) {
    assert.ok(
      Object.hasOwn(body ?? {}, field),
      `Staff Order detail must include ${field}`
    );
  }
  return { ...meter.counts, evidence: { fullProjectionPresent: true } };
}

/* ---- staff-orders-status-and-cancel-allowed ------------------------------ */
async function staffOrdersStatusAndCancelAllowed(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const orderA = context.shared.get("perm-order-a");
  const orderB = context.shared.get("perm-order-b");

  const confirmA = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/orders/${orderA.id}/status`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: orderA.version, status: "confirmed" },
  });
  assert.equal(confirmA.status, 200, confirmA.body);

  const confirmB = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/orders/${orderB.id}/status`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: orderB.version, status: "confirmed" },
  });
  assert.equal(confirmB.status, 200, confirmB.body);
  const confirmedB = jsonBody(confirmB)?.order;

  const cancelB = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/orders/${orderB.id}/status`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: confirmedB.version, status: "cancelled" },
  });
  assert.equal(cancelB.status, 200, cancelB.body);

  context.shared.set("perm-order-a", {
    ...orderA,
    version: jsonBody(confirmA).order.version,
    status: "confirmed",
  });
  return { ...meter.counts, evidence: { statusAndCancelAllowed: true } };
}

/* ---- staff-orders-payment-and-refund-denied ------------------------------ */
async function staffOrdersPaymentAndRefundDenied(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const order = context.shared.get("perm-order-a");
  const ids = { orderId: order.id };
  const before = await deniedCheckpoint(context, meter, ids);

  const payment = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/orders/${order.id}/payment`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: order.version, externalReference: "sec2-perm" },
  });
  assert.equal(payment.status, 403);
  assert.equal(jsonBody(payment)?.code, "FORBIDDEN");

  const refund = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/orders/${order.id}/refund`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: order.version, reason: "sec2-perm" },
  });
  assert.equal(refund.status, 403);
  assert.equal(jsonBody(refund)?.code, "FORBIDDEN");

  await assertDeniedUnchanged(context, meter, before, ids);

  return { ...meter.counts, evidence: { paymentAndRefundDenied: true } };
}

/* ---- staff-inventory-allowed --------------------------------------------- */
async function staffInventoryAllowed(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const product = context.shared.get("staff-catalog-product");

  const list = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/inventory",
    jar: staff.jar,
  });
  assert.equal(list.status, 200);
  const listed = jsonBody(list)?.inventory?.find(
    (item) => item.productId === product.id
  );
  assert.ok(listed, "fixture product must be present in inventory list");

  const history = await httpCall(context, meter, {
    method: "GET",
    path: `/api/admin/inventory/${product.id}/history`,
    jar: staff.jar,
  });
  assert.equal(history.status, 200);

  const adjust = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/inventory/${product.id}/adjustments`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: {
      requestId: randomUUID(),
      quantityChange: 5,
      reason: "new_stock_received",
    },
  });
  assert.equal(adjust.status, 200, adjust.body);

  const threshold = await httpCall(context, meter, {
    method: "PUT",
    path: `/api/admin/inventory/${product.id}/low-stock-threshold`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: {
      lowStockThreshold: 3,
      version: listed.productVersion,
      productVersion: listed.productVersion,
    },
  });
  assert.equal(threshold.status, 200, threshold.body);

  assert.equal(
    jsonBody(adjust)?.inventory?.onHandQuantity,
    listed.onHandQuantity + 5
  );
  const thresholdResult = jsonBody(threshold);
  context.shared.set("staff-catalog-product", {
    ...product,
    version: thresholdResult.productVersion,
  });

  return { ...meter.counts, evidence: { inventoryAllowed: true } };
}

/* ---- staff-catalog-ordinary-allowed -------------------------------------- */
async function staffCatalogOrdinaryAllowed(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const suffix = randomUUID().slice(0, 8);

  const category = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/catalog/categories",
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { name: `SEC2 Perm Category ${suffix}` },
  });
  assert.equal(category.status, 201, category.body);
  const categoryId = jsonBody(category).category.id;

  const brand = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/catalog/brands",
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { name: `SEC2 Perm Brand ${suffix}` },
  });
  assert.equal(brand.status, 201, brand.body);
  const brandId = jsonBody(brand).brand.id;

  const product = await httpCall(context, meter, {
    method: "POST",
    path: "/api/admin/catalog/products",
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: {
      name: `SEC2 Perm Product ${suffix}`,
      brandId,
      categoryId,
      description: "SEC2 Perm fixture product used only by this test run.",
      sellableMode: "simple",
      simpleSku: `SEC2-${suffix}`,
      basePriceCents: 1000,
    },
  });
  assert.equal(product.status, 201, product.body);
  const created = jsonBody(product).product;

  const priceChange = await httpCall(context, meter, {
    method: "PUT",
    path: `/api/admin/catalog/products/${created.id}`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: {
      name: created.name,
      brandId,
      categoryId,
      description: created.description,
      sellableMode: "simple",
      simpleSku: created.simpleSku,
      basePriceCents: 1500,
      version: created.version,
    },
  });
  assert.equal(priceChange.status, 200, priceChange.body);
  const updated = jsonBody(priceChange).product;

  const archive = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/catalog/products/${created.id}/archive`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { version: updated.version },
  });
  assert.equal(archive.status, 200, archive.body);
  const archived = jsonBody(archive).product;

  // Products use "restore" (archived -> draft), not "reactivate" -- unlike
  // Category/Brand, which do have a dedicated /reactivate route.
  const restore = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/catalog/products/${created.id}/restore`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { version: archived.version },
  });
  assert.equal(restore.status, 200, restore.body);
  const reactivated = jsonBody(restore).product;

  context.shared.set("staff-catalog-product", {
    id: created.id,
    slug: created.slug,
    categoryId,
    brandId,
    version: reactivated.version,
  });
  return { ...meter.counts, evidence: { ordinaryCatalogAllowed: true } };
}

/* ---- staff-catalog-image-management-allowed ------------------------------ */
async function staffCatalogImageManagementAllowed(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const product = context.shared.get("staff-catalog-product");

  const upload = await uploadImage(context, meter, {
    path: `/api/admin/catalog/products/${product.id}/images`,
    jar: staff.jar,
    csrfToken: staff.csrfToken,
    expectedVersion: product.version,
  });
  assert.equal(upload.status, 201, upload.body);
  const uploaded = jsonBody(upload);
  const image = uploaded.image;

  const replace = await uploadImage(context, meter, {
    method: "PUT",
    path: `/api/admin/catalog/products/${product.id}/images/${image.id}`,
    jar: staff.jar,
    csrfToken: staff.csrfToken,
    expectedVersion: uploaded.productVersion,
  });
  assert.equal(replace.status, 200, replace.body);
  const replaced = jsonBody(replace);

  const remove = await httpCall(context, meter, {
    method: "DELETE",
    path: `/api/admin/catalog/products/${product.id}/images/${image.id}`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
    body: { expectedVersion: replaced.productVersion },
  });
  assert.equal(remove.status, 200, remove.body);
  const removed = jsonBody(remove);

  context.shared.set("staff-catalog-image", { id: image.id });
  context.shared.set("staff-catalog-product", {
    ...product,
    version: removed.productVersion ?? replaced.productVersion,
  });
  return { ...meter.counts, evidence: { imageManagementAllowed: true } };
}

/* ---- staff-catalog-structural-denied ------------------------------------- */
async function staffCatalogStructuralDenied(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const product = context.shared.get("staff-catalog-product");
  const fakeId = randomUUID();
  const ids = { productId: product.id };
  const before = await deniedCheckpoint(context, meter, ids);

  const attempts = [
    {
      method: "PATCH",
      path: `/api/admin/catalog/products/${product.id}/variants/${fakeId}/sku`,
      body: { sku: "SEC2-DENIED" },
    },
    {
      method: "POST",
      path: `/api/admin/catalog/products/${product.id}/sellable-mode`,
      body: { sellableMode: "configurable" },
    },
    {
      method: "DELETE",
      path: `/api/admin/catalog/products/${product.id}/option-types/${fakeId}/values/${fakeId}`,
      body: { version: product.version },
    },
    {
      method: "DELETE",
      path: `/api/admin/catalog/products/${product.id}/option-types/${fakeId}`,
      body: { version: product.version },
    },
    {
      method: "DELETE",
      path: `/api/admin/catalog/products/${product.id}/variants/${fakeId}`,
      body: { version: product.version },
    },
    {
      method: "POST",
      path: `/api/admin/catalog/products/${product.id}/variants/remove-all`,
      body: {},
    },
  ];
  for (const attempt of attempts) {
    const response = await httpCall(context, meter, {
      method: attempt.method,
      path: attempt.path,
      jar: staff.jar,
      headers: { "x-csrf-token": staff.csrfToken },
      body: attempt.body,
    });
    assert.equal(response.status, 403, `${attempt.path} must reject Staff`);
    assert.equal(jsonBody(response)?.code, "FORBIDDEN");
  }

  await assertDeniedUnchanged(context, meter, before, ids);

  return { ...meter.counts, evidence: { structuralDenied: true } };
}

/* ---- staff-catalog-permanent-deletion-denied ------------------------------ */
async function staffCatalogPermanentDeletionDenied(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const product = context.shared.get("staff-catalog-product");
  const ids = {
    productId: product.id,
    categoryId: product.categoryId,
    brandId: product.brandId,
  };
  const before = await deniedCheckpoint(context, meter, ids);

  const deletions = [
    ["DELETE", `/api/admin/catalog/categories/${product.categoryId}`],
    ["DELETE", `/api/admin/catalog/brands/${product.brandId}`],
    ["DELETE", `/api/admin/catalog/products/${product.id}`],
  ];
  for (const [method, path] of deletions) {
    const response = await httpCall(context, meter, {
      method,
      path,
      jar: staff.jar,
      headers: { "x-csrf-token": staff.csrfToken },
      body: { version: product.version },
    });
    assert.equal(response.status, 403, `${path} must reject Staff`);
    assert.equal(jsonBody(response)?.code, "FORBIDDEN");
  }

  await assertDeniedUnchanged(context, meter, before, ids);

  return { ...meter.counts, evidence: { permanentDeletionDenied: true } };
}

/* ---- notifications-own-row-access ---------------------------------------- */
async function notificationsOwnRowAccess(context) {
  const meter = createMeter();
  const admin = context.sessions.admin;
  const staff = context.sessions.staff;
  const notificationAdmin = context.shared.get("perm-notification-admin");
  const notificationStaff = context.shared.get("perm-notification-staff");
  const notificationStaffB = context.shared.get("perm-notification-staff-b");

  const adminRead = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/notifications/${notificationAdmin.id}/read`,
    jar: admin.jar,
    headers: { "x-csrf-token": admin.csrfToken },
  });
  assert.equal(adminRead.status, 200, adminRead.body);

  const staffRead = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/notifications/${notificationStaff.id}/read`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
  });
  assert.equal(staffRead.status, 200, staffRead.body);

  const ids = { notificationId: notificationStaffB.id };
  const before = await deniedCheckpoint(context, meter, ids);

  const crossStaff = await httpCall(context, meter, {
    method: "PATCH",
    path: `/api/admin/notifications/${notificationStaffB.id}/read`,
    jar: staff.jar,
    headers: { "x-csrf-token": staff.csrfToken },
  });
  assert.equal(
    crossStaff.status,
    404,
    "cross-Staff notification access must be own-row NOT_FOUND, not 403"
  );
  assert.equal(jsonBody(crossStaff)?.code, "NOT_FOUND");

  await assertDeniedUnchanged(context, meter, before, ids);

  return { ...meter.counts, evidence: { ownRowSemantics: true } };
}

/* ---- overview-role-projection --------------------------------------------- */
async function overviewRoleProjection(context) {
  const meter = createMeter();
  const admin = context.sessions.admin;
  const staff = context.sessions.staff;

  const adminOverview = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/overview",
    jar: admin.jar,
  });
  assert.equal(adminOverview.status, 200);
  const adminBody = jsonBody(adminOverview);
  assert.ok(Object.hasOwn(adminBody, "revenue"));
  assert.ok(Object.hasOwn(adminBody.pendingCod ?? {}, "amountCents"));

  const staffOverview = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/overview",
    jar: staff.jar,
  });
  assert.equal(staffOverview.status, 200);
  const staffBody = jsonBody(staffOverview);
  assert.equal(Object.hasOwn(staffBody, "revenue"), false);
  assert.equal(Object.hasOwn(staffBody.pendingCod ?? {}, "amountCents"), false);

  return { ...meter.counts, evidence: { roleProjectionCorrect: true } };
}

/* ---- unauthenticated-boundary-sweep --------------------------------------- */
async function unauthenticatedBoundarySweep(context) {
  const meter = createMeter();
  const paths = [
    ["/api/admin/orders", "GET"],
    ["/api/admin/inventory", "GET"],
    ["/api/admin/catalog/products", "GET"],
    ["/api/admin/transactions", "GET"],
    ["/api/admin/revenue", "GET"],
    ["/api/admin/users", "GET"],
    ["/api/admin/store-details", "GET"],
    ["/api/admin/notifications", "GET"],
    ["/api/admin/overview", "GET"],
    ["/api/admin/content/homepage", "GET"],
  ];
  for (const [path, method] of paths) {
    const response = await httpCall(context, meter, { method, path });
    assert.equal(response.status, 401, `${path} must require authentication`);
    assert.equal(jsonBody(response)?.code, "AUTHENTICATION_REQUIRED");
  }

  const garbageJar = createCookieJar();
  garbageJar.set("cb_admin_session", "not-a-real-session-token");
  const garbage = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/orders",
    jar: garbageJar,
  });
  assert.equal(garbage.status, 401);
  assert.equal(jsonBody(garbage)?.code, "AUTHENTICATION_REQUIRED");

  return { ...meter.counts, evidence: { boundarySweepRejected: true } };
}

/* ---- csrf-and-origin-denied-mutations -------------------------------------- */
async function csrfAndOriginDeniedMutations(context) {
  const meter = createMeter();
  const staff = context.sessions.staff;
  const product = context.shared.get("staff-catalog-product");

  const ids = { productId: product.id };
  const before = await deniedCheckpoint(context, meter, ids);
  const validBody = () => ({
    requestId: randomUUID(),
    quantityChange: 1,
    reason: "inventory_correction",
  });

  const wrongOrigin = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/inventory/${product.id}/adjustments`,
    jar: staff.jar,
    headers: {
      origin: "https://attacker.invalid",
      "x-csrf-token": staff.csrfToken,
    },
    body: validBody(),
  });
  assert.equal(wrongOrigin.status, 403);
  assert.equal(jsonBody(wrongOrigin)?.code, "UNTRUSTED_ORIGIN");

  const missingCsrf = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/inventory/${product.id}/adjustments`,
    jar: staff.jar,
    body: validBody(),
  });
  assert.equal(missingCsrf.status, 403);
  assert.equal(jsonBody(missingCsrf)?.code, "INVALID_CSRF_TOKEN");

  const invalidCsrf = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/inventory/${product.id}/adjustments`,
    jar: staff.jar,
    headers: { "x-csrf-token": "not-a-real-csrf-token" },
    body: validBody(),
  });
  assert.equal(invalidCsrf.status, 403);
  assert.equal(jsonBody(invalidCsrf)?.code, "INVALID_CSRF_TOKEN");

  await assertDeniedUnchanged(context, meter, before, ids);

  return { ...meter.counts, evidence: { csrfAndOriginDenied: true } };
}

/* ---- input-validation-f1-f2-live -------------------------------------------- */
async function inputValidationF1F2Live(context) {
  const meter = createMeter();
  const admin = context.sessions.admin;

  const dupStatus = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/orders?status=placed&status=confirmed",
    jar: admin.jar,
  });
  assert.equal(dupStatus.status, 400);
  assert.equal(jsonBody(dupStatus)?.code, "INVALID_ORDER_QUERY");

  const dupPaymentStatus = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/orders?paymentStatus=pending&paymentStatus=paid",
    jar: admin.jar,
  });
  assert.equal(dupPaymentStatus.status, 400);
  assert.equal(jsonBody(dupPaymentStatus)?.code, "INVALID_ORDER_QUERY");

  const malformedUser = await httpCall(context, meter, {
    method: "PATCH",
    path: "/api/admin/users/not-a-uuid/name",
    jar: admin.jar,
    headers: { "x-csrf-token": admin.csrfToken },
    body: { name: "Irrelevant" },
  });
  assert.equal(malformedUser.status, 404);
  assert.equal(jsonBody(malformedUser)?.code, "USER_NOT_FOUND");

  const malformedCatalog = await httpCall(context, meter, {
    method: "GET",
    path: "/api/admin/catalog/products/not-a-uuid",
    jar: admin.jar,
  });
  assert.equal(
    malformedCatalog.status,
    422,
    "catalog's existing malformed-id convention must stay unchanged"
  );

  return { ...meter.counts, evidence: { f1f2LiveVerified: true } };
}

/* ---- public-boundary-image-and-storefront ------------------------------------ */
async function publicBoundaryImageAndStorefront(context) {
  const meter = createMeter();
  const admin = context.sessions.admin;
  const product = context.shared.get("staff-catalog-product");

  // The fixture Product's one image was archived by the image-management
  // scenario this depends on, so re-upload one, then genuinely activate the
  // Product (brand/category/description/price already satisfy the other
  // activation preconditions) before archiving it again -- only that way
  // does "archived" actually remove something that really was public.
  const reupload = await uploadImage(context, meter, {
    path: `/api/admin/catalog/products/${product.id}/images`,
    jar: admin.jar,
    csrfToken: admin.csrfToken,
    expectedVersion: product.version,
  });
  assert.equal(reupload.status, 201, reupload.body);
  const uploaded = jsonBody(reupload);
  const activeImage = uploaded.image;

  const activate = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/catalog/products/${product.id}/activate`,
    jar: admin.jar,
    headers: { "x-csrf-token": admin.csrfToken },
    body: { version: uploaded.productVersion },
  });
  assert.equal(activate.status, 200, activate.body);
  const activated = jsonBody(activate).product;

  const archive = await httpCall(context, meter, {
    method: "POST",
    path: `/api/admin/catalog/products/${product.id}/archive`,
    jar: admin.jar,
    headers: { "x-csrf-token": admin.csrfToken },
    body: { version: activated.version },
  });
  assert.equal(archive.status, 200, archive.body);

  const publicRead = await httpCall(context, meter, {
    method: "GET",
    path: `/api/storefront/images/${activeImage.id}/main`,
  });
  assert.equal(
    publicRead.status,
    404,
    "an archived Product's image must be unreachable on the public path"
  );

  const adminReadStillWorks = await httpCall(context, meter, {
    method: "GET",
    path: `/api/admin/catalog/images/${activeImage.id}/main`,
    jar: admin.jar,
  });
  assert.equal(
    adminReadStillWorks.status,
    200,
    "the Admin-only image path must still reach the same image"
  );

  const landing = await httpCall(context, meter, {
    method: "GET",
    path: "/api/storefront/landing",
  });
  assert.equal(landing.status, 200);
  const products = await httpCall(context, meter, {
    method: "GET",
    path: "/api/storefront/products",
  });
  assert.equal(products.status, 200);

  const order = context.shared.get("perm-order-a");
  const trackMiss = await httpCall(context, meter, {
    method: "POST",
    path: "/api/storefront/track-order",
    body: { trackingId: order.trackingId, phone: "70000000" },
  });
  assert.equal(trackMiss.status, 404);
  assert.equal(jsonBody(trackMiss)?.code, "ORDER_NOT_FOUND");

  return { ...meter.counts, evidence: { publicBoundaryCorrect: true } };
}

export const SCENARIO_EXECUTORS = Object.freeze({
  "staff-denied-admin-only-modules": staffDeniedAdminOnlyModules,
  "staff-denied-id-bearing-no-oracle": staffDeniedIdBearingNoOracle,
  "staff-orders-read-allowed": staffOrdersReadAllowed,
  "staff-orders-status-and-cancel-allowed": staffOrdersStatusAndCancelAllowed,
  "staff-orders-payment-and-refund-denied": staffOrdersPaymentAndRefundDenied,
  "staff-inventory-allowed": staffInventoryAllowed,
  "staff-catalog-ordinary-allowed": staffCatalogOrdinaryAllowed,
  "staff-catalog-image-management-allowed": staffCatalogImageManagementAllowed,
  "staff-catalog-structural-denied": staffCatalogStructuralDenied,
  "staff-catalog-permanent-deletion-denied":
    staffCatalogPermanentDeletionDenied,
  "notifications-own-row-access": notificationsOwnRowAccess,
  "overview-role-projection": overviewRoleProjection,
  "unauthenticated-boundary-sweep": unauthenticatedBoundarySweep,
  "csrf-and-origin-denied-mutations": csrfAndOriginDeniedMutations,
  "input-validation-f1-f2-live": inputValidationF1F2Live,
  "public-boundary-image-and-storefront": publicBoundaryImageAndStorefront,
});
