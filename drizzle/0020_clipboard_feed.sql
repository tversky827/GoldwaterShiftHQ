CREATE TABLE "agency_feed_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agency" text NOT NULL,
	"file_name" text,
	"status" text NOT NULL,
	"message" text,
	"rows" integer DEFAULT 0 NOT NULL,
	"details" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "agency_feed_shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agency" text NOT NULL,
	"external_id" text NOT NULL,
	"row_type" text NOT NULL,
	"status" text NOT NULL,
	"building" text NOT NULL,
	"facility_id" uuid,
	"role" text,
	"position_id" uuid,
	"scheduled_start" timestamp with time zone,
	"scheduled_end" timestamp with time zone,
	"worker_key" text,
	"worker_name" text,
	"cancelled_by" text,
	"cancelled_at" timestamp with time zone,
	"clock_in" timestamp with time zone,
	"clock_out" timestamp with time zone,
	"break_minutes" integer,
	"paid_hours" numeric(6, 2),
	"bill_rate" numeric(8, 2),
	"total_charge" numeric(10, 2),
	"source_updated_at" timestamp with time zone,
	"booking_id" uuid,
	"placement" text,
	"file_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agency_shifts" ADD COLUMN "external_id" text;--> statement-breakpoint
ALTER TABLE "agency_feed_runs" ADD CONSTRAINT "agency_feed_runs_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feed_shifts" ADD CONSTRAINT "agency_feed_shifts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feed_shifts" ADD CONSTRAINT "agency_feed_shifts_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feed_shifts" ADD CONSTRAINT "agency_feed_shifts_position_id_positions_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_feed_shifts" ADD CONSTRAINT "agency_feed_shifts_booking_id_agency_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."agency_bookings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_feed_runs_org_idx" ON "agency_feed_runs" USING btree ("organization_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "agency_feed_shifts_ext_uq" ON "agency_feed_shifts" USING btree ("organization_id","agency","external_id");--> statement-breakpoint
CREATE INDEX "agency_feed_shifts_fac_idx" ON "agency_feed_shifts" USING btree ("facility_id","scheduled_start");--> statement-breakpoint
CREATE UNIQUE INDEX "agency_shifts_external_uq" ON "agency_shifts" USING btree ("organization_id","external_id");--> statement-breakpoint
ALTER TABLE "agency_feed_shifts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "agency_feed_shifts";
    CREATE POLICY tenant_isolation ON "agency_feed_shifts" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "agency_feed_shifts" TO shifthq_app;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "agency_feed_runs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "agency_feed_runs";
    CREATE POLICY tenant_isolation ON "agency_feed_runs" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "agency_feed_runs" TO shifthq_app;
  END IF;
END $$;
