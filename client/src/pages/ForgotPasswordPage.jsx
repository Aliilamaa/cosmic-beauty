import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import FormField from "../components/FormField.jsx";
import { forgotPassword } from "../services/authApi.js";
import PageTitle from "../components/PageTitle.jsx";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const restoreEmailFocus = useRef(false);
  const emailRef = useRef(null);

  useEffect(() => {
    if (!submitting && restoreEmailFocus.current) {
      emailRef.current?.focus();
      restoreEmailFocus.current = false;
    }
  }, [submitting]);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSubmitting(true);
    try {
      const result = await forgotPassword(email);
      setMessage(result.message);
    } catch (requestError) {
      setError(requestError.message);
      restoreEmailFocus.current = true;
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <PageTitle section="Forgot password" admin />
      <main className="auth-page">
        <form className="auth-card" onSubmit={submit} aria-busy={submitting}>
          <p className="eyebrow">Cosmic Beauty Admin</p>
          <h1>Forgot password</h1>
          <p>Enter the email retained for your Admin or Staff account.</p>
          <p
            className="success-message status-region"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {message}
          </p>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <FormField label="Email">
            <input
              ref={emailRef}
              type="email"
              autoComplete="email"
              required
              disabled={submitting}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </FormField>
          <button type="submit" disabled={submitting}>
            {submitting ? "Requesting…" : "Email reset link"}
          </button>
          <Link to="/admin/login">Return to sign in</Link>
        </form>
      </main>
    </>
  );
}
