import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import AdminLoginPage from "../pages/AdminLoginPage.jsx";
import AdminUsersPage from "../pages/AdminUsersPage.jsx";
import ForgotPasswordPage from "../pages/ForgotPasswordPage.jsx";
import * as authApi from "../services/authApi.js";
import * as usersApi from "../services/adminUsersApi.js";

vi.mock("../services/authApi.js", () => ({
  forgotPassword: vi.fn(),
}));

vi.mock("../services/adminUsersApi.js", () => ({
  getUsers: vi.fn(),
  createUser: vi.fn(),
  changeUserRole: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  sendSetupEmail: vi.fn(),
  sendResetEmail: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  usersApi.getUsers.mockResolvedValue({ users: [] });
});

it("submits the shared Admin login with username and password", async () => {
  const user = userEvent.setup();
  const login = vi.fn().mockResolvedValue(undefined);
  render(
    <AuthContext.Provider value={{ user: null, loading: false, login }}>
      <MemoryRouter>
        <AdminLoginPage />
      </MemoryRouter>
    </AuthContext.Provider>
  );
  await user.type(screen.getByLabelText("Username"), "team.member");
  await user.type(screen.getByLabelText("Password"), "synthetic password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() =>
    expect(login).toHaveBeenCalledWith({
      username: "team.member",
      password: "synthetic password",
    })
  );
  expect(
    screen.getByRole("link", { name: "Forgot password?" })
  ).toHaveAttribute("href", "/admin/forgot-password");
});

it("shows the generic forgot-password response", async () => {
  const user = userEvent.setup();
  authApi.forgotPassword.mockResolvedValue({
    message:
      "If an active account matches that email, a password reset email will be sent.",
  });
  render(
    <MemoryRouter>
      <ForgotPasswordPage />
    </MemoryRouter>
  );
  await user.type(screen.getByLabelText("Email"), "person@example.test");
  await user.click(screen.getByRole("button", { name: "Email reset link" }));
  await waitFor(() =>
    expect(authApi.forgotPassword).toHaveBeenCalledWith("person@example.test")
  );
  expect(
    screen.getByText(/if an active account matches that email/i)
  ).toBeInTheDocument();
});

it("creates users with usernames and reports queued setup email without a URL", async () => {
  const user = userEvent.setup();
  usersApi.createUser.mockResolvedValue({
    user: { id: "created-user" },
    message: "Account created and setup email queued.",
  });
  render(<AdminUsersPage />);
  await user.type(screen.getByLabelText("Name"), "Synthetic Staff");
  await user.type(screen.getByLabelText("Email"), "staff@example.test");
  await user.type(screen.getByLabelText("Username"), "synthetic.staff");
  await user.click(
    screen.getByRole("button", { name: "Create user and send setup email" })
  );
  await waitFor(() =>
    expect(usersApi.createUser).toHaveBeenCalledWith({
      name: "Synthetic Staff",
      username: "synthetic.staff",
      email: "staff@example.test",
      role: "staff",
    })
  );
  expect(
    screen.getByText("Account created and setup email queued.")
  ).toBeInTheDocument();
  expect(screen.queryByText(/one-time link/i)).not.toBeInTheDocument();
});

it("sends an Admin-triggered reset email and renders its queue result", async () => {
  const user = userEvent.setup();
  usersApi.getUsers.mockResolvedValue({
    users: [
      {
        id: "staff-user",
        name: "Synthetic Staff",
        username: "synthetic.staff",
        email: "staff@example.test",
        role: "staff",
        isActive: true,
        passwordSetAt: "2026-08-26T00:00:00.000Z",
        createdAt: "2026-08-26T00:00:00.000Z",
      },
    ],
  });
  usersApi.sendResetEmail.mockResolvedValue({
    message: "Password reset email queued.",
  });
  render(<AdminUsersPage />);
  const reset = await screen.findByRole("button", { name: "Send reset email" });
  await user.click(reset);
  await waitFor(() =>
    expect(usersApi.sendResetEmail).toHaveBeenCalledWith("staff-user")
  );
  expect(screen.getByText("Password reset email queued.")).toBeInTheDocument();
});
