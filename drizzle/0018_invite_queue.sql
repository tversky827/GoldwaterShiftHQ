CREATE TABLE "invite_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"facility_id" uuid,
	"employee_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"email" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"requested_by" uuid,
	"requested_by_name" text NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invite_queue_status_ck" CHECK ("invite_queue"."status" in ('queued','sending','sent','failed','skipped'))
);
--> statement-breakpoint
ALTER TABLE "invite_queue" ADD CONSTRAINT "invite_queue_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_queue" ADD CONSTRAINT "invite_queue_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_queue" ADD CONSTRAINT "invite_queue_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_queue" ADD CONSTRAINT "invite_queue_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invite_queue" ADD CONSTRAINT "invite_queue_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invite_queue_status_idx" ON "invite_queue" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "invite_queue_fac_idx" ON "invite_queue" USING btree ("facility_id","created_at");--> statement-breakpoint
ALTER TABLE "invite_queue" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "invite_queue";
    CREATE POLICY tenant_isolation ON "invite_queue" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "invite_queue" TO shifthq_app;
  END IF;
END $$;
