"use client";

import { FormDialog } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { importStaffingAction } from "./budget-actions";

export function ImportStaffing() {
  return (
    <FormDialog title="Import staffing" action={importStaffingAction} submitLabel="Import" trigger={<Button variant="outline">Import staffing</Button>}>
      <p className="text-[14px] text-muted">
        Upload a spreadsheet with one row per facility, job type and shift: <b>Facility, Job type, Shift, Start, End, People</b>, plus optional <b>Days</b> and <b>Filled by</b>. It sets each facility’s shift times and its “Standard staffing” budget. Importing again updates the numbers; nothing is deleted.
      </p>
      <p className="text-[13px] text-muted">
        <a href="/staffing-import-example.csv" className="text-accent hover:underline" download>
          Download an example
        </a>
      </p>
      <input type="file" name="file" accept=".csv,.xlsx,text/csv" required className="block w-full text-[14px] file:mr-3 file:rounded-full file:border-0 file:bg-fill file:px-4 file:py-2 file:text-[14px] file:font-medium" />
    </FormDialog>
  );
}
