import assert from "node:assert/strict";
import test from "node:test";
import { authorizeRoles } from "../middleware/authorizeRoles.js";

test("Admin-only middleware accepts Admin and rejects Staff", () => {
  const middleware = authorizeRoles("admin");
  let adminError;
  middleware({ adminUser: { role: "admin" } }, {}, (error) => {
    adminError = error;
  });
  assert.equal(adminError, undefined);
  let staffError;
  middleware({ adminUser: { role: "staff" } }, {}, (error) => {
    staffError = error;
  });
  assert.equal(staffError.status, 403);
});
