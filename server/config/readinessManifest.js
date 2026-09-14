/* The exact runtime privilege contract for the deployed application role.
 *
 * This is a contract, not a floor: readiness fails on excess privilege exactly as
 * loudly as on missing privilege, because a runtime identity that can do more than
 * it needs is the thing least-privilege exists to prevent. INFRA-1e only verifies;
 * INFRA-2 writes the GRANT/REVOKE statements this file specifies.
 *
 * Every entry was derived from the application's own SQL plus the trigger bodies in
 * db/migrations, and several are not visible from a plain reading of the write
 * statements:
 *
 *   [C]  ON CONFLICT DO UPDATE requires UPDATE, even with no UPDATE ... SET anywhere.
 *   [L]  SELECT ... FOR UPDATE requires UPDATE -- in PostgreSQL ACL_SELECT_FOR_UPDATE
 *        is ACL_UPDATE -- even though the statement only reads.
 *   [T]  No trigger function in this schema is SECURITY DEFINER, so every trigger runs
 *        as the application role and its writes need grants the application's own SQL
 *        never implies.
 */

export const RELATION_KIND = Object.freeze({
  TABLE: "r",
  VIEW: "v",
});

/* 46 ordinary tables. A relation listed here that turns up as anything other than an
   ordinary table fails readiness rather than being checked under the wrong contract. */
export const RUNTIME_TABLE_PRIVILEGES = Object.freeze({
  admin_notifications: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_password_tokens: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_session_csrf_tokens: ["SELECT", "INSERT", "DELETE"],
  admin_sessions: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_users: ["SELECT", "INSERT", "UPDATE"],
  audit_events: ["INSERT"],
  auth_rate_limits: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [C]
  brand_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  brand_images: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [L]
  catalog_brands: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_categories: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_products: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_skus: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [T] sync_catalog_sku()
  category_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  category_images: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [L]
  content_about: ["SELECT", "INSERT", "UPDATE"],
  content_homepage: ["SELECT", "INSERT", "UPDATE"],
  content_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  content_images: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [L]
  content_policies: ["SELECT", "INSERT", "UPDATE"], // [L]
  custom_set_component_groups: ["SELECT", "INSERT", "DELETE"],
  custom_set_group_choices: ["SELECT", "INSERT", "DELETE"],
  email_deliveries: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  email_delivery_attempts: ["INSERT"],
  email_webhook_events: ["INSERT"],
  inventory_history: ["SELECT", "INSERT"],
  inventory_levels: ["SELECT", "INSERT", "UPDATE", "DELETE"], // [T] ensure_variant_inventory()
  order_inventory_allocations: ["SELECT", "INSERT", "UPDATE"],
  order_item_components: ["SELECT", "INSERT"],
  order_items: ["SELECT", "INSERT"],
  order_status_history: ["SELECT", "INSERT"],
  orders: ["SELECT", "INSERT", "UPDATE"],
  product_complete_look: ["SELECT", "INSERT", "DELETE"],
  product_images: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  product_option_types: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  product_option_values: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  product_quick_facts: ["SELECT", "INSERT", "DELETE"],
  /* No INSERT: an exhaustive search finds one DELETE and reads, and no writer
     anywhere. reserve_catalog_slug() is a BEFORE trigger that writes nothing. */
  product_slug_history: ["SELECT", "DELETE"],
  product_variants: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  simple_inventory_levels: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  store_details: ["SELECT", "INSERT", "UPDATE"], // [C]
  transactions: ["SELECT", "INSERT"],
  variant_option_values: ["SELECT", "INSERT", "DELETE"],
  /* Orphaned by migration 020, which renamed the original table aside and put a view
     in its place. Nothing in production references it, so the runtime role gets
     nothing -- a blanket GRANT ON ALL TABLES would fail readiness right here. */
  migration_020_legacy_product_set_components: [],
  /* Migration 020's rollback scaffolding: it snapshots pre-020 custom-set pricing so
     down() can restore it, and is empty after a fresh 001-026. No production code
     references it, so the runtime role gets nothing here either. */
  migration_020_custom_set_legacy_state: [],
});

/* A view, not a table: migration 020 replaced the table of this name with
   CREATE VIEW ... over custom_set_component_groups JOIN custom_set_group_choices.
   PostgreSQL defaults views to security_invoker = false, so it reads its base
   relations with the view owner's privileges and the runtime role needs SELECT on
   the view and nothing on the bases beyond what it already holds in its own right. */
export const RUNTIME_VIEW_PRIVILEGES = Object.freeze({
  product_set_components: ["SELECT"],
});

/* Verification-only, deliberately separate from runtime data. */
export const LEDGER_TABLE_PRIVILEGES = Object.freeze({
  pgmigrations: ["SELECT"],
});

/* nextval() requires USAGE (or UPDATE). The application never calls nextval,
   currval or setval explicitly -- orders.order_number is filled by its column
   DEFAULT -- so SELECT and UPDATE are excess and are rejected.
   pgmigrations_id_seq is migrator-only: any privilege there would hand the runtime
   role a write path into the migration ledger. */
export const RUNTIME_SEQUENCE_PRIVILEGES = Object.freeze({
  orders_order_number_seq: ["USAGE"],
  pgmigrations_id_seq: [],
});

/* The only application routines the runtime role may invoke directly.
 *
 * The 32 trigger functions are deliberately absent: PostgreSQL checks EXECUTE on a
 * trigger function at CREATE TRIGGER time, not when it fires, so they need no grant.
 * These three are different. They are called from inside trigger bodies via
 * PERFORM/SELECT, which is an ordinary function call and IS checked against the
 * invoking role -- INFRA-2B proved that by failing a product insert with "permission
 * denied for function validate_set_integrity_for" raised from enforce_set_integrity().
 *
 * Granting them is safe on their own terms: all three are SECURITY INVOKER, write
 * nothing, and read only relations the runtime role can already SELECT, so a direct
 * call can reach nothing the caller could not reach anyway.
 *
 * Identity is the full signature, never the bare name: PostgreSQL permits overloading,
 * and a name-only contract would silently accept an added overload.
 */
export const RUNTIME_ROUTINE_EXECUTE = Object.freeze([
  "validate_product_activation_for(uuid)",
  "validate_set_integrity_for(uuid)",
  "validate_variant_integrity_for(uuid)",
]);

/* TRUNCATE is checked alongside the four DML privileges because it does not fire
   row-level DELETE triggers: one TRUNCATE bypasses prevent_retained_catalog_delete,
   protect_admin_users and prevent_audit_event_changes in a single statement. It is
   forbidden on every relation. REFERENCES and TRIGGER are not checked -- they are
   DDL-adjacent and already foreclosed by the ownership and schema CREATE checks. */
export const CHECKED_TABLE_PRIVILEGES = Object.freeze([
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "TRUNCATE",
]);

export const CHECKED_SEQUENCE_PRIVILEGES = Object.freeze([
  "USAGE",
  "SELECT",
  "UPDATE",
]);

/* The approved production identities, pinned here rather than derived from DB_NAME
   and DB_USER. Comparing the live connection only against its own configuration
   proves nothing: a host pointed at the wrong database would agree with itself. */
export const PRODUCTION_DATABASE = "cosmic_beauty_prod";
export const PRODUCTION_RUNTIME_ROLE = "cosmic_beauty_app";

/* One frozen view of every relation the contract covers, so callers iterate a single
   structure instead of re-deriving the union. */
export const RUNTIME_RELATIONS = Object.freeze(
  Object.freeze([
    ...Object.entries(RUNTIME_TABLE_PRIVILEGES).map(([name, privileges]) => ({
      name,
      kind: RELATION_KIND.TABLE,
      privileges: Object.freeze([...privileges]),
    })),
    ...Object.entries(RUNTIME_VIEW_PRIVILEGES).map(([name, privileges]) => ({
      name,
      kind: RELATION_KIND.VIEW,
      privileges: Object.freeze([...privileges]),
    })),
    ...Object.entries(LEDGER_TABLE_PRIVILEGES).map(([name, privileges]) => ({
      name,
      kind: RELATION_KIND.TABLE,
      privileges: Object.freeze([...privileges]),
    })),
  ]).map(Object.freeze)
);
