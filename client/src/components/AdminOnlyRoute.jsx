import { Navigate, Outlet } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.js";

export default function AdminOnlyRoute() {
  const { user } = useAuth();
  return user?.role === "admin" ? (
    <Outlet />
  ) : (
    <Navigate to="/admin/forbidden" replace />
  );
}
