import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";
import AdminIcon from "../components/AdminIcon.jsx";
import AdminModal from "../components/AdminModal.jsx";
import ConfirmActionDialog from "../components/ConfirmActionDialog.jsx";
import FormField from "../components/FormField.jsx";
import { useAuth } from "../hooks/useAuth.js";
import { ToastContext } from "../hooks/useToast.js";
import {
  mutationErrorToast,
  refreshWarningToast,
  successToast,
  validationToast,
} from "../utils/mutationFeedback.js";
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
  return (
    <span className={`email-delivery-status status-${delivery.status}`}>
      <strong>
        {delivery.purpose === "setup" ? "Setup email" : "Reset email"}:{" "}
        {EMAIL_STATUS_LABELS[delivery.status] || "Unavailable"}
      </strong>
      <small>Updated {formatLebanonDate(delivery.updatedAt)}</small>
    </span>
  );
}

function EditUserDialog({
  user,
  form,
  errors,
  busy,
  isSelf,
  onChange,
  onSubmit,
  onClose,
}) {
  const nameInputRef = useRef(null);
  return (
    <AdminModal
      title={`Edit ${user.name}`}
      busy={busy}
      initialFocusRef={nameInputRef}
      onClose={onClose}
    >
      <form onSubmit={onSubmit} className="stack-form" noValidate>
        <FormField
          label="Display name"
          error={errors.name}
          errorId="edit-name-error"
        >
          <input
            ref={nameInputRef}
            required
            minLength={2}
            maxLength={120}
            disabled={busy}
            aria-invalid={errors.name ? "true" : undefined}
            aria-describedby={errors.name ? "edit-name-error" : undefined}
            value={form.name}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </FormField>
        <FormField
          label="Username"
          error={errors.username}
          errorId="edit-username-error"
        >
          <input
            required
            minLength={3}
            maxLength={32}
            autoComplete="off"
            disabled={busy}
            aria-invalid={errors.username ? "true" : undefined}
            aria-describedby={
              errors.username ? "edit-username-error" : undefined
            }
            value={form.username}
            onChange={(event) => onChange({ username: event.target.value })}
          />
          <small className="field-hint">{USERNAME_POLICY_HELP}</small>
        </FormField>
        <FormField
          label="Email"
          error={errors.email}
          errorId="edit-email-error"
        >
          <input
            type="email"
            required
            disabled={busy}
            aria-invalid={errors.email ? "true" : undefined}
            aria-describedby={errors.email ? "edit-email-error" : undefined}
            value={form.email}
            onChange={(event) => onChange({ email: event.target.value })}
          />
        </FormField>
        {isSelf ? (
          <FormField
            label="Current password"
            error={errors.currentPassword}
            errorId="edit-current-password-error"
          >
            <input
              type="password"
              autoComplete="current-password"
              disabled={busy}
              aria-invalid={errors.currentPassword ? "true" : undefined}
              aria-describedby={
                errors.currentPassword
                  ? "edit-current-password-error"
                  : undefined
              }
              value={form.currentPassword}
              onChange={(event) =>
                onChange({ currentPassword: event.target.value })
              }
            />
            <small className="field-hint">
              Only required if you change your own email.
            </small>
          </FormField>
        ) : null}
        {errors.general ? (
          <p className="field-error" role="alert">
            {errors.general}
          </p>
        ) : null}
        <div className="button-row">
          <button type="submit" disabled={busy}>
            {busy ? "Saving…" : "Save changes"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </form>
    </AdminModal>
  );
}

function CreateUserDialog({
  form,
  creating,
  errors,
  usernameError,
  usernameInputRef,
  onChange,
  onSubmit,
  onClose,
}) {
  const nameInputRef = useRef(null);
  return (
    <AdminModal
      title="Create user"
      className="admin-create-staff-dialog"
      busy={creating}
      initialFocusRef={nameInputRef}
      onClose={onClose}
    >
      <p className="field-hint">
        Staff manage the catalog and orders. Admins additionally reach finance,
        settings and this Users screen.
      </p>
      {/* No password field, by design: the new account is created without a
          password and its owner sets one from the setup email. Nobody else
          ever knows the credential. */}
      <p className="field-hint">
        A setup email is sent so they can choose their own password. No
        temporary password is created.
      </p>
      <form onSubmit={onSubmit} className="stack-form" noValidate>
        {errors.general ? (
          <p className="form-error" role="alert">
            {errors.general}
          </p>
        ) : null}
        <FormField label="Name" error={errors.name} errorId="create-name-error">
          <input
            ref={nameInputRef}
            required
            minLength={2}
            maxLength={120}
            aria-invalid={Boolean(errors.name)}
            aria-describedby={errors.name ? "create-name-error" : undefined}
            disabled={creating}
            value={form.name}
            onChange={(event) => onChange({ name: event.target.value })}
          />
        </FormField>
        <FormField
          label="Email"
          error={errors.email}
          errorId="create-email-error"
        >
          <input
            type="email"
            pattern={"[^\\s@]+@[^\\s@]+\\.[^\\s@]+"}
            maxLength={254}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? "create-email-error" : undefined}
            required
            disabled={creating}
            value={form.email}
            onChange={(event) => onChange({ email: event.target.value })}
          />
        </FormField>
        <FormField
          label="Username"
          error={usernameError}
          errorId="create-username-error"
        >
          <input
            ref={usernameInputRef}
            required
            autoComplete="off"
            minLength={3}
            maxLength={32}
            aria-label="Username"
            aria-invalid={usernameError ? "true" : undefined}
            aria-describedby={
              usernameError ? "create-username-error" : undefined
            }
            disabled={creating}
            value={form.username}
            onChange={(event) => onChange({ username: event.target.value })}
          />
        </FormField>
        <FormField label="Role">
          <select
            disabled={creating}
            value={form.role}
            onChange={(event) => onChange({ role: event.target.value })}
          >
            <option value="staff">Staff</option>
            <option value="admin">Admin</option>
          </select>
        </FormField>
        <div className="button-row">
          <button type="submit" disabled={creating}>
            {creating ? "Creating user…" : "Create user"}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={creating}
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </form>
    </AdminModal>
  );
}

export default function AdminUsersPage() {
  const navigate = useNavigate();
  const { user: authUser, requireReauthentication } = useAuth();
  /* Read through the context rather than useToast(): the hook throws with no
     provider mounted, and this page must still render on its own. */
  const toast = useContext(ToastContext);
  const showToast = useCallback(
    (options) => toast?.showToast?.(options),
    [toast]
  );
  const [users, setUsers] = useState([]);
  const [form, setForm] = useState({
    name: "",
    username: "",
    email: "",
    role: "staff",
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [creatingStaffOpen, setCreatingStaffOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createUsernameError, setCreateUsernameError] = useState("");
  const [createErrors, setCreateErrors] = useState({});
  const [deactivatingUser, setDeactivatingUser] = useState(null);
  const [busyUserIds, setBusyUserIds] = useState(() => new Set());
  const busyUserIdsRef = useRef(new Set());
  const [createUsernameFocusRevision, setCreateUsernameFocusRevision] =
    useState(0);
  const [actionMenu, setActionMenu] = useState(null);
  const [roleChange, setRoleChange] = useState(null);
  const [changingRole, setChangingRole] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [editForm, setEditForm] = useState(null);
  const [editErrors, setEditErrors] = useState({});
  const [savingEdit, setSavingEdit] = useState(false);
  const [resetEmailBusyUserIds, setResetEmailBusyUserIds] = useState(
    () => new Set()
  );
  const [loadError, setLoadError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [menuFocusRevision, setMenuFocusRevision] = useState(0);
  const requestSequence = useRef(0);
  const createStaffTriggerRef = useRef(null);
  const createUsernameRef = useRef(null);
  const actionMenuRefs = useRef(new Map());
  const actionMenuRef = useRef(null);
  const pendingMenuFocusId = useRef(null);
  const resetEmailBusyUserIdsRef = useRef(new Set());

  const load = useCallback(
    async ({ initial = false, announce = false } = {}) => {
      const requestId = ++requestSequence.current;
      if (initial) setLoading(true);
      else setRefreshing(true);
      try {
        const result = await usersApi.getUsers();
        if (requestId !== requestSequence.current) return "stale";
        setUsers(result.users);
        setLoadError("");
        setRefreshError("");
        if (announce)
          /* A deliberate, non-mutating refresh the user asked for: info, not
             success -- nothing was changed. */
          showToast({
            tone: "info",
            message: "Password email statuses refreshed.",
            key: "users:list:refresh",
          });
        return true;
      } catch (requestError) {
        if (requestId !== requestSequence.current) return "stale";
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
    [showToast]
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
    if (createUsernameFocusRevision > 0) createUsernameRef.current?.focus();
  }, [createUsernameFocusRevision]);

  // Shared focus-return path for every menu action: whatever it opened
  // (a modal) or did (an immediate call) is gone by the time this runs, so
  // the row's own 3-dot trigger -- the one control guaranteed to still be
  // mounted -- is always the right place to land focus back on.
  useEffect(() => {
    const userId = pendingMenuFocusId.current;
    if (!userId) return;
    actionMenuRefs.current.get(userId)?.focus();
    pendingMenuFocusId.current = null;
  }, [menuFocusRevision, users]);

  function returnFocusToMenuTrigger(userId) {
    pendingMenuFocusId.current = userId;
    setMenuFocusRevision((revision) => revision + 1);
  }

  useEffect(() => {
    if (!actionMenu) return undefined;
    actionMenuRef.current?.querySelector("button:not(:disabled)")?.focus();
    function close(event) {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (
        event.type === "pointerdown" &&
        (actionMenuRef.current?.contains(event.target) ||
          actionMenuRefs.current.get(actionMenu.userId)?.contains(event.target))
      )
        return;
      setActionMenu(null);
      if (
        event.type !== "pointerdown" ||
        !event.target.closest?.("button, a, input, select, textarea")
      )
        actionMenuRefs.current.get(actionMenu.userId)?.focus();
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [actionMenu]);

  function menuKeyDown(event) {
    if (event.key === "Tab") {
      event.preventDefault();
      setActionMenu(null);
      returnFocusToMenuTrigger(actionMenu.userId);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const controls = [
      ...actionMenuRef.current.querySelectorAll("button:not(:disabled)"),
    ];
    const index = controls.indexOf(document.activeElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? controls.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + controls.length) %
            controls.length;
    controls[next]?.focus();
  }

  function toggleActionMenu(event, user) {
    if (actionMenu?.userId === user.id) {
      setActionMenu(null);
      return;
    }
    const bounds = event.currentTarget.getBoundingClientRect(),
      width = 200,
      estimatedHeight = 220,
      left = Math.max(
        8,
        Math.min(bounds.right - width, window.innerWidth - width - 8)
      ),
      top =
        bounds.bottom + estimatedHeight <= window.innerHeight - 8
          ? bounds.bottom + 4
          : Math.max(8, bounds.top - estimatedHeight - 4);
    setActionMenu({ userId: user.id, user, left, top });
  }

  function chooseAction(callback) {
    setActionMenu(null);
    callback();
  }

  function setActionMenuRef(userId, element) {
    if (element) actionMenuRefs.current.set(userId, element);
    else actionMenuRefs.current.delete(userId);
  }

  async function create(event) {
    event.preventDefault();
    if (creating) return;
    const errors = {};
    if (form.name.trim().length < 2 || form.name.trim().length > 120)
      errors.name = "Name must contain between 2 and 120 characters.";
    if (
      !form.email.trim() ||
      !event.currentTarget.querySelector('input[type="email"]').validity.valid
    )
      errors.email = "Enter a valid email address.";
    setCreateErrors(errors);
    if (Object.keys(errors).length) {
      window.requestAnimationFrame(() =>
        document
          .querySelector('.admin-create-staff-dialog [aria-invalid="true"]')
          ?.focus()
      );
      return;
    }
    const usernameError = usernameValidationError(form.username);
    if (usernameError) {
      setCreateUsernameError(usernameError);
      showToast(
        validationToast("create the account", {
          key: "user:new:create",
          announce: false,
        })
      );
      createUsernameRef.current?.focus();
      return;
    }
    setMutationError("");
    setRefreshError("");
    setCreating(true);
    try {
      const result = await usersApi.createUser({
        ...form,
        username: normalizeUsername(form.username),
      });
      setForm({ name: "", username: "", email: "", role: "staff" });
      setCreateUsernameError("");
      setCreatingStaffOpen(false);
      createStaffTriggerRef.current?.focus();
      /* The list reload is part of this flow, so the toast waits for it and
         reports the combined outcome rather than claiming success over a
         table that may not show the new account. */
      const refreshed = await load();
      showToast(
        refreshed !== true
          ? refreshWarningToast(result.message, { key: "user:new:create" })
          : successToast(result.message, { key: "user:new:create" })
      );
    } catch (requestError) {
      if (requestError.code === "USERNAME_CONFLICT") {
        setCreateUsernameError(requestError.message);
        setCreateUsernameFocusRevision((revision) => revision + 1);
      } else {
        setCreateErrors({
          [requestError.code === "EMAIL_CONFLICT" ? "email" : "general"]:
            requestError.message,
        });
      }
      /* One summary toast for the failure. The specific inline field error
         set above is what says which field, and stays exactly where it was. */
      showToast(
        mutationErrorToast("create the account", requestError, {
          key: "user:new:create",
          announce: false,
        })
      );
    } finally {
      setCreating(false);
    }
  }

  function updateCreateForm(patch) {
    setForm((current) => ({ ...current, ...patch }));
    setCreateErrors((current) => ({
      ...current,
      general: "",
      ...Object.fromEntries(Object.keys(patch).map((field) => [field, ""])),
    }));
    if (Object.prototype.hasOwnProperty.call(patch, "username"))
      setCreateUsernameError("");
  }

  function openCreateStaff() {
    setMutationError("");
    setCreateErrors({});
    setCreateUsernameError("");
    setCreatingStaffOpen(true);
  }

  function closeCreateStaff() {
    if (creating) return;
    setCreatingStaffOpen(false);
    setCreateUsernameError("");
    createStaffTriggerRef.current?.focus();
  }

  function beginEditUser(user) {
    setMutationError("");
    setEditingUser(user);
    setEditForm({
      name: user.name,
      username: user.username,
      email: user.email,
      currentPassword: "",
    });
    setEditErrors({});
  }

  function closeEditUser() {
    if (savingEdit) return;
    returnFocusToMenuTrigger(editingUser?.id);
    setEditingUser(null);
    setEditForm(null);
    setEditErrors({});
  }

  function updateEditForm(patch) {
    setEditForm((current) => ({ ...current, ...patch }));
    setEditErrors((current) => {
      const next = { ...current, general: "" };
      for (const key of Object.keys(patch)) next[key] = "";
      return next;
    });
  }

  // Each field is its own endpoint on the server (Display Name, Username and
  // Email are changed independently, matching that separation), so each is
  // submitted -- and can fail -- independently. A field that already saved
  // becomes the new baseline rather than being resent if the admin retries
  // after a later field's error.
  async function saveEditedUser(event) {
    event.preventDefault();
    if (savingEdit || !editingUser) return;
    const original = editingUser;
    const isSelf = authUser.id === original.id;
    const name = editForm.name.trim();
    const username = normalizeUsername(editForm.username);
    const email = editForm.email.trim();

    const nextErrors = {};
    if (name.length < 2 || name.length > 120)
      nextErrors.name = "Name must contain between 2 and 120 characters";
    const usernameChanged = username !== original.username;
    if (usernameChanged) {
      const usernameError = usernameValidationError(username);
      if (usernameError) nextErrors.username = usernameError;
    }
    const emailChanged = email !== original.email;
    if (isSelf && emailChanged && !editForm.currentPassword)
      nextErrors.currentPassword =
        "Current password is required to change your own email";
    if (Object.keys(nextErrors).length) {
      setEditErrors(nextErrors);
      return;
    }

    setMutationError("");
    setRefreshError("");
    setSavingEdit(true);
    let workingUser = original;
    /* This save is three independent requests. Any of them can commit and a
       later one still fail, so the fields that actually landed are tracked
       here: the terminal toast has to say "name saved, email not" rather
       than a flat error that implies nothing was written. */
    const committed = [];
    const editKey = `user:${original.id}:edit`;
    const partialFailure = (requestError) => {
      if (!committed.length) {
        showToast(
          mutationErrorToast(
            `update ${original.name}'s account`,
            requestError,
            {
              key: editKey,
              announce: false,
            }
          )
        );
        return;
      }
      showToast({
        tone: "warning",
        message: `Only part of ${original.name}'s account was updated. ${committed.join(" and ")} saved; the rest did not. Check the highlighted field.`,
        key: editKey,
        announce: false,
      });
    };
    try {
      if (name !== original.name) {
        try {
          const result = await usersApi.changeUserName(original.id, name);
          workingUser = { ...workingUser, name: result.user.name };
          setUsers((current) =>
            current.map((currentUser) =>
              currentUser.id === original.id
                ? { ...currentUser, name: result.user.name }
                : currentUser
            )
          );
        } catch (requestError) {
          setEditErrors({ name: requestError.message });
          partialFailure(requestError);
          return;
        }
      }
      if (emailChanged) {
        try {
          const result = await usersApi.changeUserEmail(
            original.id,
            email,
            isSelf ? editForm.currentPassword : undefined
          );
          workingUser = { ...workingUser, email: result.user.email };
          setUsers((current) =>
            current.map((currentUser) =>
              currentUser.id === original.id
                ? { ...currentUser, email: result.user.email }
                : currentUser
            )
          );
          committed.push("Name");
        } catch (requestError) {
          const field =
            requestError.code === "INVALID_CURRENT_PASSWORD"
              ? "currentPassword"
              : "email";
          setEditErrors({ [field]: requestError.message });
          setEditingUser(workingUser);
          setEditForm((current) => ({ ...current, name: workingUser.name }));
          partialFailure(requestError);
          return;
        }
      }
      if (usernameChanged) {
        try {
          const result = await usersApi.changeUsername(
            original.id,
            username,
            workingUser.username
          );
          if (result.requiresReauthentication) {
            flushSync(() => requireReauthentication());
            navigate("/admin/login", {
              replace: true,
              state: { message: "Username changed. Sign in again." },
            });
            return;
          }
          committed.push("Email");
          workingUser = { ...workingUser, username: result.user.username };
          setUsers((current) =>
            current.map((currentUser) =>
              currentUser.id === original.id
                ? { ...currentUser, username: result.user.username }
                : currentUser
            )
          );
        } catch (requestError) {
          if (requestError.code === "USER_CONFLICT") {
            setMutationError(requestError.message);
            setEditingUser(null);
            setEditForm(null);
            partialFailure(requestError);
            await load();
            return;
          }
          setEditErrors({ username: requestError.message });
          partialFailure(requestError);
          setEditingUser(workingUser);
          setEditForm((current) => ({
            ...current,
            name: workingUser.name,
            email: workingUser.email,
          }));
          return;
        }
      }
      showToast(
        successToast(`${workingUser.name}'s account was updated.`, {
          key: editKey,
        })
      );
      returnFocusToMenuTrigger(original.id);
      setEditingUser(null);
      setEditForm(null);
      setEditErrors({});
    } finally {
      setSavingEdit(false);
    }
  }

  async function action(callback, userId, label = "complete that action") {
    if (busyUserIdsRef.current.has(userId)) return;
    busyUserIdsRef.current.add(userId);
    setBusyUserIds(new Set(busyUserIdsRef.current));
    setMutationError("");
    setRefreshError("");
    const key = `user:${userId ?? "list"}:action`;
    try {
      const result = await callback();
      const refreshed = await load();
      if (result?.message)
        showToast(
          refreshed !== true
            ? refreshWarningToast(result.message, { key })
            : successToast(result.message, { key })
        );
    } catch (requestError) {
      setMutationError(requestError.message);
      showToast(
        mutationErrorToast(label, requestError, { key, announce: false })
      );
    } finally {
      busyUserIdsRef.current.delete(userId);
      setBusyUserIds(new Set(busyUserIdsRef.current));
      if (userId) returnFocusToMenuTrigger(userId);
    }
  }

  /* Role changes go through the shared confirm dialog rather than firing
     straight off the menu: this one grants or removes access to finance,
     settings and Users itself, which is not something to do on a mis-click. */
  function beginRoleChange(user) {
    setMutationError("");
    setRoleChange({
      userId: user.id,
      name: user.name,
      from: user.role,
      to: user.role === "admin" ? "staff" : "admin",
    });
  }

  function closeRoleChange() {
    if (changingRole) return;
    const userId = roleChange?.userId;
    setRoleChange(null);
    if (userId) returnFocusToMenuTrigger(userId);
  }

  async function confirmRoleChange() {
    if (!roleChange || changingRole) return;
    const { userId, to } = roleChange;
    setChangingRole(true);
    try {
      await action(
        () => usersApi.changeUserRole(userId, to),
        userId,
        "change the role"
      );
      setRoleChange(null);
    } finally {
      setChangingRole(false);
    }
  }

  async function sendResetEmail(userId) {
    /* The popover is transient, but the request is not. Keep the guard in a
       ref keyed by user so reopening the menu cannot enqueue the same action
       again before React has rendered its disabled state. */
    if (resetEmailBusyUserIdsRef.current.has(userId)) return;
    resetEmailBusyUserIdsRef.current.add(userId);
    setResetEmailBusyUserIds(new Set(resetEmailBusyUserIdsRef.current));
    try {
      await action(
        () => usersApi.sendResetEmail(userId),
        userId,
        "send the reset email"
      );
    } finally {
      resetEmailBusyUserIdsRef.current.delete(userId);
      setResetEmailBusyUserIds(new Set(resetEmailBusyUserIdsRef.current));
    }
  }

  /* The client-side half of the final-Admin rule. The service and the
     admin_users_retention_trigger are what actually enforce it; this only
     keeps the UI from offering an action that is guaranteed to fail. */
  const activeAdminCount = users.filter(
    (user) => user.role === "admin" && user.isActive
  ).length;
  const isFinalActiveAdmin = (user) =>
    user.role === "admin" && user.isActive && activeAdminCount <= 1;

  const errors = [loadError, refreshError, mutationError].filter(Boolean);

  return (
    /* Users first, Create user behind a button and a centred modal --
       there is no longer a permanently-open form above the list a merchant
       has to scroll past just to find the people already on the account. */
    <div className="admin-users-page">
      <section className="panel" aria-busy={loading || refreshing}>
        <div className="section-heading users-heading-row">
          <h2>Users</h2>
          <div className="action-list">
            <button
              type="button"
              className="secondary"
              disabled={loading || refreshing}
              onClick={() => void load({ announce: true })}
            >
              {refreshing ? "Refreshing…" : "Refresh password email status"}
            </button>
            <button
              ref={createStaffTriggerRef}
              type="button"
              onClick={openCreateStaff}
            >
              Create user
            </button>
          </div>
        </div>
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
            className="table-wrap admin-users-table-wrap admin-mobile-record-wrap"
            role="region"
            aria-label="Admin and Staff users"
            tabIndex="0"
          >
            <table className="admin-users-table admin-mobile-record-table">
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
                {users.map((user) => (
                  <tr key={user.id}>
                    <td
                      className="admin-user-identity admin-mobile-record-primary"
                      data-label="User"
                    >
                      <strong>{user.name}</strong>
                      <small>@{user.username}</small>
                      <small>{user.email}</small>
                    </td>
                    <td className="admin-user-role-cell" data-label="Role">
                      <span className="role-badge">
                        {user.role === "admin" ? "Admin" : "Staff"}
                      </span>
                    </td>
                    <td className="admin-user-status-cell" data-label="Status">
                      {/* A badge, not bare text: account state is the
                          column people scan this table for. */}
                      <span
                        className={`status-badge ${
                          !user.passwordSetAt
                            ? "badge-warning"
                            : user.isActive
                              ? "badge-success"
                              : "badge-neutral"
                        }`}
                      >
                        {!user.passwordSetAt
                          ? "Password required"
                          : user.isActive
                            ? "Active"
                            : "Deactivated"}
                      </span>
                    </td>
                    <td
                      className="admin-user-reset-cell admin-mobile-record-primary"
                      data-label="Password email"
                    >
                      <EmailDeliveryStatus
                        delivery={user.latestPasswordEmail}
                      />
                    </td>
                    <td
                      className="admin-user-created-cell admin-mobile-record-primary"
                      data-label="Created"
                    >
                      {formatLebanonDate(user.createdAt)}
                    </td>
                    <td
                      className="admin-user-actions-cell"
                      data-label="Actions"
                    >
                      <button
                        ref={(element) => setActionMenuRef(user.id, element)}
                        type="button"
                        className="admin-menu-trigger"
                        aria-label={`Actions for ${user.name}`}
                        aria-haspopup="menu"
                        aria-expanded={actionMenu?.userId === user.id}
                        onClick={(event) => toggleActionMenu(event, user)}
                      >
                        <AdminIcon name="more" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>
      {actionMenu ? (
        <div
          ref={actionMenuRef}
          className="user-actions-menu admin-menu"
          role="menu"
          onKeyDown={menuKeyDown}
          aria-label={`Actions for ${actionMenu.user.name}`}
          style={{ left: actionMenu.left, top: actionMenu.top }}
        >
          <button
            role="menuitem"
            onClick={() => chooseAction(() => beginEditUser(actionMenu.user))}
          >
            Edit
          </button>
          {/* A pending account gets its setup link re-sent through the same
              endpoint; the service corrects the purpose. Without this an
              Admin whose setup email was lost would have no way back in. */}
          {actionMenu.user.isActive ? (
            <button
              role="menuitem"
              disabled={resetEmailBusyUserIds.has(actionMenu.user.id)}
              aria-busy={resetEmailBusyUserIds.has(actionMenu.user.id)}
              onClick={() => {
                const userId = actionMenu.user.id;
                chooseAction(() => void sendResetEmail(userId));
              }}
            >
              {actionMenu.user.passwordSetAt
                ? "Send reset email"
                : "Resend setup email"}
            </button>
          ) : null}
          {authUser.id !== actionMenu.user.id &&
          !isFinalActiveAdmin(actionMenu.user) ? (
            <button
              role="menuitem"
              onClick={() => {
                const user = actionMenu.user;
                chooseAction(() => beginRoleChange(user));
              }}
            >
              {actionMenu.user.role === "admin" ? "Make Staff" : "Make Admin"}
            </button>
          ) : null}
          {actionMenu.user.passwordSetAt &&
          actionMenu.user.isActive &&
          authUser.id !== actionMenu.user.id &&
          !isFinalActiveAdmin(actionMenu.user) ? (
            <button
              role="menuitem"
              className="admin-menu-danger"
              disabled={busyUserIds.has(actionMenu.user.id)}
              onClick={() => {
                const user = actionMenu.user;
                chooseAction(() => setDeactivatingUser(user));
              }}
            >
              Deactivate
            </button>
          ) : actionMenu.user.passwordSetAt && !actionMenu.user.isActive ? (
            <button
              role="menuitem"
              disabled={busyUserIds.has(actionMenu.user.id)}
              onClick={() => {
                const userId = actionMenu.user.id;
                chooseAction(() =>
                  action(
                    () => usersApi.reactivateUser(userId),
                    userId,
                    "reactivate the account"
                  )
                );
              }}
            >
              {busyUserIds.has(actionMenu.user.id)
                ? "Reactivating…"
                : "Reactivate"}
            </button>
          ) : null}
        </div>
      ) : null}
      {deactivatingUser ? (
        <ConfirmActionDialog
          title="Deactivate this user?"
          message={`${deactivatingUser.name} will lose access and their active sessions will end. You can reactivate the account later.`}
          confirmLabel={
            busyUserIds.has(deactivatingUser.id)
              ? "Deactivating…"
              : "Deactivate"
          }
          danger
          pending={busyUserIds.has(deactivatingUser.id)}
          onCancel={() => {
            if (busyUserIdsRef.current.has(deactivatingUser.id)) return;
            returnFocusToMenuTrigger(deactivatingUser.id);
            setDeactivatingUser(null);
          }}
          onConfirm={async () => {
            if (busyUserIdsRef.current.has(deactivatingUser.id)) return;
            await action(
              () => usersApi.deactivateUser(deactivatingUser.id),
              deactivatingUser.id,
              "deactivate the account"
            );
            setDeactivatingUser(null);
          }}
        />
      ) : null}
      {roleChange ? (
        <ConfirmActionDialog
          title={
            roleChange.to === "admin"
              ? "Make this user an Admin"
              : "Make this user Staff"
          }
          message={
            roleChange.to === "admin"
              ? `${roleChange.name} will gain Admin access, including finance, settings and Users.`
              : `${roleChange.name} will lose Admin access and keep catalog and order permissions only.`
          }
          confirmLabel={roleChange.to === "admin" ? "Make Admin" : "Make Staff"}
          danger={roleChange.to === "staff"}
          pending={changingRole}
          onConfirm={() => void confirmRoleChange()}
          onCancel={closeRoleChange}
        />
      ) : null}
      {editingUser ? (
        <EditUserDialog
          user={editingUser}
          form={editForm}
          errors={editErrors}
          busy={savingEdit}
          isSelf={authUser.id === editingUser.id}
          onChange={updateEditForm}
          onSubmit={saveEditedUser}
          onClose={closeEditUser}
        />
      ) : null}
      {creatingStaffOpen ? (
        <CreateUserDialog
          form={form}
          errors={createErrors}
          creating={creating}
          usernameError={createUsernameError}
          usernameInputRef={createUsernameRef}
          onChange={updateCreateForm}
          onSubmit={create}
          onClose={closeCreateStaff}
        />
      ) : null}
    </div>
  );
}
