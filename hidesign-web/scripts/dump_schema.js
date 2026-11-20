'use strict';

/**
 * Dump schema DDL for the hidesign database configured by hidesign-web.
 *
 * Usage:
 *   node scripts/dump_schema.js
 *   node scripts/dump_schema.js > hidesign_schema.sql
 *
 * Configuration is loaded from config/config.default.js plus the matching
 * local/prod override. Set EGG_SERVER_ENV=prod when dumping production.
 * Set PGSCHEMA to override the default public schema.
 */

const path = require('path');
const { Pool } = require('../node_modules/pg');

const appBaseDir = path.resolve(__dirname, '..');
const appInfo = {
  baseDir: appBaseDir,
  name: 'hidesign-web',
  env: process.env.EGG_SERVER_ENV || process.env.NODE_ENV || 'local',
};

function loadConfig(fileName) {
  const filePath = path.join(appBaseDir, 'config', fileName);
  delete require.cache[require.resolve(filePath)];
  const exported = require(filePath);
  return typeof exported === 'function' ? exported(appInfo) : exported;
}

function mergeConfig(target, override) {
  if (!override || typeof override !== 'object' || Array.isArray(override)) {
    return target;
  }
  for (const [ key, value ] of Object.entries(override)) {
    if (
      value
      && typeof value === 'object'
      && !Array.isArray(value)
      && target[key]
      && typeof target[key] === 'object'
      && !Array.isArray(target[key])
    ) {
      mergeConfig(target[key], value);
    } else {
      target[key] = value;
    }
  }
  return target;
}

const config = loadConfig('config.default.js');
const envConfigFile = appInfo.env === 'prod' ? 'config.prod.js' : 'config.local.js';
try {
  mergeConfig(config, loadConfig(envConfigFile));
} catch (err) {
  if (err.code !== 'MODULE_NOT_FOUND') throw err;
}

if (!config.db) {
  throw new Error('config.db is required');
}

const schema = process.env.PGSCHEMA || 'public';
const appRole = config.db.user;
const pool = new Pool({
  host: config.db.host,
  port: Number(config.db.port || 5432),
  user: config.db.user,
  password: config.db.password,
  database: config.db.database,
  ssl: config.db.ssl,
  connectionTimeoutMillis: 10000,
});

function quoteIdent(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function quoteLiteral(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function qualifiedName(parts) {
  return parts.map(quoteIdent).join('.');
}

function quoteRole(roleName) {
  return roleName === 'PUBLIC' ? 'PUBLIC' : quoteIdent(roleName);
}

function formatSequenceOptions(sequence) {
  return [
    `AS ${sequence.data_type}`,
    `INCREMENT BY ${sequence.increment_by}`,
    `MINVALUE ${sequence.min_value}`,
    `MAXVALUE ${sequence.max_value}`,
    `START WITH ${sequence.start_value}`,
    `CACHE ${sequence.cache_size}`,
    sequence.cycle ? 'CYCLE' : 'NO CYCLE',
  ].join(' ');
}

async function loadRelationAcl(client, relationOid) {
  const result = await client.query(`
    SELECT
      COALESCE(grantee.rolname, 'PUBLIC') AS grantee_name,
      grantor.rolname AS grantor_name,
      acl.privilege_type,
      acl.is_grantable
    FROM pg_catalog.pg_class c
    CROSS JOIN LATERAL pg_catalog.aclexplode(c.relacl) acl
    JOIN pg_catalog.pg_roles grantor ON grantor.oid = acl.grantor
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
    WHERE c.oid = $1
    ORDER BY grantor.rolname, grantee_name, acl.privilege_type, acl.is_grantable;
  `, [ relationOid ]);
  return result.rows;
}

async function loadFunctionAcl(client, functionOid) {
  const result = await client.query(`
    SELECT
      COALESCE(grantee.rolname, 'PUBLIC') AS grantee_name,
      grantor.rolname AS grantor_name,
      acl.privilege_type,
      acl.is_grantable
    FROM pg_catalog.pg_proc p
    CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) acl
    JOIN pg_catalog.pg_roles grantor ON grantor.oid = acl.grantor
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
    WHERE p.oid = $1
    ORDER BY grantor.rolname, grantee_name, acl.privilege_type, acl.is_grantable;
  `, [ functionOid ]);
  return result.rows;
}

async function loadSchemaAcl(client, schemaName) {
  const result = await client.query(`
    SELECT
      COALESCE(grantee.rolname, 'PUBLIC') AS grantee_name,
      grantor.rolname AS grantor_name,
      acl.privilege_type,
      acl.is_grantable
    FROM pg_catalog.pg_namespace n
    CROSS JOIN LATERAL pg_catalog.aclexplode(n.nspacl) acl
    JOIN pg_catalog.pg_roles grantor ON grantor.oid = acl.grantor
    LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid = acl.grantee
    WHERE n.nspname = $1
    ORDER BY grantor.rolname, grantee_name, acl.privilege_type, acl.is_grantable;
  `, [ schemaName ]);
  return result.rows;
}

async function loadMetadata(client) {
  const schemaResult = await client.query(`
    SELECT
      n.oid,
      pg_get_userbyid(n.nspowner) AS owner_name,
      n.nspacl IS NULL AS acl_is_null
    FROM pg_catalog.pg_namespace n
    WHERE n.nspname = $1
  `, [ schema ]);

  if (schemaResult.rows.length !== 1) {
    throw new Error(`Schema ${schema} does not exist`);
  }
  const schemaMeta = schemaResult.rows[0];
  schemaMeta.acl = await loadSchemaAcl(client, schema);

  const tablesResult = await client.query(`
    SELECT
      c.oid,
      c.relname AS table_name,
      pg_get_userbyid(c.relowner) AS owner_name,
      c.relacl IS NULL AS acl_is_null
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1
      AND c.relkind IN ('r', 'p')
    ORDER BY c.relname;
  `, [ schema ]);

  const tableMeta = [];
  for (const tableRow of tablesResult.rows) {
    const table = tableRow.table_name;
    const params = [ schema, table ];

    const columns = await client.query(`
      SELECT
        a.attnum,
        a.attname AS column_name,
        pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
        a.attnotnull AS not_null,
        a.attidentity AS identity_kind,
        pg_get_expr(d.adbin, d.adrelid) AS default_expr,
        a.atthasdef AS has_default
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_catalog.pg_attrdef d
        ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = $1
        AND c.relname = $2
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum;
    `, params);

    const constraints = await client.query(`
      SELECT
        con.conname AS constraint_name,
        pg_get_constraintdef(con.oid, true) AS definition,
        con.contype AS type
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
      ORDER BY con.contype, con.conname;
    `, params);

    const tableComment = await client.query(`
      SELECT obj_description(c.oid, 'pg_class') AS comment
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2;
    `, params);

    const columnComments = await client.query(`
      SELECT
        a.attname AS column_name,
        col_description(a.attrelid, a.attnum) AS comment
      FROM pg_catalog.pg_attribute a
      JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
        AND a.attnum > 0
        AND NOT a.attisdropped
      ORDER BY a.attnum;
    `, params);

    const indexes = await client.query(`
      SELECT
        i.relname AS index_name,
        pg_get_indexdef(ix.indexrelid) AS definition
      FROM pg_catalog.pg_index ix
      JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
      JOIN pg_catalog.pg_class c ON c.oid = ix.indrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1
        AND c.relname = $2
        AND NOT ix.indisprimary
        AND NOT EXISTS (
          SELECT 1
          FROM pg_catalog.pg_constraint con
          WHERE con.conindid = ix.indexrelid
        )
      ORDER BY i.relname;
    `, params);

    tableMeta.push({
      schema,
      table,
      oid: tableRow.oid,
      ownerName: tableRow.owner_name,
      aclIsNull: tableRow.acl_is_null,
      acl: await loadRelationAcl(client, tableRow.oid),
      columns: columns.rows,
      constraints: constraints.rows,
      tableComment: (tableComment.rows[0] && tableComment.rows[0].comment) || null,
      columnComments: columnComments.rows,
      indexes: indexes.rows,
    });
  }

  const sequences = await client.query(`
    SELECT
      c.oid,
      s.schemaname AS schema_name,
      s.sequencename AS sequence_name,
      s.sequenceowner AS owner_name,
      c.relacl IS NULL AS acl_is_null,
      s.data_type,
      s.start_value,
      s.min_value,
      s.max_value,
      s.increment_by,
      s.cycle,
      s.cache_size,
      ownership.deptype AS ownership_type,
      ownership.table_name AS owned_by_table,
      ownership.column_name AS owned_by_column
    FROM pg_catalog.pg_sequences s
    JOIN pg_catalog.pg_namespace n ON n.nspname = s.schemaname
    JOIN pg_catalog.pg_class c
      ON c.relnamespace = n.oid
     AND c.relname = s.sequencename
     AND c.relkind = 'S'
    LEFT JOIN LATERAL (
      SELECT
        d.deptype,
        table_class.relname AS table_name,
        attribute.attname AS column_name
      FROM pg_catalog.pg_depend d
      JOIN pg_catalog.pg_class table_class ON table_class.oid = d.refobjid
      JOIN pg_catalog.pg_attribute attribute
        ON attribute.attrelid = table_class.oid
       AND attribute.attnum = d.refobjsubid
      WHERE d.classid = 'pg_catalog.pg_class'::regclass
        AND d.objid = c.oid
        AND d.objsubid = 0
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype IN ('a', 'i')
      LIMIT 1
    ) ownership ON true
    WHERE s.schemaname = $1
    ORDER BY s.sequencename;
  `, [ schema ]);

  for (const sequence of sequences.rows) {
    sequence.acl = await loadRelationAcl(client, sequence.oid);
  }

  const triggers = await client.query(`
    SELECT
      c.relname AS table_name,
      t.tgname AS trigger_name,
      pg_get_triggerdef(t.oid, true) AS definition
    FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1
      AND NOT t.tgisinternal
    ORDER BY c.relname, t.tgname;
  `, [ schema ]);

  const functions = await client.query(`
    SELECT
      p.oid,
      p.proname AS function_name,
      pg_get_function_identity_arguments(p.oid) AS arguments,
      pg_get_functiondef(p.oid) AS definition,
      pg_get_userbyid(p.proowner) AS owner_name,
      p.proacl IS NULL AS acl_is_null
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = $1
      AND NOT EXISTS (
        SELECT 1
        FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_proc'::regclass
          AND d.objid = p.oid
          AND d.deptype = 'e'
      )
    ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);
  `, [ schema ]);

  for (const fn of functions.rows) {
    fn.acl = await loadFunctionAcl(client, fn.oid);
  }

  const extensions = await client.query(`
    SELECT e.extname
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname IN ('public', $1)
      AND e.extname <> 'plpgsql'
    ORDER BY e.extname;
  `, [ schema ]);

  return {
    schemaMeta,
    tableMeta,
    sequences: sequences.rows,
    triggers: triggers.rows,
    functions: functions.rows,
    extensions: extensions.rows,
  };
}

function buildDump(db, metadata) {
  const out = [];
  const schemaName = quoteIdent(schema);
  const standaloneSequences = metadata.sequences.filter(
    sequence => sequence.ownership_type !== 'i'
  );
  const aclTargets = [
    {
      acl: metadata.schemaMeta.acl,
      aclIsNull: metadata.schemaMeta.acl_is_null,
      objectType: 'SCHEMA',
      ownerName: metadata.schemaMeta.owner_name,
      reference: schemaName,
    },
    ...metadata.tableMeta.map(table => ({
      acl: table.acl,
      aclIsNull: table.aclIsNull,
      objectType: 'TABLE',
      ownerName: table.ownerName,
      reference: qualifiedName([ schema, table.table ]),
    })),
    ...metadata.sequences.map(sequence => ({
      acl: sequence.acl,
      aclIsNull: sequence.acl_is_null,
      objectType: 'SEQUENCE',
      ownerName: sequence.owner_name,
      reference: qualifiedName([ schema, sequence.sequence_name ]),
    })),
    ...metadata.functions.map(fn => ({
      acl: fn.acl,
      aclIsNull: fn.acl_is_null,
      objectType: 'FUNCTION',
      ownerName: fn.owner_name,
      reference: `${qualifiedName([ schema, fn.function_name ])}(${fn.arguments})`,
    })),
  ];

  out.push(`-- Schema dump for database: ${db.database}`);
  out.push(`-- Host: ${db.host}:${db.port}`);
  out.push(`-- Schema: ${schema}`);
  out.push(`-- Application role: ${appRole}`);
  out.push(`-- Generated: ${new Date().toISOString()}`);
  out.push('-- Object owners and raw ACLs are captured from the database catalog.');
  out.push('-- Run as postgres or another superuser; required roles must already exist.');
  out.push('-- NULL ACLs intentionally receive no GRANT statements.');
  out.push('');
  out.push('BEGIN;');
  out.push("SET LOCAL lock_timeout = '5s';");
  out.push("SET LOCAL statement_timeout = '120s';");
  out.push("SET client_encoding = 'UTF8';");
  out.push(`SET search_path = ${schemaName};`);
  out.push('');
  out.push('DO $do$');
  out.push('BEGIN');
  out.push("  IF NOT pg_has_role(current_user, 'postgres', 'MEMBER')");
  out.push('     AND NOT EXISTS (');
  out.push('       SELECT 1');
  out.push('       FROM pg_catalog.pg_roles');
  out.push('       WHERE rolname = current_user');
  out.push('         AND rolsuper');
  out.push('     ) THEN');
  out.push("    RAISE EXCEPTION 'Schema restore must run as postgres or another superuser';");
  out.push('  END IF;');
  out.push('END;');
  out.push('$do$;');
  out.push('');

  for (const extension of metadata.extensions) {
    out.push(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(extension.extname)} WITH SCHEMA ${schemaName};`);
  }
  if (metadata.extensions.length > 0) out.push('');

  out.push('-- ============================================================');
  out.push('-- Drop existing tables');
  out.push('-- ============================================================');
  for (const table of [ ...metadata.tableMeta ].reverse()) {
    out.push(`DROP TABLE IF EXISTS ${qualifiedName([ schema, table.table ])} CASCADE;`);
  }
  out.push('');

  if (metadata.functions.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Drop existing functions');
    out.push('-- ============================================================');
    for (const fn of metadata.functions) {
      out.push(
        `DROP FUNCTION IF EXISTS ${qualifiedName([ schema, fn.function_name ])}(${fn.arguments});`
      );
    }
    out.push('');
  }

  if (standaloneSequences.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Drop existing standalone sequences');
    out.push('-- ============================================================');
    for (const sequence of standaloneSequences) {
      out.push(`DROP SEQUENCE IF EXISTS ${qualifiedName([ schema, sequence.sequence_name ])};`);
    }
    out.push('');
  }

  if (metadata.functions.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Functions');
    out.push('-- ============================================================');
    for (const fn of metadata.functions) {
      out.push(`-- Function: ${schema}.${fn.function_name}(${fn.arguments})`);
      const definition = fn.definition.trim();
      out.push(definition.endsWith(';') ? definition : `${definition};`);
      out.push('');
    }
  }

  if (standaloneSequences.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Sequences');
    out.push('-- ============================================================');
    for (const sequence of standaloneSequences) {
      out.push(
        `CREATE SEQUENCE ${qualifiedName([ schema, sequence.sequence_name ])} `
        + `${formatSequenceOptions(sequence)};`
      );
    }
    out.push('');
  }

  out.push('-- ============================================================');
  out.push('-- Create tables');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    const lines = [];
    for (const column of table.columns) {
      let line = `    ${quoteIdent(column.column_name)} ${column.data_type}`;
      if (column.identity_kind === 'a') {
        line += ' GENERATED ALWAYS AS IDENTITY';
      } else if (column.identity_kind === 'd') {
        line += ' GENERATED BY DEFAULT AS IDENTITY';
      }
      if (column.not_null && !column.identity_kind) line += ' NOT NULL';
      if (!column.identity_kind && column.has_default && column.default_expr) {
        line += ` DEFAULT ${column.default_expr}`;
      }
      lines.push(line);
    }
    for (const constraint of table.constraints) {
      if (constraint.type === 'p') {
        lines.push(`    CONSTRAINT ${quoteIdent(constraint.constraint_name)} ${constraint.definition}`);
      }
    }
    out.push(`-- Table: ${schema}.${table.table}`);
    out.push(`CREATE TABLE ${qualifiedName([ schema, table.table ])} (`);
    out.push(lines.join(',\n'));
    out.push(');');
    out.push('');
  }

  const ownedSequences = metadata.sequences.filter(sequence => (
    sequence.ownership_type === 'a'
    && sequence.owned_by_table
    && sequence.owned_by_column
  ));
  if (ownedSequences.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Sequence ownership');
    out.push('-- ============================================================');
    for (const sequence of ownedSequences) {
      out.push(
        `ALTER SEQUENCE ${qualifiedName([ schema, sequence.sequence_name ])} `
        + `OWNED BY ${qualifiedName([ schema, sequence.owned_by_table, sequence.owned_by_column ])};`
      );
    }
    out.push('');
  }

  out.push('-- ============================================================');
  out.push('-- Foreign keys, unique & check constraints');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    for (const constraint of table.constraints) {
      if (constraint.type !== 'p') {
        out.push(
          `ALTER TABLE ${qualifiedName([ schema, table.table ])} `
          + `ADD CONSTRAINT ${quoteIdent(constraint.constraint_name)} ${constraint.definition};`
        );
      }
    }
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Indexes');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    for (const index of table.indexes) {
      out.push(`${index.definition};`);
    }
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Triggers');
  out.push('-- ============================================================');
  for (const trigger of metadata.triggers) {
    out.push(`DROP TRIGGER IF EXISTS ${quoteIdent(trigger.trigger_name)} ON ${qualifiedName([ schema, trigger.table_name ])};`);
    out.push(`${trigger.definition};`);
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Comments');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    if (table.tableComment) {
      out.push(
        `COMMENT ON TABLE ${qualifiedName([ schema, table.table ])} IS ${quoteLiteral(table.tableComment)};`
      );
    }
    for (const column of table.columnComments) {
      if (column.comment) {
        out.push(
          `COMMENT ON COLUMN ${qualifiedName([ schema, table.table, column.column_name ])} `
          + `IS ${quoteLiteral(column.comment)};`
        );
      }
    }
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Object ownership');
  out.push('-- ============================================================');
  for (const target of aclTargets) {
    out.push(`ALTER ${target.objectType} ${target.reference} OWNER TO ${quoteIdent(target.ownerName)};`);
  }
  out.push('');

  const privilegeOrder = [
    'USAGE',
    'CREATE',
    'CONNECT',
    'TEMPORARY',
    'SELECT',
    'INSERT',
    'UPDATE',
    'DELETE',
    'TRUNCATE',
    'REFERENCES',
    'TRIGGER',
    'EXECUTE',
  ];
  const comparePrivileges = (left, right) => {
    const leftIndex = privilegeOrder.indexOf(left);
    const rightIndex = privilegeOrder.indexOf(right);
    if (leftIndex === -1 && rightIndex === -1) return left.localeCompare(right);
    if (leftIndex === -1) return 1;
    if (rightIndex === -1) return -1;
    return leftIndex - rightIndex;
  };

  const grantsByGrantor = new Map();
  for (const target of aclTargets) {
    if (!target.aclIsNull && target.acl.length === 0) {
      throw new Error(`Cannot reproduce empty ACL for ${target.objectType} ${target.reference}`);
    }
    for (const acl of target.acl) {
      let targetGrants = grantsByGrantor.get(acl.grantor_name);
      if (!targetGrants) {
        targetGrants = new Map();
        grantsByGrantor.set(acl.grantor_name, targetGrants);
      }
      const key = [
        target.objectType,
        target.reference,
        acl.grantee_name,
        acl.is_grantable ? 'grantable' : 'plain',
      ].join('\u0000');
      let grant = targetGrants.get(key);
      if (!grant) {
        grant = {
          granteeName: acl.grantee_name,
          isGrantable: acl.is_grantable,
          objectType: target.objectType,
          privileges: new Set(),
          reference: target.reference,
        };
        targetGrants.set(key, grant);
      }
      grant.privileges.add(acl.privilege_type);
    }
  }

  out.push('-- ============================================================');
  out.push('-- Explicit ACLs');
  out.push('-- ============================================================');
  for (const target of aclTargets) {
    if (!target.aclIsNull && target.objectType === 'FUNCTION') {
      out.push(`REVOKE ALL PRIVILEGES ON FUNCTION ${target.reference} FROM PUBLIC;`);
    }
    if (!target.aclIsNull && target.objectType === 'SCHEMA') {
      out.push(`REVOKE ALL PRIVILEGES ON SCHEMA ${target.reference} FROM PUBLIC;`);
    }
  }
  for (const grantorName of [ ...grantsByGrantor.keys() ].sort()) {
    out.push(`SET LOCAL ROLE ${quoteIdent(grantorName)};`);
    const grants = [ ...grantsByGrantor.get(grantorName).values() ].sort((left, right) => (
      left.objectType.localeCompare(right.objectType)
      || left.reference.localeCompare(right.reference)
      || left.granteeName.localeCompare(right.granteeName)
      || Number(left.isGrantable) - Number(right.isGrantable)
    ));
    for (const grant of grants) {
      const privileges = [ ...grant.privileges ].sort(comparePrivileges).join(', ');
      const grantOption = grant.isGrantable ? ' WITH GRANT OPTION' : '';
      out.push(
        `GRANT ${privileges} ON ${grant.objectType} ${grant.reference} `
        + `TO ${quoteRole(grant.granteeName)}${grantOption};`
      );
    }
    out.push('RESET ROLE;');
  }
  out.push('');
  out.push('COMMIT;');

  return out.join('\n');
}

async function main() {
  const client = await pool.connect();
  try {
    const metadata = await loadMetadata(client);
    process.stdout.write(buildDump(config.db, metadata));
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error('ERROR:', err.message);
  process.exit(1);
});
