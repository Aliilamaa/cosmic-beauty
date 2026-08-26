import assert from "node:assert/strict";
import test from "node:test";
import { createEmailPayloadCrypto } from "../utils/emailPayloadCrypto.js";

const KEY = Buffer.alloc(32, 9).toString("base64");

test("email payload encryption uses authenticated versioned ciphertext", () => {
  const crypto = createEmailPayloadCrypto(KEY);
  const context = {
    deliveryId: "00000000-0000-4000-8000-000000000001",
    templateKey: "admin-password-reset-v1",
  };
  const payload = {
    recipientEmail: "synthetic@example.test",
    templateData: { actionUrl: "https://example.test/#token=synthetic" },
  };
  const encrypted = crypto.encrypt(payload, context);
  assert.equal(encrypted.iv.length, 12);
  assert.equal(encrypted.authTag.length, 16);
  assert.equal(encrypted.payloadVersion, 1);
  assert.deepEqual(crypto.decrypt(encrypted, context), payload);

  const tampered = {
    ...encrypted,
    ciphertext: Buffer.from(encrypted.ciphertext),
  };
  tampered.ciphertext[0] ^= 1;
  assert.throws(() => crypto.decrypt(tampered, context));
  assert.throws(() =>
    crypto.decrypt(encrypted, { ...context, templateKey: "different-v1" })
  );
});

test("email payload keys and recipient fingerprints are deterministic and safe", () => {
  assert.throws(() => createEmailPayloadCrypto("not-base64"), /invalid/);
  const crypto = createEmailPayloadCrypto(KEY);
  assert.equal(
    crypto.fingerprint("USER@EXAMPLE.TEST"),
    crypto.fingerprint("user@example.test")
  );
  assert.equal(crypto.fingerprint("user@example.test").length, 64);
  assert.equal(crypto.deduplicationKey("event/1").length, 64);
  assert.notEqual(
    crypto.fingerprint("user@example.test"),
    crypto.deduplicationKey("user@example.test")
  );
});
