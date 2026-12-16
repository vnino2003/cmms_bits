# 23. Diagnosis / assessment first

The client says: "Please check this equipment first and send us a repair quotation." The provider examines the
unit **before** the repair quotation exists. The assessment and the repair are **separate, linked jobs** under the
same request.

## Decision: a dedicated service type

`assessment` ("Diagnosis / assessment (inspect and test only)") is a new service type. It is not a flag on a
repair job. This gives it its own:

- scope;
- authorization;
- checklist;
- result fields;
- report.

It uses the existing request, job, review, issuance, custody, receipt, completion and audit workflow without
copying any of it.

The existing **variation** flow (extra work found during a job, priced while that same job waits) is not used,
because an assessment must never turn into repair on the spot. The server refuses a variation on an assessment.
The repair follows the existing **follow-up line** pattern instead (as for a reviewed failure): a new pending
repair line on the same request, quoted and authorized normally.

## Authorization: no quotation does not mean no authorization

The coordinator records the **assessment terms** on the request line:

- the arrangement;
- the authorized diagnostic checks;
- whether disassembly is permitted.

The arrangement decides how the assessment is authorized:

| Arrangement | How it is authorized |
|---|---|
| Free assessment | The client's **recorded permission to assess**: who, how, date, optional evidence file and note (`assessment_consents`). The job's basis is `assessment_consent`. No zero-value quotation is needed, and the server refuses one. |
| Diagnostic fee | Chargeable, so it uses the **normal quotation**. The line reads "Diagnostic fee … Repair, parts and other work are not included". Acceptance needs the usual approver, evidence and PO. |
| Covered by a service agreement | The **contract**, which must be in force for the site and list `assessment`. The permission is recorded too. |

The server checks that the authorization matches the agreed arrangement. Consent to assess can never authorize
a repair or any other service. Retrying a consent returns 409.

## The flow and who does what

1. **Coordinator:** takes the request (client, unit, concern, site) with an *assessment* line and confirms the
   scope. Records the terms, then the permission to assess (or quotes the fee). The assessment job is created.
2. **Service manager** (or coordinator): assigns the technician. The approved service checklist workflow still
   applies; the showcase uses `DEMO-ASM-GEN`.
3. **Technician** (phone):
   - The work order shows "Diagnosis / assessment only: do not repair or fit parts", the authorized checks and
     whether disassembly is permitted.
   - The technician records findings, the checks performed, measurements where applicable, recommended work,
     parts needed (not fitted) and limitations.
   - The technician chooses a **conclusion**: repair recommended, no fault found, not economical to repair, or
     further diagnosis needed (outside the authorized scope).
   - There is no pass/fail. The outcome is stored as "no conformity statement". A conclusion that needs repair is
     not a failed calibration and not a completed repair.
4. **Technical reviewer:** approves or returns the findings. On approval, the coordinator is notified and the
   queue "Reviewed assessments: prepare the repair quotation" lists the job.
5. **Coordinator:**
   - Presses **"Prepare the repair quotation from these findings"**. This creates the repair line, linked to the
     assessment, and a draft quotation prefilled from the reviewed findings: the recommended work, one line per
     part needed, and the findings and limitations in the scope notes.
   - Nothing is retyped. Pressing again returns the same quotation. The findings must be reviewed first (409).
   - Prices it and sends it as usual (internal pricing approval if required).
6. **Client decision**, recorded by the coordinator:
   - **Accepts:** a separate **repair job** is created, linked to the assessment ("From an assessment").
   - **Asks for a revision:** the quotation stays pending; revise it.
   - **Declines:** the repair line is cancelled with the reason. The assessment can still be completed.
   - **No response:** the queue "Repair after assessment: awaiting the client's decision" shows it. The job's
     next step names the client, with the coordinator following up.
7. **Authorized signatory:** issues the **Diagnosis / Assessment Report**. It contains:
   - the authorized scope;
   - the findings;
   - the checks performed;
   - the conclusion and recommendation;
   - the parts needed (not supplied);
   - the limitations;
   - the note "not repaired under this service; does not authorize repair, parts or charges".
8. **Coordinator and Service manager:** unit return (workshop), receipts and completion as for any job. The
   Service manager closes it.

## Never "repaired" by accident

- The equipment record shows **"Open finding: not repaired"** for an assessment that recommended work, until a
  linked repair job is closed. If the client declined, it says so.
- The assessment job header shows the conclusion (for example "Repair recommended"), not "Pass".
- The job history records `repair_proposed`, `repair_authorized`, `repair_declined` and
  `repair_quote_revision_requested`.
- The audit records `request.assessment_terms_set`, `request.assessment_consent_recorded` and
  `job.repair_proposed`.

## Hospital connection (integration-v1)

The frozen contract is unchanged (checksum OK), and the hospital project is not modified. Diagnosis /
assessment is **not offered on connected cases**: the server refuses assessment lines, terms and consent there
with a clear message. Supporting it for connected hospitals needs a contract extension, which is separate work.
Nothing about assessments is sent through the connection.

## Showcase (`npm run showcase:assessment-demo -w backend`, after `showcase:checklist-demo`)

| Case | Unit | Job |
|---|---|---|
| Awaiting assignment | PM9-A-0005 | JOB-2026-00030 |
| In progress (tech1) | PM9-A-0006 | JOB-2026-00031 |
| Reviewed findings awaiting quotation | PM9-A-0007 | JOB-2026-00032 |
| Repair quotation awaiting the client | ASM-DEMO-04 | JOB-2026-00033, QTN-2026-00026 |
| Accepted, with a linked repair job (tech2) | ASM-DEMO-05 | JOB-2026-00034 → JOB-2026-00035 |
| Declined; assessment completed and closed (workshop: received, report, returned, receipts, completion); open finding on the unit | ASM-DEMO-06 | JOB-2026-00036, QTN-2026-00028 |

The extra units ASM-DEMO-04 to ASM-DEMO-06 are fictional and were registered through the API.

## Limits and open choices

- Each assessment line has one consent. A consent made by mistake is corrected by cancelling the job and
  recording a new line; it is never edited in place.
- The conclusion list has four fixed values; changing them is a code change.
- The repair job still needs its own published repair checklist, by the checklist rule (docs/21).
- Parts needed are quoted at zero until the coordinator prices them. There is no link to the inventory.
- **Policy to confirm:** whether a free assessment needs a written evidence file (it is optional now), and
  whether a declined repair should change the unit's record status (it stays "active", with the open finding
  shown).
