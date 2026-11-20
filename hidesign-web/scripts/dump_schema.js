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
  for (const [key, value] of Object.entries(override)) {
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

async function loadMetadata(client) {
  const tablesResult = await client.query(`
    SELECT
      c.oid,
      c.relname AS table_name,
      pg_get_userbyid(c.relowner) AS owner_name
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1
      AND c.relkind IN ('r', 'p')
    ORDER BY c.relname;
  `, [schema]);

  const tableMeta = [];
  for (const tableRow of tablesResult.rows) {
    const table = tableRow.table_name;
    const params = [schema, table];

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
      ownerName: tableRow.owner_name,
      columns: columns.rows,
      constraints: constraints.rows,
      tableComment: tableComment.rows[0]?.comment || null,
      columnComments: columnComments.rows,
      indexes: indexes.rows,
    });
  }

  const sequences = await client.query(`
    SELECT
      s.schemaname AS schema_name,
      s.sequencename AS sequence_name,
      s.sequenceowner AS owner_name,
      s.data_type,
      s.start_value,
      s.min_value,
      s.max_value,
      s.increment_by,
      s.cycle,
      s.cache_size,
      EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_catalog.pg_depend d
          ON d.classid = 'pg_catalog.pg_class'::regclass
         AND d.objid = c.oid
         AND d.deptype = 'i'
        WHERE n.nspname = s.schemaname
          AND c.relname = s.sequencename
      ) AS identity_owned
    FROM pg_catalog.pg_sequences s
    WHERE s.schemaname = $1
    ORDER BY s.sequencename;
  `, [schema]);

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
  `, [schema]);

  const functions = await client.query(`
    SELECT
      p.proname AS function_name,
      pg_get_function_identity_arguments(p.oid) AS arguments,
      pg_get_functiondef(p.oid) AS definition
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
  `, [schema]);

  const extensions = await client.query(`
    SELECT e.extname
    FROM pg_catalog.pg_extension e
    JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
    WHERE n.nspname IN ('public', $1)
      AND e.extname <> 'plpgsql'
    ORDER BY e.extname;
  `, [schema]);

  return {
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

  out.push(`-- Schema dump for database: ${db.database}`);
  out.push(`-- Host: ${db.host}:${db.port}`);
  out.push(`-- Schema: ${schema}`);
  out.push(`-- Application role: ${appRole}`);
  out.push(`-- Generated: ${new Date().toISOString()}`);
  out.push('-- Migration-safe: drops tables, recreates objects, preserves identity columns');
  out.push('');
  out.push("SET client_encoding = 'UTF8';");
  out.push(`SET search_path = ${schemaName};`);
  out.push('');

  for (const extension of metadata.extensions) {
    out.push(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(extension.extname)} WITH SCHEMA ${schemaName};`);
  }
  if (metadata.extensions.length > 0) out.push('');

  for (const fn of metadata.functions) {
    out.push(`-- Function: ${schema}.${fn.function_name}(${fn.arguments})`);
    const definition = fn.definition.trim();
    out.push(definition.endsWith(';') ? definition : `${definition};`);
    out.push('');
  }

  out.push('-- ============================================================');
  out.push('-- Drop existing tables');
  out.push('-- ============================================================');
  for (const table of [...metadata.tableMeta].reverse()) {
    out.push(`DROP TABLE IF EXISTS ${qualifiedName([schema, table.table])} CASCADE;`);
  }
  out.push('');

  const standaloneSequences = metadata.sequences.filter(sequence => !sequence.identity_owned);
  if (standaloneSequences.length > 0) {
    out.push('-- ============================================================');
    out.push('-- Sequences');
    out.push('-- ============================================================');
    for (const sequence of standaloneSequences) {
      out.push(
        `CREATE SEQUENCE IF NOT EXISTS ${qualifiedName([schema, sequence.sequence_name])} `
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
    out.push(`CREATE TABLE ${qualifiedName([schema, table.table])} (`);
    out.push(lines.join(',\n'));
    out.push(');');
    out.push('');
  }

  out.push('-- ============================================================');
  out.push('-- Foreign keys, unique & check constraints');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    for (const constraint of table.constraints) {
      if (constraint.type !== 'p') {
        out.push(
          `ALTER TABLE ${qualifiedName([schema, table.table])} `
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
    out.push(`DROP TRIGGER IF EXISTS ${quoteIdent(trigger.trigger_name)} ON ${qualifiedName([schema, trigger.table_name])};`);
    out.push(`${trigger.definition};`);
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Comments');
  out.push('-- ============================================================');
  for (const table of metadata.tableMeta) {
    if (table.tableComment) {
      out.push(
        `COMMENT ON TABLE ${qualifiedName([schema, table.table])} IS ${quoteLiteral(table.tableComment)};`
      );
    }
    for (const column of table.columnComments) {
      if (column.comment) {
        out.push(
          `COMMENT ON COLUMN ${qualifiedName([schema, table.table, column.column_name])} `
          + `IS ${quoteLiteral(column.comment)};`
        );
      }
    }
  }
  out.push('');

  out.push('-- ============================================================');
  out.push('-- Application privileges');
  out.push('-- ============================================================');
  const role = quoteIdent(appRole);
  for (const table of metadata.tableMeta) {
    out.push(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE '
      + `${qualifiedName([schema, table.table])} TO ${role};`
    );
  }
  for (const sequence of metadata.sequences) {
    out.push(
      'GRANT USAGE, SELECT ON SEQUENCE '
      + `${qualifiedName([schema, sequence.sequence_name])} TO ${role};`
    );
  }
  for (const fn of metadata.functions) {
    out.push(
      `GRANT EXECUTE ON FUNCTION ${qualifiedName([schema, fn.function_name])}(${fn.arguments}) TO ${role};`
    );
  }
  out.push('');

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
