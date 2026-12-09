CREATE TABLE "report_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"report" text NOT NULL,
	"params" jsonb NOT NULL,
	"weekday" integer NOT NULL,
	"hour" integer DEFAULT 7 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_subscriptions_weekday_ck" CHECK ("report_subscriptions"."weekday" between 0 and 6),
	CONSTRAINT "report_subscriptions_hour_ck" CHECK ("report_subscriptions"."hour" between 0 and 23)
);
--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD CONSTRAINT "report_subscriptions_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_subscriptions" ADD CONSTRAINT "report_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "report_subscriptions_due_idx" ON "report_subscriptions" USING btree ("enabled","next_run_at");--> statement-breakpoint
CREATE INDEX "report_subscriptions_user_idx" ON "report_subscriptions" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "report_subscriptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "report_subscriptions";
    CREATE POLICY tenant_isolation ON "report_subscriptions" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "report_subscriptions" TO shifthq_app;
  END IF;
END $$;
