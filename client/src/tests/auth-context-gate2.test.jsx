import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthProvider } from "../context/AuthContext.jsx";
import { useAuth } from "../hooks/useAuth.js";
import * as authApi from "../services/authApi.js";

vi.mock("../services/authApi.js", () => ({
  restoreSession: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  clearLocalSession: vi.fn(),
}));

function SessionProbe() {
  const { user, loading, requireReauthentication } = useAuth();
  if (loading) return <p>Loading</p>;
  return (
    <div>
      <p>{user ? user.username : "Signed out"}</p>
      <button type="button" onClick={requireReauthentication}>
        Require reauthentication
      </button>
    </div>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  authApi.restoreSession.mockResolvedValue({ username: "current.admin" });
});

it("clears the AuthContext user and local CSRF state without logout", async () => {
  const user = userEvent.setup();
  render(
    <AuthProvider>
      <SessionProbe />
    </AuthProvider>
  );
  expect(await screen.findByText("current.admin")).toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Require reauthentication" })
  );
  expect(screen.getByText("Signed out")).toBeInTheDocument();
  expect(authApi.clearLocalSession).toHaveBeenCalledTimes(1);
  expect(authApi.logout).not.toHaveBeenCalled();
});
