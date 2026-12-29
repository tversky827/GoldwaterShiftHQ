"use client";

import { FormDialog } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { SelectField, TextField } from "@/components/ui/fields";
import { Checkbox } from "@/components/ui/primitives";
import { STATE_CATEGORIES, STATE_CATEGORY_LABEL, autoStateCategory } from "@/lib/state-staffing";
import { setAlsoFillsAction } from "../actions";

export function AlsoFillsEditor({ position, options }: { position: { id: string; code: string; name: string; alsoFills: string[]; stateStaffing: string | null; stateAssumedHours: string | null }; options: { id: string; code: string; name: string }[] }) {
  return (
    <FormDialog
      title={`Edit ${position.name}`}
      action={setAlsoFillsAction}
      submitLabel="Save"
      trigger={
        <Button variant="ghost" size="sm">
          Edit
        </Button>
      }
    >
      <TextField label="Name" name="name" defaultValue={position.name} required maxLength={80} />
      <SelectField label="Illinois minimum staffing" name="stateStaffing" defaultValue={position.stateStaffing ?? "auto"} hint="How this job's hours count toward the state's direct-care hours (Reports → State staffing).">
        <option value="auto">Automatic: {STATE_CATEGORY_LABEL[autoStateCategory(position.code, position.name)]}</option>
        {STATE_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {STATE_CATEGORY_LABEL[c]}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Doesn't clock in: count hours per weekday"
        name="stateAssumedHours"
        type="number"
        min={0}
        max={16}
        step={0.25}
        defaultValue={position.stateAssumedHours ? String(Number(position.stateAssumedHours)) : ""}
        placeholder="e.g. 8"
        hint="For salaried staff who don't punch (DON, MDS…): on weekdays (Mon–Fri) the State staffing report counts this many hours for each active person in this job at their building, on days they have no punches. Leave blank if they clock in."
      />
      <p className="text-[14px] font-medium">Can also fill</p>
      <p className="-mt-3 text-[14px] text-muted">People in this job can be scheduled into shifts for the job types you tick. For example, RN and LPN can both fill Nurse shifts.</p>
      <input type="hidden" name="positionId" value={position.id} />
      <div className="max-h-[50vh] space-y-2 overflow-y-auto">
        {options
          .filter((o) => o.id !== position.id)
          .map((o) => (
            <Checkbox key={o.id} name="fills" value={o.id} defaultChecked={position.alsoFills.includes(o.id)} label={`${o.name} (${o.code})`} />
          ))}
      </div>
    </FormDialog>
  );
}
