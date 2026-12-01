CREATE TABLE "facility_census" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"facility_id" uuid NOT NULL,
	"census_date" date NOT NULL,
	"residents" integer NOT NULL,
	"licensed_beds" integer,
	"details" jsonb,
	"source" text NOT NULL,
	"source_ref" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facility_census_day_uq" UNIQUE("facility_id","census_date"),
	CONSTRAINT "facility_census_residents_ck" CHECK ("facility_census"."residents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "facility_census" ADD CONSTRAINT "facility_census_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facility_census" ADD CONSTRAINT "facility_census_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "facility_census_org_date_idx" ON "facility_census" USING btree ("organization_id","census_date");--> statement-breakpoint
ALTER TABLE "facility_census" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "facility_census";
    CREATE POLICY tenant_isolation ON "facility_census" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "facility_census" TO shifthq_app;
  END IF;
END $$;
