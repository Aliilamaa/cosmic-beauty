import { isVersionConflict } from "../services/api.js";

/**
 * Builders for the sentence an Admin mutation puts in a toast.
 *
 * Every Admin surface phrases its outcomes the same way, so these live in one
 * place rather than being re-typed at each call site. They return the whole
 * showToast payload except the key, which is the caller's to supply because
 * only the caller knows which entity it is acting on.
 *
 * `action` is always the lower-case verb phrase for the attempt, written so
 * it reads correctly after "Couldn't": "save the product", "archive Dior",
 * "adjust stock".
 */

/* A server message is only worth appending when it says something the verb
   does not. Validation and conflict text is written for the user; a stack
   trace, a bare status line or an opaque code is not, so those are dropped
   and the caller's own sentence stands alone. */
function safeDetail(error) {
  const raw = String(error?.message ?? "").trim();
  if (!raw) return "";
  if (raw.length > 140) return "";
  if (/^[A-Z0-9_]+$/.test(raw)) return "";
  if (/^(failed to fetch|network|internal server error)/i.test(raw)) return "";
  return raw.endsWith(".") ? raw : `${raw}.`;
}

/**
 * The terminal toast for a mutation that did not commit.
 *
 * A version conflict is deliberately a warning rather than an error: nothing
 * is broken and nothing is lost, the record simply moved underneath the user
 * and needs another look. Treating it as an error would tell them something
 * went wrong when what they actually need to do is reload and retry.
 */
export function mutationErrorToast(action, error, options = {}) {
  if (isVersionConflict(error)) {
    return {
      tone: "warning",
      message: `Couldn't ${action}. Someone else changed this first — reload the latest version and try again.`,
      ...options,
    };
  }
  const detail = safeDetail(error);
  return {
    tone: "error",
    message: `Couldn't ${action}.${detail ? ` ${detail}` : ""}`,
    ...options,
  };
}

/**
 * The mutation committed, but a refresh the flow already depended on did not.
 * A success toast here would be a lie -- the write landed, but what is on
 * screen is no longer known to match it -- so this is a warning that says
 * both halves.
 */
export function refreshWarningToast(outcome, options = {}) {
  return {
    tone: "warning",
    message: `${outcome} The latest data couldn't be loaded, so this view may be out of date.`,
    ...options,
  };
}

/** A blocked submit, summarising inline field errors that stay put. */
export function validationToast(action, options = {}) {
  return {
    tone: "warning",
    message: `Couldn't ${action}. Check the highlighted fields.`,
    ...options,
  };
}

export function successToast(outcome, options = {}) {
  return { tone: "success", message: outcome, ...options };
}
