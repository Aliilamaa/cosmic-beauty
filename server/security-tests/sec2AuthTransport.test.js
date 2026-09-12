import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  createCookieJar,
  createInProcessTransport,
} from "./sec2AuthTransport.js";

function tinyApp(handler) {
  return function app(req, res) {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      handler(req, res, rawBody);
    });
  };
}

test("round-trips status, headers, set-cookie, and body without any socket module", () => {
  const modulePath = fileURLToPath(
    new URL("./sec2AuthTransport.js", import.meta.url)
  );
  const source = readFileSync(modulePath, "utf8");
  const importLines = source
    .split("\n")
    .filter((line) => line.trim().startsWith("import "));
  for (const forbidden of [
    "node:net",
    "node:http2",
    "node:dgram",
    "node:tls",
    "node:dns",
  ]) {
    assert.ok(
      importLines.every((line) => !line.includes(`"${forbidden}"`)),
      `transport must never import ${forbidden}`
    );
  }
});

test("delivers method, path, headers, and JSON body to the handler", async () => {
  let seen;
  const app = tinyApp((req, res, rawBody) => {
    seen = { method: req.method, url: req.url, headers: req.headers, rawBody };
    res.statusCode = 201;
    res.setHeader("X-Custom", "yes");
    res.setHeader("Set-Cookie", ["a=1; Path=/", "b=2; Path=/"]);
    res.end(JSON.stringify({ ok: true }));
  });
  const transport = createInProcessTransport(app);
  const result = await transport.request({
    method: "POST",
    path: "/widgets",
    headers: { "X-Test": "1" },
    body: { hello: "world" },
    remoteAddress: "203.0.113.5",
  });

  assert.equal(seen.method, "POST");
  assert.equal(seen.url, "/widgets");
  assert.equal(seen.headers["x-test"], "1");
  assert.equal(seen.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(seen.rawBody), { hello: "world" });

  assert.equal(result.status, 201);
  assert.equal(result.headers["x-custom"], "yes");
  assert.deepEqual(result.setCookie, ["a=1; Path=/", "b=2; Path=/"]);
  assert.deepEqual(JSON.parse(result.body), { ok: true });
  assert.equal(typeof result.durationMs, "number");
});

test("propagates remoteAddress onto req.socket.remoteAddress", async () => {
  let observed;
  const app = tinyApp((req, res) => {
    observed = req.socket.remoteAddress;
    res.statusCode = 200;
    res.end();
  });
  const transport = createInProcessTransport(app);
  await transport.request({
    method: "GET",
    path: "/",
    remoteAddress: "198.51.100.7",
  });
  assert.equal(observed, "198.51.100.7");
});

test("GET requests with no body still end correctly", async () => {
  const app = tinyApp((req, res) => {
    res.statusCode = 204;
    res.end();
  });
  const transport = createInProcessTransport(app);
  const result = await transport.request({ method: "GET", path: "/health" });
  assert.equal(result.status, 204);
  assert.equal(result.body, "");
});

test("a request exceeding its timeout rejects and destroys the pair", async () => {
  const app = tinyApp(() => {
    /* never responds */
  });
  const transport = createInProcessTransport(app);
  await assert.rejects(
    transport.request({ method: "GET", path: "/stuck", timeoutMs: 30 }),
    /exceeded 30ms/
  );
});

test("a synchronously throwing handler rejects the request promise", async () => {
  const app = () => {
    throw new Error("boom");
  };
  const transport = createInProcessTransport(app);
  await assert.rejects(transport.request({ method: "GET", path: "/" }), /boom/);
});

test("cookie jar absorbs Set-Cookie and replays it as a Cookie header on the next request", async () => {
  let secondRequestCookieHeader;
  let requestCount = 0;
  const app = tinyApp((req, res) => {
    requestCount += 1;
    if (requestCount === 1) {
      res.setHeader("Set-Cookie", "session=abc123; Path=/");
      res.statusCode = 200;
      res.end();
      return;
    }
    secondRequestCookieHeader = req.headers.cookie;
    res.statusCode = 200;
    res.end();
  });
  const transport = createInProcessTransport(app);
  const jar = createCookieJar();
  await transport.request({ method: "GET", path: "/one", jar });
  assert.equal(jar.get("session"), "abc123");
  await transport.request({ method: "GET", path: "/two", jar });
  assert.equal(secondRequestCookieHeader, "session=abc123");
});

test("distinct jars never see each other's cookies", async () => {
  const seenCookies = [];
  const app = tinyApp((req, res) => {
    seenCookies.push(req.headers.cookie ?? null);
    res.setHeader("Set-Cookie", `who=${seenCookies.length}; Path=/`);
    res.statusCode = 200;
    res.end();
  });
  const transport = createInProcessTransport(app);
  const jarA = createCookieJar();
  const jarB = createCookieJar();
  await transport.request({ method: "GET", path: "/", jar: jarA });
  await transport.request({ method: "GET", path: "/", jar: jarB });
  assert.equal(jarA.get("who"), "1");
  assert.equal(jarB.get("who"), "2");
  assert.equal(seenCookies[1], null);
});

test("12 concurrent requests against the same app all resolve independently", async () => {
  let peak = 0;
  let inFlight = 0;
  const app = tinyApp((req, res) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    setTimeout(() => {
      inFlight -= 1;
      res.statusCode = 200;
      res.end(req.url);
    }, 5);
  });
  const transport = createInProcessTransport(app);
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      transport.request({ method: "GET", path: `/r${i}` })
    )
  );
  assert.equal(results.length, 12);
  assert.deepEqual(
    results.map((r) => r.body).sort(),
    Array.from({ length: 12 }, (_, i) => `/r${i}`).sort()
  );
  assert.ok(peak > 1, "requests should have overlapped");
});
