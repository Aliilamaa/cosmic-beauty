import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import AdminSidebar from "../components/AdminSidebar.jsx";
import AdminTopBar from "../components/AdminTopBar.jsx";
import UnavailableSection from "../components/UnavailableSection.jsx";
import { AuthContext } from "../hooks/useAuth.js";

function renderSidebar(role) {
  render(
    <AuthContext.Provider value={{ user: { name: "Test", role } }}>
      <MemoryRouter>
        <AdminSidebar open onNavigate={vi.fn()} onLogout={vi.fn()} />
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe("role-aware Admin navigation", () => {
  it("omits Admin-only links for Staff", () => {
    renderSidebar("staff");
    expect(screen.getByText("Orders")).toBeInTheDocument();
    expect(screen.queryByText("Users")).not.toBeInTheDocument();
    expect(screen.queryByText("Revenue")).not.toBeInTheDocument();
  });

  it("shows Admin-only links for Admin", () => {
    renderSidebar("admin");
    expect(screen.getByText("Users")).toBeInTheDocument();
    expect(screen.getByText("Store Details")).toBeInTheDocument();
  });

  it("describes unavailable sections without fake information", () => {
    render(<UnavailableSection title="Orders" />);
    expect(screen.getByText(/later approved phase/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/total|revenue|order #/i)
    ).not.toBeInTheDocument();
  });

  it("provides an accessible top-bar user menu with logout", async () => {
    const user = userEvent.setup();
    const onLogout = vi.fn();
    render(
      <AuthContext.Provider
        value={{ user: { name: "Test Admin", role: "admin" } }}
      >
        {/* The top bar now hosts the notification bell, which links to Order
            detail, so it needs the Router context the real Admin shell always
            provides. No user id here means the bell never fetches. */}
        <MemoryRouter>
          <AdminTopBar
            title="Overview"
            menuOpen={false}
            onMenu={vi.fn()}
            onLogout={onLogout}
          />
        </MemoryRouter>
      </AuthContext.Provider>
    );
    const menuButton = screen.getByRole("button", { name: /test admin/i });
    expect(menuButton).toHaveAttribute("aria-expanded", "false");
    await user.click(menuButton);
    expect(menuButton).toHaveAttribute("aria-expanded", "true");
    await user.click(screen.getByRole("menuitem", { name: "Logout" }));
    expect(onLogout).toHaveBeenCalledOnce();
  });
});
