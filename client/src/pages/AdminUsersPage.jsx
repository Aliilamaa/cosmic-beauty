import { useCallback, useEffect, useState } from "react";
import FormField from "../components/FormField.jsx";
import * as usersApi from "../services/adminUsersApi.js";
import { formatLebanonDate } from "../utils/dateTime.js";

export default function AdminUsersPage() {
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({
    name: "",
    username: "",
    email: "",
    role: "staff",
  });
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const load = useCallback(async () => {
    try {
      setUsers((await usersApi.getUsers()).users);
    } catch (requestError) {
      setError(requestError.message);
    }
  }, []);
  useEffect(() => {
    let active = true;
    usersApi.getUsers().then(
      ({ users: loadedUsers }) => active && setUsers(loadedUsers),
      (requestError) => active && setError(requestError.message)
    );
    return () => {
      active = false;
    };
  }, []);

  async function create(event) {
    event.preventDefault();
    setError("");
    setStatus("");
    try {
      const result = await usersApi.createUser(form);
      setStatus(result.message);
      setForm({ name: "", username: "", email: "", role: "staff" });
      await load();
    } catch (requestError) {
      setError(requestError.message);
    }
  }
  async function action(callback) {
    setError("");
    setStatus("");
    try {
      const result = await callback();
      if (result?.message) setStatus(result.message);
      await load();
    } catch (requestError) {
      setError(requestError.message);
    }
  }
  return (
    <div className="content-grid">
      <section className="panel">
        <h2>Create user</h2>
        <form onSubmit={create} className="stack-form">
          <FormField label="Name">
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </FormField>
          <FormField label="Email">
            <input
              type="email"
              required
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </FormField>
          <FormField label="Username">
            <input
              required
              autoComplete="off"
              value={form.username}
              onChange={(e) => setForm({ ...form, username: e.target.value })}
            />
          </FormField>
          <FormField label="Role">
            <select
              value={form.role}
              onChange={(e) => setForm({ ...form, role: e.target.value })}
            >
              <option value="staff">Staff</option>
              <option value="admin">Admin</option>
            </select>
          </FormField>
          <button type="submit">Create user and send setup email</button>
        </form>
      </section>
      <section className="panel wide-panel">
        <h2>Users</h2>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {status ? <p className="success-message">{status}</p> : null}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Role</th>
                <th>Status</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    <strong>{user.name}</strong>
                    <br />
                    <small>@{user.username}</small>
                    <br />
                    <small>{user.email}</small>
                  </td>
                  <td>
                    <select
                      aria-label={`Role for ${user.name}`}
                      value={user.role}
                      onChange={(e) =>
                        action(() =>
                          usersApi.changeUserRole(user.id, e.target.value)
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
                  <td>{formatLebanonDate(user.createdAt)}</td>
                  <td>
                    <div className="action-list">
                      {!user.passwordSetAt && user.isActive ? (
                        <button
                          onClick={() =>
                            action(() => usersApi.sendSetupEmail(user.id))
                          }
                        >
                          Send setup email
                        </button>
                      ) : null}
                      {user.passwordSetAt && user.isActive ? (
                        <button
                          onClick={() =>
                            action(() => usersApi.sendResetEmail(user.id))
                          }
                        >
                          Send reset email
                        </button>
                      ) : null}
                      {user.isActive ? (
                        <button
                          className="danger"
                          onClick={() =>
                            action(() => usersApi.deactivateUser(user.id))
                          }
                        >
                          Deactivate
                        </button>
                      ) : (
                        <button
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
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
