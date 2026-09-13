import assert from "node:assert/strict";
import test from "node:test";
import {
  CLIENT_EVIDENCE_HEADER,
  CLIENT_EVIDENCE_VALUE,
  FORWARDED_CLIENT_HEADER,
  createGetClientAddress,
} from "../utils/clientAddress.js";
import { createApp } from "../app.js";
import { createAdminAuthController } from "../controllers/adminAuthController.js";
import { createPublicOrderController } from "../controllers/orderController.js";
import { createTrackOrderController } from "../controllers/trackOrderController.js";

const none = createGetClientAddress({ trustProxyMode: "none" });
const proxied = createGetClientAddress({ trustProxyMode: "loopback" });

// Minimal stand-in for an Express request: the helper only ever reads ip, ips,
// socket.remoteAddress and get().
function request({ ip, ips, remoteAddress, headers = {} } = {}) {
  const lookup = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value])
  );
  return {
    ip,
    ips,
    socket: remoteAddress === undefined ? undefined : { remoteAddress },
    get: (name) => lookup.get(name.toLowerCase()),
  };
}

function proxiedRequest({ ip, forwarded, evidence = CLIENT_EVIDENCE_VALUE }) {
  const headers = {};
  if (evidence !== null) headers[CLIENT_EVIDENCE_HEADER] = evidence;
  if (forwarded !== null) headers[FORWARDED_CLIENT_HEADER] = forwarded;
  return request({ ip, ips: [ip], headers });
}

test("none mode resolves the actual peer", () => {
  assert.equal(none(request({ ip: "203.0.113.5" })), "203.0.113.5");
  assert.equal(none(request({ ip: "2001:db8::1" })), "2001:db8::1");
  assert.equal(none(request({ ip: "127.0.0.1" })), "127.0.0.1");
  // No Express request object, only a socket - the shape test stubs use.
  assert.equal(
    none(request({ remoteAddress: "198.51.100.9" })),
    "198.51.100.9"
  );
});

test("none mode canonicalizes IPv4-mapped IPv6 and zone indices", () => {
  assert.equal(none(request({ ip: "::ffff:203.0.113.5" })), "203.0.113.5");
  assert.equal(none(request({ ip: "::FFFF:203.0.113.5" })), "203.0.113.5");
  assert.equal(none(request({ ip: "fe80::1%eth0" })), "fe80::1");
});

test("none mode ignores forwarded and internal evidence headers", () => {
  const forged = request({
    ip: "203.0.113.5",
    ips: ["198.51.100.1", "198.51.100.2"],
    headers: {
      [CLIENT_EVIDENCE_HEADER]: CLIENT_EVIDENCE_VALUE,
      [FORWARDED_CLIENT_HEADER]: "198.51.100.77",
      "X-Forwarded-For": "198.51.100.88",
    },
  });
  assert.equal(none(forged), "203.0.113.5");
});

test("none mode rejects a malformed peer instead of inventing one", () => {
  for (const value of ["test-source", "", "   ", "999.1.1.1", undefined]) {
    assert.throws(() => none(request({ ip: value })), /Client address/);
  }
});

test("loopback mode accepts matching IPv4 evidence", () => {
  assert.equal(
    proxied(proxiedRequest({ ip: "203.0.113.5", forwarded: "203.0.113.5" })),
    "203.0.113.5"
  );
});

test("loopback mode accepts equivalent IPv6 spellings", () => {
  // NGINX re-serialises its resolved address while the Cloudflare header keeps
  // the raw spelling, so these must canonicalize to one value.
  assert.equal(
    proxied(
      proxiedRequest({
        ip: "2001:db8::1",
        forwarded: "2001:0DB8:0:0:0:0:0:1",
      })
    ),
    "2001:db8::1"
  );
});

test("loopback mode accepts equivalent IPv4-mapped spellings", () => {
  assert.equal(
    proxied(
      proxiedRequest({ ip: "::ffff:203.0.113.5", forwarded: "203.0.113.5" })
    ),
    "203.0.113.5"
  );
});

test("loopback mode rejects a Cloudflare edge address left by failed real-IP", () => {
  /* The regression this package exists for: the marker is correct and exactly
     one apparently valid, non-loopback address was forwarded, but real-IP
     replacement never happened so request.ip is the edge address. Accepting it
     would bucket every customer into a single rate-limit key. */
  assert.throws(
    () =>
      proxied(proxiedRequest({ ip: "198.51.100.1", forwarded: "203.0.113.5" })),
    /does not match/
  );
});

test("loopback mode requires the evidence marker", () => {
  assert.throws(
    () =>
      proxied(
        proxiedRequest({
          ip: "203.0.113.5",
          forwarded: "203.0.113.5",
          evidence: null,
        })
      ),
    /evidence is missing/
  );
  for (const wrong of ["validated", "", "CF-VALIDATED", "cf-validated "]) {
    assert.throws(
      () =>
        proxied(
          proxiedRequest({
            ip: "203.0.113.5",
            forwarded: "203.0.113.5",
            evidence: wrong,
          })
        ),
      /evidence is missing/
    );
  }
});

test("loopback mode requires exactly one usable forwarded client value", () => {
  for (const forwarded of [
    null,
    "",
    "not-an-address",
    "999.999.999.999",
    "203.0.113.5, 198.51.100.2",
  ]) {
    assert.throws(
      () => proxied(proxiedRequest({ ip: "203.0.113.5", forwarded })),
      /evidence is invalid/
    );
  }
});

test("loopback mode requires exactly one forwarded address", () => {
  const headers = {
    [CLIENT_EVIDENCE_HEADER]: CLIENT_EVIDENCE_VALUE,
    [FORWARDED_CLIENT_HEADER]: "203.0.113.5",
  };
  for (const ips of [[], ["203.0.113.5", "198.51.100.2"], undefined]) {
    assert.throws(
      () => proxied(request({ ip: "203.0.113.5", ips, headers })),
      /ambiguous/
    );
  }
});

test("loopback mode rejects a loopback client address", () => {
  for (const address of ["127.0.0.1", "127.0.0.10", "::1"]) {
    assert.throws(
      () => proxied(proxiedRequest({ ip: address, forwarded: address })),
      /was not forwarded/
    );
  }
});

test("loopback mode gains nothing from forged headers on an untrusted peer", () => {
  // Express populates no ips for a peer it does not trust, so a client that
  // supplies the internal headers itself still fails closed.
  const forged = request({
    ip: "198.51.100.1",
    ips: [],
    headers: {
      [CLIENT_EVIDENCE_HEADER]: CLIENT_EVIDENCE_VALUE,
      [FORWARDED_CLIENT_HEADER]: "203.0.113.5",
    },
  });
  assert.throws(() => proxied(forged), /ambiguous/);
});

test("every source-sensitive controller requires an injected resolver", () => {
  /* A default resolver here would let a wiring mistake degrade silently to
     socket-peer addressing in production, collapsing every customer onto the
     reverse-proxy address. Construction must fail loudly instead. */
  const factories = [
    [
      "adminAuth",
      (getClientAddress) =>
        createAdminAuthController({
          authService: {},
          adminUserService: {},
          authConfig: { cookieSecure: false, cookieSameSite: "lax" },
          ...(getClientAddress === undefined ? {} : { getClientAddress }),
        }),
    ],
    [
      "publicOrder",
      (getClientAddress) =>
        createPublicOrderController({
          orderService: {},
          ...(getClientAddress === undefined ? {} : { getClientAddress }),
        }),
    ],
    [
      "trackOrder",
      (getClientAddress) =>
        createTrackOrderController({
          trackOrderService: {},
          ...(getClientAddress === undefined ? {} : { getClientAddress }),
        }),
    ],
  ];

  for (const [name, build] of factories) {
    for (const invalid of [undefined, null, "203.0.113.5", 42, {}]) {
      assert.throws(
        () => build(invalid),
        TypeError,
        `${name} accepted an invalid resolver: ${String(invalid)}`
      );
    }
    assert.ok(
      build(() => "203.0.113.5"),
      `${name} rejected a valid resolver`
    );
  }
});

test("createApp enables proxy trust only for the loopback mode", () => {
  const app = (trustProxyMode) =>
    createApp({
      clientUrl: "http://localhost:5173",
      pool: { query: async () => ({ rowCount: 0, rows: [] }) },
      authConfig: {
        rateLimitHmacKey: "x".repeat(32),
        cookieSecure: false,
        cookieSameSite: "lax",
      },
      imageStorage: {
        initialize() {},
        put() {},
        read() {},
        delete() {},
        exists() {},
      },
      ...(trustProxyMode === undefined ? {} : { trustProxyMode }),
    });

  // Express's own loopback predicate - never true, a hop count, or a CIDR list.
  assert.equal(app("loopback").get("trust proxy"), "loopback");
  assert.equal(app("none").get("trust proxy"), false);
  // An omitted mode must not silently start trusting anything.
  assert.equal(app(undefined).get("trust proxy"), false);
});

test("all four source-sensitive endpoints share one client-address helper", async () => {
  const seen = [];
  const getClientAddress = (request) => {
    seen.push(request);
    return "203.0.113.42";
  };
  const recorded = [];
  const response = () => ({
    statusCode: 0,
    set() {
      return this;
    },
    status(value) {
      this.statusCode = value;
      return this;
    },
    cookie() {
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  });

  const auth = createAdminAuthController({
    authService: {
      async login({ sourceAddress }) {
        recorded.push(["login", sourceAddress]);
        return {
          user: {},
          sessionToken: "t",
          expiresAt: new Date(),
          csrfToken: "c",
        };
      },
    },
    adminUserService: {
      async requestPasswordReset({ sourceAddress }) {
        recorded.push(["forgotPassword", sourceAddress]);
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
    getClientAddress,
  });
  const order = createPublicOrderController({
    orderService: {
      async placeOrder(_input, _key, sourceAddress) {
        recorded.push(["placeOrder", sourceAddress]);
        return { replayed: false };
      },
    },
    getClientAddress,
  });
  const track = createTrackOrderController({
    trackOrderService: {
      async trackOrder(_input, sourceAddress) {
        recorded.push(["trackOrder", sourceAddress]);
        return {};
      },
    },
    getClientAddress,
  });

  const base = { body: {}, get: () => undefined };
  await auth.login({ ...base }, response(), (error) => {
    throw error;
  });
  await auth.forgotPassword({ ...base }, response());
  await order.create({ ...base }, response(), (error) => {
    throw error;
  });
  await track.track({ ...base }, response(), (error) => {
    throw error;
  });

  assert.deepEqual(recorded, [
    ["login", "203.0.113.42"],
    ["forgotPassword", "203.0.113.42"],
    ["placeOrder", "203.0.113.42"],
    ["trackOrder", "203.0.113.42"],
  ]);
  assert.equal(seen.length, 4);
});

test("forgot-password derives the address before its error-swallowing catch", async () => {
  /* The catch inside forgotPassword hides whether an account matched. If the
     address were derived inside it, a validation failure would be swallowed and
     the request accepted with no rate limiting at all. */
  let resetCalled = false;
  const controller = createAdminAuthController({
    authService: {},
    adminUserService: {
      async requestPasswordReset() {
        resetCalled = true;
      },
    },
    authConfig: { cookieSecure: false, cookieSameSite: "lax" },
    getClientAddress: () => {
      throw new Error("Client address is unavailable");
    },
  });
  const recorder = {
    statusCode: 0,
    status() {
      return this;
    },
    json() {
      return this;
    },
  };

  await assert.rejects(
    () =>
      controller.forgotPassword({ body: {}, get: () => undefined }, recorder),
    /Client address is unavailable/
  );
  assert.equal(resetCalled, false);
  assert.equal(recorder.statusCode, 0);
});

test("no mode ever returns a shared placeholder", () => {
  const thrown = [];
  for (const build of [
    () => none(request({ ip: "bad" })),
    () => proxied(proxiedRequest({ ip: "bad", forwarded: "bad" })),
    () =>
      proxied(proxiedRequest({ ip: "203.0.113.5", forwarded: "198.51.100.2" })),
  ]) {
    assert.throws(build, (error) => {
      thrown.push(error);
      // A plain Error, so errorHandler emits the generic response and leaks no
      // proxy topology to the client.
      assert.equal(error.name, "Error");
      assert.equal(error.status, undefined);
      return true;
    });
  }
  assert.equal(thrown.length, 3);
});
