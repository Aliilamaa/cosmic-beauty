import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import AdminOnlyRoute from "../components/AdminOnlyRoute.jsx";
import ProtectedRoute from "../components/ProtectedRoute.jsx";
import { AuthContext } from "../hooks/useAuth.js";

function renderRoute(user, initialPath, element, guard) {
  return render(
    <AuthContext.Provider value={{ user, loading: false }}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route element={guard}>
            <Route path={initialPath} element={element} />
          </Route>
          <Route path="/admin/login" element={<p>Login screen</p>} />
          <Route path="/admin/forbidden" element={<p>Forbidden screen</p>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>
  );
}

describe("Admin route guards", () => {
  it("redirects anonymous visitors to Admin Login", () => {
    renderRoute(null, "/admin", <p>Protected</p>, <ProtectedRoute />);
    expect(screen.getByText("Login screen")).toBeInTheDocument();
  });

  it("allows authenticated users through the protected route", () => {
    renderRoute(
      { role: "staff" },
      "/admin",
      <p>Protected</p>,
      <ProtectedRoute />
    );
    expect(screen.getByText("Protected")).toBeInTheDocument();
  });

  it("redirects Staff away from Admin-only routes", () => {
    renderRoute(
      { role: "staff" },
      "/admin/settings/users",
      <p>Users</p>,
      <AdminOnlyRoute />
    );
    expect(screen.getByText("Forbidden screen")).toBeInTheDocument();
  });
});
