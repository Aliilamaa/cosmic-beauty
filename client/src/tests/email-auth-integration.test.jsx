import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import { ToastProvider } from "../context/ToastContext.jsx";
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
  changeUsername: vi.fn(),
  changeUserRole: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  setStaffPassword: vi.fn(),
  sendResetEmail: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  usersApi.getUsers.mockResolvedValue({ users: [] });
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const activeStaff = (overrides = {}) => ({
  id: "staff-user",
  name: "Synthetic Staff",
  username: "synthetic.staff",
  email: "staff@example.test",
  role: "staff",
  isActive: true,
  passwordSetAt: "2026-08-26T00:00:00.000Z",
  createdAt: "2026-08-26T00:00:00.000Z",
  latestPasswordEmail: null,
  ...overrides,
});

function renderAdminUsers() {
  return render(
    <AuthContext.Provider
      value={{ requireReauthentication: vi.fn(), user: { role: "admin" } }}
    >
      <MemoryRouter>
        <ToastProvider>
          <AdminUsersPage />
        </ToastProvider>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

async function openCreateStaff(user) {
  const trigger = screen.getByRole("button", { name: "Create Staff" });
  await waitFor(() => expect(trigger).toBeEnabled());
  await user.click(trigger);
  return screen.getByRole("dialog", { name: "Create Staff" });
}

async function openUserActions(user, name) {
  const trigger = await screen.findByRole("button", {
    name: `Actions for ${name}`,
  });
  await user.click(trigger);
  return {
    trigger,
    menu: screen.getByRole("menu", { name: `Actions for ${name}` }),
  };
}

async function chooseUserAction(user, name, action) {
  const { trigger, menu } = await openUserActions(user, name);
  await user.click(within(menu).getByRole("menuitem", { name: action }));
  return trigger;
}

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
  const status = screen.getByRole("status");
  expect(status).toHaveAttribute("aria-live", "polite");
  expect(status).toHaveAttribute("aria-atomic", "true");
  expect(status).toHaveTextContent(/if an active account matches that email/i);
});

it("prevents duplicate forgot-password requests and restores email focus after failure", async () => {
  const user = userEvent.setup();
  const request = deferred();
  authApi.forgotPassword.mockReturnValue(request.promise);
  render(
    <MemoryRouter>
      <ForgotPasswordPage />
    </MemoryRouter>
  );
  const email = screen.getByLabelText("Email");
  const submit = screen.getByRole("button", { name: "Email reset link" });
  await user.type(email, "person@example.test");
  await user.click(submit);
  expect(submit).toBeDisabled();
  expect(email).toBeDisabled();
  expect(submit.closest("form")).toHaveAttribute("aria-busy", "true");
  await user.click(submit);
  expect(authApi.forgotPassword).toHaveBeenCalledTimes(1);
  request.reject(new Error("The request could not be completed."));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("The request could not be completed.");
  expect(email).toHaveValue("person@example.test");
  await waitFor(() => expect(email).toHaveFocus());
});

it("creates active Staff with direct credentials", async () => {
  const user = userEvent.setup();
  usersApi.createUser.mockResolvedValue({
    user: { id: "created-user" },
    message: "Staff account created.",
  });
  renderAdminUsers();
  const dialog = await openCreateStaff(user);
  await user.type(within(dialog).getByLabelText("Name"), "Synthetic Staff");
  await user.type(within(dialog).getByLabelText("Email"), "staff@example.test");
  await user.type(within(dialog).getByLabelText("Username"), "synthetic.staff");
  await user.type(
    within(dialog).getByLabelText("Password"),
    "ValidPassword123"
  );
  await user.type(
    within(dialog).getByLabelText("Confirm Password"),
    "ValidPassword123"
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Create Staff" })
  );
  await waitFor(() =>
    expect(usersApi.createUser).toHaveBeenCalledWith({
      name: "Synthetic Staff",
      username: "synthetic.staff",
      email: "staff@example.test",
      password: "ValidPassword123",
      confirmPassword: "ValidPassword123",
    })
  );
  expect(screen.getByText("Staff account created.")).toBeInTheDocument();
  expect(screen.queryByText(/one-time link/i)).not.toBeInTheDocument();
});

it("preserves direct-creation input when password confirmation fails", async () => {
  const user = userEvent.setup();
  renderAdminUsers();
  const dialog = await openCreateStaff(user);
  await user.type(within(dialog).getByLabelText("Name"), "Synthetic Staff");
  await user.type(within(dialog).getByLabelText("Email"), "staff@example.test");
  await user.type(within(dialog).getByLabelText("Username"), "synthetic.staff");
  await user.type(
    within(dialog).getByLabelText("Password"),
    "ValidPassword123"
  );
  await user.type(
    within(dialog).getByLabelText("Confirm Password"),
    "DifferentPass123"
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Create Staff" })
  );
  expect(
    await screen.findByText("Password and confirmation must match")
  ).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Name")).toHaveValue("Synthetic Staff");
  expect(usersApi.createUser).not.toHaveBeenCalled();
});

it("sets a pending Staff password and exposes no Admin lifecycle action", async () => {
  const user = userEvent.setup();
  const pendingStaff = activeStaff({
    id: "pending-staff",
    name: "Pending Staff",
    passwordSetAt: null,
    isActive: false,
  });
  const admin = activeStaff({
    id: "owner-admin",
    name: "Owner Admin",
    role: "admin",
  });
  usersApi.getUsers
    .mockResolvedValueOnce({ users: [pendingStaff, admin] })
    .mockResolvedValue({
      users: [
        {
          ...pendingStaff,
          passwordSetAt: "2026-08-29T00:00:00.000Z",
          isActive: true,
        },
        admin,
      ],
    });
  usersApi.setStaffPassword.mockResolvedValue({
    message: "Staff password set and account activated.",
  });
  renderAdminUsers();
  expect(await screen.findByText("Password required")).toBeInTheDocument();
  const { menu: adminMenu } = await openUserActions(user, "Owner Admin");
  expect(
    within(adminMenu).queryByRole("menuitem", { name: "Deactivate" })
  ).toBeNull();
  expect(
    within(adminMenu).queryByRole("menuitem", { name: "Reactivate" })
  ).toBeNull();
  expect(
    within(adminMenu).queryByRole("menuitem", { name: "Delete" })
  ).toBeNull();
  await user.keyboard("{Escape}");
  await chooseUserAction(user, "Pending Staff", "Set password");
  const passwordDialog = screen.getByRole("dialog", {
    name: "Set password for Pending Staff",
  });
  await user.type(
    within(passwordDialog).getByLabelText("Password for Pending Staff"),
    "ValidPassword123"
  );
  await user.type(
    within(passwordDialog).getByLabelText("Confirm password for Pending Staff"),
    "ValidPassword123"
  );
  await user.click(
    within(passwordDialog).getByRole("button", { name: "Save password" })
  );
  await waitFor(() =>
    expect(usersApi.setStaffPassword).toHaveBeenCalledWith("pending-staff", {
      password: "ValidPassword123",
      confirmPassword: "ValidPassword123",
    })
  );
  expect(
    await screen.findByText("Staff password set and account activated.")
  ).toBeInTheDocument();
});

it("sends an Admin-triggered reset email and renders its queue result", async () => {
  const user = userEvent.setup();
  usersApi.getUsers.mockResolvedValue({
    users: [activeStaff()],
  });
  usersApi.sendResetEmail.mockResolvedValue({
    message: "Password reset email queued.",
  });
  renderAdminUsers();
  const reset = await chooseUserAction(
    user,
    "Synthetic Staff",
    "Send reset email"
  );
  await waitFor(() =>
    expect(usersApi.sendResetEmail).toHaveBeenCalledWith("staff-user")
  );
  expect(screen.getByText("Password reset email queued.")).toBeInTheDocument();
  await waitFor(() => expect(reset).toHaveFocus());
});

it("shows loading, empty, initial error and Retry without false empty content", async () => {
  const user = userEvent.setup();
  const initial = deferred();
  usersApi.getUsers.mockReturnValueOnce(initial.promise).mockResolvedValue({
    users: [],
  });
  renderAdminUsers();
  expect(screen.getByText("Loading users…")).toBeInTheDocument();
  expect(
    screen.queryByText("No Admin or Staff users are available.")
  ).not.toBeInTheDocument();
  initial.reject(new Error("Users could not be loaded."));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Users could not be loaded."
  );
  expect(
    screen.queryByText("No Admin or Staff users are available.")
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Retry loading users" }));
  expect(
    await screen.findByText("No Admin or Staff users are available.")
  ).toBeInTheDocument();
});

it("renders sanitized human-readable email states and preserves rows on refresh failure", async () => {
  const user = userEvent.setup();
  usersApi.getUsers
    .mockResolvedValueOnce({
      users: [
        activeStaff({
          latestPasswordEmail: {
            purpose: "reset",
            status: "accepted",
            updatedAt: "2026-08-26T01:00:00.000Z",
          },
        }),
      ],
    })
    .mockRejectedValueOnce(new Error("Email status could not be refreshed."));
  renderAdminUsers();
  expect(await screen.findByText("Reset email: Sent")).toBeInTheDocument();
  expect(screen.queryByText(/provider/i)).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Refresh reset email status" })
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Email status could not be refreshed."
  );
  expect(screen.getByText("Synthetic Staff")).toBeInTheDocument();
  expect(screen.getByText("Reset email: Sent")).toBeInTheDocument();
});

it("keeps email actions independently busy and prevents duplicate queueing", async () => {
  const user = userEvent.setup();
  const firstRequest = deferred();
  usersApi.getUsers.mockResolvedValue({
    users: [
      activeStaff(),
      activeStaff({
        id: "second-staff",
        name: "Second Staff",
        username: "second.staff",
        email: "second@example.test",
      }),
    ],
  });
  usersApi.sendResetEmail.mockImplementation((id) =>
    id === "staff-user"
      ? firstRequest.promise
      : Promise.resolve({ message: "Password reset email queued." })
  );
  renderAdminUsers();
  const first = await chooseUserAction(
    user,
    "Synthetic Staff",
    "Send reset email"
  );
  const { menu: duplicateMenu } = await openUserActions(
    user,
    "Synthetic Staff"
  );
  const duplicateAction = within(duplicateMenu).getByRole("menuitem", {
    name: "Send reset email",
  });
  expect(duplicateAction).toBeDisabled();
  expect(duplicateAction).toHaveAttribute("aria-busy", "true");
  await user.click(duplicateAction);
  await chooseUserAction(user, "Second Staff", "Send reset email");
  expect(usersApi.sendResetEmail).toHaveBeenCalledTimes(2);
  expect(usersApi.sendResetEmail).toHaveBeenCalledWith("staff-user");
  expect(usersApi.sendResetEmail).toHaveBeenCalledWith("second-staff");
  firstRequest.resolve({ message: "Password reset email queued." });
  await waitFor(() => expect(first).toHaveFocus());
  const { menu: settledMenu } = await openUserActions(user, "Synthetic Staff");
  const settledAction = within(settledMenu).getByRole("menuitem", {
    name: "Send reset email",
  });
  expect(settledAction).toBeEnabled();
  expect(settledAction).toHaveAttribute("aria-busy", "false");
});

it("uses an inline alert plus a non-announcing toast and restores failed action focus", async () => {
  const user = userEvent.setup();
  usersApi.getUsers.mockResolvedValue({ users: [activeStaff()] });
  usersApi.sendResetEmail.mockRejectedValue(
    new Error("Password reset email could not be queued.")
  );
  renderAdminUsers();
  const reset = await screen.findByRole("button", {
    name: "Actions for Synthetic Staff",
  });
  expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  await chooseUserAction(user, "Synthetic Staff", "Send reset email");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Password reset email could not be queued."
  );
  expect(
    screen.getByRole("region", { name: "Notifications" })
  ).toBeInTheDocument();
  expect(screen.queryByRole("status")).toBeNull();
  await waitFor(() => expect(reset).toHaveFocus());
});
