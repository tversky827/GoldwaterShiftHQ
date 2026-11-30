"use client";

import { FormDialog } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/fields";
import { Checkbox } from "@/components/ui/primitives";
import { setAlsoFillsAction } from "../actions";

export function AlsoFillsEditor({ position, options }: { position: { id: string; name: string; alsoFills: string[] }; options: { id: string; code: string; name: string }[] }) {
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
