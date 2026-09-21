import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  EXPECTED,
  installOutboundGuards,
  offlinePreflight,
} from "./testEnvironment.js";

export const MIGRATOR_ROLE = "cosmic_beauty_test_migrator";
export const APP_ROLE = "cosmic_beauty_test_app";
export const DATABASE = "cosmic_beauty_test";
export const MIGRATIONS_TABLE = "pgmigrations";

export const EXPECTED_MIGRATIONS = Object.freeze([
  "001_admin_auth_foundation.js",
  "002_store_details.js",
  "003_catalog_categories_brands.js",
  "004_catalog_products_media.js",
  "005_inventory.js",
  "006_admin_username_authentication.js",
  "007_transactional_email.js",
  "008_dynamic_variant_pricing.js",
  "009_safe_variant_deletion.js",
  "010_permanent_catalog_deletion_correction.js",
  "011_simple_product_inventory.js",
  "012_sets_and_bundles.js",
  "013_taxonomy_deletion_cleanup.js",
  "014_orders_foundation.js",
  "015_transactions_foundation.js",
  "016_transactions_bigint_money.js",
  "017_website_content.js",
  "018_admin_notifications.js",
  "019_unlimited_category_hierarchy.js",
  "020_configurable_and_custom_set_model.js",
  "021_admin_notifications_dismissed.js",
  "022_transactions_one_refund_per_payment.js",
  "023_brand_logos.js",
  "024_order_cancellation.js",
  "025_friendly_order_numbers.js",
  "026_category_images.js",
  "027_delivery_failed_returns.js",
]);

/* Each grant below is backed by the named production service. The only
 * trigger-driven additions are catalog_skus INSERT/UPDATE/DELETE (012
 * sync_catalog_sku), inventory_levels INSERT (005 ensure_variant_inventory),
 * orders_order_number_seq USAGE (025's orders default), and EXECUTE on the
 * three validator functions called by other trigger functions (004/012/020).
 *
 * brand_images, category_images, content_images and content_policies are never
 * UPDATEd; they hold it because PostgreSQL charges SELECT ... FOR UPDATE against
 * ACL_UPDATE, and each takes that lock to serialise a delete against a concurrent
 * reference drop. This file must stay identical to readinessManifest for every
 * shared relation -- grantManifestParity.test.js fails if it drifts.
 */
export const TABLE_GRANTS = Object.freeze({
  admin_notifications: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_password_tokens: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_session_csrf_tokens: ["SELECT", "INSERT", "DELETE"],
  admin_sessions: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  admin_users: ["SELECT", "INSERT", "UPDATE"],
  audit_events: ["INSERT"],
  auth_rate_limits: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  brand_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  brand_images: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_brands: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_categories: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_products: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_skus: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  category_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  category_images: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  content_about: ["SELECT", "INSERT", "UPDATE"],
  content_homepage: ["SELECT", "INSERT", "UPDATE"],
  content_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  content_images: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  content_policies: ["SELECT", "INSERT", "UPDATE"],
  custom_set_component_groups: ["SELECT", "INSERT", "DELETE"],
  custom_set_group_choices: ["SELECT", "INSERT", "DELETE"],
  email_deliveries: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  email_delivery_attempts: ["INSERT"],
  email_webhook_events: ["INSERT"],
  inventory_history: ["SELECT", "INSERT"],
  inventory_levels: ["SELECT", "INSERT", "UPDATE", "DELETE"],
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
  product_set_components: ["SELECT"],
  product_slug_history: ["SELECT", "DELETE"],
  product_variants: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  simple_inventory_levels: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  store_details: ["SELECT", "INSERT", "UPDATE"],
  transactions: ["SELECT", "INSERT"],
  variant_option_values: ["SELECT", "INSERT", "DELETE"],
});

export const PRIVILEGE_EVIDENCE = Object.freeze({
  authentication: [
    "server/services/authService.js",
    "server/services/adminUserService.js",
    "server/services/loginRateLimitService.js",
    "server/services/maintenanceService.js",
    "server/services/auditService.js",
  ],
  catalog: [
    "server/services/catalogProductService.js",
    "server/services/catalogCategoryService.js",
    "server/services/catalogBrandService.js",
    "server/services/catalogImageService.js",
    "server/db/migrations/005_inventory.js",
    "server/db/migrations/012_sets_and_bundles.js",
  ],
  contentAndImages: [
    "server/services/contentService.js",
    "server/services/contentImageService.js",
    "server/services/brandImageService.js",
    "server/services/categoryImageService.js",
    "server/services/catalogImageCleanupService.js",
    "server/services/contentImageCleanupService.js",
    "server/services/brandImageCleanupService.js",
    "server/services/categoryImageCleanupService.js",
  ],
  commerce: [
    "server/services/inventoryService.js",
    "server/services/orderService.js",
    "server/services/transactionService.js",
    "server/services/revenueService.js",
    "server/services/storefrontService.js",
    "server/services/storefrontCartService.js",
    "server/services/recommendationService.js",
    "server/services/storeDetailsService.js",
    "server/db/migrations/025_friendly_order_numbers.js",
  ],
  emailAndNotifications: [
    "server/services/emailDeliveryService.js",
    "server/services/adminNotificationService.js",
  ],
});

export const INTERNAL_RELATIONS = Object.freeze([
  MIGRATIONS_TABLE,
  "migration_020_custom_set_legacy_state",
  "migration_020_legacy_product_set_components",
]);

/* Relations in TABLE_GRANTS that are views rather than base tables. Migration
   020 renames the product_set_components base table to
   migration_020_legacy_product_set_components and creates a view of the same
   name over the custom-set tables, so the grant surface keeps the name while
   the object changes kind. Declared once and consumed both by verifyBootstrap's
   relkind certification below and by the SEC2 cleanup truncation set, so the
   two can never disagree: a view can be granted SELECT and counted, but
   TRUNCATE against it fails with "is not a table". */
export const VIEW_RELATIONS = Object.freeze(["product_set_components"]);

export const CANONICAL_CATEGORIES = Object.freeze(
  ["Makeup", "Skincare", "Haircare", "Supplements", "Body Care"].map(
    (name, displayOrder) =>
      Object.freeze({
        name,
        normalized_name: name.toLowerCase(),
        display_order: displayOrder,
      })
  )
);

export const ZERO_ROW_RELATIONS = Object.freeze([
  ...Object.keys(TABLE_GRANTS).filter(
    (relation) => relation !== "catalog_categories"
  ),
  ...INTERNAL_RELATIONS.filter((relation) => relation !== MIGRATIONS_TABLE),
]);

export const SEQUENCES = Object.freeze([
  "orders_order_number_seq",
  "pgmigrations_id_seq",
]);

export const ROUTINES = Object.freeze([
  "enforce_catalog_collection_limit()",
  "enforce_inventory_level_history_link()",
  "enforce_set_integrity()",
  "enforce_simple_inventory_history_link()",
  "enforce_variant_integrity()",
  "ensure_variant_inventory()",
  "populate_inventory_history_snapshot()",
  "prevent_audit_event_changes()",
  "prevent_catalog_ownership_change()",
  "prevent_inventory_history_changes()",
  "prevent_inventory_level_delete()",
  "prevent_order_child_changes()",
  "prevent_order_record_changes()",
  "prevent_retained_catalog_delete()",
  "prevent_simple_inventory_delete()",
  "prevent_transaction_changes()",
  "protect_active_product_taxonomy_dependencies()",
  "protect_admin_users()",
  "protect_complete_look()",
  "protect_content_policy_versions()",
  "protect_open_order_catalog_owner()",
  "protect_product_image()",
  "protect_product_image_limit()",
  "protect_product_slug_history()",
  "reserve_catalog_slug()",
  "sync_catalog_sku()",
  "validate_catalog_category()",
  "validate_email_delivery_password_token()",
  "validate_product_activation_for(uuid)",
  "validate_set_integrity_for(uuid)",
  "validate_variant_assignment()",
  "validate_variant_gallery_image()",
  "validate_variant_integrity_for(uuid)",
]);

export const EXECUTE_GRANTS = Object.freeze([
  "validate_product_activation_for(uuid)",
  "validate_set_integrity_for(uuid)",
  "validate_variant_integrity_for(uuid)",
]);

/* Expected trigger semantics are derived from the reviewed migration source in
 * server/db/migrations/001-027 -- never captured from a live database, which
 * would let the database define its own expected security controls. This is the
 * net state after all 27 migrations: several triggers are created and later
 * dropped or recreated (inventory_history_immutable_trigger is created in 005,
 * replaced in 010, replaced again in 011; product_variant_sku_history_trigger is
 * created in 005 and dropped in 011; the two taxonomy delete triggers from 003
 * are dropped in 013; product_set_components_integrity_trigger from 012 is
 * dropped in 020), so this list is shorter than the count of CREATE statements.
 *
 * `events` follows the tgtype bit order the projection emits (INSERT, DELETE,
 * UPDATE, TRUNCATE). `deferrable`/`initially_deferred` distinguish CREATE
 * CONSTRAINT TRIGGER from a plain trigger and record whether enforcement is
 * deferred to commit -- 004 and 020 use INITIALLY DEFERRED, 012 uses INITIALLY
 * IMMEDIATE, and that difference is security-relevant.
 *
 * Plan risk K-2: the six `when_condition` literals below are hand-transcribed
 * from 004's source to PostgreSQL's documented deparse conventions (lowercase
 * `old`/`new` correlation names, explicit parenthesisation by operator
 * precedence). They are the one field here that may need a one-line correction
 * at the first live certification. The correction rule is to fix this constant
 * against the documented deparse rules -- NEVER to copy live output back in,
 * which would let the database define its own expected controls.
 */
const trigger = (
  relation,
  name,
  routine,
  timing,
  events,
  {
    columns = [],
    when = null,
    deferrable = false,
    deferred = false,
    level = "ROW",
  } = {}
) =>
  Object.freeze({
    relation: `public.${relation}`,
    name,
    function: routine,
    enabled: "O",
    level,
    timing,
    events: Object.freeze(events),
    update_of_columns: Object.freeze(columns),
    when_condition: when,
    deferrable,
    initially_deferred: deferred,
  });

export const TRIGGERS = Object.freeze([
  trigger(
    "admin_users",
    "admin_users_retention_trigger",
    "protect_admin_users()",
    "BEFORE",
    ["DELETE", "UPDATE"],
    { columns: ["role", "is_active"] }
  ),
  trigger(
    "audit_events",
    "audit_events_immutable_trigger",
    "prevent_audit_event_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "catalog_brands",
    "catalog_brand_product_dependency_trigger",
    "protect_active_product_taxonomy_dependencies()",
    "BEFORE",
    ["UPDATE"],
    { columns: ["is_active"], when: "(old.is_active AND (NOT new.is_active))" }
  ),
  trigger(
    "catalog_categories",
    "catalog_category_integrity_trigger",
    "validate_catalog_category()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["parent_id", "is_active"] }
  ),
  trigger(
    "catalog_categories",
    "catalog_category_product_dependency_trigger",
    "protect_active_product_taxonomy_dependencies()",
    "BEFORE",
    ["UPDATE"],
    { columns: ["is_active"], when: "(old.is_active AND (NOT new.is_active))" }
  ),
  trigger(
    "catalog_products",
    "catalog_products_activation_integrity",
    "enforce_variant_integrity()",
    "AFTER",
    ["INSERT", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "catalog_products",
    "catalog_products_delete_trigger",
    "prevent_retained_catalog_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "catalog_products",
    "catalog_products_open_order_trigger",
    "protect_open_order_catalog_owner()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "catalog_products",
    "catalog_products_set_integrity_trigger",
    "enforce_set_integrity()",
    "AFTER",
    ["INSERT", "UPDATE"],
    { deferrable: true }
  ),
  trigger(
    "catalog_products",
    "catalog_products_sku_registry_trigger",
    "sync_catalog_sku()",
    "AFTER",
    ["INSERT", "UPDATE"],
    { columns: ["simple_sku"] }
  ),
  trigger(
    "catalog_products",
    "catalog_products_slug_reservation_trigger",
    "reserve_catalog_slug()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["slug", "first_published_at"] }
  ),
  trigger(
    "content_policies",
    "content_policies_immutable_trigger",
    "protect_content_policy_versions()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "custom_set_component_groups",
    "custom_set_groups_integrity_trigger",
    "enforce_set_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "custom_set_group_choices",
    "custom_set_choices_integrity_trigger",
    "enforce_set_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "email_deliveries",
    "email_deliveries_password_token_trigger",
    "validate_email_delivery_password_token()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["message_type", "admin_user_id", "password_token_id"] }
  ),
  trigger(
    "inventory_history",
    "inventory_history_immutable_trigger",
    "prevent_inventory_history_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "inventory_history",
    "inventory_history_snapshot_trigger",
    "populate_inventory_history_snapshot()",
    "BEFORE",
    ["INSERT"]
  ),
  trigger(
    "inventory_levels",
    "inventory_levels_delete_trigger",
    "prevent_inventory_level_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "inventory_levels",
    "inventory_levels_history_link_trigger",
    "enforce_inventory_level_history_link()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "order_item_components",
    "order_item_components_immutable_trigger",
    "prevent_order_child_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "order_items",
    "order_items_immutable_trigger",
    "prevent_order_child_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "order_status_history",
    "order_status_history_immutable_trigger",
    "prevent_order_child_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "orders",
    "orders_retained_trigger",
    "prevent_order_record_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "product_complete_look",
    "product_complete_look_integrity_trigger",
    "protect_complete_look()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "product_images",
    "product_images_delete_trigger",
    "prevent_retained_catalog_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "product_images",
    "product_images_lifecycle_trigger",
    "protect_product_image()",
    "BEFORE",
    ["DELETE", "UPDATE"],
    {
      columns: [
        "product_id",
        "archived_at",
        "restored_at",
        "purged_at",
        "main_storage_key",
        "thumbnail_storage_key",
      ],
    }
  ),
  trigger(
    "product_images",
    "product_images_limit_trigger",
    "protect_product_image_limit()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["product_id", "archived_at"] }
  ),
  trigger(
    "product_option_types",
    "product_option_types_delete_trigger",
    "prevent_retained_catalog_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "product_option_types",
    "product_option_types_integrity",
    "enforce_variant_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "product_option_types",
    "product_option_types_limit_trigger",
    "enforce_catalog_collection_limit()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "product_option_types",
    "product_option_types_owner_trigger",
    "prevent_catalog_ownership_change()",
    "BEFORE",
    ["UPDATE"],
    {
      columns: ["product_id"],
      when: "(old.product_id IS DISTINCT FROM new.product_id)",
    }
  ),
  trigger(
    "product_option_values",
    "product_option_values_delete_trigger",
    "prevent_retained_catalog_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "product_option_values",
    "product_option_values_integrity",
    "enforce_variant_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "product_option_values",
    "product_option_values_limit_trigger",
    "enforce_catalog_collection_limit()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "product_option_values",
    "product_option_values_owner_trigger",
    "prevent_catalog_ownership_change()",
    "BEFORE",
    ["UPDATE"],
    {
      columns: ["option_type_id"],
      when: "(old.option_type_id IS DISTINCT FROM new.option_type_id)",
    }
  ),
  trigger(
    "product_quick_facts",
    "product_quick_facts_limit_trigger",
    "enforce_catalog_collection_limit()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "product_slug_history",
    "product_slug_history_immutable_trigger",
    "protect_product_slug_history()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "product_slug_history",
    "product_slug_history_reservation_trigger",
    "reserve_catalog_slug()",
    "BEFORE",
    ["INSERT"]
  ),
  trigger(
    "product_variants",
    "product_variant_inventory_trigger",
    "ensure_variant_inventory()",
    "AFTER",
    ["INSERT"]
  ),
  trigger(
    "product_variants",
    "product_variants_delete_trigger",
    "prevent_retained_catalog_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "product_variants",
    "product_variants_gallery_trigger",
    "validate_variant_gallery_image()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["gallery_image_id", "product_id"] }
  ),
  trigger(
    "product_variants",
    "product_variants_integrity",
    "enforce_variant_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "product_variants",
    "product_variants_limit_trigger",
    "enforce_catalog_collection_limit()",
    "BEFORE",
    ["INSERT", "UPDATE"],
    { columns: ["product_id", "is_active"] }
  ),
  trigger(
    "product_variants",
    "product_variants_open_order_trigger",
    "protect_open_order_catalog_owner()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "product_variants",
    "product_variants_owner_trigger",
    "prevent_catalog_ownership_change()",
    "BEFORE",
    ["UPDATE"],
    {
      columns: ["product_id"],
      when: "(old.product_id IS DISTINCT FROM new.product_id)",
    }
  ),
  trigger(
    "product_variants",
    "product_variants_set_integrity_trigger",
    "enforce_set_integrity()",
    "AFTER",
    ["INSERT", "UPDATE"],
    { deferrable: true }
  ),
  trigger(
    "product_variants",
    "product_variants_sku_registry_trigger",
    "sync_catalog_sku()",
    "AFTER",
    ["INSERT", "UPDATE"],
    { columns: ["sku"] }
  ),
  trigger(
    "simple_inventory_levels",
    "simple_inventory_delete_trigger",
    "prevent_simple_inventory_delete()",
    "BEFORE",
    ["DELETE"]
  ),
  trigger(
    "simple_inventory_levels",
    "simple_inventory_history_link_trigger",
    "enforce_simple_inventory_history_link()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
  trigger(
    "transactions",
    "transactions_immutable_trigger",
    "prevent_transaction_changes()",
    "BEFORE",
    ["DELETE", "UPDATE"]
  ),
  trigger(
    "variant_option_values",
    "variant_option_values_integrity",
    "enforce_variant_integrity()",
    "AFTER",
    ["INSERT", "DELETE", "UPDATE"],
    { deferrable: true, deferred: true }
  ),
  trigger(
    "variant_option_values",
    "variant_option_values_owner_trigger",
    "prevent_catalog_ownership_change()",
    "BEFORE",
    ["UPDATE"],
    {
      columns: ["variant_id", "option_type_id"],
      when: "((old.variant_id IS DISTINCT FROM new.variant_id) OR (old.option_type_id IS DISTINCT FROM new.option_type_id))",
    }
  ),
  trigger(
    "variant_option_values",
    "variant_option_values_product_trigger",
    "validate_variant_assignment()",
    "BEFORE",
    ["INSERT", "UPDATE"]
  ),
]);

/* tgtype bit layout (1=ROW, 2=BEFORE, 4=INSERT, 8=DELETE, 16=UPDATE,
   32=TRUNCATE, 64=INSTEAD OF; AFTER is the absence of BEFORE and INSTEAD OF) is
   the frozen catalog ABI PostgreSQL's own deparser decodes, so decoding it here
   reproduces official behaviour rather than reimplementing it. NOT tgisinternal
   excludes system-generated foreign-key enforcement triggers while retaining
   user-declared CREATE CONSTRAINT TRIGGER entries, which are application
   controls. COLLATE "C" forces byte ordering so the comparison does not depend
   on the cluster's collation; the ORDER BY repeats the base expressions rather
   than the output aliases because an alias is only resolvable in ORDER BY when
   it stands alone, and `alias COLLATE "C"` is an expression, which resolves
   against the FROM-list instead. Every alias is introduced with an explicit AS:
   several of these words (function, level, name, enabled, events and especially
   the reserved `deferrable`) are only accepted as bare aliases on PostgreSQL 14
   and newer.

   when_condition is extracted from pg_get_triggerdef rather than
   pg_get_expr(tgqual, tgrelid): a trigger WHEN clause references two range-table
   entries (OLD is varno 1, NEW is varno 2) while pg_get_expr builds a deparse
   namespace holding only the one relation, so any NEW reference fails with
   "bogus varno: 2" -- and varno 1 would render as the table name, not `old`.
   This is the same extraction PostgreSQL's own information_schema.triggers uses
   for action_condition, for the same reason. */
export const TRIGGER_INVENTORY_SQL = `
      SELECT n.nspname||'.'||c.relname AS relation,
             t.tgname AS name,
             p.proname||'('||oidvectortypes(p.proargtypes)||')' AS function,
             t.tgenabled AS enabled,
             CASE WHEN (t.tgtype & 1)<>0 THEN 'ROW' ELSE 'STATEMENT' END AS level,
             CASE WHEN (t.tgtype & 64)<>0 THEN 'INSTEAD OF'
                  WHEN (t.tgtype & 2)<>0 THEN 'BEFORE'
                  ELSE 'AFTER' END AS timing,
             ARRAY(SELECT event FROM (VALUES (4,'INSERT'),(8,'DELETE'),(16,'UPDATE'),(32,'TRUNCATE'))
                     AS bits(mask,event)
                    WHERE (t.tgtype & bits.mask)<>0
                    ORDER BY bits.mask)::text[] AS events,
             COALESCE((SELECT array_agg(a.attname ORDER BY cols.ord)
                         FROM unnest(t.tgattr) WITH ORDINALITY AS cols(attnum,ord)
                         JOIN pg_attribute a ON a.attrelid=t.tgrelid AND a.attnum=cols.attnum),
                      ARRAY[]::name[])::text[] AS update_of_columns,
             (regexp_match(pg_get_triggerdef(t.oid),
                           '.{35,} WHEN \\((.+)\\) EXECUTE FUNCTION'))[1] AS when_condition,
             t.tgdeferrable AS deferrable,
             t.tginitdeferred AS initially_deferred
        FROM pg_trigger t
        JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_proc p ON p.oid=t.tgfoid
       WHERE n.nspname='public' AND NOT t.tgisinternal
       ORDER BY (n.nspname||'.'||c.relname) COLLATE "C", t.tgname::text COLLATE "C"
    `;

/* One frozen comparison, the same idiom as the ROUTINES, SEQUENCES and
   TABLE_GRANTS certifications. Exported separately from verifyBootstrap so the
   comparison can be exercised offline against a synthetic fixture, mirroring
   verifyCanonicalBaseline. */
export async function assertTriggerInventory(client) {
  assert.deepEqual((await client.query(TRIGGER_INVENTORY_SQL)).rows, TRIGGERS);
}

const ALL_RELATIONS = Object.freeze([
  ...Object.keys(TABLE_GRANTS),
  ...INTERNAL_RELATIONS,
]);
const MIGRATIONS_DIRECTORY = fileURLToPath(
  new URL("../db/migrations", import.meta.url)
);
const SERVER_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPOSITORY_ROOT = path.dirname(SERVER_ROOT);

const fail = (message) => {
  throw new Error(`SEC1-E3 rejected: ${message}`);
};

export const FRESH_AUTHORIZATION = "SEC2-FRESH-AUTHORIZED";
export const FRESH_AUTHORIZATION_ENVIRONMENT = "SEC2_FRESH_AUTHORIZED";

/* Fresh is the only destructive mode. Both the dedicated token and the
   dedicated environment gate are required, compared case-sensitively, and
   neither is consumed: this prevents accidental or ungated destructive entry,
   it is not a one-time-password scheme. */
export function assertFreshAuthorization(token, environment = process.env) {
  if (
    token !== FRESH_AUTHORIZATION ||
    environment[FRESH_AUTHORIZATION_ENVIRONMENT] !== "1"
  )
    throw new Error("Authorization rejected.");
}

export const SETTLEMENT_BUDGET_MS = 2_000;
export const SETTLEMENT_POLL_INTERVAL_MS = 100;
export const RESET_STATEMENT_TIMEOUT_MS = 120_000;
export const RESET_LOCK_TIMEOUT_MS = 10_000;

const CLIENT_BACKEND_COUNT_SQL = `
      SELECT count(*)::integer count FROM pg_stat_activity
       WHERE datname=current_database() AND backend_type='client backend'
    `;

const defaultWait = (milliseconds) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/* Ending a client resolves when the socket closes; the server-side backend
   leaves pg_stat_activity asynchronously afterwards. Without this the fresh
   re-verification can observe the departing backend and fail a committed,
   correct rebuild. Bounded polling against a hard wall-clock deadline -- not a
   blind sleep, not an unbounded loop, and never a termination of another
   backend. Any count other than one simply means "not settled yet"; the
   deadline is what turns that into a failure. */
export async function awaitConnectionSettlement(
  client,
  {
    budgetMs = SETTLEMENT_BUDGET_MS,
    pollIntervalMs = SETTLEMENT_POLL_INTERVAL_MS,
    now = Date.now,
    wait = defaultWait,
  } = {}
) {
  const deadline = now() + budgetMs;
  for (;;) {
    const { rows } = await client.query(CLIENT_BACKEND_COUNT_SQL);
    if (rows[0].count === 1) return;
    if (now() >= deadline)
      throw new Error("SEC1 ResetBaseline settlement timed out.");
    await wait(pollIntervalMs);
  }
}

export function assertNoInheritedDatabaseEnvironment(
  environment = process.env
) {
  for (const [name, value] of Object.entries(environment)) {
    const normalizedName = name.toUpperCase();
    const rejected =
      /^(?:DB_|TEST_DB_)/u.test(normalizedName) ||
      normalizedName === "NODE_OPTIONS" ||
      normalizedName === "NODE_PATH";
    if (rejected && String(value ?? "").trim()) fail(`inherited ${name}`);
  }
}

export function validateMigrationEntries(entries) {
  assert.deepEqual(
    entries.map(({ name }) => name),
    EXPECTED_MIGRATIONS,
    "only migrations 001-027 are accepted in exact order"
  );

  for (const { name, source } of entries) {
    if (!/export\s+async\s+function\s+up\s*\(/u.test(source))
      fail(`${name} has no async up migration`);
    if (/\b(?:noTransaction|disableTransaction)\b/u.test(source))
      fail(`${name} disables transactions`);
    if (
      /(?:^|["'`])\s*(?:BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK)\s*;/imu.test(
        source
      )
    )
      fail(`${name} contains transaction control SQL`);
    if (/\bprocess\.(?:env|argv|stdin|stdout|stderr)\b/u.test(source))
      fail(`${name} accesses process state or I/O`);
    if (
      /\b(?:fetch|XMLHttpRequest|WebSocket|spawn|spawnSync|exec|execFile|fork)\s*\(/u.test(
        source
      )
    )
      fail(`${name} performs an external side effect`);

    const modules = [
      ...source.matchAll(
        /\bimport\s+(?:[^"'();\r\n]+\s+from\s+)?["']([^"']+)["']/gu
      ),
      ...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/gu),
    ].map((match) => match[1]);
    for (const moduleName of modules) {
      if (
        name !== "003_catalog_categories_brands.js" ||
        moduleName !== "node:crypto"
      )
        fail(`${name} imports ${moduleName}`);
    }
    if (/\brequire\s*\(/u.test(source)) fail(`${name} uses require`);
  }
}

export function readAndValidateMigrations({ filesystem = fs } = {}) {
  const directoryEntries = filesystem
    .readdirSync(MIGRATIONS_DIRECTORY, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith("."))
    .sort((left, right) => left.name.localeCompare(right.name));
  const entries = directoryEntries.map((entry) => {
    if (!entry.isFile() || entry.isSymbolicLink?.())
      fail(`migration entry ${entry.name} is not a regular file`);
    return {
      name: entry.name,
      source: filesystem.readFileSync(
        path.join(MIGRATIONS_DIRECTORY, entry.name),
        "utf8"
      ),
    };
  });
  validateMigrationEntries(entries);
  return entries;
}

export function assertPrivilegeEvidence({ filesystem = fs } = {}) {
  for (const evidenceFiles of Object.values(PRIVILEGE_EVIDENCE)) {
    for (const relativePath of evidenceFiles) {
      const evidencePath = path.join(REPOSITORY_ROOT, relativePath);
      if (!filesystem.existsSync(evidencePath))
        fail(`missing privilege evidence ${relativePath}`);
    }
  }
}

const relationSql = (name) => `public.${name}`;
const routineSql = (signature) => `public.${signature}`;

export function buildPrivilegeStatements() {
  const statements = [
    `REVOKE ALL PRIVILEGES ON DATABASE ${DATABASE} FROM PUBLIC`,
    `REVOKE ALL PRIVILEGES ON DATABASE ${DATABASE} FROM ${APP_ROLE}`,
    `GRANT CONNECT ON DATABASE ${DATABASE} TO ${APP_ROLE}`,
    "REVOKE ALL PRIVILEGES ON SCHEMA public FROM PUBLIC",
    `REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${APP_ROLE}`,
    `GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`,
  ];

  for (const relation of ALL_RELATIONS) {
    statements.push(
      `REVOKE ALL PRIVILEGES ON TABLE ${relationSql(relation)} FROM PUBLIC`,
      `REVOKE ALL PRIVILEGES ON TABLE ${relationSql(relation)} FROM ${APP_ROLE}`
    );
  }
  for (const sequence of SEQUENCES) {
    statements.push(
      `REVOKE ALL PRIVILEGES ON SEQUENCE ${relationSql(sequence)} FROM PUBLIC`,
      `REVOKE ALL PRIVILEGES ON SEQUENCE ${relationSql(sequence)} FROM ${APP_ROLE}`
    );
  }
  for (const routine of ROUTINES) {
    statements.push(
      `REVOKE ALL PRIVILEGES ON FUNCTION ${routineSql(routine)} FROM PUBLIC`,
      `REVOKE ALL PRIVILEGES ON FUNCTION ${routineSql(routine)} FROM ${APP_ROLE}`
    );
  }
  for (const [relation, privileges] of Object.entries(TABLE_GRANTS)) {
    statements.push(
      `GRANT ${privileges.join(", ")} ON TABLE ${relationSql(relation)} TO ${APP_ROLE}`
    );
  }
  statements.push(
    `GRANT USAGE ON SEQUENCE public.orders_order_number_seq TO ${APP_ROLE}`
  );
  for (const routine of EXECUTE_GRANTS) {
    statements.push(
      `GRANT EXECUTE ON FUNCTION ${routineSql(routine)} TO ${APP_ROLE}`
    );
  }
  return statements;
}

export function migrationRunnerOptions(dbClient) {
  const discard = () => {};
  return {
    dbClient,
    dir: MIGRATIONS_DIRECTORY,
    migrationsTable: MIGRATIONS_TABLE,
    direction: "up",
    count: EXPECTED_MIGRATIONS.length,
    checkOrder: true,
    singleTransaction: true,
    verbose: false,
    logger: { debug: discard, info: discard, warn: discard, error: discard },
  };
}

export function createRunnerTransactionClient(client) {
  let transactionOpen = true;
  return {
    get transactionOpen() {
      return transactionOpen;
    },
    async query(query, ...parameters) {
      const text = typeof query === "string" ? query : query.text;
      const command = text.trim().replace(/;$/u, "").toUpperCase();
      if (command === "BEGIN" || command === "COMMIT") return { rows: [] };
      if (command === "ROLLBACK") transactionOpen = false;
      return client.query(query, ...parameters);
    },
  };
}

const sortedRows = (rows, keys) =>
  rows
    .map((row) => keys.map((key) => row[key]).join(":"))
    .sort((left, right) => left.localeCompare(right));

const ROLE_CAPABILITY_KEYS = Object.freeze([
  "rolname",
  "rolsuper",
  "rolcreatedb",
  "rolcreaterole",
  "rolcanlogin",
  "rolreplication",
  "rolbypassrls",
]);

const restrictedRole = (role) => ({
  rolname: role,
  rolsuper: false,
  rolcreatedb: false,
  rolcreaterole: false,
  rolcanlogin: true,
  rolreplication: false,
  rolbypassrls: false,
});

export function assertResetRoleModel(roles, memberships, expectedProjection) {
  const projection = roles
    .map((role) =>
      Object.fromEntries(ROLE_CAPABILITY_KEYS.map((key) => [key, role[key]]))
    )
    .sort((left, right) => left.rolname.localeCompare(right.rolname));
  assert.equal(
    new Set(projection.map(({ rolname }) => rolname)).size,
    roles.length
  );

  const predefined = projection.filter(({ rolname }) =>
    rolname.startsWith("pg_")
  );
  assert.ok(predefined.length > 0);
  for (const role of predefined) {
    assert.equal(role.rolsuper, false);
    assert.equal(role.rolcreatedb, false);
    assert.equal(role.rolcreaterole, false);
    assert.equal(role.rolcanlogin, false);
    assert.equal(role.rolreplication, false);
    assert.equal(role.rolbypassrls, false);
  }

  const applicationRoles = projection.filter(({ rolname }) =>
    [APP_ROLE, MIGRATOR_ROLE].includes(rolname)
  );
  assert.deepEqual(
    applicationRoles,
    [APP_ROLE, MIGRATOR_ROLE].sort().map(restrictedRole)
  );

  const bootstrapRoles = projection.filter(
    ({ rolname }) =>
      !rolname.startsWith("pg_") && ![APP_ROLE, MIGRATOR_ROLE].includes(rolname)
  );
  assert.equal(bootstrapRoles.length, 1);
  assert.deepEqual(bootstrapRoles[0], {
    rolname: bootstrapRoles[0].rolname,
    rolsuper: true,
    rolcreatedb: true,
    rolcreaterole: true,
    rolcanlogin: true,
    rolreplication: true,
    rolbypassrls: true,
  });
  assert.deepEqual(memberships, []);
  if (expectedProjection) assert.deepEqual(projection, expectedProjection);
  return projection;
}

export async function assertResetPreconditions(
  client,
  {
    expectedRoleProjection,
    allowedPublicOwners = [MIGRATOR_ROLE, "pg_database_owner"],
  } = {}
) {
  const identity = (
    await client.query(`
      SELECT current_database() database,
             current_user,
             session_user,
             host(inet_server_addr()) address,
             inet_server_port() port,
             current_setting('transaction_read_only') transaction_read_only
    `)
  ).rows;
  assert.deepEqual(identity, [
    {
      database: DATABASE,
      current_user: MIGRATOR_ROLE,
      session_user: MIGRATOR_ROLE,
      address: EXPECTED.SECURITY_TEST_DB_HOST,
      port: Number(EXPECTED.SECURITY_TEST_DB_PORT),
      transaction_read_only: "off",
    },
  ]);

  const safety = (
    await client.query(`
      SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='cosmic_beauty') dev_present,
             EXISTS(SELECT 1 FROM pg_database WHERE datname='cosmic_beauty_prod') prod_present,
             (SELECT owner.rolname FROM pg_database database_row
               JOIN pg_roles owner ON owner.oid=database_row.datdba
              WHERE database_row.datname=current_database()) database_owner,
             (SELECT count(*)::integer FROM pg_stat_activity
               WHERE datname=current_database() AND backend_type='client backend') client_connections,
             (SELECT count(*)::integer FROM pg_event_trigger) event_triggers,
             (SELECT array_agg(extname ORDER BY extname)::text[] FROM pg_extension) extensions,
             (SELECT count(*)::integer FROM pg_db_role_setting) role_settings,
             (SELECT count(*)::integer FROM pg_largeobject_metadata) large_objects,
             (SELECT count(*)::integer FROM pg_publication) publications,
             (SELECT count(*)::integer FROM pg_subscription) subscriptions,
             (SELECT count(*)::integer FROM pg_foreign_data_wrapper) foreign_data_wrappers,
             (SELECT count(*)::integer FROM pg_foreign_server) foreign_servers,
             (SELECT count(*)::integer FROM pg_user_mappings) user_mappings,
             (SELECT count(*)::integer FROM pg_replication_slots
               WHERE database=current_database()) replication_slots,
             (SELECT count(*)::integer FROM pg_prepared_xacts
               WHERE database=current_database()) prepared_transactions
    `)
  ).rows;
  /* Database-scope residue survives DROP SCHEMA public CASCADE, so a schema
     rebuild alone cannot be assumed equivalent to a pristine database without
     proving these are absent. prepared_transactions matters most: a prepared
     transaction holds locks that would otherwise block the drop and has no
     backend, so client_connections cannot see it. The plural pg_user_mappings
     view is read here rather than the singular pg_user_mapping catalog: the
     latter carries REVOKE ALL ... FROM public with no compensating column
     grants, so the asserted non-superuser migrator would get permission denied
     and Fresh could never pass its own preconditions. */
  assert.deepEqual(safety, [
    {
      dev_present: false,
      prod_present: false,
      database_owner: MIGRATOR_ROLE,
      client_connections: 1,
      event_triggers: 0,
      extensions: ["plpgsql"],
      role_settings: 0,
      large_objects: 0,
      publications: 0,
      subscriptions: 0,
      foreign_data_wrappers: 0,
      foreign_servers: 0,
      user_mappings: 0,
      replication_slots: 0,
      prepared_transactions: 0,
    },
  ]);

  const schemas = (
    await client.query(`
      SELECT namespace.nspname name,owner.rolname owner
        FROM pg_namespace namespace
        JOIN pg_roles owner ON owner.oid=namespace.nspowner
       WHERE namespace.nspname<>'information_schema'
         AND namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
       ORDER BY namespace.nspname
    `)
  ).rows;
  assert.equal(schemas.length, 1);
  assert.equal(schemas[0].name, "public");
  assert.ok(allowedPublicOwners.includes(schemas[0].owner));

  const acl = (
    await client.query(`
      SELECT has_database_privilege('${APP_ROLE}',current_database(),'CONNECT') app_db_connect,
             has_database_privilege('${APP_ROLE}',current_database(),'CREATE') app_db_create,
             has_database_privilege('${APP_ROLE}',current_database(),'TEMPORARY') app_db_temp,
             has_schema_privilege('${APP_ROLE}','public','USAGE') app_schema_usage,
             has_schema_privilege('${APP_ROLE}','public','CREATE') app_schema_create,
             (SELECT count(*)::integer FROM pg_database database_row
               CROSS JOIN LATERAL aclexplode(COALESCE(database_row.datacl,acldefault('d',database_row.datdba))) privilege
              WHERE database_row.datname=current_database() AND privilege.grantee=0) public_database_grants,
             (SELECT count(*)::integer FROM pg_database database_row
               CROSS JOIN LATERAL aclexplode(COALESCE(database_row.datacl,acldefault('d',database_row.datdba))) privilege
              WHERE database_row.datname=current_database()
                AND privilege.grantee NOT IN (0,database_row.datdba,(SELECT oid FROM pg_roles WHERE rolname='${APP_ROLE}'))) unexpected_database_grants,
             (SELECT count(*)::integer FROM pg_namespace namespace
               CROSS JOIN LATERAL aclexplode(COALESCE(namespace.nspacl,acldefault('n',namespace.nspowner))) privilege
              WHERE namespace.nspname='public' AND privilege.grantee=0) public_schema_grants,
             (SELECT count(*)::integer FROM pg_namespace namespace
               CROSS JOIN LATERAL aclexplode(COALESCE(namespace.nspacl,acldefault('n',namespace.nspowner))) privilege
              WHERE namespace.nspname='public'
                AND privilege.grantee NOT IN (0,namespace.nspowner,(SELECT oid FROM pg_roles WHERE rolname='${APP_ROLE}'))) unexpected_schema_grants,
             (SELECT count(*)::integer FROM pg_default_acl) default_acl_entries
    `)
  ).rows;
  assert.deepEqual(acl, [
    {
      app_db_connect: true,
      app_db_create: false,
      app_db_temp: false,
      app_schema_usage: true,
      app_schema_create: false,
      public_database_grants: 0,
      unexpected_database_grants: 0,
      public_schema_grants: 0,
      unexpected_schema_grants: 0,
      default_acl_entries: 0,
    },
  ]);

  const roles = (
    await client.query(`
      SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolcanlogin,rolreplication,rolbypassrls
        FROM pg_roles
       ORDER BY rolname
    `)
  ).rows;
  const memberships = (
    await client.query(`
      SELECT granted.rolname granted_role,member.rolname member_role
        FROM pg_auth_members membership
        JOIN pg_roles granted ON granted.oid=membership.roleid
        JOIN pg_roles member ON member.oid=membership.member
       WHERE granted.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'
          OR member.rolname NOT LIKE 'pg\\_%' ESCAPE '\\'
       ORDER BY granted_role,member_role
    `)
  ).rows;
  return assertResetRoleModel(roles, memberships, expectedRoleProjection);
}

export async function assertBootstrapPreconditions(client) {
  const identity = (
    await client.query(`
      SELECT current_database() database,
             current_user,
             session_user,
             host(inet_server_addr()) address,
             inet_server_port() port,
             current_setting('transaction_read_only') transaction_read_only
    `)
  ).rows;
  assert.deepEqual(identity, [
    {
      database: DATABASE,
      current_user: MIGRATOR_ROLE,
      session_user: MIGRATOR_ROLE,
      address: EXPECTED.SECURITY_TEST_DB_HOST,
      port: Number(EXPECTED.SECURITY_TEST_DB_PORT),
      transaction_read_only: "off",
    },
  ]);

  const safety = (
    await client.query(`
      SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='cosmic_beauty') dev_present,
             (SELECT owner.rolname FROM pg_database database_row
               JOIN pg_roles owner ON owner.oid=database_row.datdba
              WHERE database_row.datname=current_database()) database_owner,
             (SELECT count(*)::integer FROM pg_auth_members membership
               JOIN pg_roles member ON member.oid=membership.member
              WHERE member.rolname IN ('${APP_ROLE}','${MIGRATOR_ROLE}')) restricted_memberships,
             (SELECT count(*)::integer FROM pg_class relation
                JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
               WHERE namespace.nspname='public') relation_count,
             (SELECT count(*)::integer FROM pg_proc routine
                JOIN pg_namespace namespace ON namespace.oid=routine.pronamespace
               WHERE namespace.nspname='public') routine_count,
             (SELECT count(*)::integer FROM pg_type type_row
                JOIN pg_namespace namespace ON namespace.oid=type_row.typnamespace
               WHERE namespace.nspname='public') type_count
    `)
  ).rows;
  assert.deepEqual(safety, [
    {
      dev_present: false,
      database_owner: MIGRATOR_ROLE,
      restricted_memberships: 0,
      relation_count: 0,
      routine_count: 0,
      type_count: 0,
    },
  ]);

  const roles = (
    await client.query(`
      SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
        FROM pg_roles
       WHERE rolname IN ('${APP_ROLE}','${MIGRATOR_ROLE}')
       ORDER BY rolname
    `)
  ).rows;
  assert.equal(roles.length, 2);
  for (const role of roles) {
    assert.equal(role.rolsuper, false);
    assert.equal(role.rolcreatedb, false);
    assert.equal(role.rolcreaterole, false);
    assert.equal(role.rolreplication, false);
    assert.equal(role.rolbypassrls, false);
  }
}

export async function verifyBootstrap(client) {
  const migrationNames = (
    await client.query(
      `SELECT name FROM public.${MIGRATIONS_TABLE} ORDER BY run_on,id`
    )
  ).rows.map(({ name }) => `${name}.js`);
  assert.deepEqual(migrationNames, EXPECTED_MIGRATIONS);

  const relations = (
    await client.query(`
      SELECT relation.relname name,relation.relkind kind,owner.rolname owner
        FROM pg_class relation
        JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
        JOIN pg_roles owner ON owner.oid=relation.relowner
       WHERE namespace.nspname='public' AND relation.relkind IN ('r','p','v')
       ORDER BY relation.relname
    `)
  ).rows;
  const expectedKinds = [
    ...Object.keys(TABLE_GRANTS).map((name) => ({
      name,
      kind: VIEW_RELATIONS.includes(name) ? "v" : "r",
      owner: MIGRATOR_ROLE,
    })),
    ...INTERNAL_RELATIONS.map((name) => ({
      name,
      kind: "r",
      owner: MIGRATOR_ROLE,
    })),
  ].sort((left, right) => left.name.localeCompare(right.name));
  assert.deepEqual(relations, expectedKinds);

  const routines = (
    await client.query(`
      SELECT routine.proname||'('||oidvectortypes(routine.proargtypes)||')' signature,
             owner.rolname owner
        FROM pg_proc routine
        JOIN pg_namespace namespace ON namespace.oid=routine.pronamespace
        JOIN pg_roles owner ON owner.oid=routine.proowner
       WHERE namespace.nspname='public'
    `)
  ).rows;
  const actualRoutineInventory = new Map(
    routines.map(({ signature, owner }) => [signature, owner])
  );
  assert.equal(actualRoutineInventory.size, routines.length);
  assert.deepEqual(
    actualRoutineInventory,
    new Map(ROUTINES.map((signature) => [signature, MIGRATOR_ROLE]))
  );

  const sequences = (
    await client.query(`
      SELECT relation.relname name,owner.rolname owner
        FROM pg_class relation
        JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
        JOIN pg_roles owner ON owner.oid=relation.relowner
       WHERE namespace.nspname='public' AND relation.relkind='S'
       ORDER BY relation.relname
    `)
  ).rows;
  assert.deepEqual(
    sequences,
    SEQUENCES.map((name) => ({ name, owner: MIGRATOR_ROLE })).sort(
      (left, right) => left.name.localeCompare(right.name)
    )
  );

  await assertTriggerInventory(client);

  const tablePrivileges = (
    await client.query(`
      SELECT table_name,privilege_type
        FROM information_schema.role_table_grants
       WHERE grantee='${APP_ROLE}' AND table_schema='public'
       ORDER BY table_name,privilege_type
    `)
  ).rows;
  const expectedTablePrivileges = Object.entries(TABLE_GRANTS).flatMap(
    ([table_name, privileges]) =>
      privileges.map((privilege_type) => ({ table_name, privilege_type }))
  );
  assert.deepEqual(
    sortedRows(tablePrivileges, ["table_name", "privilege_type"]),
    sortedRows(expectedTablePrivileges, ["table_name", "privilege_type"])
  );

  const routinePrivileges = (
    await client.query(`
      SELECT routine.proname||'('||oidvectortypes(routine.proargtypes)||')' signature
        FROM pg_proc routine
        JOIN pg_namespace namespace ON namespace.oid=routine.pronamespace
       WHERE namespace.nspname='public'
         AND has_function_privilege('${APP_ROLE}',routine.oid,'EXECUTE')
       ORDER BY signature
    `)
  ).rows.map(({ signature }) => signature);
  assert.deepEqual(routinePrivileges, [...EXECUTE_GRANTS].sort());

  const scope = (
    await client.query(
      `
      SELECT has_database_privilege('${APP_ROLE}','${DATABASE}','CONNECT') db_connect,
             has_database_privilege('${APP_ROLE}','${DATABASE}','CREATE') db_create,
             has_database_privilege('${APP_ROLE}','${DATABASE}','TEMPORARY') db_temp,
             has_database_privilege('${APP_ROLE}','postgres','CONNECT') postgres_connect,
             has_database_privilege('${APP_ROLE}','template1','CONNECT') template_connect,
             has_schema_privilege('${APP_ROLE}','public','USAGE') schema_usage,
             has_schema_privilege('${APP_ROLE}','public','CREATE') schema_create,
             has_sequence_privilege('${APP_ROLE}','public.orders_order_number_seq','USAGE') order_sequence,
             has_sequence_privilege('${APP_ROLE}','public.pgmigrations_id_seq','USAGE') ledger_sequence,
             (SELECT count(*)::integer FROM information_schema.table_privileges
               WHERE grantee='PUBLIC' AND table_schema='public'
                 AND table_name=ANY($1::text[])) public_table_grants,
             (SELECT count(*)::integer FROM information_schema.routine_privileges
               WHERE grantee='PUBLIC' AND specific_schema='public') public_routine_grants,
             (SELECT count(*)::integer FROM information_schema.usage_privileges
               WHERE grantee='PUBLIC' AND object_schema='public'
                 AND object_name=ANY($2::text[])) public_sequence_grants,
             (SELECT count(*)::integer FROM pg_database database_row
               CROSS JOIN LATERAL aclexplode(COALESCE(database_row.datacl,acldefault('d',database_row.datdba))) privilege
              WHERE database_row.datname='${DATABASE}' AND privilege.grantee=0) public_database_grants,
             (SELECT count(*)::integer FROM pg_namespace namespace
               CROSS JOIN LATERAL aclexplode(COALESCE(namespace.nspacl,acldefault('n',namespace.nspowner))) privilege
              WHERE namespace.nspname='public' AND privilege.grantee=0) public_schema_grants,
             (SELECT count(*)::integer FROM pg_default_acl defaults
               CROSS JOIN LATERAL aclexplode(defaults.defaclacl) privilege
               JOIN pg_roles grantee ON grantee.oid=privilege.grantee
              WHERE grantee.rolname='${APP_ROLE}') app_default_grants
    `,
      [ALL_RELATIONS, SEQUENCES]
    )
  ).rows;
  assert.deepEqual(scope, [
    {
      db_connect: true,
      db_create: false,
      db_temp: false,
      postgres_connect: false,
      template_connect: false,
      schema_usage: true,
      schema_create: false,
      order_sequence: true,
      ledger_sequence: false,
      public_table_grants: 0,
      public_routine_grants: 0,
      public_sequence_grants: 0,
      public_database_grants: 0,
      public_schema_grants: 0,
      app_default_grants: 0,
    },
  ]);
}

export async function assertEmptyPublicSchema(client) {
  const state = (
    await client.query(`
      SELECT (SELECT count(*)::integer FROM pg_class relation
                JOIN pg_namespace namespace ON namespace.oid=relation.relnamespace
               WHERE namespace.nspname='public') relation_count,
             (SELECT count(*)::integer FROM pg_proc routine
                JOIN pg_namespace namespace ON namespace.oid=routine.pronamespace
               WHERE namespace.nspname='public') routine_count,
             (SELECT count(*)::integer FROM pg_type type_row
                JOIN pg_namespace namespace ON namespace.oid=type_row.typnamespace
               WHERE namespace.nspname='public') type_count
    `)
  ).rows;
  assert.deepEqual(state, [
    { relation_count: 0, routine_count: 0, type_count: 0 },
  ]);
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export async function verifyCanonicalBaseline(client) {
  const migrationNames = (
    await client.query(
      `SELECT name FROM public.${MIGRATIONS_TABLE} ORDER BY run_on,id`
    )
  ).rows.map(({ name }) => `${name}.js`);
  assert.deepEqual(migrationNames, EXPECTED_MIGRATIONS);

  const categories = (
    await client.query(`
      SELECT id,name,normalized_name,parent_id,display_order,is_active,
             archived_at,archived_by_user_id,version,created_at,updated_at,
             created_by_user_id,updated_by_user_id,image_id
        FROM public.catalog_categories
       ORDER BY display_order
    `)
  ).rows;
  assert.equal(categories.length, CANONICAL_CATEGORIES.length);
  assert.equal(new Set(categories.map(({ id }) => id)).size, categories.length);
  assert.equal(
    new Set(
      categories.map(
        ({ name, normalized_name, display_order }) =>
          `${display_order}:${name}:${normalized_name}`
      )
    ).size,
    categories.length
  );
  for (const [index, category] of categories.entries()) {
    assert.match(category.id, UUID_PATTERN);
    assert.deepEqual(
      {
        name: category.name,
        normalized_name: category.normalized_name,
        display_order: category.display_order,
      },
      CANONICAL_CATEGORIES[index]
    );
    assert.equal(category.parent_id, null);
    assert.equal(category.archived_at, null);
    assert.equal(category.archived_by_user_id, null);
    assert.equal(category.created_by_user_id, null);
    assert.equal(category.updated_by_user_id, null);
    assert.equal(category.image_id, null);
    assert.equal(category.is_active, true);
    assert.equal(category.version, 1);
    assert.ok(category.created_at);
    assert.ok(category.updated_at);
    assert.equal(
      new Date(category.created_at).getTime(),
      new Date(category.updated_at).getTime()
    );
  }

  const zeroRowSql = ZERO_ROW_RELATIONS.map(
    (relation) =>
      `SELECT '${relation}' relation,count(*)::integer count FROM public.${relation}`
  ).join(" UNION ALL ");
  const zeroRows = (await client.query(zeroRowSql)).rows;
  assert.deepEqual(
    zeroRows,
    ZERO_ROW_RELATIONS.map((relation) => ({ relation, count: 0 }))
  );

  const sequence = (
    await client.query(
      "SELECT last_value::text last_value,is_called FROM public.orders_order_number_seq"
    )
  ).rows;
  assert.deepEqual(sequence, [{ last_value: "1", is_called: false }]);
}

export async function runSchemaOffline(options = {}) {
  assertNoInheritedDatabaseEnvironment(options.environment ?? process.env);
  const migrations = readAndValidateMigrations(options);
  assertPrivilegeEvidence(options);
  const grantSql = buildPrivilegeStatements().join(";\n");
  assert.doesNotMatch(grantSql, /ALTER\s+DEFAULT\s+PRIVILEGES/iu);
  assert.doesNotMatch(grantSql, /ON\s+ALL\s+/iu);
  return {
    migrations: migrations.length,
    applicationRelations: Object.keys(TABLE_GRANTS).length,
    retainedRelations: INTERNAL_RELATIONS.length,
  };
}

export async function bootstrapSchema(
  { configText, migratorPassword },
  dependencies = {}
) {
  assertNoInheritedDatabaseEnvironment(dependencies.environment ?? process.env);
  const config = offlinePreflight(configText);
  readAndValidateMigrations();
  assertPrivilegeEvidence();
  if (typeof migratorPassword !== "string" || migratorPassword.length === 0)
    fail("a private migrator password is required on standard input");

  const restoreNetwork = installOutboundGuards();
  let client;
  try {
    const pg = dependencies.pg ?? (await import("pg")).default;
    const runner =
      dependencies.runner ?? (await import("node-pg-migrate")).runner;
    client = new pg.Client({
      host: config.SECURITY_TEST_DB_HOST,
      port: Number(config.SECURITY_TEST_DB_PORT),
      database: DATABASE,
      user: MIGRATOR_ROLE,
      password: migratorPassword,
      ssl: false,
      connectionTimeoutMillis: 3000,
    });
    await client.connect();
    await assertBootstrapPreconditions(client);
    await client.query("BEGIN");
    const transactionClient = createRunnerTransactionClient(client);
    try {
      await runner(migrationRunnerOptions(transactionClient));
      for (const [index, statement] of buildPrivilegeStatements().entries()) {
        await client.query(statement);
        await dependencies.afterGrant?.(index + 1);
      }
      await verifyBootstrap(client);
      await dependencies.beforeCommit?.();
      await client.query("COMMIT");
    } catch (error) {
      if (transactionClient.transactionOpen) await client.query("ROLLBACK");
      throw error;
    }
    return { migrations: EXPECTED_MIGRATIONS.length, verified: true };
  } catch (error) {
    dependencies.captureError?.(error);
    throw new Error("SEC1-E3 schema bootstrap failed closed.", {
      cause: error,
    });
  } finally {
    if (client) await client.end();
    restoreNetwork();
  }
}

export async function executeResetTransaction(
  client,
  runner,
  dependencies = {}
) {
  const assertSafety = dependencies.assertSafety ?? assertResetPreconditions;
  const assertEmpty = dependencies.assertEmpty ?? assertEmptyPublicSchema;
  const verifyCanonical =
    dependencies.verifyCanonical ?? verifyCanonicalBaseline;
  const verifySchema = dependencies.verifySchema ?? verifyBootstrap;
  const roleProjection = await assertSafety(client);

  await client.query("BEGIN");
  const transactionClient = createRunnerTransactionClient(client);
  try {
    await client.query("DROP SCHEMA public CASCADE");
    await client.query(`CREATE SCHEMA public AUTHORIZATION ${MIGRATOR_ROLE}`);
    await assertEmpty(client);
    await runner(migrationRunnerOptions(transactionClient));
    for (const [index, statement] of buildPrivilegeStatements().entries()) {
      await client.query(statement);
      await dependencies.afterGrant?.(index + 1);
    }
    await verifyCanonical(client);
    await verifySchema(client);
    await assertSafety(client, {
      expectedRoleProjection: roleProjection,
      allowedPublicOwners: [MIGRATOR_ROLE],
    });
    await dependencies.beforeCommit?.();
    await client.query("COMMIT");
    return roleProjection;
  } catch (error) {
    if (transactionClient.transactionOpen) await client.query("ROLLBACK");
    throw error;
  }
}

export async function resetBaseline(
  { configText, migratorPassword },
  dependencies = {}
) {
  assertNoInheritedDatabaseEnvironment(dependencies.environment ?? process.env);
  const config = offlinePreflight(configText);
  readAndValidateMigrations();
  assertPrivilegeEvidence();
  if (typeof migratorPassword !== "string" || migratorPassword.length === 0)
    fail("a private migrator password is required on standard input");

  const restoreNetwork = installOutboundGuards();
  let primary;
  let fresh;
  try {
    const runner =
      dependencies.runner ?? (await import("node-pg-migrate")).runner;
    const connect =
      dependencies.connect ??
      (async () => {
        const pg = dependencies.pg ?? (await import("pg")).default;
        const client = new pg.Client({
          host: config.SECURITY_TEST_DB_HOST,
          port: Number(config.SECURITY_TEST_DB_PORT),
          database: DATABASE,
          user: MIGRATOR_ROLE,
          password: migratorPassword,
          ssl: false,
          connectionTimeoutMillis: 3000,
          /* connectionTimeoutMillis bounds connection establishment only. Both
             values below are sent as startup parameters by pg and are ordinary
             session GUCs requiring no privilege. lock_timeout is the one that
             matters for DROP SCHEMA public CASCADE: it takes AccessExclusiveLock
             on every relation, so without a bound a single conflicting lock
             holder blocks the rebuild indefinitely. A lock timeout surfaces as
             an ordinary statement error and rolls back through the existing
             transaction catch -- no new failure path. */
          statement_timeout: RESET_STATEMENT_TIMEOUT_MS,
          lock_timeout: RESET_LOCK_TIMEOUT_MS,
        });
        await client.connect();
        return client;
      });

    primary = await connect();
    const roleProjection = await executeResetTransaction(
      primary,
      runner,
      dependencies
    );
    await primary.end();
    primary = null;

    fresh = await connect();
    const assertSafety = dependencies.assertSafety ?? assertResetPreconditions;
    const verifyCanonical =
      dependencies.verifyCanonical ?? verifyCanonicalBaseline;
    const verifySchema = dependencies.verifySchema ?? verifyBootstrap;
    const settle = dependencies.settle ?? awaitConnectionSettlement;
    await settle(fresh);
    await assertSafety(fresh, {
      expectedRoleProjection: roleProjection,
      allowedPublicOwners: [MIGRATOR_ROLE],
    });
    await verifyCanonical(fresh);
    await verifySchema(fresh);
    return { migrations: EXPECTED_MIGRATIONS.length, verified: true };
  } catch (error) {
    dependencies.captureError?.(error);
    throw new Error("SEC1 ResetBaseline failed closed.", { cause: error });
  } finally {
    if (primary) await primary.end();
    if (fresh) await fresh.end();
    restoreNetwork();
  }
}

const readEmptyState = async (client) => {
  await assertBootstrapPreconditions(client);
  return (
    await client.query(`
      SELECT database_row.datacl::text database_acl,
             namespace.nspacl::text schema_acl,
             to_regclass('public.${MIGRATIONS_TABLE}') ledger,
             (SELECT count(*)::integer FROM information_schema.role_table_grants
               WHERE grantee='${APP_ROLE}' AND table_schema='public') app_table_grants,
             (SELECT count(*)::integer FROM information_schema.routine_privileges
               WHERE grantee='${APP_ROLE}' AND specific_schema='public') app_routine_grants
        FROM pg_database database_row
        JOIN pg_namespace namespace ON namespace.nspname='public'
       WHERE database_row.datname=current_database()
    `)
  ).rows[0];
};

export async function certifyAtomicity(
  { configText, migratorPassword },
  dependencies = {}
) {
  assertNoInheritedDatabaseEnvironment(dependencies.environment ?? process.env);
  const config = offlinePreflight(configText);
  readAndValidateMigrations();
  assertPrivilegeEvidence();
  if (typeof migratorPassword !== "string" || migratorPassword.length === 0)
    fail("a private migrator password is required on standard input");

  const pg = dependencies.pg ?? (await import("pg")).default;
  const runner =
    dependencies.runner ?? (await import("node-pg-migrate")).runner;
  const restoreNetwork = installOutboundGuards();
  const connect = async () => {
    const client = new pg.Client({
      host: config.SECURITY_TEST_DB_HOST,
      port: Number(config.SECURITY_TEST_DB_PORT),
      database: DATABASE,
      user: MIGRATOR_ROLE,
      password: migratorPassword,
      ssl: false,
      connectionTimeoutMillis: 3000,
    });
    await client.connect();
    return client;
  };
  const inspectEmpty = async (expected) => {
    const client = await connect();
    try {
      const state = await readEmptyState(client);
      assert.equal(state.ledger, null);
      assert.equal(state.app_table_grants, 0);
      assert.equal(state.app_routine_grants, 0);
      if (expected) assert.deepEqual(state, expected);
      return state;
    } finally {
      await client.end();
    }
  };

  try {
    const baseline = await inspectEmpty();
    let ledgerWrites = 0;
    const failingRunner = (options) =>
      runner({
        ...options,
        dbClient: {
          query: async (query, ...parameters) => {
            const text = typeof query === "string" ? query : query.text;
            if (/^INSERT INTO "public"\."pgmigrations"/iu.test(text.trim())) {
              ledgerWrites += 1;
              if (ledgerWrites === 3)
                throw new Error("controlled migration failure");
            }
            return options.dbClient.query(query, ...parameters);
          },
        },
      });
    await assert.rejects(
      bootstrapSchema(
        { configText, migratorPassword },
        { pg, runner: failingRunner, environment: {} }
      ),
      /failed closed/u
    );
    assert.equal(ledgerWrites, 3);
    await inspectEmpty(baseline);

    let grantsApplied = 0;
    await assert.rejects(
      bootstrapSchema(
        { configText, migratorPassword },
        {
          pg,
          runner,
          environment: {},
          afterGrant: (count) => {
            grantsApplied = count;
            if (count === 8) throw new Error("controlled grant failure");
          },
        }
      ),
      /failed closed/u
    );
    assert.equal(grantsApplied, 8);
    await inspectEmpty(baseline);

    let preCommitInvisible = false;
    let successError;
    try {
      await bootstrapSchema(
        { configText, migratorPassword },
        {
          pg,
          runner,
          environment: {},
          captureError: (error) => {
            successError = error;
          },
          beforeCommit: async () => {
            await inspectEmpty(baseline);
            preCommitInvisible = true;
          },
        }
      );
    } catch (error) {
      throw new Error(
        `success-path certification failed: ${successError?.message ?? "unknown cause"}`,
        { cause: error }
      );
    }
    assert.equal(preCommitInvisible, true);

    const client = await connect();
    try {
      await verifyBootstrap(client);
      const [{ dev_present: devPresent }] = (
        await client.query(
          "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname='cosmic_beauty') dev_present"
        )
      ).rows;
      assert.equal(devPresent, false);
    } finally {
      await client.end();
    }

    return {
      migrationFailure: { ledgerWrites, rolledBack: true },
      grantFailure: { grantsApplied, rolledBack: true },
      success: { migrations: EXPECTED_MIGRATIONS.length, verified: true },
      preCommitInvisible,
    };
  } finally {
    restoreNetwork();
  }
}

const readStandardInput = async () => {
  let content = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) content += chunk;
  return content;
};

const main = async () => {
  const mode = process.argv[2];
  if (
    !new Set(["offline", "bootstrap", "certify", "reset"]).has(mode) ||
    process.argv.length !== (mode === "reset" ? 4 : 3)
  )
    throw new Error("Use only the SEC1-E3 PowerShell launcher.");
  /* The destructive mode is gated inside the module that performs the drop, not
     only by the PowerShell launcher, so a direct `node schemaBootstrap.js reset`
     cannot proceed without the dedicated Fresh authorization. Checked before
     standard input is read, before the configuration is parsed, and before any
     pg import, so an unauthorized invocation never reaches the migrator
     password. This is a one-invocation gate, not a consumable credential: the
     environment variable is not spent, and a second rebuild requires a second
     deliberate human launch. */
  if (mode === "reset") assertFreshAuthorization(process.argv[3]);
  if (mode === "offline") {
    const result = await runSchemaOffline();
    console.log(
      `SEC1-E3 schema offline checks passed (${result.migrations} migrations).`
    );
    return;
  }
  const input = JSON.parse(await readStandardInput());
  if (mode === "certify") {
    const result = await certifyAtomicity(input);
    console.log(
      `SEC1 live atomicity certification passed (3/3 cases; ${result.success.migrations} migrations).`
    );
    return;
  }
  if (mode === "reset") {
    const result = await resetBaseline(input);
    console.log(
      `SEC1 ResetBaseline passed (${result.migrations} migrations; canonical baseline verified).`
    );
    return;
  }
  const result = await bootstrapSchema(input);
  console.log(
    `SEC1-E3 schema bootstrap passed (${result.migrations} migrations; privileges verified).`
  );
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
