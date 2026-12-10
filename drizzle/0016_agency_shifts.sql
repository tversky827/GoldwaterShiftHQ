CREATE TABLE "agency_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"facility_id" uuid NOT NULL,
	"agency" text NOT NULL,
	"status" text DEFAULT 'worked' NOT NULL,
	"work_date" date NOT NULL,
	"clock_in" timestamp with time zone,
	"clock_out" timestamp with time zone,
	"break_minutes" integer DEFAULT 0 NOT NULL,
	"hours" numeric(6, 2) NOT NULL,
	"role" text NOT NULL,
	"position_id" uuid,
	"worker_key" text NOT NULL,
	"worker_name" text,
	"hourly_rate" numeric(8, 2),
	"charge" numeric(10, 2),
	"source_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_shifts_hours_ck" CHECK ("agency_shifts"."hours" >= 0)
);
--> statement-breakpoint
ALTER TABLE "agency_shifts" ADD CONSTRAINT "agency_shifts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_shifts" ADD CONSTRAINT "agency_shifts_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_shifts" ADD CONSTRAINT "agency_shifts_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_shifts_fac_date_idx" ON "agency_shifts" USING btree ("facility_id","work_date");--> statement-breakpoint
CREATE INDEX "agency_shifts_org_date_idx" ON "agency_shifts" USING btree ("organization_id","work_date");--> statement-breakpoint
ALTER TABLE "agency_shifts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "agency_shifts";
    CREATE POLICY tenant_isolation ON "agency_shifts" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "agency_shifts" TO shifthq_app;
  END IF;
END $$;
