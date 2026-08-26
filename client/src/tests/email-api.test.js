import { beforeEach, expect, it, vi } from "vitest";
import { forgotPassword } from "../services/authApi.js";
import { sendResetEmail, sendSetupEmail } from "../services/adminUsersApi.js";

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

it("uses URL-free Admin setup and reset email endpoints", async () => {
  await sendSetupEmail("user-id");
  await sendResetEmail("user-id");
  expect(globalThis.fetch.mock.calls.map(([url]) => url)).toEqual([
    expect.stringMatching(/\/api\/admin\/users\/user-id\/setup-email$/),
    expect.stringMatching(/\/api\/admin\/users\/user-id\/reset-email$/),
  ]);
});
