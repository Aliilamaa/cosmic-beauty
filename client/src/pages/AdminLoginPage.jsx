import { useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Link } from "react-router-dom";
import FormField from "../components/FormField.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { normalizeUsername } from "../utils/username.js";
import PageTitle from "../components/PageTitle.jsx";

export default function AdminLoginPage() {
  const { user, loading, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(() => location.state?.message || "");
  const [submitting, setSubmitting] = useState(false);
  const errorRef = useRef(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!location.state?.message) return;
    const nextState = { ...location.state };
    delete nextState.message;
    navigate(location.pathname, {
      replace: true,
      state: Object.keys(nextState).length ? nextState : null,
    });
  }, [location.pathname, location.state, navigate]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  if (!loading && user) return <Navigate to="/admin" replace />;

  async function submit(event) {
    event.preventDefault();
    if (submittingRef.current) return;
    submittingRef.current = true;
    setNotice("");
    setError("");
    setSubmitting(true);
    try {
      await login({ username: normalizeUsername(username), password });
      navigate(location.state?.from?.pathname || "/admin", { replace: true });
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  function updateCredential(setter, value) {
    setNotice("");
    setError("");
    setter(value);
  }

  return (
    <>
      <PageTitle section="Sign in" admin />
      <main className="auth-page">
        <form className="auth-card" aria-busy={submitting} onSubmit={submit}>
          <p className="eyebrow">Cosmic Beauty</p>
          <h1>Sign in</h1>
          <p className="auth-context">Admin and Staff access</p>
          <div className="auth-feedback">
            {notice ? (
              <p
                className="success-message"
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                {notice}
              </p>
            ) : null}
            {error ? (
              <p
                ref={errorRef}
                className="form-error"
                role="alert"
                tabIndex="-1"
              >
                {error}
              </p>
            ) : null}
          </div>
          <FormField label="Username">
            <input
              autoComplete="username"
              required
              disabled={submitting}
              value={username}
              onChange={(event) =>
                updateCredential(setUsername, event.target.value)
              }
            />
          </FormField>
          <FormField label="Password">
            <input
              type="password"
              autoComplete="current-password"
              required
              disabled={submitting}
              value={password}
              onChange={(event) =>
                updateCredential(setPassword, event.target.value)
              }
            />
          </FormField>
          <div className="auth-actions">
            <button
              type="submit"
              className="auth-primary-action"
              disabled={submitting}
            >
              {submitting ? "Signing in…" : "Sign in"}
            </button>
            <Link className="auth-secondary-link" to="/admin/forgot-password">
              Forgot password?
            </Link>
          </div>
        </form>
      </main>
    </>
  );
}
