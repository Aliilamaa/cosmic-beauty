import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";
import { createHealthController } from "../controllers/healthController.js";

/* The 200 and 503 bodies are controller behaviour, exercised directly now that the
   route itself sits behind Admin authentication. */
async function captureJson(handler) {
  let status;
  const response = {
    status(code) {
      status = code;
      return response;
    },
    json: (body) => ({ status, body }),
  };
  return handler({}, response);
}

const CLIENT_URL = "http://localhost:5173";
const AUTH_CONFIG = {
  bcryptCost: 12,
  cookieSameSite: "lax",
  cookieSecure: false,
  passwordTokenTtlMilliseconds: 3_600_000,
  rateLimitHmacKey: "12345678901234567890123456789012",
  sessionTtlMilliseconds: 28_800_000,
};
const IMAGE_STORAGE = Object.freeze({
  initialize: async () => {},
  put: async () => {},
  read: async () => Buffer.alloc(0),
  delete: async () => {},
  exists: async () => false,
});

async function withTestServer(pool, callback) {
  const app = createApp({
    clientUrl: CLIENT_URL,
    pool,
    authConfig: AUTH_CONFIG,
    imageStorage: IMAGE_STORAGE,
  });
  const server = app.listen(0);

  await once(server, "listening");

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await callback(baseUrl);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test("application startup requires a valid catalog image storage adapter", () => {
  assert.throws(
    () =>
      createApp({
        clientUrl: CLIENT_URL,
        pool: { query: async () => ({ rows: [] }) },
        authConfig: AUTH_CONFIG,
      }),
    /valid image storage adapter/i
  );
});

test("GET /api/health reports API availability", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      message: "Cosmic Beauty API is running",
    });
  });
});

/* db-health is the only health route that queries PostgreSQL, so an anonymous
   caller must be turned away before the pool is ever reached -- otherwise a
   flood drains the connections checkout and login share. */
test("GET /api/db-health rejects an anonymous caller without touching the pool", async () => {
  const queries = [];
  const pool = {
    query: async (query) => {
      queries.push(query);
      return { rows: [{ now: new Date() }] };
    },
  };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/db-health`);

    assert.equal(response.status, 401);
    assert.deepEqual(queries, []);
    assert.equal(
      JSON.stringify(await response.json()).includes("databaseTime"),
      false
    );
  });
});

test("the database health check reports availability once authenticated", async () => {
  const databaseTime = new Date("2026-01-01T00:00:00.000Z");
  const controller = createHealthController({
    pool: {
      query: async (query) => {
        assert.equal(query, "SELECT NOW() AS now");
        return { rows: [{ now: databaseTime }] };
      },
    },
  });

  assert.deepEqual(await captureJson(controller.getDatabaseHealth), {
    status: 200,
    body: {
      status: "ok",
      message: "PostgreSQL connection successful",
      databaseTime,
    },
  });
});

test("the database health check returns a generic 503 response on failure", async (context) => {
  context.mock.method(console, "error", () => {});
  const controller = createHealthController({
    pool: {
      query: async () => {
        throw new Error("private connection detail");
      },
    },
  });

  const result = await captureJson(controller.getDatabaseHealth);

  assert.deepEqual(result, {
    status: 503,
    body: { status: "error", message: "PostgreSQL connection failed" },
  });
  assert.equal(
    JSON.stringify(result).includes("private connection detail"),
    false
  );
});

/* Set at the /api/admin prefix rather than per router, so routers that never had
   their own header -- users, revenue, transactions, store-details, content -- are
   covered too, and a newly added Admin router cannot miss it. */
test("every Admin API response is marked no-store", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    for (const path of [
      "/api/admin/users",
      "/api/admin/revenue",
      "/api/admin/transactions",
      "/api/admin/store-details",
      "/api/admin/catalog/products",
      "/api/admin/unknown",
    ]) {
      const response = await fetch(`${baseUrl}${path}`);

      assert.equal(
        response.headers.get("cache-control"),
        "no-store",
        `${path} was cacheable`
      );
    }
  });
});

test("unknown routes return a JSON 404 response", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/unknown`);

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      status: "error",
      message: "Route not found: GET /api/unknown",
    });
  });
});

test("oversized non-catalog JSON and URL-encoded bodies receive controlled 413 responses", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    const jsonResponse = await fetch(`${baseUrl}/api/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ value: "x".repeat(110_000) }),
    });
    const formResponse = await fetch(`${baseUrl}/api/health`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `value=${"x".repeat(110_000)}`,
    });

    for (const response of [jsonResponse, formResponse]) {
      assert.equal(response.status, 413);
      assert.deepEqual(await response.json(), {
        status: "error",
        message: "Request body is too large",
      });
    }
  });
});

test("malformed JSON receives a controlled 400 response", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{invalid-json",
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      status: "error",
      message: "Invalid request body",
    });
  });
});

test("CORS headers are emitted only for the configured client origin", async () => {
  const pool = { query: async () => ({ rows: [] }) };

  await withTestServer(pool, async (baseUrl) => {
    const allowedResponse = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: CLIENT_URL },
    });
    const deniedResponse = await fetch(`${baseUrl}/api/health`, {
      headers: { origin: "https://untrusted.example" },
    });

    assert.equal(
      allowedResponse.headers.get("access-control-allow-origin"),
      CLIENT_URL
    );
    assert.equal(
      deniedResponse.headers.has("access-control-allow-origin"),
      false
    );
  });
});
