import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createApp } from "../app.js";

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

test("GET /api/db-health reports database availability", async () => {
  const databaseTime = new Date("2026-01-01T00:00:00.000Z");
  const pool = {
    query: async (query) => {
      assert.equal(query, "SELECT NOW() AS now");
      return { rows: [{ now: databaseTime }] };
    },
  };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/db-health`);

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ok",
      message: "PostgreSQL connection successful",
      databaseTime: databaseTime.toISOString(),
    });
  });
});

test("GET /api/db-health returns a generic 503 response on failure", async (context) => {
  context.mock.method(console, "error", () => {});
  const pool = {
    query: async () => {
      throw new Error("private connection detail");
    },
  };

  await withTestServer(pool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/db-health`);
    const body = await response.json();

    assert.equal(response.status, 503);
    assert.deepEqual(body, {
      status: "error",
      message: "PostgreSQL connection failed",
    });
    assert.equal(
      JSON.stringify(body).includes("private connection detail"),
      false
    );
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
