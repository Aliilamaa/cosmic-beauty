import { beforeEach, expect, it, vi } from "vitest";
import { forgotPassword } from "../services/authApi.js";
import {
  changeUsername,
  sendResetEmail,
  setStaffPassword,
} from "../services/adminUsersApi.js";
import { clearLocalSession } from "../services/authApi.js";
import { setCsrfToken } from "../services/api.js";

beforeEach(() => {
  globalThis.fetch = vi.fn().mockImplementation(
    async () =>
      new Response(JSON.stringify({ message: "Synthetic queued result" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
  );
});

it("uses the public forgot-password JSON contract", async () => {
  await forgotPassword("person@example.test");
  const [url, options] = globalThis.fetch.mock.calls[0];
  expect(url).toMatch(/\/api\/admin\/auth\/forgot-password$/);
  expect(options.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({ email: "person@example.test" });
});

it("uses direct Staff password and reset-email endpoints", async () => {
  await setStaffPassword("user-id", {
    password: "ValidPassword123",
    confirmPassword: "ValidPassword123",
  });
  await sendResetEmail("user-id");
  expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual([
    expect.stringMatching(/\/api\/admin\/users\/user-id\/password$/),
    expect.stringMatching(/\/api\/admin\/users\/user-id\/reset-email$/),
  ]);
  expect(globalThis.fetch.mock.calls[0][1].method).toBe("PATCH");
});

it("uses the optimistic username update contract", async () => {
  await changeUsername("user-id", "new.name", "old.name");
  const [url, options] = globalThis.fetch.mock.calls[0];
  expect(url).toMatch(/\/api\/admin\/users\/user-id\/username$/);
  expect(options.method).toBe("PATCH");
  expect(JSON.parse(options.body)).toEqual({
    username: "new.name",
    currentUsername: "old.name",
  });
});

it("clears the in-memory CSRF token without a logout request", async () => {
  setCsrfToken("synthetic-csrf-token");
  clearLocalSession();
  await sendResetEmail("user-id");
  const [, options] = globalThis.fetch.mock.calls[0];
  expect(options.headers.get("X-CSRF-Token")).toBeNull();
});
