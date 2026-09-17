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
]);

/* Each grant below is backed by the named production service. The only
 * trigger-driven additions are catalog_skus INSERT/UPDATE/DELETE (012
 * sync_catalog_sku), inventory_levels INSERT (005 ensure_variant_inventory),
 * orders_order_number_seq USAGE (025's orders default), and EXECUTE on the
 * three validator functions called by other trigger functions (004/012/020).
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
  brand_images: ["SELECT", "INSERT", "DELETE"],
  catalog_brands: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_categories: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_products: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  catalog_skus: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  category_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  category_images: ["SELECT", "INSERT", "DELETE"],
  content_about: ["SELECT", "INSERT", "UPDATE"],
  content_homepage: ["SELECT", "INSERT", "UPDATE"],
  content_image_cleanup_queue: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  content_images: ["SELECT", "INSERT", "DELETE"],
  content_policies: ["SELECT", "INSERT"],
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
    "only migrations 001-026 are accepted in exact order"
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
               WHERE datname=current_database() AND backend_type='client backend') client_connections
    `)
  ).rows;
  assert.deepEqual(safety, [
    {
      dev_present: false,
      prod_present: false,
      database_owner: MIGRATOR_ROLE,
      client_connections: 1,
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
      kind: name === "product_set_components" ? "v" : "r",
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
    process.argv.length !== 3
  )
    throw new Error("Use only the SEC1-E3 PowerShell launcher.");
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
