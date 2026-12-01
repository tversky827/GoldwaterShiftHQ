# Guide 10: Automatic census pickup from Microsoft 365

**Who does this:** whoever manages Goldwater's Microsoft 365 (an admin who can create app
registrations in Microsoft Entra and run Exchange Online PowerShell). About 15–20 minutes.

**What it does:** ShiftHQ reads the daily "Goldwater Corporate Census" email about once an hour
and saves each building's *ending census in house* (totals only; the email has no resident names,
and ShiftHQ keeps only numbers). This powers hours per patient day in Reports.

**Safety design:** ShiftHQ gets read access to **one dedicated shared mailbox only**, never to
anyone's personal inbox.

---

## Step 1: A shared mailbox just for the census (free)

1. Microsoft 365 admin center → **Teams & groups → Shared mailboxes → Add a shared mailbox**.
2. Name: `ShiftHQ Census`, address: e.g. `shifthq-census@goldwatercare.com`. No license is needed.
3. Get the census into it, either way works:
   - **Best:** ask the census sender (Curis) to add `shifthq-census@goldwatercare.com` to the
     daily email's recipients; or
   - In the current recipient's Outlook: **Rules → New rule**: from `liffland@curissvc.com`,
     subject contains `Corporate Census` → **Redirect to** `shifthq-census@goldwatercare.com`
     ("Redirect" keeps the original sender, which ShiftHQ checks).

## Step 2: App registration

1. https://entra.microsoft.com → **Applications → App registrations → New registration**.
2. Name `ShiftHQ census reader`, *Accounts in this organizational directory only*, no redirect URI → **Register**.
3. Copy the **Application (client) ID** and **Directory (tenant) ID** (not secret).
4. **Certificates & secrets → New client secret** (24 months). Copy the **Value** straight into the
   hosting settings in Step 4 (it's shown once). **Never email or paste it into chat.**
   Put a calendar reminder to renew it before it expires.
5. **API permissions → Add a permission → Microsoft Graph → Application permissions → `Mail.Read`**
   → **Grant admin consent for Goldwater**.

## Step 3: Limit the app to that one mailbox (important)

`Mail.Read` (application) would otherwise allow reading every mailbox. Restrict it in
Exchange Online PowerShell (`Connect-ExchangeOnline` as an Exchange admin):

```powershell
New-ApplicationAccessPolicy -AppId <Application (client) ID> `
  -PolicyScopeGroupId shifthq-census@goldwatercare.com `
  -AccessRight RestrictAccess -Description "ShiftHQ: census mailbox only"

# Check (should say AccessCheckResult: Granted for the census mailbox, Denied for others):
Test-ApplicationAccessPolicy -AppId <Application (client) ID> -Identity shifthq-census@goldwatercare.com
Test-ApplicationAccessPolicy -AppId <Application (client) ID> -Identity someone.else@goldwatercare.com
```

(Microsoft's newer "RBAC for Applications" in Exchange Online achieves the same and may be used
instead.) Policies can take up to an hour to take effect.

## Step 4: Settings in the hosting service (not in chat)

| Name | Value | Secret? |
|---|---|---|
| `CENSUS_GRAPH_TENANT_ID` | Directory (tenant) ID | No |
| `CENSUS_GRAPH_CLIENT_ID` | Application (client) ID | No |
| `CENSUS_GRAPH_CLIENT_SECRET` | the client secret value | **Yes** |
| `CENSUS_MAILBOX` | `shifthq-census@goldwatercare.com` | No |
| `CENSUS_FOLDER` | `Inbox` (or the folder the emails land in) | No |
| `CENSUS_SENDERS` | `liffland@curissvc.com` (comma-separate if more) | No |

## Step 5: Check

ShiftHQ → **Settings → Integrations → Daily census → Check mailbox now**. You should see
"Census read for …". After that it runs on its own about once an hour.

**If something's wrong** the message says so in plain English (sign-in refused → check IDs/secret;
not allowed → admin consent or Step 3; folder not found → `CENSUS_FOLDER`).

**Backup anytime:** **Paste census** on the same card (copy the whole email and paste).
