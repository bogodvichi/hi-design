-- Read-only schema fingerprint. Run against both databases and diff the output:
--   psql -A -t -f schema-dump.sql -d hidesign          > hidesign.txt
--   psql -A -t -f schema-dump.sql -d hidesign-offical  > offical.txt
\pset tuples_only on
\pset format unaligned

select 'T|'||c.relname||'|'||a.attname||'|'||format_type(a.atttypid,a.atttypmod)||'|'||
       (case when a.attnotnull then 'NOT NULL' else 'NULL' end)||'|'||
       coalesce(pg_get_expr(d.adbin,d.adrelid),'')
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid
left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
where n.nspname = 'public'
  and c.relkind in ('r','v','m','p')
  and a.attnum > 0
  and not a.attisdropped
order by 1;

select 'I|'||indexname||'|'||indexdef
from pg_indexes
where schemaname = 'public'
order by 1;

select 'G|'||c.relname||'|'||t.tgname||'|'||pg_get_triggerdef(t.oid)
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and not t.tgisinternal
order by 1;

select 'F|'||p.proname||'|'||pg_get_function_identity_arguments(p.oid)||'|'||md5(pg_get_functiondef(p.oid))
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
order by 1;

-- c.oid 必须带别名：pg_constraint 与 pg_namespace 都有 oid 列，不带别名会报 ambiguous column
select 'C|'||c.conrelid::regclass::text||'|'||c.conname||'|'||pg_get_constraintdef(c.oid)
from pg_constraint c
join pg_namespace n on n.oid = c.connamespace
where n.nspname = 'public'
order by 1;

select 'S|'||c.relname||'|'||pg_get_userbyid(c.relowner)
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind = 'S'
order by 1;
