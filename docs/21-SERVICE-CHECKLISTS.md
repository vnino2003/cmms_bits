# 21. Service checklists

On screen, the "procedure" is now called a **service checklist**. Every job must have an applicable, published
checklist attached before the technician can start.

## Who does what

| Role | What they do |
|---|---|
| Technical reviewer | Writes, keeps and publishes the checklists (`procedures.manage`). Answers requests for a new or changed checklist. |
| Service coordinator, Service manager | Choose and attach the checklist for each request line or job. Write the job's arrangements (contact, access). Plan instruments. Ask the reviewer when none applies. |
| Technician | Follows the attached checklist and confirms the instruments actually used. Can report "Checklist wrong for this unit?". Never writes a checklist. |
| Everyone else | Can read checklists and ask for a change, with a reason. |

## Templates and results

A checklist is a reusable template for one service type. It applies to one of three scopes:

- **One model** (most specific)
- **One equipment category**
- **Any unit** (a deliberate general checklist that the reviewer published)

Each job keeps its own answers, readings and findings. Several units can share one template, and each keeps
separate results.

## Choosing a checklist for a request line

The system picks the most specific scope that has at least one published checklist:

| Published checklists in that scope | What happens |
|---|---|
| Exactly one | It is preselected, and the line shows that. |
| More than one | The line shows "Choose a checklist". The office must choose. |
| None | The line shows "No checklist applies" with an **Ask reviewer** box. Nothing generic is attached silently. |

Confirming the scope is not blocked by a missing checklist, but the gaps are listed and audited.

The real gate is **Start**. The server refuses to start a job that has:

- no checklist;
- a checklist that is not published; or
- an open "checklist wrong" report.

The job page shows **Ready / Not ready** with the reasons. The queue "Jobs not ready: service checklist to
attach" lists these jobs for the office.

## Versions and changes

- Only a **draft** can be edited, and each code has at most one draft.
- **Publish** creates the new version, retires the previous one and records who published it and when.
  - From version 2 on, a change note is required.
  - Requests named in the publish are resolved, and the people who asked are notified.
- Jobs that are not started (and request lines) move to the new version only if it covers the same units.
- **Started or completed work keeps its exact version.** Published rows are never edited.
- Changing the checklist on a started job needs `jobs.assign` and a written reason. It is recorded as a job
  event and in the audit.
- Historical jobs without a checklist are left as they are. Nothing is fabricated for them.

## What is kept apart from the checklist

- **Arrangements** (contact, access, where to go) are written per job by the office.
- **Instruments:**
  - The register and the certificates stay separate.
  - The office may plan instruments.
  - The technician confirms the instruments actually used.
  - The certificate must be valid on the service date (unchanged).
- **Measurements, instruments and findings** stay in the job's own sections. There is no method editor.
- **Analyzer output** is optional. A checklist can be marked "the approved process requires the analyzer's
  original file". Only then does submission need the file (see docs/22).

## Internal names kept on purpose

The on-screen wording changed; the internal names did not. Integrations, audit history and old records depend
on them:

- the `procedures` table and its `procedure_id` fields;
- the `/api/v1/procedures` routes;
- the `procedures.manage` permission;
- the `procedure_label` column on issued results;
- the `procedure_requests` table.

Documents that were already issued are not rewritten. New documents print "Service checklist / method".

## Showcase (`npm run showcase:checklist-demo -w backend`, after `showcase:role-demo`)

| Case | Where to see it |
|---|---|
| Ambiguous selection | D5-A-0005 PM request: two defibrillator PM checklists, so the line waits for a choice. |
| Missing checklist | ESU2-A-0001 repair: authorized and assigned, but not ready. The coordinator asked the reviewer. |
| Requested revision | DEMO-ES-GEN: tech1 asked for the applied-part leakage test. |
| Started work keeps its version | DEMO-PM-PMON v2 (ECG check) was published while PM9-A-0003 was in progress, and it stays on v1. |
| Shared template, separate results | The four PM9 monitors on DEMO-PM-PMON. |
