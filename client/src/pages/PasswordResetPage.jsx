import { useState } from "react";
import { useNavigate } from "react-router-dom";
import FormField from "../components/FormField.jsx";
import { resetPassword } from "../services/authApi.js";
import PageTitle from "../components/PageTitle.jsx";

export default function PasswordResetPage() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const navigate = useNavigate();
  async function submit(event) {
    event.preventDefault();
    if (!token) return setError("Password link is invalid or expired");
    if (password !== confirmation) return setError("Passwords do not match");
    try {
      await resetPassword(token, password);
      window.history.replaceState(null, "", window.location.pathname);
      navigate("/admin/login", {
        replace: true,
        state: { message: "Password saved. You can now sign in." },
      });
    } catch (requestError) {
      setError(requestError.message);
    }
  }
  return (
    <>
      <PageTitle section="Reset your password" admin />
      <main className="auth-page">
        <form className="auth-card" onSubmit={submit}>
          <p className="eyebrow">Cosmic Beauty Admin</p>
          <h1>Reset your password</h1>
          <p>Use at least 12 characters and no more than 72 UTF-8 bytes.</p>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <FormField label="New password">
            <input
              type="password"
              autoComplete="new-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </FormField>
          <FormField label="Confirm password">
            <input
              type="password"
              autoComplete="new-password"
              required
              value={confirmation}
              onChange={(e) => setConfirmation(e.target.value)}
            />
          </FormField>
          <button type="submit">Save password</button>
        </form>
      </main>
    </>
  );
}
