import { describe, expect, it } from "vitest";
import {
  normalizeUsername,
  usernameValidationError,
} from "../utils/username.js";

describe("client username contract", () => {
  it("normalizes exactly like Gate 1", () => {
    expect(normalizeUsername("  Team.Member  ")).toBe("team.member");
  });

  it.each(["ali", "staff.01", "beauty_team", "manager-2"])(
    "accepts %s",
    (username) => expect(usernameValidationError(username)).toBe("")
  );

  it.each(["ab", "a".repeat(33), ".staff", "staff_", "bad..name", "non ascii"])(
    "rejects malformed username %s",
    (username) => {
      expect(usernameValidationError(username)).toMatch(/3 to 32/);
    }
  );

  it.each(["admin", "root", "support", "cosmic.beauty"])(
    "rejects reserved username %s",
    (username) => expect(usernameValidationError(username)).toMatch(/reserved/)
  );
});
