"use client";

import { ActionButton, ActionForm } from "@/components/ui/action-form";
import { SelectField, TextField } from "@/components/ui/fields";
import { sendTestEmailAction, sendTestTextAction, checkAgencyAction, checkAgencyFeedAction, uploadAgencyAction, checkCensusAction, importAodStructureAction, pasteCensusAction, saveMappingAction, syncNowAction, testConnectionAction } from "../actions";
import { FormDialog } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";

export function ConnectionButtons({ provider, canSync }: { provider: "paycor" | "aod"; canSync: boolean }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ActionButton action={testConnectionAction} label="Test connection" pendingLabel="Testing…" variant="outline" hidden={{ provider }} />
      {canSync && <ActionButton action={syncNowAction} label="Sync now" pendingLabel="Syncing…" hidden={{ provider }} />}
    </div>
  );
}

export function CheckCensusButton() {
  return <ActionButton action={checkCensusAction} label="Check mailbox now" pendingLabel="Checking…" variant="outline" />;
}

export function SendTestEmailButton() {
  return <ActionButton action={sendTestEmailAction} label="Send me a test email" pendingLabel="Sending…" variant="outline" />;
}

export function SendTestTextButton() {
  return <ActionButton action={sendTestTextAction} label="Send me a test text" pendingLabel="Sending…" variant="outline" />;
}

export function PasteCensusDialog() {
  return (
    <FormDialog title="Paste the census email" description="Open the daily census email, select everything in it (Ctrl+A), copy (Ctrl+C), and paste here. Only the building totals are kept." action={pasteCensusAction} submitLabel="Save census" trigger={<Button variant="outline" size="sm">Paste census</Button>}>
      <textarea name="content" required rows={10} className="w-full rounded-xl border border-line-strong bg-surface p-3 font-mono text-[12px] focus:border-accent focus:outline-none" placeholder="CENSUS REPORT FOR DATE: …" />
    </FormDialog>
  );
}

export function CheckAgencyButton() {
  return <ActionButton action={checkAgencyAction} label="Check mailbox now" pendingLabel="Checking…" variant="outline" />;
}

export function CheckAgencyFeedButton() {
  return <ActionButton action={checkAgencyFeedAction} label="Check file server now" pendingLabel="Checking…" variant="outline" />;
}

export function UploadAgencyDialog() {
  return (
    <FormDialog title="Upload the agency file" description="Choose a Clipboard file: the CSV from their file server (clipboard_goldwater_…csv), the CSV attached to the daily “Verified Shifts” email (from Hex), or a shift export downloaded from Clipboard’s website." action={uploadAgencyAction} submitLabel="Import" trigger={<Button variant="outline" size="sm">Upload file</Button>}>
      <input type="file" name="file" accept=".csv,text/csv" required className="block w-full text-[14px] file:mr-3 file:rounded-full file:border-0 file:bg-fill file:px-4 file:py-2 file:text-[14px] file:font-medium" />
    </FormDialog>
  );
}

export function ImportStructureButton() {
  return <ActionButton action={importAodStructureAction} label="Import facilities from AOD" pendingLabel="Importing…" variant="outline" />;
}

export function MapValueForm({
  sourceType,
  sourceValue,
  facilities,
  positions,
}: {
  sourceType: "location" | "legal_entity" | "position" | "department";
  sourceValue?: string;
  facilities: { id: string; name: string; departments: { id: string; name: string }[] }[];
  positions: { id: string; name: string }[];
}) {
  return (
    <ActionForm action={saveMappingAction} submitLabel="Save mapping" className="space-y-3">
      <input type="hidden" name="provider" value="paycor" />
      <input type="hidden" name="sourceType" value={sourceType} />
      {sourceValue ? <input type="hidden" name="sourceValue" value={sourceValue} /> : <TextField label={sourceType === "legal_entity" ? "Paycor legal entity ID" : `Paycor ${sourceType} (exact text)`} name="sourceValue" inputMode={sourceType === "legal_entity" ? "numeric" : undefined} required />}
      {(sourceType === "location" || sourceType === "legal_entity") && (
        <SelectField label="Maps to facility" name="facilityId" defaultValue="" required>
          <option value="" disabled>
            Choose a facility
          </option>
          {facilities.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </SelectField>
      )}
      {sourceType === "position" && (
        <SelectField label="Maps to job classification" name="positionId" defaultValue="" required>
          <option value="" disabled>
            Choose a classification
          </option>
          {positions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </SelectField>
      )}
      {sourceType === "department" && (
        <SelectField label="Maps to department" name="departmentId" defaultValue="" required>
          <option value="" disabled>
            Choose a department
          </option>
          {facilities.map((f) => (
            <optgroup key={f.id} label={f.name}>
              {f.departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </optgroup>
          ))}
        </SelectField>
      )}
    </ActionForm>
  );
}
