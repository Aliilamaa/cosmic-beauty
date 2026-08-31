import { AppError } from "../utils/appError.js";
import { hmacIdentifier } from "../utils/authTokens.js";

const LOGIN_LIMITS = Object.freeze({ username: 10, username_source: 5 });
const RECOVERY_LIMITS = Object.freeze({ email: 5, email_source: 3 });

function createRateLimitService({
  pool,
  hmacKey,
  identifierName,
  windowMinutes,
  limits,
  blockedMessage,
  blockedCode,
}) {
  function keysFor(identifier, sourceAddress) {
    const pairScope = `${identifierName}_source`;
    return [
      {
        scope: identifierName,
        key: hmacIdentifier(`${identifierName}:${identifier}`, hmacKey),
      },
      {
        scope: pairScope,
        key: hmacIdentifier(
          `${pairScope}:${identifier}:${sourceAddress || "unknown"}`,
          hmacKey
        ),
      },
    ];
  }

  async function assertAllowed(identifier, sourceAddress) {
    const keys = keysFor(identifier, sourceAddress);
    const result = await pool.query(
      `SELECT blocked_until FROM auth_rate_limits
       WHERE key_hash = ANY($1::char(64)[]) AND blocked_until > now()`,
      [keys.map(({ key }) => key)]
    );
    if (result.rowCount > 0) {
      throw new AppError(429, blockedMessage, blockedCode);
    }
  }

  async function recordAttempt(identifier, sourceAddress) {
    for (const { scope, key } of keysFor(identifier, sourceAddress)) {
      const threshold = limits[scope];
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
        [key, scope, windowMinutes, threshold]
      );
    }
  }

  async function clearPair(identifier, sourceAddress) {
    const pair = keysFor(identifier, sourceAddress).find(
      ({ scope }) => scope === `${identifierName}_source`
    );
    await pool.query("DELETE FROM auth_rate_limits WHERE key_hash = $1", [
      pair.key,
    ]);
  }

  return { assertAllowed, clearPair, recordAttempt };
}

export function createLoginRateLimitService({ pool, hmacKey }) {
  const service = createRateLimitService({
    pool,
    hmacKey,
    identifierName: "username",
    windowMinutes: 15,
    limits: LOGIN_LIMITS,
    blockedMessage: "Unable to sign in. Try again later.",
    blockedCode: "LOGIN_THROTTLED",
  });
  return {
    assertAllowed: service.assertAllowed,
    clearPair: service.clearPair,
    recordFailure: service.recordAttempt,
  };
}

export function createPasswordRecoveryRateLimitService({ pool, hmacKey }) {
  const service = createRateLimitService({
    pool,
    hmacKey,
    identifierName: "email",
    windowMinutes: 30,
    limits: RECOVERY_LIMITS,
    blockedMessage: "Unable to request a password reset. Try again later.",
    blockedCode: "PASSWORD_RESET_THROTTLED",
  });
  return {
    assertAllowed: service.assertAllowed,
    recordAttempt: service.recordAttempt,
  };
}

export function createOrderRateLimitService({ pool, hmacKey }) {
  const limits = { order_source: 20, order_phone: 8, order_email: 8 };
  const keyFor = (scope, value) => ({
    scope,
    key: hmacIdentifier(`${scope}:${value || "unknown"}`, hmacKey),
  });
  const keysFor = ({ email, phone, sourceAddress }) => [
    keyFor("order_source", sourceAddress),
    keyFor("order_phone", phone),
    keyFor("order_email", email),
  ];
  async function assertAllowed(identity) {
    const result = await pool.query(
      `SELECT 1 FROM auth_rate_limits
       WHERE key_hash=ANY($1::char(64)[]) AND blocked_until>now() LIMIT 1`,
      [keysFor(identity).map(({ key }) => key)]
    );
    if (result.rowCount)
      throw new AppError(
        429,
        "Unable to place the Order. Try again later.",
        "ORDER_THROTTLED"
      );
  }
  async function recordAttempt(identity) {
    for (const { scope, key } of keysFor(identity)) {
      await pool.query(
        `INSERT INTO auth_rate_limits
          (key_hash,scope,window_started_at,expires_at,attempt_count,blocked_until,updated_at)
         VALUES($1,$2,now(),now()+interval '30 minutes',1,NULL,now())
         ON CONFLICT(key_hash) DO UPDATE SET
           scope=EXCLUDED.scope,
           window_started_at=CASE WHEN auth_rate_limits.expires_at<=now() THEN now() ELSE auth_rate_limits.window_started_at END,
           attempt_count=CASE WHEN auth_rate_limits.expires_at<=now() THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
           blocked_until=CASE WHEN (CASE WHEN auth_rate_limits.expires_at<=now() THEN 1 ELSE auth_rate_limits.attempt_count+1 END)>=$3
             THEN now()+interval '30 minutes' ELSE NULL END,
           expires_at=CASE WHEN auth_rate_limits.expires_at<=now() THEN now()+interval '30 minutes' ELSE auth_rate_limits.expires_at END,
           updated_at=now()`,
        [key, scope, limits[scope]]
      );
    }
  }
  return { assertAllowed, recordAttempt };
}

export function createTrackOrderRateLimitService({ pool, hmacKey }) {
  // The target scope is keyed by Tracking ID so brute-forcing the phone number
  // for one known Order is blocked even when attempts come from many addresses.
  const limits = { track_order_source: 30, track_order_target: 10 };
  const keyFor = (scope, value) => ({
    scope,
    key: hmacIdentifier(`${scope}:${value || "unknown"}`, hmacKey),
  });
  const keysFor = ({ trackingId, sourceAddress }) => [
    keyFor("track_order_source", sourceAddress),
    keyFor("track_order_target", trackingId),
  ];
  async function assertAllowed(identity) {
    const result = await pool.query(
      `SELECT 1 FROM auth_rate_limits
       WHERE key_hash=ANY($1::char(64)[]) AND blocked_until>now() LIMIT 1`,
      [keysFor(identity).map(({ key }) => key)]
    );
    if (result.rowCount)
      throw new AppError(
        429,
        "Too many lookups. Try again later.",
        "TRACK_ORDER_THROTTLED"
      );
  }
  async function recordAttempt(identity) {
    for (const { scope, key } of keysFor(identity)) {
      await pool.query(
        `INSERT INTO auth_rate_limits
          (key_hash,scope,window_started_at,expires_at,attempt_count,blocked_until,updated_at)
         VALUES($1,$2,now(),now()+interval '30 minutes',1,NULL,now())
         ON CONFLICT(key_hash) DO UPDATE SET
           scope=EXCLUDED.scope,
           window_started_at=CASE WHEN auth_rate_limits.expires_at<=now() THEN now() ELSE auth_rate_limits.window_started_at END,
           attempt_count=CASE WHEN auth_rate_limits.expires_at<=now() THEN 1 ELSE auth_rate_limits.attempt_count+1 END,
           blocked_until=CASE WHEN (CASE WHEN auth_rate_limits.expires_at<=now() THEN 1 ELSE auth_rate_limits.attempt_count+1 END)>=$3
             THEN now()+interval '30 minutes' ELSE NULL END,
           expires_at=CASE WHEN auth_rate_limits.expires_at<=now() THEN now()+interval '30 minutes' ELSE auth_rate_limits.expires_at END,
           updated_at=now()`,
        [key, scope, limits[scope]]
      );
    }
  }
  return { assertAllowed, recordAttempt };
}
