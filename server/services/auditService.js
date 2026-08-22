import { createId } from "../utils/authTokens.js";

export async function recordAudit(
  queryable,
  { actorUserId = null, action, targetType, targetId = null, metadata = {} }
) {
  await queryable.query(
    `INSERT INTO audit_events
      (id, actor_user_id, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [createId(), actorUserId, action, targetType, targetId, metadata]
  );
}
