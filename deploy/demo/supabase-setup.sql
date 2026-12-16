-- CLIENT-DEMO database setup in Supabase (docs/CLIENT-DEMO-DEPLOYMENT.md, step "Supabase").
-- Run ONCE in the Supabase SQL Editor (it runs as the "postgres" user). Replace the password first
-- with a long random one, and keep it only in your password manager and deploy/demo/.env on the VPS.
--
-- Why: the backend keeps every table in its own schema "bsp", which Supabase's Data API (PostgREST)
-- does not expose, and connects as a role that owns only that schema. The app does NOT use Supabase
-- Auth, the anon/service keys or Storage; staff sign-in stays in the backend.

create role bsp_app login password 'REPLACE_WITH_A_LONG_RANDOM_PASSWORD';
create schema if not exists bsp authorization bsp_app;
alter role bsp_app set search_path = bsp;
revoke all on schema bsp from public;
revoke all on schema bsp from anon, authenticated;

-- Lets the admin connection (postgres) run the one-off demo loader into the bsp tables.
grant bsp_app to postgres;

-- Check: the schema exists and belongs to bsp_app.
select nspname, pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = 'bsp';
