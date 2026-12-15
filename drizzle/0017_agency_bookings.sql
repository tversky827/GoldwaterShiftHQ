CREATE TABLE "agency_bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"facility_id" uuid NOT NULL,
	"shift_id" uuid NOT NULL,
	"agency" text NOT NULL,
	"worker_name" text,
	"note" text,
	"status" text DEFAULT 'booked' NOT NULL,
	"created_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_bookings_status_ck" CHECK ("agency_bookings"."status" in ('booked','cancelled'))
);
--> statement-breakpoint
ALTER TABLE "agency_bookings" ADD CONSTRAINT "agency_bookings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_bookings" ADD CONSTRAINT "agency_bookings_facility_id_facilities_id_fk" FOREIGN KEY ("facility_id") REFERENCES "public"."facilities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_bookings" ADD CONSTRAINT "agency_bookings_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_bookings" ADD CONSTRAINT "agency_bookings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_bookings" ADD CONSTRAINT "agency_bookings_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_bookings_shift_idx" ON "agency_bookings" USING btree ("shift_id");--> statement-breakpoint
CREATE INDEX "agency_bookings_fac_idx" ON "agency_bookings" USING btree ("facility_id","created_at");--> statement-breakpoint
ALTER TABLE "agency_bookings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shifthq_app') THEN
    DROP POLICY IF EXISTS tenant_isolation ON "agency_bookings";
    CREATE POLICY tenant_isolation ON "agency_bookings" AS PERMISSIVE FOR ALL TO shifthq_app USING (organization_id = app_org_id()) WITH CHECK (organization_id = app_org_id());
    GRANT SELECT, INSERT, UPDATE, DELETE ON "agency_bookings" TO shifthq_app;
  END IF;
END $$;
--> statement-breakpoint
-- Assignments and agency bookings share a shift's openings: both now count.
CREATE OR REPLACE FUNCTION enforce_assignment_integrity() RETURNS trigger AS $$
DECLARE
  s RECORD;
  emp_status employment_status;
  filled integer;
BEGIN
  IF NEW.status <> 'assigned' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'assigned' AND OLD.shift_id = NEW.shift_id AND OLD.employee_id = NEW.employee_id THEN
    RETURN NEW;
  END IF;

  SELECT id, starts_at, ends_at, facility_id, required_count, status
    INTO s FROM shifts WHERE id = NEW.shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHIFT_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'SHIFT_NOT_ACTIVE' USING ERRCODE = 'P0001';
  END IF;

  SELECT employment_status INTO emp_status FROM employees WHERE id = NEW.employee_id;
  IF emp_status IN ('inactive', 'terminated') THEN
    RAISE EXCEPTION 'EMPLOYEE_NOT_ACTIVE' USING ERRCODE = 'P0001';
  END IF;

  NEW.starts_at := s.starts_at;
  NEW.ends_at := s.ends_at;
  NEW.facility_id := s.facility_id;

  SELECT (SELECT count(*) FROM shift_assignments WHERE shift_id = NEW.shift_id AND status = 'assigned' AND id <> NEW.id)
       + (SELECT count(*) FROM agency_bookings WHERE shift_id = NEW.shift_id AND status = 'booked')
    INTO filled;
  IF filled >= s.required_count THEN
    RAISE EXCEPTION 'SHIFT_FULL' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION enforce_agency_booking_integrity() RETURNS trigger AS $$
DECLARE
  s RECORD;
  filled integer;
BEGIN
  IF NEW.status <> 'booked' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'booked' AND OLD.shift_id = NEW.shift_id THEN
    RETURN NEW;
  END IF;
  SELECT id, facility_id, required_count, status INTO s FROM shifts WHERE id = NEW.shift_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SHIFT_NOT_FOUND' USING ERRCODE = 'P0001';
  END IF;
  IF s.status <> 'active' THEN
    RAISE EXCEPTION 'SHIFT_NOT_ACTIVE' USING ERRCODE = 'P0001';
  END IF;
  NEW.facility_id := s.facility_id;
  SELECT (SELECT count(*) FROM shift_assignments WHERE shift_id = NEW.shift_id AND status = 'assigned')
       + (SELECT count(*) FROM agency_bookings WHERE shift_id = NEW.shift_id AND status = 'booked' AND id <> NEW.id)
    INTO filled;
  IF filled >= s.required_count THEN
    RAISE EXCEPTION 'SHIFT_FULL' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER agency_bookings_integrity
  BEFORE INSERT OR UPDATE ON agency_bookings
  FOR EACH ROW EXECUTE FUNCTION enforce_agency_booking_integrity();
