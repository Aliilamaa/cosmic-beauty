/* Batch 2: role management in the Users screen.
 *
 * The service and the admin_users_retention_trigger are what actually
 * enforce the final-Admin rule; these tests cover the half of it the UI owns
 * -- never offering an action that is guaranteed to fail, and never letting
 * a privilege change happen on a single mis-click.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "../hooks/useAuth.js";
import { ToastProvider } from "../context/ToastContext.jsx";
import AdminUsersPage from "../pages/AdminUsersPage.jsx";
import * as usersApi from "../services/adminUsersApi.js";

vi.mock("../services/adminUsersApi.js", () => ({
  getUsers: vi.fn(),
  createUser: vi.fn(),
  changeUsername: vi.fn(),
  changeUserRole: vi.fn(),
  changeUserName: vi.fn(),
  changeUserEmail: vi.fn(),
  deactivateUser: vi.fn(),
  reactivateUser: vi.fn(),
  sendResetEmail: vi.fn(),
}));

const SET_AT = "2026-08-26T00:00:00.000Z";

const person = (overrides = {}) => ({
  id: "staff-user",
  name: "Synthetic Staff",
  username: "synthetic.staff",
  email: "staff@example.test",
  role: "staff",
  isActive: true,
  passwordSetAt: SET_AT,
  createdAt: SET_AT,
  latestPasswordEmail: null,
  ...overrides,
});

const admin = (overrides = {}) =>
  person({
    id: "admin-1",
    name: "Only Admin",
    username: "only.admin",
    email: "admin@example.test",
    role: "admin",
    ...overrides,
  });

beforeEach(() => {
  vi.clearAllMocks();
});

function renderUsers({ users, actingAs = "someone-else" }) {
  usersApi.getUsers.mockResolvedValue({ users });
  return render(
    <AuthContext.Provider
      value={{
        requireReauthentication: vi.fn(),
        user: { id: actingAs, role: "admin" },
      }}
    >
      <MemoryRouter>
        <ToastProvider>
          <AdminUsersPage />
        </ToastProvider>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

async function openMenu(user, name) {
  await user.click(
    await screen.findByRole("button", { name: `Actions for ${name}` })
  );
  return screen.getByRole("menu", { name: `Actions for ${name}` });
}

describe("role changes", () => {
  it("promotes Staff to Admin only after the change is confirmed", async () => {
    const user = userEvent.setup();
    usersApi.changeUserRole.mockResolvedValue({ user: person() });
    renderUsers({ users: [admin(), person()] });

    const menu = await openMenu(user, "Synthetic Staff");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Make Admin" })
    );

    // A confirm step stands between the menu and the privilege change.
    const dialog = await screen.findByRole("dialog", {
      name: "Make this user an Admin",
    });
    expect(
      within(dialog).getByText(/will gain Admin access/i)
    ).toBeInTheDocument();
    expect(usersApi.changeUserRole).not.toHaveBeenCalled();

    await user.click(
      within(dialog).getByRole("button", { name: "Make Admin" })
    );
    await waitFor(() =>
      expect(usersApi.changeUserRole).toHaveBeenCalledWith(
        "staff-user",
        "admin"
      )
    );
  });

  it("abandons the change when the confirm dialog is cancelled", async () => {
    const user = userEvent.setup();
    renderUsers({ users: [admin(), person()] });
    const menu = await openMenu(user, "Synthetic Staff");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Make Admin" })
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(usersApi.changeUserRole).not.toHaveBeenCalled();
  });

  it("demotes an Admin to Staff when another active Admin remains", async () => {
    const user = userEvent.setup();
    usersApi.changeUserRole.mockResolvedValue({ user: admin() });
    renderUsers({
      users: [admin(), admin({ id: "admin-2", name: "Second Admin" })],
    });
    const menu = await openMenu(user, "Second Admin");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Make Staff" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Make this user Staff",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Make Staff" })
    );
    await waitFor(() =>
      expect(usersApi.changeUserRole).toHaveBeenCalledWith("admin-2", "staff")
    );
  });

  it("surfaces a backend refusal without changing anything", async () => {
    const user = userEvent.setup();
    usersApi.changeUserRole.mockRejectedValue(
      Object.assign(
        new Error(
          "This is the last active Admin. Promote another Admin first."
        ),
        { code: "FINAL_ADMIN_PROTECTED" }
      )
    );
    renderUsers({
      users: [admin(), admin({ id: "admin-2", name: "Second Admin" })],
    });
    const menu = await openMenu(user, "Second Admin");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Make Staff" })
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Make Staff" })
    );
    expect(
      await screen.findByText(
        "This is the last active Admin. Promote another Admin first."
      )
    ).toBeInTheDocument();
  });
});

describe("final-Admin and self-action protection", () => {
  it("offers no demote or deactivate action for the only active Admin", async () => {
    const user = userEvent.setup();
    renderUsers({ users: [admin(), person()] });
    const menu = await openMenu(user, "Only Admin");
    expect(
      within(menu).queryByRole("menuitem", { name: "Make Staff" })
    ).toBeNull();
    expect(
      within(menu).queryByRole("menuitem", { name: "Deactivate" })
    ).toBeNull();
    // Harmless actions stay available.
    expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeVisible();
  });

  it("restores those actions once a second active Admin exists", async () => {
    const user = userEvent.setup();
    renderUsers({
      users: [admin(), admin({ id: "admin-2", name: "Second Admin" })],
    });
    const menu = await openMenu(user, "Only Admin");
    expect(
      within(menu).getByRole("menuitem", { name: "Make Staff" })
    ).toBeVisible();
    expect(
      within(menu).getByRole("menuitem", { name: "Deactivate" })
    ).toBeVisible();
  });

  it("counts only ACTIVE Admins toward the final-Admin rule", async () => {
    const user = userEvent.setup();
    // A second Admin exists but is deactivated, so the active one is still
    // the last line of defence and must stay protected.
    renderUsers({
      users: [
        admin(),
        admin({ id: "admin-2", name: "Dormant Admin", isActive: false }),
      ],
    });
    const menu = await openMenu(user, "Only Admin");
    expect(
      within(menu).queryByRole("menuitem", { name: "Make Staff" })
    ).toBeNull();
  });

  it("never offers an Admin a role change or deactivation on themselves", async () => {
    const user = userEvent.setup();
    renderUsers({
      users: [admin(), admin({ id: "admin-2", name: "Second Admin" })],
      actingAs: "admin-2",
    });
    const menu = await openMenu(user, "Second Admin");
    expect(
      within(menu).queryByRole("menuitem", { name: "Make Staff" })
    ).toBeNull();
    expect(
      within(menu).queryByRole("menuitem", { name: "Deactivate" })
    ).toBeNull();
  });

  it("still allows reactivating a dormant Admin", async () => {
    const user = userEvent.setup();
    usersApi.reactivateUser.mockResolvedValue({ user: admin() });
    renderUsers({
      users: [
        admin(),
        admin({ id: "admin-2", name: "Dormant Admin", isActive: false }),
      ],
    });
    const menu = await openMenu(user, "Dormant Admin");
    await user.click(
      within(menu).getByRole("menuitem", { name: "Reactivate" })
    );
    await waitFor(() =>
      expect(usersApi.reactivateUser).toHaveBeenCalledWith("admin-2")
    );
  });
});
