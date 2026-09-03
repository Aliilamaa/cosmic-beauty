import assert from "node:assert/strict";
import test from "node:test";
import {
  isForbiddenAddress,
  validateRemoteImageUrl,
} from "../utils/remoteImageDownloader.js";

test("remote image policy rejects local, private, metadata, reserved, and mapped addresses", () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "192.0.2.1",
    "2001:db8::1",
  ])
    assert.equal(isForbiddenAddress(address), true, address);
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])
    assert.equal(isForbiddenAddress(address), false, address);
});

test("remote image URL policy allows public HTTP(S) and rejects unsafe schemes and hosts", () => {
  assert.equal(
    validateRemoteImageUrl("https://images.example.com/a.jpg#x").href,
    "https://images.example.com/a.jpg"
  );
  for (const url of [
    "file:///tmp/a.jpg",
    "http://localhost/a.jpg",
    "http://service.internal/a.jpg",
    "http://127.0.0.1/a.jpg",
    "https://user:pass@example.com/a.jpg",
  ])
    assert.throws(() => validateRemoteImageUrl(url));
  assert.throws(
    () =>
      validateRemoteImageUrl(
        "http://example.com/a.jpg",
        new URL("https://example.com/start")
      ),
    /downgrade/i
  );
});
