import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";
import FormField from "../components/FormField.jsx";
import { useAuth } from "../hooks/useAuth.js";
import * as usersApi from "../services/adminUsersApi.js";
import { formatLebanonDate } from "../utils/dateTime.js";
import {
  normalizeUsername,
  usernameValidationError,
} from "../utils/username.js";

const EMAIL_STATUS_LABELS = Object.freeze({
  queued: "Queued",
  sending: "Sending",
  retrying: "Retry scheduled",
  accepted: "Sent",
  delivered: "Delivered",
  failed: "Delivery failed",
});

const USERNAME_POLICY_HELP =
  "3–32 lowercase letters or numbers, with single ., _, or - separators.";

function EmailDeliveryStatus({ delivery }) {
  if (!delivery) return <span>No password email queued</span>;
  const purpose = delivery.purpose === "setup" ? "Setup" : "Reset";
  return (
    <span className={`email-delivery-status status-${delivery.status}`}>
      <strong>
        {purpose} email: {EMAIL_STATUS_LABELS[delivery.status] || "Unavailable"}
      </strong>
      <small>Updated {formatLebanonDate(delivery.updatedAt)}</small>
    </span>
  );
}

export default function AdminUsersPage() {
  const navigate = useNavigate();
  const { requireReauthentication } = useAuth();
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({
    name: "",
    username: "",
    email: "",
    role: "staff",
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createUsernameError, setCreateUsernameError] = useState("");
  const [createUsernameFocusRevision, setCreateUsernameFocusRevision] =
    useState(0);
  const [usernameEditor, setUsernameEditor] = useState(null);
  const [renamingUserId, setRenamingUserId] = useState(null);
  const [usernameFocusRevision, setUsernameFocusRevision] = useState(0);
  const [busyEmailActions, setBusyEmailActions] = useState(() => new Set());
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [status, setStatus] = useState("");
  const [focusRevision, setFocusRevision] = useState(0);
  const requestSequence = useRef(0);
  const emailActionRefs = useRef(new Map());
  const createButtonRef = useRef(null);
  const createUsernameRef = useRef(null);
  const usernameInputRef = useRef(null);
  const usernameEditRefs = useRef(new Map());
  const pendingUsernameFocusId = useRef(null);
  const pendingFocusKey = useRef(null);
  const editingUsernameUserId = usernameEditor?.userId;

  const load = useCallback(
    async ({ initial = false, announce = false } = {}) => {
      const requestId = ++requestSequence.current;
      if (initial) setLoading(true);
      else setRefreshing(true);
      try {
        const result = await usersApi.getUsers();
        if (requestId !== requestSequence.current) return false;
        setUsers(result.users);
        setLoadError("");
        setRefreshError("");
        if (announce) setStatus("Email statuses refreshed.");
        return true;
      } catch (requestError) {
        if (requestId !== requestSequence.current) return false;
        if (initial) setLoadError(requestError.message);
        else setRefreshError(requestError.message);
        return false;
      } finally {
        if (requestId === requestSequence.current) {
          if (initial) setLoading(false);
          else setRefreshing(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    const requestId = ++requestSequence.current;
    usersApi.getUsers().then(
      (result) => {
        if (requestId !== requestSequence.current) return;
        setUsers(result.users);
        setLoadError("");
        setLoading(false);
      },
      (requestError) => {
        if (requestId !== requestSequence.current) return;
        setLoadError(requestError.message);
        setLoading(false);
      }
    );
    return () => {
      requestSequence.current += 1;
    };
  }, []);

  useEffect(() => {
    const key = pendingFocusKey.current;
    if (!key || refreshing || busyEmailActions.has(key)) return;
    (emailActionRefs.current.get(key) || createButtonRef.current)?.focus();
    pendingFocusKey.current = null;
  }, [busyEmailActions, focusRevision, refreshing, users]);

  useEffect(() => {
    if (editingUsernameUserId) {
      usernameInputRef.current?.focus();
      usernameInputRef.current?.select();
      return;
    }
    const userId = pendingUsernameFocusId.current;
    if (!userId) return;
    usernameEditRefs.current.get(userId)?.focus();
    pendingUsernameFocusId.current = null;
  }, [editingUsernameUserId, usernameFocusRevision, users]);

  useEffect(() => {
    if (createUsernameFocusRevision > 0) createUsernameRef.current?.focus();
  }, [createUsernameFocusRevision]);

  async function create(event) {
    event.preventDefault();
    if (creating) return;
    const usernameError = usernameValidationError(form.username);
    if (usernameError) {
      setCreateUsernameError(usernameError);
      createUsernameRef.current?.focus();
      return;
    }
    setMutationError("");
    setRefreshError("");
    setStatus("");
    setCreating(true);
    try {
      const result = await usersApi.createUser({
        ...form,
        username: normalizeUsername(form.username),
      });
      setStatus(result.message);
      setForm({ name: "", username: "", email: "", role: "staff" });
      setCreateUsernameError("");
      pendingFocusKey.current = `${result.user.id}:setup`;
      await load();
    } catch (requestError) {
      if (
        requestError.code === "USERNAME_CONFLICT" ||
        requestError.code === "VALIDATION_ERROR"
      ) {
        setCreateUsernameError(requestError.message);
        setCreateUsernameFocusRevision((revision) => revision + 1);
      } else {
        setMutationError(requestError.message);
      }
    } finally {
      setCreating(false);
      setFocusRevision((revision) => revision + 1);
    }
  }

  function beginUsernameEdit(user) {
    setMutationError("");
    setStatus("");
    setUsernameEditor({
      userId: user.id,
      currentUsername: user.username,
      value: user.username,
      error: "",
    });
  }

  function cancelUsernameEdit(userId) {
    if (renamingUserId) return;
    pendingUsernameFocusId.current = userId;
    setUsernameEditor(null);
  }

  async function saveUsername(event, user) {
    event.preventDefault();
    if (renamingUserId || usernameEditor?.userId !== user.id) return;
    const username = normalizeUsername(usernameEditor.value);
    const validationError = usernameValidationError(username);
    if (validationError) {
      setUsernameEditor((editor) => ({ ...editor, error: validationError }));
      usernameInputRef.current?.focus();
      return;
    }
    if (username === usernameEditor.currentUsername) {
      setUsernameEditor((editor) => ({
        ...editor,
        error: "New username must be different from the current username",
      }));
      usernameInputRef.current?.focus();
      return;
    }

    setMutationError("");
    setRefreshError("");
    setStatus("");
    setRenamingUserId(user.id);
    try {
      const result = await usersApi.changeUsername(
        user.id,
        username,
        usernameEditor.currentUsername
      );
      if (result.requiresReauthentication) {
        flushSync(() => requireReauthentication());
        navigate("/admin/login", {
          replace: true,
          state: { message: "Username changed. Sign in again." },
        });
        return;
      }
      setUsers((current) =>
        current.map((currentUser) =>
          currentUser.id === user.id
            ? { ...currentUser, username: result.user.username }
            : currentUser
        )
      );
      setStatus(`Username changed to @${result.user.username}.`);
      pendingUsernameFocusId.current = user.id;
      setUsernameEditor(null);
    } catch (requestError) {
      if (requestError.code === "USER_CONFLICT") {
        setMutationError(requestError.message);
        pendingUsernameFocusId.current = user.id;
        setUsernameEditor(null);
        await load();
      } else if (
        requestError.code === "USERNAME_CONFLICT" ||
        requestError.code === "VALIDATION_ERROR"
      ) {
        setUsernameEditor((editor) => ({
          ...editor,
          error: requestError.message,
        }));
        setUsernameFocusRevision((revision) => revision + 1);
      } else {
        setMutationError(requestError.message);
      }
    } finally {
      setRenamingUserId(null);
    }
  }

  function setUsernameEditRef(userId, element) {
    if (element) usernameEditRefs.current.set(userId, element);
    else usernameEditRefs.current.delete(userId);
  }

  async function action(callback) {
    setMutationError("");
    setRefreshError("");
    setStatus("");
    try {
      const result = await callback();
      if (result?.message) setStatus(result.message);
      await load();
    } catch (requestError) {
      setMutationError(requestError.message);
    }
  }

  async function emailAction(user, purpose) {
    const key = `${user.id}:${purpose}`;
    if (busyEmailActions.has(key)) return;
    setBusyEmailActions((current) => new Set(current).add(key));
    setMutationError("");
    setRefreshError("");
    setStatus("");
    try {
      const result = await (purpose === "setup"
        ? usersApi.sendSetupEmail(user.id)
        : usersApi.sendResetEmail(user.id));
      setStatus(result.message);
      pendingFocusKey.current = key;
      await load();
    } catch (requestError) {
      setMutationError(requestError.message);
      pendingFocusKey.current = key;
    } finally {
      setBusyEmailActions((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
      setFocusRevision((revision) => revision + 1);
    }
  }

  function setEmailActionRef(key, element) {
    if (element) emailActionRefs.current.set(key, element);
    else emailActionRefs.current.delete(key);
  }

  const errors = [loadError, refreshError, mutationError].filter(Boolean);

  return (
    <div className="content-grid admin-users-page">
      <section className="panel" aria-busy={creating}>
        <h2>Create user</h2>
        <form onSubmit={create} className="stack-form" noValidate>
          <FormField label="Name">
            <input
              required
              disabled={creating}
              value={form.name}
              onChange={(event) =>
                setForm({ ...form, name: event.target.value })
              }
            />
          </FormField>
          <FormField label="Email">
            <input
              type="email"
              required
              disabled={creating}
              value={form.email}
              onChange={(event) =>
                setForm({ ...form, email: event.target.value })
              }
            />
          </FormField>
          <FormField
            label="Username"
            error={createUsernameError}
            errorId="create-username-error"
          >
            <input
              ref={createUsernameRef}
              required
              autoComplete="off"
              minLength={3}
              maxLength={32}
              aria-label="Username"
              aria-invalid={createUsernameError ? "true" : undefined}
              aria-describedby={
                createUsernameError ? "create-username-error" : undefined
              }
              disabled={creating}
              value={form.username}
              onChange={(event) => {
                setCreateUsernameError("");
                setForm({ ...form, username: event.target.value });
              }}
            />
          </FormField>
          <FormField label="Role">
            <select
              value={form.role}
              disabled={creating}
              onChange={(event) =>
                setForm({ ...form, role: event.target.value })
              }
            >
              <option value="staff">Staff</option>
              <option value="admin">Admin</option>
            </select>
          </FormField>
          <button ref={createButtonRef} type="submit" disabled={creating}>
            {creating ? "Creating user…" : "Create user and send setup email"}
          </button>
        </form>
      </section>
      <section className="panel wide-panel" aria-busy={loading || refreshing}>
        <div className="users-heading-row">
          <h2>Users</h2>
          <button
            type="button"
            className="secondary"
            disabled={loading || refreshing}
            onClick={() => void load({ announce: true })}
          >
            {refreshing ? "Refreshing…" : "Refresh email status"}
          </button>
        </div>
        <p
          className="status-region"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {status}
        </p>
        {errors.length ? (
          <div className="form-error" role="alert">
            {errors.map((message) => (
              <p key={message}>{message}</p>
            ))}
            {loadError ? (
              <button
                type="button"
                className="secondary"
                onClick={() => void load({ initial: true })}
              >
                Retry loading users
              </button>
            ) : null}
          </div>
        ) : null}
        {loading ? <p>Loading users…</p> : null}
        {!loading && !loadError && users.length === 0 ? (
          <p>No Admin or Staff users are available.</p>
        ) : null}
        {!loading && users.length > 0 ? (
          <div
            className="table-wrap admin-users-table-wrap"
            role="region"
            aria-label="Admin and Staff users"
            tabIndex="0"
          >
            <table>
              <caption className="visually-hidden">
                Admin and Staff accounts with latest password-email delivery
                status
              </caption>
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Role</th>
                  <th scope="col">Status</th>
                  <th scope="col">Latest password email</th>
                  <th scope="col">Created</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const emailPurpose = user.passwordSetAt ? "reset" : "setup";
                  const emailKey = `${user.id}:${emailPurpose}`;
                  const emailBusy = busyEmailActions.has(emailKey);
                  const usernameBusy = renamingUserId === user.id;
                  return (
                    <tr key={user.id} aria-busy={usernameBusy || undefined}>
                      <td className="admin-user-identity">
                        <strong>{user.name}</strong>
                        {usernameEditor?.userId === user.id ? (
                          <form
                            className="username-editor"
                            aria-label={`Edit username for ${user.name}`}
                            aria-busy={usernameBusy}
                            noValidate
                            onSubmit={(event) => void saveUsername(event, user)}
                          >
                            <label>
                              <span className="username-editor-label">
                                Username
                              </span>
                              <input
                                ref={usernameInputRef}
                                required
                                minLength={3}
                                maxLength={32}
                                autoComplete="off"
                                aria-invalid={
                                  usernameEditor.error ? "true" : undefined
                                }
                                aria-describedby={
                                  usernameEditor.error
                                    ? `username-help-${user.id} username-error-${user.id}`
                                    : `username-help-${user.id}`
                                }
                                aria-label={`Username for ${user.name}`}
                                value={usernameEditor.value}
                                disabled={usernameBusy}
                                onChange={(event) =>
                                  setUsernameEditor((editor) => ({
                                    ...editor,
                                    value: event.target.value,
                                    error: "",
                                  }))
                                }
                              />
                            </label>
                            <small
                              id={`username-help-${user.id}`}
                              className="username-policy-help"
                            >
                              {USERNAME_POLICY_HELP}
                            </small>
                            {usernameEditor.error ? (
                              <small
                                id={`username-error-${user.id}`}
                                className="field-error"
                                role="alert"
                              >
                                {usernameEditor.error}
                              </small>
                            ) : null}
                            <span className="username-editor-actions">
                              <button type="submit" disabled={usernameBusy}>
                                {usernameBusy ? "Saving…" : "Save username"}
                              </button>
                              <button
                                type="button"
                                className="secondary"
                                disabled={usernameBusy}
                                onClick={() => cancelUsernameEdit(user.id)}
                              >
                                Cancel
                              </button>
                            </span>
                          </form>
                        ) : (
                          <span className="username-display">
                            <small>@{user.username}</small>
                            <button
                              ref={(element) =>
                                setUsernameEditRef(user.id, element)
                              }
                              type="button"
                              className="secondary"
                              disabled={Boolean(usernameEditor)}
                              aria-label={`Edit username for ${user.name}`}
                              onClick={() => beginUsernameEdit(user)}
                            >
                              Edit username
                            </button>
                          </span>
                        )}
                        <small>{user.email}</small>
                      </td>
                      <td>
                        <select
                          aria-label={`Role for ${user.name}`}
                          value={user.role}
                          disabled={usernameBusy}
                          onChange={(event) =>
                            action(() =>
                              usersApi.changeUserRole(
                                user.id,
                                event.target.value
                              )
                            )
                          }
                        >
                          <option value="admin">Admin</option>
                          <option value="staff">Staff</option>
                        </select>
                      </td>
                      <td>
                        {!user.isActive
                          ? "Deactivated"
                          : user.passwordSetAt
                            ? "Active"
                            : "Pending setup"}
                      </td>
                      <td>
                        <EmailDeliveryStatus
                          delivery={user.latestPasswordEmail}
                        />
                      </td>
                      <td>{formatLebanonDate(user.createdAt)}</td>
                      <td>
                        <div className="action-list">
                          {!user.passwordSetAt && user.isActive ? (
                            <button
                              ref={(element) =>
                                setEmailActionRef(emailKey, element)
                              }
                              type="button"
                              disabled={emailBusy || usernameBusy}
                              aria-label={`Send setup email to ${user.name}`}
                              onClick={() => void emailAction(user, "setup")}
                            >
                              {emailBusy
                                ? "Queueing setup…"
                                : "Send setup email"}
                            </button>
                          ) : null}
                          {user.passwordSetAt && user.isActive ? (
                            <button
                              ref={(element) =>
                                setEmailActionRef(emailKey, element)
                              }
                              type="button"
                              disabled={emailBusy || usernameBusy}
                              aria-label={`Send reset email to ${user.name}`}
                              onClick={() => void emailAction(user, "reset")}
                            >
                              {emailBusy
                                ? "Queueing reset…"
                                : "Send reset email"}
                            </button>
                          ) : null}
                          {user.isActive ? (
                            <button
                              type="button"
                              className="danger"
                              disabled={usernameBusy}
                              onClick={() =>
                                action(() => usersApi.deactivateUser(user.id))
                              }
                            >
                              Deactivate
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={usernameBusy}
                              onClick={() =>
                                action(() => usersApi.reactivateUser(user.id))
                              }
                            >
                              Reactivate
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
    </div>
  );
}
