import { AppError } from "../utils/appError.js";
import { hmacIdentifier } from "../utils/authTokens.js";

const WINDOW_MINUTES = 15;
const LIMITS = Object.freeze({ username: 10, username_source: 5 });

export function createLoginRateLimitService({ pool, hmacKey }) {
  function keysFor(username, sourceAddress) {
    return [
      {
        scope: "username",
        key: hmacIdentifier(`username:${username}`, hmacKey),
      },
      {
        scope: "username_source",
        key: hmacIdentifier(
          `username_source:${username}:${sourceAddress || "unknown"}`,
          hmacKey
        ),
      },
    ];
  }

  async function assertAllowed(username, sourceAddress) {
    const keys = keysFor(username, sourceAddress);
    const result = await pool.query(
      `SELECT blocked_until FROM auth_rate_limits
       WHERE key_hash = ANY($1::char(64)[]) AND blocked_until > now()`,
      [keys.map(({ key }) => key)]
    );
    if (result.rowCount > 0) {
      throw new AppError(
        429,
        "Unable to sign in. Try again later.",
        "LOGIN_THROTTLED"
      );
    }
  }

  async function recordFailure(username, sourceAddress) {
    for (const { scope, key } of keysFor(username, sourceAddress)) {
      const threshold = LIMITS[scope];
      await pool.query(
        `INSERT INTO auth_rate_limits
          (key_hash, scope, window_started_at, expires_at, attempt_count, blocked_until, updated_at)
         VALUES ($1, $2, now(), now() + ($3 * interval '1 minute'), 1, NULL, now())
         ON CONFLICT (key_hash) DO UPDATE SET
           scope = EXCLUDED.scope,
           window_started_at = CASE WHEN auth_rate_limits.expires_at <= now() THEN now() ELSE auth_rate_limits.window_started_at END,
           attempt_count = CASE WHEN auth_rate_limits.expires_at <= now() THEN 1 ELSE auth_rate_limits.attempt_count + 1 END,
           blocked_until = CASE
             WHEN (CASE WHEN auth_rate_limits.expires_at <= now() THEN 1 ELSE auth_rate_limits.attempt_count + 1 END) >= $4
             THEN now() + ($3 * interval '1 minute') ELSE NULL END,
           expires_at = CASE
             WHEN auth_rate_limits.expires_at <= now()
               OR (CASE WHEN auth_rate_limits.expires_at <= now() THEN 1 ELSE auth_rate_limits.attempt_count + 1 END) >= $4
             THEN now() + ($3 * interval '1 minute') ELSE auth_rate_limits.expires_at END,
           updated_at = now()`,
        [key, scope, WINDOW_MINUTES, threshold]
      );
    }
  }

  async function clearPair(username, sourceAddress) {
    const pair = keysFor(username, sourceAddress).find(
      ({ scope }) => scope === "username_source"
    );
    await pool.query("DELETE FROM auth_rate_limits WHERE key_hash = $1", [
      pair.key,
    ]);
  }

  return { assertAllowed, clearPair, recordFailure };
}
