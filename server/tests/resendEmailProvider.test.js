import assert from "node:assert/strict";
import test from "node:test";
import { createResendEmailProvider } from "../services/resendEmailProvider.js";

const CONFIG = {
  apiKey: "synthetic-api-key",
  fromName: "Cosmic Beauty",
  fromAddress: "notifications@example.test",
  replyToAddress: "support@example.test",
  webhookSigningSecret: "synthetic-webhook-secret",
};

test("Resend provider sends the exact safe contract and idempotency key", async () => {
  let request;
  const provider = createResendEmailProvider({
    ...CONFIG,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ id: "provider-message" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    resendClient: { webhooks: { verify: () => ({}) } },
  });
  assert.deepEqual(
    await provider.send({
      to: "recipient@example.test",
      subject: "Synthetic subject",
      html: "<p>Synthetic</p>",
      text: "Synthetic",
      idempotencyKey: "email/synthetic-delivery",
    }),
    { providerMessageId: "provider-message" }
  );
  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(
    request.options.headers["Idempotency-Key"],
    "email/synthetic-delivery"
  );
  assert.equal(
    request.options.headers.Authorization,
    "Bearer synthetic-api-key"
  );
  assert.deepEqual(JSON.parse(request.options.body), {
    from: "Cosmic Beauty <notifications@example.test>",
    to: ["recipient@example.test"],
    reply_to: "support@example.test",
    subject: "Synthetic subject",
    html: "<p>Synthetic</p>",
    text: "Synthetic",
  });
});

test("Resend provider classifies retryable and permanent errors without details", async () => {
  for (const [status, name, retryable] of [
    [429, "rate_limit_exceeded", true],
    [503, "internal_server_error", true],
    [422, "invalid_from_address", false],
  ]) {
    const provider = createResendEmailProvider({
      ...CONFIG,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ name, message: "private provider detail" }),
          { status, headers: { "Content-Type": "application/json" } }
        ),
      resendClient: { webhooks: { verify: () => ({}) } },
    });
    await assert.rejects(
      provider.send({
        to: "recipient@example.test",
        subject: "Synthetic",
        html: "Synthetic",
        text: "Synthetic",
        idempotencyKey: "email/synthetic",
      }),
      (error) => {
        assert.equal(error.retryable, retryable);
        assert.equal(error.code, name);
        assert.doesNotMatch(error.message, /private|recipient|example/i);
        return true;
      }
    );
  }
});

test("Resend provider bounds timeouts and delegates signed webhook verification", async () => {
  let verified;
  const provider = createResendEmailProvider({
    ...CONFIG,
    timeoutMilliseconds: 5,
    fetchImpl: async (_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    resendClient: {
      webhooks: {
        verify(input) {
          verified = input;
          return { type: "email.sent" };
        },
      },
    },
  });
  await assert.rejects(
    provider.send({
      to: "recipient@example.test",
      subject: "Synthetic",
      html: "Synthetic",
      text: "Synthetic",
      idempotencyKey: "email/synthetic",
    }),
    (error) => error.category === "timeout" && error.retryable
  );
  assert.deepEqual(
    provider.verifyWebhook({
      payload: "{}",
      eventId: "event-id",
      timestamp: "123",
      signature: "signature",
    }),
    { type: "email.sent" }
  );
  assert.deepEqual(verified, {
    payload: "{}",
    headers: { id: "event-id", timestamp: "123", signature: "signature" },
    webhookSecret: "synthetic-webhook-secret",
  });
});

test("Resend provider rejects header injection before network access", async () => {
  let fetched = false;
  const provider = createResendEmailProvider({
    ...CONFIG,
    fetchImpl: async () => {
      fetched = true;
    },
    resendClient: { webhooks: { verify: () => ({}) } },
  });
  await assert.rejects(
    provider.send({
      to: "recipient@example.test\nBcc:other@example.test",
      subject: "Synthetic",
      html: "Synthetic",
      text: "Synthetic",
      idempotencyKey: "email/synthetic",
    }),
    /invalid/
  );
  assert.equal(fetched, false);
});
// ---------------------------------------------------------------------------
// INFRA-1c: transient retry classification, absolute deadline, bounded body.
// ---------------------------------------------------------------------------

function build(fetchImpl, timeoutMilliseconds = 10_000) {
  return createResendEmailProvider({
    ...CONFIG,
    timeoutMilliseconds,
    fetchImpl,
    resendClient: { webhooks: { verify: () => ({}) } },
  });
}

function send(provider, idempotencyKey = "email/synthetic") {
  return provider.send({
    to: "recipient@example.test",
    subject: "Synthetic",
    html: "Synthetic",
    text: "Synthetic",
    idempotencyKey,
  });
}

// A response shaped like the parts the provider is allowed to touch. text() and
// json() throw so any unbounded read would fail the test loudly.
function fakeResponse({ status = 200, headers = {}, body = null }) {
  const lookup = new Map(
    Object.entries(headers).map(([key, value]) => [
      key.toLowerCase(),
      String(value),
    ])
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lookup.get(name.toLowerCase()) ?? null },
    body,
    text() {
      throw new Error("response.text() must never be called");
    },
    json() {
      throw new Error("response.json() must never be called");
    },
  };
}

function streamResponse(status, stream, headers = {}) {
  return new Response(stream, { status, headers });
}

function erroringStream() {
  return new ReadableStream({
    start(controller) {
      controller.error(new Error("socket hang up"));
    },
  });
}

function stallingStream() {
  return new ReadableStream({ start() {} });
}

function countingChunkStream(chunkSize, chunkCount, counter) {
  return new ReadableStream({
    pull(controller) {
      if (counter.emitted >= chunkCount) {
        controller.close();
        return;
      }
      counter.emitted += 1;
      controller.enqueue(new Uint8Array(chunkSize));
    },
  });
}

async function withEventLoopHeld(run) {
  const hold = setInterval(() => {}, 5);
  try {
    return await run();
  } finally {
    clearInterval(hold);
  }
}

function codedError(
  code,
  { nested = false, message = "transport failed" } = {}
) {
  const error = new Error(message);
  if (nested) {
    const cause = new Error("inner transport failure");
    cause.code = code;
    error.cause = cause;
  } else {
    error.code = code;
  }
  return error;
}

test("ordinary transport failures are transient, not permanent", async () => {
  for (const code of ["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "EPIPE"]) {
    await assert.rejects(
      send(
        build(async () => {
          throw codedError(code);
        })
      ),
      (error) => {
        assert.equal(error.category, "network");
        assert.equal(error.retryable, true);
        return true;
      }
    );
  }
});

test("an unrecognized transport failure still retries", async () => {
  await assert.rejects(
    send(
      build(async () => {
        throw codedError("E_SOMETHING_NEW");
      })
    ),
    (error) => error.category === "network" && error.retryable
  );
});

test("recognized certificate failures are terminal and sanitized", async () => {
  const cases = [
    ["CERT_HAS_EXPIRED", false],
    ["ERR_TLS_CERT_ALTNAME_INVALID", false],
    ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", true],
    ["SELF_SIGNED_CERT_IN_CHAIN", true],
  ];
  for (const [code, nested] of cases) {
    await assert.rejects(
      send(
        build(async () => {
          throw codedError(code, {
            nested,
            message:
              "unable to verify the first certificate for api.resend.com",
          });
        })
      ),
      (error) => {
        assert.equal(error.category, "provider_configuration");
        assert.equal(error.code, "tls_certificate_invalid");
        assert.equal(error.retryable, false);
        // No raw OpenSSL code, message, host or cause may escape.
        const exposed = JSON.stringify({
          message: error.message,
          category: error.category,
          code: error.code,
          cause: error.cause ?? null,
        });
        assert.doesNotMatch(
          exposed,
          /CERT_HAS_EXPIRED|ALTNAME|UNABLE_TO_|SELF_SIGNED|resend\.com|unable to verify/i
        );
        return true;
      }
    );
  }
});

test("a body stream transport failure retries even behind a permanent status", async () => {
  // Without provider-code evidence the status cannot be corroborated, so this
  // must not be mistaken for a known permanent failure.
  for (const status of [200, 401, 409]) {
    await assert.rejects(
      send(build(async () => streamResponse(status, erroringStream()))),
      (error) => {
        assert.equal(error.category, "network");
        assert.equal(error.retryable, true);
        return true;
      }
    );
  }
});

test("one absolute deadline covers a fetch that never settles", async () => {
  await withEventLoopHeld(() =>
    assert.rejects(
      send(build(() => new Promise(() => {}), 20)),
      (error) => error.category === "timeout" && error.retryable
    )
  );
});

test("a fetch ignoring the AbortSignal cannot hang the operation", async () => {
  const started = Date.now();
  await withEventLoopHeld(() =>
    assert.rejects(
      // Never observes signal, never settles.
      send(build(() => new Promise(() => {}), 20)),
      (error) => error.category === "timeout"
    )
  );
  assert.ok(Date.now() - started < 2000);
});

test("the deadline spans body consumption, as one window not two", async () => {
  const started = Date.now();
  await withEventLoopHeld(() =>
    assert.rejects(
      send(
        build(async () => {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return streamResponse(200, stallingStream());
        }, 120)
      ),
      (error) => error.category === "timeout" && error.retryable
    )
  );
  const elapsed = Date.now() - started;
  // A second window would push this past 180ms.
  assert.ok(elapsed < 180, `elapsed ${elapsed}ms suggests a second window`);
});

test("a late resolution after the deadline cannot become success", async () => {
  let resolveLate;
  const provider = build(
    () =>
      new Promise((resolve) => {
        resolveLate = resolve;
      }),
    20
  );
  await withEventLoopHeld(() =>
    assert.rejects(send(provider), (error) => error.category === "timeout")
  );
  resolveLate(new Response(JSON.stringify({ id: "late" }), { status: 200 }));
  await new Promise((resolve) => setTimeout(resolve, 20));
});

test("a late rejection after the deadline is observed", async () => {
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", listener);
  try {
    let rejectLate;
    const provider = build(
      () =>
        new Promise((_resolve, reject) => {
          rejectLate = reject;
        }),
      20
    );
    await withEventLoopHeld(() =>
      assert.rejects(send(provider), (error) => error.category === "timeout")
    );
    rejectLate(new Error("late transport failure"));
    await new Promise((resolve) => setTimeout(resolve, 40));
  } finally {
    process.off("unhandledRejection", listener);
  }
  assert.deepEqual(unhandled, []);
});

test("success cannot be returned once the absolute deadline has passed", async () => {
  // Everything resolves in microtasks, so the timer callback has not run; only
  // the monotonic check can catch this.
  const provider = build(
    async () =>
      fakeResponse({
        status: 200,
        body: null,
      }),
    0
  );
  await assert.rejects(send(provider), (error) => {
    assert.ok(["timeout", "provider_unavailable"].includes(error.category));
    assert.equal(error.retryable, true);
    return true;
  });
});

test("an oversized Content-Length is rejected without consuming the body", async () => {
  // Consuming this body at all is a test failure, and the cap must be applied
  // from the header alone.
  let cancelled = false;
  const body = {
    locked: false,
    getReader() {
      throw new Error("body must not be consumed");
    },
    cancel: async () => {
      cancelled = true;
    },
  };
  await assert.rejects(
    send(
      build(async () =>
        fakeResponse({
          status: 200,
          headers: { "content-length": String(70 * 1024) },
          body,
        })
      )
    ),
    (error) => {
      assert.equal(error.code, "provider_response_too_large");
      assert.equal(error.retryable, true);
      return true;
    }
  );
  // Never read, and still released.
  assert.equal(cancelled, true);
});

test("a chunked body is cut off at 64 KiB and never drained", async () => {
  const counter = { emitted: 0 };
  await assert.rejects(
    send(
      build(async () =>
        streamResponse(200, countingChunkStream(16 * 1024, 400, counter))
      )
    ),
    (error) => {
      assert.equal(error.code, "provider_response_too_large");
      assert.equal(error.retryable, true);
      return true;
    }
  );
  /* 4 chunks fill the cap and the 5th would cross it, which ends the read.
     Reaching provider_response_too_large is itself the proof that the break
     happened before the chunk was appended, so the accumulator never exceeded
     64 KiB; anything the stream pre-pulled sits in its own internal queue, not
     in ours. What matters here is that the remaining chunks are abandoned
     rather than drained. */
  assert.ok(
    counter.emitted < 20,
    `stream was drained: ${counter.emitted} of 400 chunks pulled`
  );
});

test("an oversized non-2xx body preserves its status classification", async () => {
  const counter = { emitted: 0 };
  await assert.rejects(
    send(
      build(async () =>
        streamResponse(401, countingChunkStream(16 * 1024, 400, counter))
      )
    ),
    (error) => {
      assert.equal(error.retryable, false);
      assert.equal(error.category, "provider_rejected");
      return true;
    }
  );
  assert.ok(counter.emitted <= 6);
});

test("a null body is treated as empty and never read through text or json", async () => {
  await assert.rejects(
    send(build(async () => fakeResponse({ status: 200, body: null }))),
    (error) => {
      assert.equal(error.code, "invalid_provider_response");
      assert.equal(error.retryable, true);
      return true;
    }
  );
  // Non-2xx with no body keeps its own status classification.
  await assert.rejects(
    send(build(async () => fakeResponse({ status: 401, body: null }))),
    (error) =>
      error.retryable === false && error.category === "provider_rejected"
  );
});

test("a 2xx body that cannot prove success is retryable", async () => {
  const bodies = [
    "not json at all",
    "",
    JSON.stringify({}),
    JSON.stringify({ id: "" }),
  ];
  for (const payload of bodies) {
    await assert.rejects(
      send(build(async () => streamResponse(200, payload))),
      (error) => {
        assert.equal(error.code, "invalid_provider_response");
        assert.equal(error.category, "provider_unavailable");
        assert.equal(error.retryable, true);
        return true;
      }
    );
  }
});

test("a malformed error body never erases a known HTTP status", async () => {
  const cases = [
    [401, false],
    [429, true],
    [503, true],
    [408, true],
  ];
  for (const [status, retryable] of cases) {
    for (const payload of ["<html>gateway</html>", "", "{"]) {
      await assert.rejects(
        send(build(async () => streamResponse(status, payload))),
        (error) => {
          assert.equal(
            error.retryable,
            retryable,
            `status ${status} body ${JSON.stringify(payload)}`
          );
          assert.equal(error.code, null);
          return true;
        }
      );
    }
  }
});

test("HTTP 409 is classified by provider code, never by status alone", async () => {
  const cases = [
    ["concurrent_idempotent_requests", true],
    ["invalid_idempotent_request", false],
    ["some_unknown_conflict", false],
  ];
  for (const [name, retryable] of cases) {
    await assert.rejects(
      send(build(async () => streamResponse(409, JSON.stringify({ name })))),
      (error) => {
        assert.equal(error.retryable, retryable, name);
        assert.equal(error.code, name);
        return true;
      }
    );
  }
  // A 409 whose body was consumed but carries no code fails closed.
  await assert.rejects(
    send(build(async () => streamResponse(409, JSON.stringify({})))),
    (error) => error.retryable === false && error.code === null
  );
});

test("invalid_idempotent_request stays terminal on any status", async () => {
  for (const status of [409, 429, 503]) {
    await assert.rejects(
      send(
        build(async () =>
          streamResponse(
            status,
            JSON.stringify({ name: "invalid_idempotent_request" })
          )
        )
      ),
      (error) => error.retryable === false
    );
  }
});

test("status classification matches the approved table", async () => {
  const cases = [
    [408, true],
    [429, true],
    [500, true],
    [503, true],
    [400, false],
    [401, false],
    [403, false],
    [404, false],
    [422, false],
  ];
  for (const [status, retryable] of cases) {
    await assert.rejects(
      send(build(async () => streamResponse(status, JSON.stringify({})))),
      (error) => {
        assert.equal(error.retryable, retryable, `status ${status}`);
        return true;
      }
    );
  }
});

test("a retryable provider code still lifts a non-retryable status", async () => {
  await assert.rejects(
    send(
      build(async () =>
        streamResponse(400, JSON.stringify({ name: "application_error" }))
      )
    ),
    (error) => error.retryable === true
  );
});

test("the same idempotency key is sent on every attempt", async () => {
  const seen = [];
  const provider = build(async (_url, options) => {
    seen.push(options.headers["Idempotency-Key"]);
    if (seen.length === 1) throw codedError("ECONNRESET");
    return streamResponse(200, JSON.stringify({ id: "provider-message" }));
  });
  await assert.rejects(
    send(provider, "email/stable-key"),
    (error) => error.category === "network" && error.retryable
  );
  assert.deepEqual(await send(provider, "email/stable-key"), {
    providerMessageId: "provider-message",
  });
  assert.deepEqual(seen, ["email/stable-key", "email/stable-key"]);
});

test("no failure exposes provider body, secrets, recipient or endpoint", async () => {
  const secretBody = JSON.stringify({
    name: "validation_error",
    message: "recipient@example.test rejected by synthetic-api-key",
  });
  const builders = [
    async () => streamResponse(422, secretBody),
    async () => streamResponse(200, secretBody),
    async () => {
      throw codedError("CERT_HAS_EXPIRED");
    },
    async () => {
      throw codedError("ECONNRESET");
    },
  ];
  for (const fetchImpl of builders) {
    await assert.rejects(send(build(fetchImpl)), (error) => {
      const exposed = JSON.stringify({
        message: error.message,
        category: error.category,
        code: error.code,
        cause: error.cause ?? null,
        stack: null,
      });
      assert.doesNotMatch(exposed, /synthetic-api-key/);
      assert.doesNotMatch(exposed, /recipient@example\.test/);
      assert.doesNotMatch(exposed, /api\.resend\.com/);
      assert.doesNotMatch(exposed, /rejected by/);
      assert.equal(
        error.message,
        "Transactional email provider request failed"
      );
      return true;
    });
  }
});
