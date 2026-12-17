-- Row-level security, privileges and the app role (server design §4.3, decision D7).
-- Hand-written (drizzle-kit generate --custom). Runs as the schema owner (`migrate` service).
-- The role `budget_app` must exist before this migration runs (created with the database, see
-- docs/self-hosting.md); it is not the table owner and has no BYPASSRLS.
--
-- The policy reads the per-transaction setting `app.user_id` that `withUser` sets with
-- `set_config(..., true)`. NULLIF turns an unset or reset setting ('' after a transaction ended)
-- into NULL, so a query without a user matches no rows instead of failing or matching everything.
CREATE FUNCTION app_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
ALTER TABLE "categories" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "categories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "categories_user" ON "categories"
  USING ("user_id" = app_user_id()) WITH CHECK ("user_id" = app_user_id());
--> statement-breakpoint
ALTER TABLE "transactions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "transactions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "transactions_user" ON "transactions"
  USING ("user_id" = app_user_id()) WITH CHECK ("user_id" = app_user_id());
--> statement-breakpoint
ALTER TABLE "sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "sessions_user" ON "sessions"
  USING ("user_id" = app_user_id()) WITH CHECK ("user_id" = app_user_id());
--> statement-breakpoint
ALTER TABLE "sync_pushes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "sync_pushes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "sync_pushes_user" ON "sync_pushes"
  USING ("user_id" = app_user_id()) WITH CHECK ("user_id" = app_user_id());
--> statement-breakpoint
-- Privileges: nothing for PUBLIC; the app role gets data access only (no DDL, no TRUNCATE).
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO budget_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "users", "categories", "transactions", "sessions", "auth_requests", "auth_codes", "sync_pushes"
  TO budget_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON "audit_log" TO budget_app;
--> statement-breakpoint
GRANT USAGE ON SEQUENCE "change_seq", "audit_log_id_seq" TO budget_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_id() TO budget_app;
--> statement-breakpoint
-- Readiness (`/readyz`) compares the applied version with the one the server was built for.
GRANT SELECT ON "schema_migrations" TO budget_app;
