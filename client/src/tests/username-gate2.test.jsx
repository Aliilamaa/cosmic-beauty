import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProtectedRoute from "../components/ProtectedRoute.jsx";
import { AuthContext } from "../hooks/useAuth.js";
import AdminLoginPage from "../pages/AdminLoginPage.jsx";
import AdminUsersPage from "../pages/AdminUsersPage.jsx";
import * as usersApi from "../services/adminUsersApi.js";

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

const account = (overrides = {}) => ({
  id: "staff-user",
  name: "Synthetic Staff",
  username: "old.name",
  email: "staff@example.test",
  role: "staff",
  isActive: true,
  passwordSetAt: "2026-08-26T00:00:00.000Z",
  createdAt: "2026-08-26T00:00:00.000Z",
  latestPasswordEmail: null,
  ...overrides,
});

function LoginDestination() {
  const location = useLocation();
  return <p>{location.state?.message || "Login"}</p>;
}

function ReturnToLogin() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Return to login
    </button>
  );
}

function SelfRenameHarness() {
  const [user, setUser] = useState({ id: "staff-user", role: "admin" });
  return (
    <AuthContext.Provider
      value={{
        user,
        loading: false,
        login: vi.fn(),
        requireReauthentication: () => setUser(null),
      }}
    >
      <MemoryRouter initialEntries={["/admin/settings/users"]}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/admin/settings/users" element={<AdminUsersPage />} />
          </Route>
          <Route path="/admin/login" element={<AdminLoginPage />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

function renderUsers({ requireReauthentication = vi.fn() } = {}) {
  render(
    <AuthContext.Provider
      value={{
        user: { id: "acting-admin", role: "admin" },
        requireReauthentication,
      }}
    >
      <MemoryRouter initialEntries={["/admin/settings/users"]}>
        <Routes>
          <Route path="/admin/settings/users" element={<AdminUsersPage />} />
          <Route path="/admin/login" element={<LoginDestination />} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
  return { requireReauthentication };
}

async function beginEdit(user, name = "Synthetic Staff") {
  await user.click(
    await screen.findByRole("button", {
      name: `Edit username for ${name}`,
    })
  );
  return screen.getByRole("textbox", { name: `Username for ${name}` });
}

async function fillCreateUser(user, username) {
  await user.type(screen.getByLabelText("Name"), "New Staff");
  await user.type(screen.getByLabelText("Email"), "new@example.test");
  await user.type(screen.getByLabelText("Username"), username);
  await user.type(screen.getByLabelText("Password"), "ValidPassword123");
  await user.type(
    screen.getByLabelText("Confirm Password"),
    "ValidPassword123"
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  usersApi.getUsers.mockResolvedValue({ users: [account()] });
});

describe("username login", () => {
  it.each(["Admin", "Staff"])(
    "canonicalizes the %s username and preserves the password",
    async () => {
      const user = userEvent.setup();
      const login = vi.fn().mockResolvedValue(undefined);
      render(
        <AuthContext.Provider value={{ user: null, loading: false, login }}>
          <MemoryRouter>
            <AdminLoginPage />
          </MemoryRouter>
        </AuthContext.Provider>
      );
      await user.type(screen.getByLabelText("Username"), "  Team.Member  ");
      await user.type(screen.getByLabelText("Password"), " Keep Me EXACT ");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() =>
        expect(login).toHaveBeenCalledWith({
          username: "team.member",
          password: " Keep Me EXACT ",
        })
      );
    }
  );

  it("shows the backend generic authentication failure", async () => {
    const user = userEvent.setup();
    const login = vi
      .fn()
      .mockRejectedValue(new Error("Invalid username or password"));
    render(
      <AuthContext.Provider value={{ user: null, loading: false, login }}>
        <MemoryRouter>
          <AdminLoginPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    await user.type(screen.getByLabelText("Username"), "not-an-account");
    await user.type(screen.getByLabelText("Password"), "wrong password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid username or password"
    );
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByLabelText("Username")).toHaveValue("not-an-account");
    expect(screen.getByLabelText("Password")).toHaveValue("wrong password");
    expect(login).toHaveBeenCalledTimes(1);
  });

  it("exposes a busy state, disables credentials, and blocks duplicate submits", async () => {
    let resolveLogin;
    const login = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve;
        })
    );
    render(
      <AuthContext.Provider value={{ user: null, loading: false, login }}>
        <MemoryRouter>
          <AdminLoginPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    const username = screen.getByLabelText("Username");
    const password = screen.getByLabelText("Password");
    fireEvent.change(username, { target: { value: "team.member" } });
    fireEvent.change(password, { target: { value: "password" } });
    const form = screen
      .getByRole("button", { name: "Sign in" })
      .closest("form");
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(form).toHaveAttribute("aria-busy", "true");
    expect(username).toBeDisabled();
    expect(password).toBeDisabled();
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    expect(login).toHaveBeenCalledTimes(1);
    resolveLogin();
  });

  it("announces and consumes the self-rename notice without replaying it", async () => {
    const user = userEvent.setup();
    render(
      <AuthContext.Provider
        value={{ user: null, loading: false, login: vi.fn() }}
      >
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/admin/login",
              state: { message: "Username changed. Sign in again." },
            },
          ]}
        >
          <Routes>
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route path="/admin/forgot-password" element={<ReturnToLogin />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Username changed. Sign in again."
    );
    await user.click(screen.getByRole("link", { name: "Forgot password?" }));
    await user.click(screen.getByRole("button", { name: "Return to login" }));
    expect(screen.queryByText("Username changed. Sign in again.")).toBeNull();
  });

  it("clears the self-rename notice when credentials are edited", async () => {
    const user = userEvent.setup();
    render(
      <AuthContext.Provider
        value={{ user: null, loading: false, login: vi.fn() }}
      >
        <MemoryRouter
          initialEntries={[
            {
              pathname: "/admin/login",
              state: { message: "Username changed. Sign in again." },
            },
          ]}
        >
          <AdminLoginPage />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    await user.type(screen.getByLabelText("Username"), "n");
    expect(screen.queryByText("Username changed. Sign in again.")).toBeNull();
  });
});

describe("inline username management", () => {
  it("supports Cancel and restores focus to Edit", async () => {
    const user = userEvent.setup();
    renderUsers();
    const input = await beginEdit(user);
    const editor = screen.getByRole("form", {
      name: "Edit username for Synthetic Staff",
    });
    expect(within(editor).getByText("Username")).toBeVisible();
    expect(input).toHaveAccessibleDescription(/3–32 lowercase letters/);
    expect(
      screen.getByRole("region", { name: "Admin and Staff users" })
    ).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "cancelled.name");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: /Username for/ })).toBeNull();
    const edit = screen.getByRole("button", {
      name: "Edit username for Synthetic Staff",
    });
    await waitFor(() => expect(edit).toHaveFocus());
    expect(usersApi.changeUsername).not.toHaveBeenCalled();
  });

  it.each([
    ["ab", /3 to 32/],
    ["admin", /reserved/],
    ["bad..name", /single internal/],
  ])("rejects %s before the API request", async (value, message) => {
    const user = userEvent.setup();
    renderUsers();
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, value);
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(input).toHaveFocus();
    expect(usersApi.changeUsername).not.toHaveBeenCalled();
  });

  it("canonicalizes the exact optimistic PATCH and blocks duplicate saves", async () => {
    const user = userEvent.setup();
    let resolveRename;
    usersApi.changeUsername.mockReturnValue(
      new Promise((resolve) => {
        resolveRename = resolve;
      })
    );
    renderUsers();
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "  New.Name  ");
    const save = screen.getByRole("button", { name: "Save username" });
    await user.click(save);
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent("Saving…");
    await user.click(save);
    expect(usersApi.changeUsername).toHaveBeenCalledTimes(1);
    expect(usersApi.changeUsername).toHaveBeenCalledWith(
      "staff-user",
      "new.name",
      "old.name"
    );
    resolveRename({
      user: { id: "staff-user", username: "new.name" },
      requiresReauthentication: false,
    });
    expect(await screen.findByText("@new.name")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Username changed to @new.name."
    );
  });

  it("keeps a duplicate error inline and preserves the acting Admin session", async () => {
    const user = userEvent.setup();
    const requireReauthentication = vi.fn();
    usersApi.changeUsername.mockRejectedValue(
      Object.assign(new Error("A user with that username already exists"), {
        code: "USERNAME_CONFLICT",
      })
    );
    renderUsers({ requireReauthentication });
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "taken.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A user with that username already exists"
    );
    expect(input).toHaveFocus();
    expect(requireReauthentication).not.toHaveBeenCalled();
  });

  it("reloads after a stale current-username conflict", async () => {
    const user = userEvent.setup();
    usersApi.changeUsername.mockRejectedValue(
      Object.assign(new Error("The user changed. Reload and try again"), {
        code: "USER_CONFLICT",
      })
    );
    renderUsers();
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "new.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The user changed. Reload and try again"
    );
    expect(usersApi.getUsers).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("textbox", { name: /Username for/ })).toBeNull();
  });

  it("keeps operational failures at page level and preserves the draft", async () => {
    const user = userEvent.setup();
    usersApi.changeUsername.mockRejectedValue(
      new Error("Unable to update the username right now")
    );
    renderUsers();
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "retry.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unable to update the username right now"
    );
    expect(input).toHaveValue("retry.name");
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  it("keeps one editor active and disables the busy row controls", async () => {
    const user = userEvent.setup();
    let resolveRename;
    usersApi.getUsers.mockResolvedValue({
      users: [
        account(),
        account({ id: "second-user", name: "Second User", username: "second" }),
      ],
    });
    usersApi.changeUsername.mockReturnValue(
      new Promise((resolve) => {
        resolveRename = resolve;
      })
    );
    renderUsers();
    const input = await beginEdit(user);
    expect(
      screen.getByRole("button", { name: "Edit username for Second User" })
    ).toBeDisabled();
    await user.clear(input);
    await user.type(input, "new.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    const row = screen
      .getByRole("form", {
        name: "Edit username for Synthetic Staff",
      })
      .closest("tr");
    expect(row).toHaveAttribute("aria-busy", "true");
    expect(within(row).queryByRole("combobox")).toBeNull();
    expect(within(row).getByText("Staff")).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: /Send reset email/ })
    ).toBeDisabled();
    expect(
      within(row).getByRole("button", { name: "Deactivate" })
    ).toBeDisabled();
    resolveRename({
      user: { id: "staff-user", username: "new.name" },
      requiresReauthentication: false,
    });
  });

  it("clears local authentication and redirects after self-rename", async () => {
    const user = userEvent.setup();
    const requireReauthentication = vi.fn();
    usersApi.changeUsername.mockResolvedValue({
      user: { id: "staff-user", username: "new.name" },
      requiresReauthentication: true,
    });
    renderUsers({ requireReauthentication });
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "new.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(
      await screen.findByText("Username changed. Sign in again.")
    ).toBeInTheDocument();
    expect(requireReauthentication).toHaveBeenCalledTimes(1);
  });

  it("moves directly from the protected Users UI to the self-rename notice", async () => {
    const user = userEvent.setup();
    usersApi.changeUsername.mockResolvedValue({
      user: { id: "staff-user", username: "new.name" },
      requiresReauthentication: true,
    });
    render(<SelfRenameHarness />);
    const input = await beginEdit(user);
    await user.clear(input);
    await user.type(input, "new.name");
    await user.click(screen.getByRole("button", { name: "Save username" }));
    expect(
      await screen.findByRole("heading", { name: "Sign in" })
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Username changed. Sign in again."
    );
    expect(screen.queryByRole("heading", { name: "Users" })).toBeNull();
  });
});

describe("username account creation", () => {
  it("canonicalizes a valid username while retaining name, email, and role", async () => {
    const user = userEvent.setup();
    usersApi.createUser.mockResolvedValue({
      user: { id: "new-user" },
      message: "Staff account created.",
    });
    renderUsers();
    await fillCreateUser(user, "  New.Staff  ");
    await user.click(screen.getByRole("button", { name: "Create Staff" }));
    await waitFor(() =>
      expect(usersApi.createUser).toHaveBeenCalledWith({
        name: "New Staff",
        username: "new.staff",
        email: "new@example.test",
        password: "ValidPassword123",
        confirmPassword: "ValidPassword123",
      })
    );
  });

  it.each([
    ["bad..name", /single internal/],
    ["admin", /reserved/],
  ])("rejects invalid creation username %s", async (username, message) => {
    const user = userEvent.setup();
    renderUsers();
    await fillCreateUser(user, username);
    await user.click(screen.getByRole("button", { name: "Create Staff" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.getByLabelText("Username")).toHaveFocus();
    expect(usersApi.createUser).not.toHaveBeenCalled();
  });

  it("surfaces a backend duplicate-username conflict at the field", async () => {
    const user = userEvent.setup();
    usersApi.createUser.mockRejectedValue(
      Object.assign(new Error("A user with that username already exists"), {
        code: "USERNAME_CONFLICT",
      })
    );
    renderUsers();
    await fillCreateUser(user, "taken.name");
    await user.click(screen.getByRole("button", { name: "Create Staff" }));
    expect(
      await screen.findByText("A user with that username already exists")
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Username")).toHaveFocus();
  });
});
