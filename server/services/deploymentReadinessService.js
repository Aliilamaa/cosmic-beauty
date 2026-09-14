import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createStorageKey } from "./imageStorageAdapter.js";
import {
  CHECKED_SEQUENCE_PRIVILEGES,
  CHECKED_TABLE_PRIVILEGES,
  RUNTIME_ROUTINE_EXECUTE,
  PRODUCTION_DATABASE,
  PRODUCTION_RUNTIME_ROLE,
  RUNTIME_RELATIONS,
  RUNTIME_SEQUENCE_PRIVILEGES,
} from "../config/readinessManifest.js";

/* Deployment readiness.
 *
 * Verifies, never mutates: no migration is run, no privilege is granted, no schema
 * object is touched. A deployed profile must prove the database is the approved one,
 * that the runtime role holds exactly the privileges the application needs and no
 * others, that the migration ledger matches this release, and that permanent image
 * storage can actually round-trip an object.
 *
 * Failure reasons are returned for the server log only. Nothing here ever reaches a
 * client: the readiness route answers with a fixed literal.
 */

const READINESS_STATEMENT_TIMEOUT_MILLISECONDS = 5_000;
const DATABASE_PHASE_MILLISECONDS = 20_000;
const STORAGE_PHASE_MILLISECONDS = 30_000;

/* A 1x1 WebP. Small enough to be free, real enough that the object written during the
   probe is a valid image rather than arbitrary bytes. */
const PROBE_IMAGE = Buffer.from(
  "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
  "base64"
);

const DEPLOYED_PROFILES = new Set(["staging", "production"]);
const noop = () => {};

export class ReadinessFailure extends Error {
  constructor(reason) {
    super(reason);
    this.name = "ReadinessFailure";
    this.reason = reason;
  }
}

/* One deadline, shared by every check that races it. The rejection is observed at
   construction so it can never surface as an unhandled rejection when no check is
   currently racing it. */
export function createDeadline(milliseconds) {
  let expire;
  const expired = new Promise((_resolve, reject) => {
    expire = reject;
  });
  expired.catch(noop);
  let hasExpired = false;
  const timer = setTimeout(() => {
    hasExpired = true;
    expire(new ReadinessFailure(`deadline of ${milliseconds}ms expired`));
  }, milliseconds);
  timer.unref?.();
  return {
    get hasExpired() {
      return hasExpired;
    },
    expired,
    dispose() {
      clearTimeout(timer);
    },
  };
}

/* Canonical routine identity: the routine name plus its INPUT argument types.
 *
 * Parameter names are deliberately excluded. pg_get_function_identity_arguments()
 * includes them -- it renders the ALTER/DROP form -- and they are an authoring detail
 * that already drifts in this schema: migration 012 spells one helper
 * validate_set_integrity_for(uuid) while 020 spells the same function
 * (product_uuid uuid). Comparing on names would make a rename break readiness without
 * changing anything about the function's identity.
 *
 * Composed here rather than in SQL so the assembly is reachable by an offline test.
 * The rendering of an individual type is still PostgreSQL's (format_type), and that
 * half is provable only against a live database.
 *
 * Constraint for future schema changes: format_type schema-qualifies a type only when
 * it is not in search_path. Every argument type in migrations 001-026 is a pg_catalog
 * built-in, which always renders unqualified, so the result is deterministic today. A
 * future migration introducing a composite type or domain as a routine argument would
 * need this reviewed -- no machinery is added for a case that does not exist. */
export function canonicalRoutineSignature(row) {
  const argumentTypes = Array.isArray(row.argument_types)
    ? row.argument_types
    : [];
  return `${row.name}(${argumentTypes.join(", ")})`;
}

function defaultMigrationsDirectory() {
  return fileURLToPath(new URL("../db/migrations", import.meta.url));
}

export function createDeploymentReadinessService({
  pool,
  config,
  imageStorage,
  migrationsDirectory = defaultMigrationsDirectory(),
  listMigrationFiles = (directory) => readdir(directory),
  probeImage = PROBE_IMAGE,
}) {
  const appEnvironment = config.appEnvironment;
  const deployed = DEPLOYED_PROFILES.has(appEnvironment);
  const isProduction = appEnvironment === "production";

  /* Wraps one checked-out client so a query whose fate is unknown can never be
     recycled. release() is called only on a client whose statement has settled;
     anything else is destroyed with release(error). */
  function readinessClient(client, deadlines) {
    let disposed = false;
    return {
      async query(sql, values) {
        const queryPromise = client.query(sql, values);
        /* Terminal observation attached before any race. Whatever this promise does
           later is consumed here, so a rejection arriving after the deadline cannot
           become an unhandledRejection and cannot re-enter readiness. */
        queryPromise.then(noop, noop);
        try {
          return await Promise.race([
            queryPromise,
            ...deadlines.map((deadline) => deadline.expired),
          ]);
        } catch (error) {
          if (deadlines.some((deadline) => deadline.hasExpired)) {
            // The connection's state is no longer known. pg's release(err) removes
            // and destroys the client instead of returning it to the pool.
            if (!disposed) {
              disposed = true;
              client.release(new Error("readiness deadline expired"));
            }
            throw new ReadinessFailure("readiness deadline expired");
          }
          throw error instanceof ReadinessFailure
            ? error
            : new ReadinessFailure(`query failed: ${error.message}`);
        }
      },
      release() {
        if (disposed) return;
        disposed = true;
        client.release();
      },
    };
  }

  async function checkIdentity(client) {
    const result = await client.query(
      `SELECT current_database() AS database_name,
              current_user      AS current_role_name,
              session_user      AS session_role_name`
    );
    const row = result.rows[0];

    /* Pinned constants, not configuration. Comparing the live connection only
       against its own DB_NAME/DB_USER proves nothing -- a host pointed at the wrong
       database agrees with itself. Both sides are checked against the same source
       constant instead. */
    const expectedDatabase = isProduction
      ? PRODUCTION_DATABASE
      : config.database.database;
    const expectedRole = isProduction
      ? PRODUCTION_RUNTIME_ROLE
      : config.database.user;

    if (isProduction) {
      if (config.database.database !== PRODUCTION_DATABASE) {
        throw new ReadinessFailure(
          "configured database is not the production database"
        );
      }
      if (config.database.user !== PRODUCTION_RUNTIME_ROLE) {
        throw new ReadinessFailure(
          "configured role is not the production runtime role"
        );
      }
    }
    if (row.database_name !== expectedDatabase) {
      throw new ReadinessFailure(
        `connected to database ${row.database_name}, expected ${expectedDatabase}`
      );
    }
    if (row.current_role_name !== expectedRole) {
      throw new ReadinessFailure(
        `current_user is ${row.current_role_name}, expected ${expectedRole}`
      );
    }
    // A connection that arrived as another role and then SET ROLE'd would defeat the
    // zero-membership guarantee, so the underlying identity is checked too.
    if (row.session_role_name !== expectedRole) {
      throw new ReadinessFailure(
        `session_user is ${row.session_role_name}, expected ${expectedRole}`
      );
    }
  }

  async function checkRoleAttributes(client) {
    const result = await client.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
         FROM pg_roles WHERE rolname = current_user`
    );
    if (!result.rowCount) {
      throw new ReadinessFailure("runtime role is absent from pg_roles");
    }
    for (const [attribute, held] of Object.entries(result.rows[0])) {
      if (held) throw new ReadinessFailure(`runtime role holds ${attribute}`);
    }
  }

  async function checkRoleMemberships(client) {
    /* Any membership at all. MEMBER rather than USAGE on purpose: USAGE reports only
       membership whose privileges are inherited, so a NOINHERIT membership that is
       still SET ROLE-able would pass. pg_roles includes PostgreSQL's predefined
       roles, so those are caught by the same query. PUBLIC is not a pg_roles entry
       and is correctly not treated as a membership. */
    const result = await client.query(
      `SELECT r.rolname
         FROM pg_roles r
        WHERE r.rolname <> current_user
          AND pg_has_role(current_user, r.oid, 'MEMBER')
        ORDER BY r.rolname`
    );
    if (result.rowCount) {
      throw new ReadinessFailure(
        `runtime role is a member of ${result.rows.map((row) => row.rolname).join(", ")}`
      );
    }
  }

  async function checkSchemaPrivileges(client) {
    const result = await client.query(
      `SELECT has_schema_privilege(current_user, 'public', 'USAGE')  AS usage_granted,
              has_schema_privilege(current_user, 'public', 'CREATE') AS create_granted`
    );
    const row = result.rows[0];
    if (!row.usage_granted) {
      throw new ReadinessFailure("runtime role lacks USAGE on schema public");
    }
    if (row.create_granted) {
      throw new ReadinessFailure("runtime role holds CREATE on schema public");
    }
  }

  async function checkOwnership(client) {
    const result = await client.query(
      `SELECT c.relname
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public'
          AND c.relkind IN ('r','p','v','m','S')
          AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
        ORDER BY c.relname`
    );
    if (result.rowCount) {
      throw new ReadinessFailure(
        `runtime role owns ${result.rows.map((row) => row.relname).join(", ")}`
      );
    }
  }

  async function checkRoutines(client) {
    /* The runtime role may execute exactly the manifested helpers and nothing else.
       Trigger functions are absent from the manifest on purpose: PostgreSQL checks
       EXECUTE on a trigger function at CREATE TRIGGER time, not when it fires. The
       three helpers are different -- trigger bodies call them via PERFORM/SELECT,
       which is an ordinary call and is checked against the invoking role.

       Identity comes from canonicalRoutineSignature() -- name plus input argument
       types. Not regprocedure, which omits the schema qualifier only when the schema
       happens to be in search_path; and not the raw identity-arguments text, which
       carries parameter names. An overloaded name must never be able to widen this
       set, and a renamed parameter must never be able to narrow it. */
    const result = await client.query(
      /* Structured catalog data, not a pre-composed identity string. proargtypes is an
         oidvector and carries only IN and INOUT parameters -- precisely PostgreSQL's own
         overload-resolution identity, with OUT parameters correctly excluded. The
         ::oid[] cast is explicit rather than relying on implicit oidvector coercion. */
      `SELECT p.proname AS name,
              COALESCE(
                (SELECT array_agg(format_type(t, NULL) ORDER BY ord)
                   FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY AS a(t, ord)),
                ARRAY[]::text[]
              ) AS argument_types,
              has_function_privilege(current_user, p.oid, 'EXECUTE') AS role_executable,
              has_function_privilege('public',      p.oid, 'EXECUTE') AS public_executable,
              p.prosecdef
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prokind IN ('f','p')
        ORDER BY 1`
    );

    const expected = new Set(RUNTIME_ROUTINE_EXECUTE);
    const present = new Set();

    for (const row of result.rows) {
      const signature = canonicalRoutineSignature(row);
      if (row.prosecdef) {
        throw new ReadinessFailure(
          `SECURITY DEFINER routine present: ${signature}`
        );
      }
      /* PUBLIC must hold nothing, not even on a manifested helper: the grant has to
         reach the runtime role directly so it stays revocable and reviewable. */
      if (row.public_executable) {
        throw new ReadinessFailure(`PUBLIC holds EXECUTE on ${signature}`);
      }
      const required = expected.has(signature);
      if (required) present.add(signature);
      if (row.role_executable !== required) {
        throw new ReadinessFailure(
          `routine ${signature} ${
            row.role_executable ? "holds excess" : "lacks required"
          } EXECUTE`
        );
      }
    }

    for (const signature of expected) {
      if (!present.has(signature)) {
        throw new ReadinessFailure(`manifested routine ${signature} is absent`);
      }
    }
  }

  async function checkRelationPrivileges(client) {
    /* Column-level grants do not appear in has_table_privilege, so an extra
       privilege granted on a single column would otherwise pass unnoticed.
       has_any_column_privilege covers table-level and column-level together, and
       both functions resolve the EFFECTIVE answer across direct grants, PUBLIC and
       role membership. */
    const result = await client.query(
      `SELECT c.relname, c.relkind,
              has_any_column_privilege(current_user, c.oid, 'SELECT')   AS p_select,
              has_any_column_privilege(current_user, c.oid, 'INSERT')   AS p_insert,
              has_any_column_privilege(current_user, c.oid, 'UPDATE')   AS p_update,
              has_table_privilege(current_user, c.oid, 'DELETE')        AS p_delete,
              has_table_privilege(current_user, c.oid, 'TRUNCATE')      AS p_truncate
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m')
        ORDER BY c.relname`
    );

    const live = new Map(result.rows.map((row) => [row.relname, row]));
    const columns = {
      SELECT: "p_select",
      INSERT: "p_insert",
      UPDATE: "p_update",
      DELETE: "p_delete",
      TRUNCATE: "p_truncate",
    };

    for (const relation of RUNTIME_RELATIONS) {
      const row = live.get(relation.name);
      if (!row) {
        throw new ReadinessFailure(`relation ${relation.name} is absent`);
      }
      if (row.relkind !== relation.kind) {
        throw new ReadinessFailure(
          `relation ${relation.name} is relkind ${row.relkind}, expected ${relation.kind}`
        );
      }
      const expected = new Set(relation.privileges);
      for (const privilege of CHECKED_TABLE_PRIVILEGES) {
        const held = row[columns[privilege]] === true;
        // TRUNCATE is never in a manifest entry, so it is forbidden everywhere by
        // the same equality rule rather than by a special case.
        const required = expected.has(privilege);
        if (held !== required) {
          throw new ReadinessFailure(
            `relation ${relation.name} ${held ? "holds excess" : "lacks required"} ${privilege}`
          );
        }
      }
    }

    const manifested = new Set(
      RUNTIME_RELATIONS.map((relation) => relation.name)
    );
    for (const name of live.keys()) {
      if (!manifested.has(name)) {
        throw new ReadinessFailure(
          `relation ${name} is absent from the manifest`
        );
      }
    }
  }

  async function checkSequencePrivileges(client) {
    const result = await client.query(
      `SELECT c.relname,
              has_sequence_privilege(current_user, c.oid, 'USAGE')  AS p_usage,
              has_sequence_privilege(current_user, c.oid, 'SELECT') AS p_select,
              has_sequence_privilege(current_user, c.oid, 'UPDATE') AS p_update
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'S'
        ORDER BY c.relname`
    );
    const columns = {
      USAGE: "p_usage",
      SELECT: "p_select",
      UPDATE: "p_update",
    };
    const live = new Map(result.rows.map((row) => [row.relname, row]));

    for (const [name, privileges] of Object.entries(
      RUNTIME_SEQUENCE_PRIVILEGES
    )) {
      const row = live.get(name);
      if (!row) throw new ReadinessFailure(`sequence ${name} is absent`);
      const expected = new Set(privileges);
      for (const privilege of CHECKED_SEQUENCE_PRIVILEGES) {
        const held = row[columns[privilege]] === true;
        if (held !== expected.has(privilege)) {
          throw new ReadinessFailure(
            `sequence ${name} ${held ? "holds excess" : "lacks required"} ${privilege}`
          );
        }
      }
    }
    for (const name of live.keys()) {
      if (!(name in RUNTIME_SEQUENCE_PRIVILEGES)) {
        throw new ReadinessFailure(
          `sequence ${name} is absent from the manifest`
        );
      }
    }
  }

  async function checkMigrationLedger(client) {
    /* node-pg-migrate stores basename(path, extname(path)), so the ledger name is the
       filename without its .js extension. Compared as ordered sequences rather than
       counts: a count check passes a database missing a middle migration. */
    const entries = await listMigrationFiles(migrationsDirectory);
    const expected = entries
      .filter((entry) => entry.endsWith(".js"))
      .map((entry) => entry.slice(0, -".js".length))
      .sort();

    const result = await client.query(
      "SELECT name FROM public.pgmigrations ORDER BY id"
    );
    const applied = result.rows.map((row) => row.name);

    for (const [index, name] of expected.entries()) {
      if (applied[index] === name) continue;
      if (!applied.includes(name)) {
        throw new ReadinessFailure(`migration ${name} has not been applied`);
      }
      throw new ReadinessFailure(
        `migration ${name} is applied out of order (found ${applied[index]})`
      );
    }
    if (applied.length > expected.length) {
      const unexpected = applied.filter((name) => !expected.includes(name));
      throw new ReadinessFailure(
        `database is ahead of this release: ${unexpected.join(", ") || "extra ledger rows"}`
      );
    }
  }

  /* One probe through the catalog adapter proves the credential, bucket and adapter
     path. All four adapters share one client, one bucket and one credential, and the
     namespace is a prefix applied after key validation, so a second probe would
     re-prove the same credential at the cost of another round trip and another queue
     row. The key is a fresh uuid under the catalog namespace rather than a dedicated
     prefix: a new prefix would be swept by no cleanup service, so a leaked probe
     object would accumulate forever. IfNoneMatch makes overwriting impossible. */
  async function probeStorage(client) {
    const key = createStorageKey(randomUUID(), "main");

    // Durable cleanup ownership BEFORE the object can exist.
    await client.query(
      `INSERT INTO catalog_image_cleanup_queue (storage_key, next_attempt_at)
       VALUES ($1, now())
       ON CONFLICT (storage_key) DO UPDATE SET next_attempt_at = now()`,
      [key]
    );

    try {
      await imageStorage.put(key, probeImage);
    } catch {
      throw new ReadinessFailure("storage probe could not write an object");
    }

    let readBack;
    try {
      readBack = await imageStorage.read(key);
    } catch {
      throw new ReadinessFailure(
        "storage probe could not read the object back"
      );
    }
    if (!Buffer.isBuffer(readBack) || !readBack.equals(probeImage)) {
      throw new ReadinessFailure("storage probe read back different bytes");
    }

    try {
      await imageStorage.delete(key);
    } catch {
      throw new ReadinessFailure("storage probe could not delete the object");
    }

    // Ownership is released only once the delete is proven. Any earlier failure
    // leaves the reservation in place for the sweeper.
    await client.query(
      "DELETE FROM catalog_image_cleanup_queue WHERE storage_key = $1",
      [key]
    );
  }

  async function runDatabaseChecks(deadlines) {
    const raw = await Promise.race([
      pool.connect(),
      ...deadlines.map((deadline) => deadline.expired),
    ]);
    const client = readinessClient(raw, deadlines);
    try {
      await client.query(
        `SET statement_timeout = ${READINESS_STATEMENT_TIMEOUT_MILLISECONDS}`
      );
      await client.query("SELECT 1");
      if (deployed) {
        await checkIdentity(client);
        await checkRoleAttributes(client);
        await checkRoleMemberships(client);
        await checkSchemaPrivileges(client);
        await checkOwnership(client);
        await checkRoutines(client);
        await checkRelationPrivileges(client);
        await checkSequencePrivileges(client);
      }
      await checkMigrationLedger(client);
      return client;
    } catch (error) {
      client.release();
      throw error;
    }
  }

  /* Ordered so the storage probe runs only after the database checks pass: it needs
     the cleanup queue to exist and be writable, which is a real dependency rather
     than a preference. */
  async function verify(globalDeadline) {
    const databasePhase = createDeadline(DATABASE_PHASE_MILLISECONDS);
    let client;
    try {
      client = await runDatabaseChecks([globalDeadline, databasePhase]);
    } finally {
      databasePhase.dispose();
    }

    const storagePhase = createDeadline(STORAGE_PHASE_MILLISECONDS);
    try {
      await Promise.race([
        probeStorage(client),
        globalDeadline.expired,
        storagePhase.expired,
      ]);
    } finally {
      storagePhase.dispose();
      client.release();
    }
  }

  return { verify };
}
