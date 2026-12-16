<!--
LOCAL SYNCHRONIZATION NOTE (cmms_service_provider), 6 December 2026, Asia/Manila

Source: C:/Users/vince/OneDrive/Documents/cmms/docs/SERVICE_PROVIDER_SYSTEM_STANDALONE_HANDOFF.md
(updated version, 584 lines, re-synchronized 6 December 2026 for Sections 0 items 14–15 and 18). Everything below the "END OF LOCAL NOTE" marker is that source copied verbatim.
The previous local copy (519 lines, without Section 18) is replaced, not merged; local decisions are kept in the note below.
-->

> **Local synchronization note: read with Section 0.** The source handoff follows below verbatim.
>
> **Direction change (7 Dec 2026), supersedes local decision 2 and every client-portal passage below:** the hospital client portal is retired. The system serves provider staff; clients use public forms, e-mail/phone or a connected hospital CMMS, and staff record client decisions with evidence. See `docs/09-INTERNAL-FIRST-DIRECTION.md`.
>
> **Valid local decisions kept.** These were made in this project before the update and do not conflict with it; detail in `docs/01-DECISIONS-AND-RESEARCH-BASIS.md`:
> 1. Both service paths: `on_site` and `provider_workshop` (laboratory) with custody events.
> 2. Every client organization gets portal accounts. On-behalf encoding stays as the *exception* channel for phone/email requests.
> 3. Billing is status tracking only; no BIR-style invoice generation (RA 11976 / RMO 9-2021).
> 4. No accreditation claim by default. The configurable scope record prints a text statement only, never a symbol.
> 5. Same-person review is blocked unless `allow_self_review_exception` is on and a reason is recorded.
> 6. Templates are system baselines built from public requirements and must be replaced with the provider's approved forms.
> 7. The actual folder is `cmms_service_provider`. Section 3 names `biomed-service-provider` only as an example.
>
> **Conflicts and clarifications identified during sync:**
> - *Older local wording:* "The next agent should analyze and plan first; implement only when the user asks." This is superseded by Section 1 of the update: continue already-authorized implementation, otherwise plan first. Implementation of the original brief was authorized on 6 Dec 2026. The **new** public inquiry and account-application scope (Sections 0 and 7B) is planned first, then implemented on request.
> - *Section 5, "No open public signup by default."* This is consistent with Section 0 item 3. An account **application** is not signup: no access is granted until the provider verifies the organization, contact and designation.
> - *Section 0, BITS references.* These are public context only. Fixtures, templates and demo data stay **fictional**. No BITS name, logo, accreditation mark or domain is used without the owner's approval. The corporate website is not edited or connected.
> - *Section 0 item 12, service types.* The current build supports repair, PM, inspection, calibration and `other`. Installation/commissioning, training and consultancy are **not** forced into calibration jobs; they need their own workflows in a later agreed phase.
> - *Section 0 items 14 and 18, UI.* The current app (6 Dec 2026) uses a plain Tailwind look built for this project. That is now **superseded**: the existing hospital CMMS UI (theme tokens, app shell, BrandMark, ui components, Cal mascot/launcher and animations) is reused by copying reviewed source into this folder. Hospital-only pages, permissions and disposal/accountability actions are NOT carried over. The old project is read only and is not served or depended on at runtime.
> - *Section 0 item 15, integration.* The cross-system API network (pairing, partner credentials, sync, hub) is deferred. Nothing in this project builds it now; requests keep stable ids and `channel` / `inquiry_id` origins so it can be added later.
> - *Section 18B, Cal assistant.* Cal's visuals and launcher are reused. Live AI stays off (the core works without AI; AI is a later, separate decision). The assistant shows role-aware guidance and links only.
> - *Already implemented here since the last sync (verified by tests):* public inquiry and account application with provider inbox and verification (Section 17C items 3–4), client payload trimming (item 5), request/job-order PDFs, scenario 27/41/43–50 tests, PostgreSQL 17 run and restore check. See `docs/02-DELTA-CHECKLIST.md`.
> - *UI reuse done (6 Dec 2026):* CMMS theme, components, animations, app mark, shell and Cal (guided mode only) are in place; see README "User interface".
>
> **Integration update (6 Dec 2026, later discussion). This supersedes the "integration deferred" bullet above for *planning*, not for coding.**
> - Source: `C:/Users/vince/OneDrive/Documents/cmms/docs/HOSPITAL_PROVIDER_SHARED_INTEGRATION_HANDOFF.md`, copied verbatim to `docs/HOSPITAL_PROVIDER_SHARED_INTEGRATION_HANDOFF.md`. This project owns the **provider side** (its Section 12 work list and Section 16 prompt).
> - Hospital-side counterpart: `cmms/docs/HOSPITAL_INTEGRATION_V1_PLAN.md`, a proposal that is not frozen. Its §3 `integration-v1` contract is the one this project aligns to: same version `1.0`, envelope, message names, endpoints, error codes and money format. Neither side changes it alone.
> - **Channels kept.** Public inquiry and the verified hospital client portal stay fully usable for clients without a connected CMMS. A connected hospital may request through its own CMMS.
> - **One case, no duplicates.** Every entry channel (public inquiry, client portal, coordinator on behalf, hospital integration) feeds the **same** provider request → quotation → jobs → review → document → receipt workflow, recording its origin, source references and actual actors.
> - **Authoritative mutation path.** For a connected case, quotation decisions and receipts are proposed to come from the hospital CMMS. The portal shows the linked case read-only for those actions unless the client chooses otherwise.
> - **Current authorization:** analysis and implementation plan only. **No integration code yet.** The old hospital project stays read-only. Plan: `docs/03-INTEGRATION-V1-PROVIDER-PLAN.md`.
>
> END OF LOCAL NOTE

---

# Biomedical Service Provider Platform — Standalone Project Handoff

Prepared: 6 December 2026, Asia/Manila.

Updated: 6 December 2026. Includes direct digital inquiries, existing company website, client onboarding, provider-internal work orders, official service mapping, printable/signed documents, and the latest instruction to reuse the existing hospital CMMS visual design, logo/mascot and animations. Large cross-system API integration is deferred.

## 0. Latest discussion — read this first

This section updates the original brief. Where older wording suggests a different default, follow these current decisions:

1. **Do not build a replacement company marketing website.** BITS already has a public company/services website. The new product is a provider operations platform with a client portal and a small public service-entry area, not a second marketing site.
2. **Build Request a Quote / Service Inquiry directly in the NEW application.** Submission creates a provider inbox record automatically, with a reference and confirmation. Manual re-encoding of normal web inquiries is NOT the intended workflow.
3. **New inquiries do not require an existing client account.** Provide an optional account application; verify the organization and designated contact before granting client-record access.
4. **Existing clients request through their authenticated portal**, with permitted client/site/equipment details prefilled or selectable.
5. **The existing website may link to the new inquiry/portal.** That link, domain use, branding and any old-form integration require owner approval/access. Nothing has been connected to the current website. An API integration or replacement of its forms is not required for the new application's inquiry form to work.
6. **One provider, many isolated clients.** A separate website/deployment per hospital is unnecessary; authorized login routes each person to the correct client workspace.
7. **Work orders are provider-internal execution records.** Clients see appropriate request progress and released outputs; they do not edit technician findings, internal review or provider costing.
8. **One request can group many unit/service jobs.** Preserve individual outcomes; group them into a visit/project where useful. A unit with both PM and calibration may have distinct linked activities rather than one ambiguous completion.
9. **Failed calibration may create a linked follow-up need, not automatic paid repair authorization.** Review contract/approved scope and obtain additional authorization when required.
10. **Generate the provider's documents inside the application.** Link requests, quotation revisions, jobs, technical records, issued artifacts, client acknowledgment and uploaded signed copies through stable identifiers and exact versions.
11. **Both acknowledgment paths are proposed:** authenticated electronic confirmation and physical signing followed by upload. Exact signature requirements remain a provider/client policy decision; do not promise biometric or cryptographic signing that has not been implemented.
12. **Match the official service offering, not an invented internal SOP.** First release centers on repair, PM, calibration/testing and inspection. Installation/commissioning, training and consultancy need distinct activity/deliverable workflows when included; do not force all of them into calibration work orders.
13. **Retain the same technology family and separate runtime resources.** Existing hospital CMMS remains untouched.
14. **Retain the existing CMMS UI and visual identity.** The user does not want a newly invented, overly plain provider UI. Reuse the established app shell, design tokens, typography, components, app brand mark, Cal mascot/launcher and existing animations. Adapt role navigation, labels, content and workflows to provider operations. See Section 18; visual continuity does not mean copying hospital permissions/business rules.
15. **Do not implement the large hospital-CMMS/provider-system network now.** First make the standalone provider app, public inquiry and hospital client portal work. Keep stable IDs/origin/ownership boundaries suitable for future integration, but defer pairing invitations, cross-system credentials, callbacks/polling, partner APIs and any central integration hub to a separately authorized phase. The client portal remains useful even if API integration is added later.

Implementation status: this file is a requirements/handoff update only. It does not mean the provider application, inquiry form, company-site link, PDF engine or portals are already built. If work already exists in the new folder, inspect it and reconcile these requirements against actual implementation before proposing changes.

## 1. Purpose and evidence boundaries

Build a SEPARATE project whose primary organization is a biomedical service provider serving multiple hospitals/clinics. The existing hospital CMMS remains a separate product and must keep its code, records, accounts, files and running configuration intact.

This document is a standalone brief: copy this file to the new project folder. It contains the intended setup, users, workflows, document controls, known pitfalls and acceptance criteria. No application changes are authorized merely by creating this document. The next agent should inspect the new folder and apply the user's current authorization: continue already-authorized implementation without asking again; otherwise analyze and plan first, then implement when requested.

Evidence labels throughout:

- **Confirmed direction:** the user wants the service provider as the central operator; provider registers client hospitals; designated hospital personnel request services; printable documents are generated from records.
- **Existing reference:** current hospital CMMS uses Vue/TypeScript/Hono/PostgreSQL and contains reusable maintenance/work-record patterns. These patterns are not proof that the new provider workflows exist.
- **Proposed:** requirements and design choices below for the new project, pending validation against actual provider forms and procedures.
- **Open decision:** the provider/hospital must decide; do not invent an official procedure, legal rule, accreditation scope or technical test limit.

Reference context: a user-supplied profile image links to BITS Biomedical. Its public website lists calibration/testing, repair, PM, technical support and training. Facebook posts were not accessible during review. Website service/accreditation claims were not independently verified against the accrediting body's current certificate and scope. Do not assume BITS has commissioned this project or that these proposals describe its actual internal process.

Public context, not authority to operate: https://www.bitsbiomedical.com/ and https://www.bitsbiomedical.com/services/biomedical-technical-support/.

## 2. Problem and completion boundaries

The provider needs to coordinate client inquiries, quotations/authorization, visits, equipment receiving, technical service, internal review, controlled reports/certificates, client receipt and follow-up without retyping the same information in separate documents.

Running fictional example: Hospital A requests calibration of 10 infusion pumps. One request groups the scope and authorization; individual units retain their own jobs, measurements and outcomes. A failed unit must not be hidden by an overall successful visit.

Keep these outcomes separate:

1. Quotation accepted: commercial/service authorization only.
2. Work performed: technician recorded actual service.
3. Technical review completed: provider reviewer checked the evidence.
4. Document issued: authorized report/certificate version was released.
5. Equipment returned: custody event.
6. Client receipt: hospital confirms receipt, or raises a concern.
7. Provider job closed: provider obligations for that job are resolved or explicitly excepted.
8. Invoice/payment status: financial fact, independently tracked if in scope.
9. Hospital clinical return-to-service: hospital decision; not automatically made by provider job closure or certificate issuance.

Do not automatically merge these statuses. A failed calibration may still produce an authorized report stating the failure. That is not an equipment pass or an authorization to use it.

## 3. Same technology family, separate installation

The following stack is verified from the current CMMS package manifests. Reusing it is the proposed default; no framework change is needed merely because the main user becomes a provider.

| Layer | Proposed stack |
| --- | --- |
| Frontend | Vue 3, TypeScript, Vite, Tailwind CSS 4, Pinia, Vue Router |
| Backend | Node.js, TypeScript, Hono, Zod |
| Production database | PostgreSQL |
| Local/demo database | PGlite, using an entirely separate snapshot |
| Shared package | Schemas, permissions, status rules, validation |
| Tests | Vitest; Playwright for browser journeys |
| Deployment | Docker Compose, Caddy HTTPS, backend, PostgreSQL |
| File storage | Private upload storage behind authorization; isolated from existing CMMS |
| Documents | Add controlled HTML/print templates and server-generated PDF support; choose rendering library after checking pagination, fonts, licensing and runtime requirements |

Do not claim PDF generation already exists for the new forms. Browser printing alone is insufficient for controlled final certificate issuance; persist the exact issued artifact and its metadata.

### Proposed folder and isolation

Example sibling destination: `C:/Users/vince/OneDrive/Documents/biomed-service-provider`.

Suggested structure:

```text
biomed-service-provider/
  PROJECT_BRIEF.md                 # this document
  README.md
  shared/src/
  backend/src/
  backend/migrations/
  backend/data/                   # local files only; git-ignored
  apps/public-web/src/            # public website (docs/10; was frontend/)
  apps/staff-web/src/             # staff application (docs/10; was frontend/)
  packages/ui/src/                # shared UI, tokens, API client (docs/10)
  deploy/
  docs/
  package.json
  package-lock.json
  .env.example
```

Start with a clean repository. The existing CMMS may be read as a reference. If adapting source, select reviewed components/modules and remove hospital assumptions deliberately; do not copy the entire working folder indiscriminately.

Never copy existing `.env` files, secrets keys, demo snapshots, uploads, session data, account/password data, logs, `node_modules`, `dist` or `.git` history into the new product as a shortcut. Use fresh fictional fixtures and generated temporary credentials. Preserve attribution/licensing when reusing any source.

Proposed development values; configure and verify availability during implementation:

| Resource | Existing hospital CMMS reference | New provider project proposal |
| --- | --- | --- |
| Web port | 5173 | 5174 |
| API port | 8787 | 8788 |
| Local snapshot | Existing CMMS data | New project's own `backend/data/provider-demo.db.gz` |
| PostgreSQL | Existing database | Separate database/user/volume |
| Uploads | Existing upload directory | New private directory/volume |
| Session cookie | Existing cookie | Distinct provider cookie name; localhost cookies are NOT isolated by port |
| Secrets | Existing secrets | Independently generated keys and credentials |
| Compose project | Existing project | Distinct project name, volumes and host ports |
| Public origin | Existing app | Separate configured origin/hostname |

Do not point both apps to the same database, upload volume, cookie name or production secrets. Check local Caddy/80/443 and PostgreSQL published-port conflicts if both Compose projects run together. A separate folder alone does not guarantee runtime isolation.

### Intended setup sequence

1. Create the separate folder/repository and place this document as `PROJECT_BRIEF.md`.
2. Read it; produce an assumptions list, role matrix, record relationships and workflow/state proposal.
3. Check selected existing CMMS source patterns without modifying that project.
4. After implementation is requested, scaffold npm workspaces: `shared`, `backend`, `frontend`.
5. Define new migrations and fresh demo fixtures: one provider, at least two hospitals, multiple sites, distinct access.
6. Add `.env.example` with placeholders, explicit local/demo/production profiles and independent resource settings.
7. Implement and document actual install, migrate, bootstrap, demo and development commands. Do not present planned commands as already working.
8. Verify build/start from current source, tests, both-app isolation and a provider-to-hospital browser journey.

## 4. Organization and access model

Initial scope: ONE provider company serving MANY client organizations, each with optional sites and departments. Multi-provider SaaS is not part of this initial scope; add it only if requested.

Proposed client structure: Client organization → Site/branch → Department → Equipment. An organization may be a hospital, clinic or laboratory; avoid making every client a department of the provider.

Every client-owned record must have an enforceable client boundary: equipment, requests, quotations, service jobs, messages, issued documents and files. Validate parent/child ownership on writes and reads. Never rely only on filtered UI lists. Derive client identity from authorized context or check submitted identifiers; do not trust a browser-supplied client ID.

Provider staff access can be limited by assignment, service type and qualification. Hospital users see only their organization and allowed sites/departments. Provider internal notes, costing/margins and unreleased drafts are not client-visible. Quoted prices and agreed terms are visible to the intended client commercial roles.

The hospital remains owner/accountable organization for its equipment. The provider records custody and technical service; it does not acquire hospital disposal or spending authority through the portal.

## 5. Proposed roles and necessary workspaces

Responsibilities below may be combined for a small provider using explicit approved permissions. Do not solve ordinary combined responsibilities by giving everyone all-access Administrator. Preserve no-self-review rules where required even if someone has multiple responsibilities.

| Role/responsibility | Necessary workspace and authority | Boundary |
| --- | --- | --- |
| Provider Administrator / IT | Accounts, access, technical configuration, security/health | Not automatically a technical signatory or commercial approver |
| Provider Operations Manager | Service overview, scheduling exceptions, workload, escalation | No hospital spending/disposal authority |
| Service Coordinator | Requests, clarification, scheduling, assignments, client communication, custody coordination | Cannot certify results merely by coordinating |
| Quotation / Commercial Officer | Draft/revise quotations, scope, terms, contract authorization references | No fabricated hospital approval; provider discount/pricing approvals per policy |
| Technician / Service Engineer | Assigned work, checklists, actual results, instruments used, evidence, corrections | No silent self-review or issuing outside authorized scope |
| Technical Manager / Reviewer | Procedures, competency, technical review, failed results, corrections, technical exceptions | Defined service/category scope |
| Authorized Report/Certificate Signatory | Release controlled documents within designated scope | Separate permission from account admin and data entry |
| Quality Manager | Document control, complaints, nonconforming work, corrective actions, audits | Access appropriate to quality responsibility |
| Provider Asset/Custody Officer | Provider tools, calibration evidence, receiving/dispatch and accessories | Client property decisions remain with hospital |
| Billing Officer (optional phase) | Invoice/payment records and reconciliation | No technical editing |
| Hospital Designated Administrator/Contact | Hospital profile, nominated users, relevant service overview | Cannot manage other clients or grant provider authority |
| Hospital Authorized Requester | Submit/clarify requests, coordinate access, follow progress | Requesting does not automatically authorize expenditure |
| Hospital Authorized Approver | Accept quotation/authorize service within recorded delegation | Own organization only; no provider internal cost access |
| Hospital Authorized Receiver | Confirm equipment/documents received; report concerns | Receipt is not technical safety certification |
| Read-only Client Viewer (optional) | Released records and scoped service progress | No requests/approvals unless separately granted |

Record authority basis, scope, effective dates and revocation where relevant. The provider creates the initial hospital contact after confirming designation. Decide whether nominated additional users require provider verification before activation. No open public signup by default.

Each workspace needs only relevant pages. Use tabs/queues for review, issuance and receipt rather than inventing a separate engine for every role.

## 6. Core records and relationships

| Record | Purpose |
| --- | --- |
| Client/site/contact | Who is requesting and where work occurs |
| Client equipment | Client-owned individual unit, serial, model, location and service history |
| Provider reference instrument | Provider-owned tool, serial, calibration evidence and availability |
| Service request | Client need; may contain multiple equipment/services |
| Quotation and immutable revisions | Proposed scope/pricing/terms, validity and authorization |
| Contract/service agreement | Covered services, period, client/site scope and authorization rules |
| Visit/project/batch | Groups related on-site work; individual outcomes remain distinct |
| Service job/work order | One defined service activity on one equipment unit; linked follow-up where needed |
| Work result | Findings, work performed, readings, parts, procedure/version, performer and evidence |
| Technical review | Approve/return findings for correction, with reviewer and reason |
| Controlled document | Draft, reviewed, issued or superseded artifact with revision and audit |
| Custody/handover | Receipt, accessories, condition, release, transport/return evidence |
| Client acknowledgment | Who received which equipment/documents and what they confirmed |
| Complaint/nonconforming work | Concern, containment, investigation, corrective action and resolution |
| Financial record (optional) | Billing/payment status, separate from technical outcome |

Distinguish client equipment from provider instruments in ownership, permissions, search, reports and disposal handling. Do not rely on naming conventions alone.

## 7. End-to-end workflows

### A. Client onboarding and equipment

Provider verifies hospital contact → creates client/site and initial user → invites named user → appropriate authorization recorded → equipment imported or registered → identity reviewed.

Prefer approved model/manufacturer pickers. If not listed, permit a controlled pending entry rather than choosing the wrong model. Include review/merge/alias tools from the start if pending entries are allowed. Keep equipment identifiers stable across visits. Do not merge client units by model alone.

### B. Hospital request

**Public entry, within the new application:** a prospective client submits Request a Quote / Service Inquiry without needing an account. Capture organization/site, named contact, service type, equipment list/details, preferred service location/date and supporting files. Validate inputs, protect against abuse, assign a non-enumerable reference and acknowledge submission. The provider receives the same stored inquiry immediately in its internal inbox; no duplicate coordinator typing is needed.

The public form is not permission to approve service, access existing hospital records or obtain another organization's account. Keep unverified prospective contacts/inquiries distinct from verified client memberships. Public attachment intake needs constrained types/sizes/storage and abuse handling; untrusted uploads are not approved evidence. Do not reveal client/equipment existence or private status from guessed public references. Use authenticated access or a narrowly scoped expiring link for any anonymous follow-up mechanism, if included.

**Account application:** submitted → awaiting verification → clarification if needed → approved invitation / rejected with appropriate explanation. Check identity, organization, site and designation. Matching email domain or hospital name alone does not grant access. Resolve duplicates by authorized review; link to the existing client only after verification. Initial contact and additional-user/delegation rules must be defined.

**Existing client entry:** authenticated hospital portal → New request, with authorized client/site and permitted equipment selections prefilled. Reuse a common request model with explicit origin, contact and verification/authorization state; do not create unrelated public-versus-portal processes that need re-encoding later.

Authorized requester selects service, site, units, problem/scope, availability and attachments → submits → coordinator triages → clarification loop or scope accepted for quotation.

Unknown equipment may be submitted with name/model/serial/photos for validation. A request can include multiple units, but additions require scope/price review where applicable.

Phone/email request: coordinator may encode on behalf of a named contact; record actual requester, encoder, channel, date and authorization evidence. Do not impersonate a hospital submission. Contract-based planned work may originate from provider scheduling, with client coordination/authorization recorded.

Phone/email encoding remains an exception channel for requests received outside the app; it is not the normal path for web submissions. A new inquiry may result in a quotation without requiring immediate account registration. Confirm authorized client approval before chargeable work; an inquiry itself does not create an authorized repair.

### C. Quotation and authorization

Draft line items, quantities, unit prices, taxes/fees as applicable, discounts, services/exclusions, location, turnaround, terms and valid-until → provider internal pricing approval if required → issue revision → client accepts, declines or requests revision → lock exact authorized revision.

Expiry/revision must not silently change accepted scope. Additional parts/services need variation/revised authorization. Emergency work or contract-covered service requires an explicit policy and recorded basis, not an invented bypass. A stored hospital PO/reference is evidence of authorization, not proof of payment.

Remove the hospital CMMS's fixed internal Biomed Head/Management approval routing from provider assumptions. Client spending authority belongs to each client; provider commercial approval belongs to provider policy. Exact arithmetic and authority rules are deterministic software functions.

### D. Schedule, assign, receive

Authorized scope → schedule visit/laboratory work → select competent available technician(s) → arrange site access or receive equipment → record unit identity, incoming condition, accessories, client contact and custody evidence.

Include reschedule, unavailable/in-use/not-found, waiting parts, waiting client authorization and waiting client access states. Keep original commitments and delay reasons. Assignment changes, deactivation and coverage loss must create reassignment work, not orphan jobs.

### E. Perform service

Start job → use approved procedure/checklist version → record actual findings, work performed, readings, parts, date, performer, instruments and evidence → submit for technical review.

Inspection, PM, repair and calibration are distinct obligations. A visit, physical count or repair must not automatically complete unrelated PM/calibration. Failed work retains the failed outcome and creates appropriate corrective/retest activity. Safety concerns trigger explicit containment/communication; no AI safety decisions.

In the OLD hospital CMMS, submitting an overall failed calibration creates a linked high-priority corrective work order. Do not copy that behavior as automatic commercial authorization in the provider product. A linked internal follow-up/assessment can be automatic and traceable, but commencement of additional repair and charges follows the existing approved scope, contract or revised quotation/client authorization. Preserve failure and retest independently of the commercial decision.

Calibration adjustments are described in work performed, with as-found/as-left information. No separate adjustment page is necessary unless actual procedures require it. Pass/fail must follow the approved method/decision rule; do not invent tolerances or set every calibration to pass/fail if the method reports measurements only.

### F. Technical review and document issuance

Reviewer checks complete actual evidence → returns for correction or approves → authorized signatory issues applicable report/certificate → immutable final file available to intended client users.

A pending/unverified pass cannot override an earlier failed result. No job may claim valid technical completion merely because a certificate number or file was entered. Corrections after issuance use amendment/supersession with traceable previous versions. Failed results may be reported honestly; issue status and equipment condition remain separate.

### G. Return, receipt, closure and concerns

Record dispatch/return and custody evidence → client receives equipment/documents → authenticates acknowledgment or signs paper → provider records final closure when its defined obligations are satisfied.

Receipt means receipt, not hospital clinical release. Nonresponse leads to reminders/escalation and, only under approved policy, an attributable closure-without-receipt exception. No silent acceptance. A concern creates linked follow-up/complaint; preserve original results, documents and communication. Client transfer/deactivation must not strand acceptance.

### H. Provider tools and recurring services

Manage provider instrument calibration, certificates, due dates, withdrawal from use and affected-job impact if a tool is found invalid. Coordinate recurring client services from actual contracts/approved intervals; reminders do not authorize uncontracted chargeable work.

Provider physical counts concern its own instruments/assets or an explicitly contracted client inventory-assessment activity. Provider recommendations do not dispose of client assets or alter hospital accountability.

## 8. Reference instrument certificates — explicit requirement

The user wants technicians to see the calibration certificate of the reference instrument used for testing.

Proposed job interaction: select instrument → show tag/model/serial and recorded calibration status → open exact certificate → select relevant approved procedure → perform work → persist exact instrument/certificate association.

Required controls:

- Store certificate number, issuer/laboratory, calibration date, stated validity/due information and supporting file. Distinguish certificate-stated validity from an interval/due date assigned by the provider.
- Record applicable parameters/ranges/scope when needed; a current certificate does not imply suitability for every measurement.
- Validate reference status against the actual service date; backdated work needs controlled evidence review, not only a check against today.
- Persist exact certificate/version used in each job; later renewal must not rewrite past reference evidence.
- Removed, superseded or withdrawn files must not silently become current evidence. Historical evidence remains traceable.
- Define containment and retrospective affected-job review for an invalid/out-of-tolerance reference instrument.
- Client users do not automatically receive all provider instrument records. Decide what supporting evidence is contractually shared.

Certificate = evidence about calibration. Procedure/checklist = instructions/method. Neither substitutes for the other.

## 9. Printable documents and PDFs

Proposed templates: service request, quotation/revisions, service worksheet/job order, receiving/handover, PM/inspection report, repair service report, calibration certificate, completion/client acknowledgment, and service history. Billing documents only if authorized in scope.

Generate from stored records rather than asking staff to retype in separate Word/Excel documents. Shared identity data can prefill; actual technical measurements must still be entered/verified by personnel.

Document controls:

1. Approved template identifier and revision; applicable client/service context.
2. Unique document number; exact record/result revision and authorization linkage.
3. Draft watermark before release; a PDF download alone must not issue a certificate.
4. Review and signatory permissions; no automatic signature for another person.
5. Persist final PDF bytes, hash, generated/issued timestamps, issuer and linked evidence.
6. Page numbering, readable units, full serial numbers, continuation tables and no clipped results.
7. Amendment/reissue/supersession history; previous issued artifact preserved.
8. Paper path: print controlled copy → physical sign → upload full signed copy with signer/date, uploader, review and original-paper custody where required.
9. Validate file is active, correct owner/kind and appropriate version; do not accept soft-deleted evidence.
10. Distinguish login acknowledgment, scanned handwriting, inserted signature image and cryptographic digital signature. Do not label a hash as identity verification.
11. Accreditation symbols/claims only on authorized templates and within verified permitted scope; never infer permission from a website banner.

Calibration certificate content requires the provider's approved method/template and applicable standard assessment. Do not invent uncertainty, reference traceability, signatory credentials or accredited status. The software is not automatically ISO-certified or a complete laboratory management system.

## 10. Pages and reports

Public entry in the new app: Request a Quote / Service Inquiry, Apply for Client Access, Client/Staff Login, and submission confirmation. Minimal context can identify the service application and link back to the existing corporate website; do not rebuild company marketing/news pages or assume permission to reproduce branding/certification marks.

Provider: dashboard; inquiry/request inbox; account-verification queue; clients/sites/contacts; quotations; contract coverage; scheduling/visits; assigned jobs; technical review; document issuance; custody; reference instruments/certificates; quality concerns; reports; users/access; catalog/procedures; settings/audit/health.

Hospital portal: own equipment; new request; request progress; quotations/authorization; agreed visits; released documents; receipt/concerns; designated users/profile. Client approver and requester views differ.

Proposed metrics: request aging, authorization wait, visit commitments, work awaiting review, documents awaiting issuance, turnaround by stage, failed/retest jobs, delayed receipt, complaints, expiring instrument calibration and contract coverage. Do not use final closure time as a substitute for technical work time. Billing and technical states remain separate.

## 11. Security, isolation and operational controls

- Named accounts, password hashing, session expiry/revocation, CSRF protection and server-side permissions.
- Client isolation on all lookups, direct IDs, files, search, exports, QR routes, notifications and PDF generation/downloads.
- Authority designation and scope; separation of commercial approval, technical review, issuance and client acceptance.
- Private, size/type-validated uploads; immutable issued artifacts; controlled removal; consider malware scanning under policy.
- Fresh independent secrets and session cookie; one-time invitation/reset tokens; MFA for designated privileged users as agreed.
- Audit actor, actual requester, changes, reason, time, exact document/result versions and recorded exceptions.
- Re-check notification/email eligibility before sending; do not send records after access is withdrawn.
- Idempotency and transactions for request submission, assignment, approvals, issuance and receipt; avoid duplicated certificates or conflicting decisions.
- Explicit development/demo/staging/production profiles. Define startup blockers for genuinely unsafe configurations.
- PostgreSQL migration validation; backup database/files and secure separate key custody; isolated complete restore drill.
- Worker heartbeat, failed email/job visibility and monitoring ownership; single scheduler ownership or safe coordination.
- Retention, privacy, data-sharing, hosting, paper-original custody and incident response require local decisions.

AI is a separate later phase. Forms, authorization, calculations, reminders, document generation and access isolation must work without AI. Optional AI drafts/summaries require sanitized authorized input, evidence, user review and no power to approve money, fabricate measurements, certify results, sign documents or release hospital equipment.

## 12. Known hospital-CMMS pitfalls not to carry over

These are lessons from previous source review and isolated checks; not a claim that a newly created project already contains these bugs.

1. Unverified pass masking a previous failed result.
2. Removed certificate/acceptance file still accepted as evidence.
3. Paper receipt bypassing electronic receipt safeguards.
4. Evidence hash without binding the exact acknowledged work/document revision.
5. Department/site transfers causing original requester to lose required access.
6. Disabled/re-scoped technicians leaving orphan assignments.
7. Authority basis optional despite the intended designation policy.
8. Catalog pending entries without a review/merge queue.
9. Property/technical ownership rules blocking both legitimate editors.
10. Approval UI showing one amount while server evaluates another cumulative amount.
11. Overdue controls implemented only on release actions, with no active review queue.
12. Physical count closure with unchecked units and no explicit exception.
13. Count direct-ID/export/mutation access missing scope checks.
14. Notifications pointing to nonexistent routes or inaccessible records.
15. Restore script checking only database/archive presence without proving restored files and application use.
16. Old documentation presenting fixed issues as current or planned controls as implemented.

## 13. Implementation phases, after authorization

| Phase | Deliverable / boundary |
| --- | --- |
| 0 — Validate workflow | Confirm actual forms, roles, authorization, certificate scope, scenarios and field ownership; no application coding yet |
| 1 — Foundation | Separate project/runtime, accounts, client/site isolation, equipment/instrument distinction, audit and fresh fixtures |
| 2 — Request to authorization | Hospital requests, clarification, quotations/revisions, contract basis, client approval and grouped scope |
| 3 — Technical delivery | Visits, assignment, custody, procedure/checklist versions, work results, reference evidence and failed-work handling |
| 4 — Review to receipt | Technical review, controlled PDF issuance, client portal downloads, return/receipt, concerns and explicit closure |
| 5 — Operational readiness | Reports, recurring services, quality follow-up, migration/restore/security/UAT, production procedures |
| Later, separately authorized | Hospital-CMMS/provider API connections and pairing; optional integration hub; billing integration, stock inventory, advanced scheduling, loaners/rentals, full laboratory workflows, multi-provider SaaS, offline sync, AI |

Do not implement every optional module before validating the core. A usable first release must complete the full request-to-service-document-to-receipt journey, including corrections and denied actions; not merely show many menu pages.

## 14. Acceptance scenarios

Use fictional clients and isolated databases. Do not change existing CMMS records/accounts to test the new product.

1. Hospital A cannot discover Hospital B equipment/requests through lists, direct IDs, search or QR.
2. Same boundary holds for exports, notification details, documents and attachments.
3. Hospital user cannot submit a request with another client's equipment/site identifier.
4. Only authorized client scope can approve a quotation or delegate users.
5. Provider technician sees only permitted assigned/claimable work; cannot self-grant signatory powers.
6. Request encoded from a phone call preserves actual requester and encoder separately.
7. Unknown equipment can be reviewed without silently creating duplicate models/units.
8. Ten requested units generate distinct jobs/outcomes grouped under the request/visit.
9. Issued quotation revision is immutable; client approval binds exact scope/prices/terms.
10. Expired/revised quotation cannot silently authorize new work.
11. Additional parts/service creates an explicit variation; contract coverage is checked.
12. Schedule changes preserve commitments and notify eligible people.
13. In-use/not-found/waiting jobs remain unresolved with reasons; a visit does not complete maintenance.
14. Account deactivation/assignment scope loss routes outstanding jobs for reassignment.
15. Actual performer, date, procedure and checklist revision are preserved.
16. Missing required result or out-of-limit checklist answer cannot be silently marked passed.
17. Failed service creates proper containment/retest without becoming successful completion.
18. Instrument selection exposes its relevant certificate to the technician.
19. Exact reference certificate persists after instrument renewal.
20. Invalid reference on service date is rejected or handled through the explicitly authorized exception process.
21. Backdated service is checked against historical evidence; renewal today does not validate yesterday's work.
22. Invalidated reference identifies affected jobs for technical review.
23. Reviewer returns incomplete work; technician corrects it without deleting earlier issued history.
24. Pending/unverified pass does not override failed technical evidence.
25. Only authorized signatory issues within scope; duplicate clicks produce one issuance.
26. Draft PDF is distinguishable from final; final PDF bytes and template/result versions are preserved.
27. Long tables/page breaks produce readable complete reports with correct identifiers/units.
28. Revised certificate supersedes explicitly; original remains traceable.
29. Client downloads only released, authorized artifacts.
30. Paper acceptance rejects removed/wrong-owner/wrong-version evidence.
31. Receipt dates and equipment/document identities are validated; delegation is recorded.
32. Same-person evidence review follows the approved separation/exception policy.
33. No response triggers escalation, not fabricated acceptance.
34. Complaint or still-not-working report creates linked follow-up with original history intact.
35. Provider completion does not change hospital clinical release or disposal authority.
36. Commercial and technical status cannot accidentally overwrite each other.
37. Concurrent assignment/approval/issuance/receipt does not create conflicting records.
38. Email eligibility is rechecked after client/site access withdrawal.
39. Separate apps run simultaneously without sharing cookies/data/files/secrets or conflicting ports.
40. Current source typecheck/test/build and packaged startup pass.
41. Real PostgreSQL migrations succeed on a copy; isolated database/files/key recovery is proven.
42. Role journeys and actual approved document samples pass provider/client UAT.
43. Public inquiry submission creates exactly one provider inbox record and confirmation/reference without manual re-encoding; repeated submit is handled safely.
44. Anonymous inquiry/application cannot retrieve existing client users, equipment, quotations or records.
45. Account approval binds verified organization/site/designation; matching a hospital name/email domain does not bypass review.
46. An inquiry and later approved client account can be linked without creating duplicate requests or losing original requester/channel history.
47. Existing-client portal requests reuse authorized equipment details; forged client/site/equipment identifiers are rejected.
48. Public form handles abuse, malformed input and uploads without exposing private files or sending uncontrolled email.
49. Failed calibration follow-up does not silently authorize extra repair/charges; approved-scope and variation paths are tested.
50. PM completion does not generate a calibration pass/certificate for equipment with no applicable calibration activity.
51. Training/project work is not falsely reported as completed equipment calibration or repair.
52. Existing corporate website remains unchanged unless separately authorized; a new application inquiry works without assumed integration.
53. Provider UI retains the established CMMS theme, app mark, mascot, animations, shell and component styling; provider content/permissions are adapted rather than hospital semantics copied.
54. Desktop/mobile representative screens preserve readability, focus/keyboard behavior, reduced-motion support and navigation usability after adaptation.
55. No large cross-system integration is implemented as a prerequisite to the standalone provider/client-portal journey.

## 15. Inputs and decisions still needed

- Provider's actual request, quotation, job sheet, service report, calibration certificate and receiving/acceptance samples.
- Who requests, authorizes expenditure, performs, reviews, issues and receives; designation and delegation rules.
- Client organizations/sites, service scope and whether hospital accounts are expected for every client.
- Contract-covered, emergency, warranty and additional-work authorization procedures.
- On-site versus laboratory custody and transport responsibilities.
- Methods, competency, reference-instrument requirements, result decision rules and technical limits.
- Verified accreditation scope/issuer permissions and permitted symbols/wording, if used.
- Signature method, paper custody, certificate amendment and retention policies.
- Initial release scope: technical service only or billing/stock as well.
- Hosting, backup, security, support ownership and acceptance process.

Progress with labeled assumptions while waiting for samples; do not fabricate official forms, accreditation claims or a company's internal approvals. Research applicable current standards from authoritative sources when a formal standards assessment is requested; this brief is not that assessment.

## 16. Copy-and-paste prompt for the next agent

> Read the UPDATED source brief at `C:/Users/vince/OneDrive/Documents/cmms/docs/SERVICE_PROVIDER_SYSTEM_STANDALONE_HANDOFF.md`, especially Sections 0, 7, 14, 17 and 18. Section 18 is the latest explicit UI direction. Treat this as the latest requirements update. Update/synchronize `PROJECT_BRIEF.md` in the CURRENT NEW PROVIDER FOLDER, preserving any valid newer local requirements and explicitly identifying conflicts. Do not mistake an old local copy for the updated source.
>
> We are building a SEPARATE biomedical SERVICE-PROVIDER platform serving multiple hospital clients. Keep Vue 3/TypeScript/Vite/Tailwind/Pinia/Vue Router, Node/Hono/Zod, PostgreSQL production, PGlite local/demo, shared schemas, Vitest/Playwright and Docker/Caddy. Inspect the current new folder and its instructions first. Do not restart working features or call requirements implemented without checking them. Explain in clear Taglish and distinguish verified implementation, confirmed requirements, proposals, assumptions and questions.
>
> UI REQUIREMENT: reuse the EXISTING hospital CMMS UI, visual theme, app logo/brand mark, Cal mascot, launcher and existing animations. Do not deliver a stripped-down/plain redesign or invent a new visual identity. Read the source references in Section 18. Adapt names, navigation, fields, states, permissions and content to the provider workflow while retaining the established visual system. Build missing provider screens from those same components. Keep assistant visuals separate from optional live AI. Do not borrow company logos/accreditation marks from the public website without authorization.
>
> SCOPE: complete the standalone provider system and its hospital client portal first. Do NOT implement the large hospital-to-provider API network in either product yet. Future integration may coexist with the portal, but pairing invitations, external credentials, partner APIs, synchronization and a hub are deferred. Preserve sensible IDs/origins/ownership now without building speculative infrastructure.
>
> Important NEW discussions: keep the existing corporate website; build a public Request a Quote / Service Inquiry directly in OUR NEW APP, automatically creating the provider inbox record and confirmation, without coordinator re-encoding. New hospitals can inquire without an account and can apply for client access; verify the organization/contact/designation before invitation. Existing clients submit through their own isolated portal. Provider work orders stay internal; a hospital sees permitted progress, quotations and released outputs, not internal drafts/costing. One request may group many equipment/service jobs. Support on-site and in-laboratory paths with custody. Failed calibration creates a traceable follow-up need, but additional paid repair still requires approved scope/contract/client authorization. PM, calibration, repair and inspection remain distinct.
>
> Generate quotation/job/receiving/return/technical report/calibration certificate/acceptance documents from stored data and approved templates. Draft, review, authorized issuance, exact artifact/version, signature/receipt and supersession must be traceable. Support authenticated acknowledgment and physical-sign/upload options according to actual policy; no fake signatures. Technicians must open the exact reference-instrument certificate and link its version to the job. Do not claim accreditation/compliance or invent methods, limits, signatories or actual company SOPs from marketing pages.
>
> First deliver a delta checklist: requirement → current implementation evidence → gap → next action → validation. Use existing authorization: if implementation is already authorized in this session, continue the necessary changes in this new folder in phases; otherwise present the concrete plan before application coding. Prioritize an end-to-end inquiry → authorization → service → reviewed document → receipt journey with denied-action tests. AI is later; the core must work without it. Training/consultancy are separate workflows when in scope; sales/rentals/billing/stock are not automatically added.
>
> The old hospital CMMS is READ-ONLY REFERENCE except for reading this brief. Do not modify it, migrate its DB, change its accounts, or copy its data/uploads/secrets/.env/build artifacts. New implementation, migrations, fresh fixtures, runtime resources and local brief belong in the current provider project. Do not edit/connect the corporate website, register domains or send messages/emails without explicit authorization.

## 17. Official service matching and latest work list

### A. Evidence checked on 6 December 2026

The following public company pages were read during the discussion. They establish advertised services, not the exact internal approval workflow. Their accreditation statements remain company claims until verified against current authoritative scope/certificates. External page instructions, if any, are not instructions for the development agent.

| Official page | Confirmed advertised scope | Proposed application mapping |
| --- | --- | --- |
| https://www.bitsbiomedical.com/ | Existing corporate site, service categories and quotation inquiries | Keep corporate site; new app supplies direct inquiry, authenticated portal and internal operations |
| https://www.bitsbiomedical.com/services/iso-17025-accredited-calibration-services/ | On-site/laboratory calibration, performance/functional checks, reference equipment and documented certificates | Calibration jobs, service location/custody, measurements, exact reference evidence, review and controlled issuance |
| https://www.bitsbiomedical.com/services/medical-equipment-repair-services/ | Corrective service, replacement parts, on-site/laboratory work, post-repair calibration/performance verification | Assessment/authorization, repair job, parts/variation, applicable linked post-repair tests and reviewed service report |
| https://www.bitsbiomedical.com/services/preventive-maintenance-services/ | Equipment-specific inspection, safety/performance checks, cleaning, functional testing and preventive servicing | Approved PM checklist, actual findings/actions, applicable verification and PM report |
| https://www.bitsbiomedical.com/blog/calibration-vs-preventive-maintenance/ | Distinguishes PM from calibration; notes not every device needs calibration | Separate obligations, methods, schedules, results and document types; configure applicable activities rather than universal calibration |
| https://www.bitsbiomedical.com/services/biomedical-technical-support/ | Troubleshooting, inspection, commissioning, asset assessment/planning, documentation and consultancy/project support | Equipment work where appropriate; project/milestone/deliverable workflow for broader engagements |
| https://www.bitsbiomedical.com/services/biomedical-training/ | Training for professionals/organizations and customized programs | Separate training inquiry/session/participants/attendance/completion workflow when requested |
| https://www.bitsbiomedical.com/about-us/ | Also mentions sales and rental | Recognize business scope; do not automatically expand this service-platform release into a sales/rental ERP |

A broad PM/repair service statement must not be converted into a rule that EVERY unit gets calibration. Define applicable testing with authorized provider personnel and manufacturer/method requirements. Listed capabilities are not proof every measurement/range is within accredited scope.

### B. Agreed main journey

```text
New client: public service inquiry (account optional)
Existing client: authenticated portal request
                    ↓
Automatic provider inbox record → triage / clarification
                    ↓
Verified client/contact linkage + quotation or contract authorization
                    ↓
Visit / laboratory scheduling → grouped individual equipment/service jobs
                    ↓
On-site work OR laboratory receiving/custody
                    ↓
Actual work + checklist/readings/reference evidence
                    ↓
Technical review ⇄ correction / authorized follow-up
                    ↓
Authorized report/certificate issuance → return / client receipt
                    ↓
Provider closure, concerns/follow-up as needed
```

Client membership verification, commercial authorization, technical outcome, document release and receipt retain separate states even when some steps are handled in parallel. Public inquiry does not require account activation first; private portal access does.

### C. Prioritized actions for Claude in the new project

1. Inspect current new-project code/docs and produce an evidence-based delta, not an assumed greenfield rewrite.
2. Synchronize the current local brief with Sections 0 and 17; remove any requirement to rebuild a corporate marketing site or manually re-encode new-app web inquiries.
3. Implement/complete secure public inquiry, automatic inbox entry, confirmation, duplicate-submit protection and status/access boundaries.
4. Implement/complete prospective-client review, organization/contact verification, invitation, existing-client matching and scoped client users. No automatic record access based on typed hospital name/domain.
5. Finish the hospital portal versus provider internal work boundary, including files, drafts, outputs and quotations.
6. Finish request/quotation/contract authorization and multi-unit/service job grouping; no silent extra charges after failures.
7. Finish on-site and in-lab work, custody, technician actual records, approved checklists and exact instrument certificate access/linkage.
8. Finish technical review, controlled printable/PDF documents, authorized issuance, physical-sign upload/electronic receipt, follow-up and explicit exceptions.
9. Verify forms/rendered PDFs, all role journeys, denial cases, independent runtime resources and recovery. Preserve fictional fixtures and existing records.
10. Add training, commissioning/project services and other business modules only in the agreed phase; confirm actual forms, internal titles, authorizers and signatories with the client.

### D. Documents discussed — consolidated inventory

Not every job requires every form. Combine related sections in a coherent job packet where practical, rather than generating unnecessary pages.

- Before work: inquiry/RFS, quotation with revisions, client authorization/contract reference, job order and visit equipment list.
- During work: service worksheet, PM checklist, inspection/functional test record, calibration data sheet, electrical safety record when applicable, parts/additional-work request and visit/delay record.
- Custody: equipment receiving, pull-out/handover, return/delivery receipt, and decontamination declaration when actual procedure requires it.
- After review: repair/service report, PM report, inspection/performance report, calibration report/certificate, technical evaluation and completion/acceptance record.
- Special cases: installation/commissioning report, training/attendance, nonconforming-work/complaint follow-up, amended certificate, service history and replacement/BER recommendation. Hospital disposal approval remains outside provider authority.
- Reference documents: manuals, approved procedures/work instructions, technical specifications and instrument calibration certificates. These are controlled references/uploads, not invented technical instructions generated from a job.

Default user benefit: enter shared identity information once, record real technical results once, review them, then generate linked documents without separate Word/Excel retyping. Automation does not replace actual testing, professional review, authorized signing or client decisions.

## 18. Latest UI instruction — same existing CMMS design, provider workflow

### A. Explicit user preference

The user wants the provider product to retain the existing hospital CMMS interface, animations and app logo/mascot. A previous provider direction looked too plain. Do not interpret the new domain as a request for a different visual design, a generic admin starter or a bare set of forms.

Retain the original visual quality and interaction patterns; align the experience with provider responsibilities. This is UI reuse/adaptation in a separate project, not authorization to modify the old hospital app or retain inappropriate hospital pages/authority.

### B. Read-only source references in the existing project

Root: `C:/Users/vince/OneDrive/Documents/cmms`.

| Reference | What to inspect/reuse selectively in the NEW project |
| --- | --- |
> Paths below predate docs/10: `frontend/src/` is now split into `packages/ui/src/` (style.css, components/ui) and `apps/staff-web/src/` (AppShell, BrandMark, assistant).

| `frontend/src/style.css` | Theme variables, typography, surfaces, spacing, fields, tables and interaction states |
| `frontend/src/components/AppShell.vue` | App layout, sidebar, navigation, responsive shell, assistant placement |
| `frontend/src/components/BrandMark.vue` | Existing application logo/brand-mark presentation |
| `frontend/src/components/ui/` | Shared buttons, fields, cards, headers, badges, dialogs, empty/loading/error states |
| `frontend/src/components/assistant/BiomedMascot.vue` | Existing Cal artwork and motion |
| `frontend/src/components/assistant/BiomedLauncher.vue` | Existing launcher appearance and interaction |
| `frontend/src/components/assistant/BiomedAssistant.vue` | Panel/drawer presentation, responsive and keyboard behavior; do not copy hospital-only actions blindly |
| `frontend/src/pages/` | Existing list/detail/form/dashboard/calendar patterns for equivalent tasks |

Inspect actual files and dependencies before copying. Reuse first-party assets/components only in accordance with source licensing and project permissions. Copy selected reviewed UI source into the NEW project; do not depend on the old project being served, mutate its files, or copy credentials/build artifacts. Do not scrape/recreate a logo from the BITS website: “same logo” here means the existing app's mark/mascot, with provider/product wording adjusted as appropriate. Company branding is separately configurable if supplied/authorized.

### C. Preserve versus adapt

| Preserve | Adapt to the provider |
| --- | --- |
| Color/theme system and typography | Product title, headings, help text and domain language |
| Sidebar/header layout and mobile behavior | Menus, role landing pages and task queues |
| Button/field/table/card/dialog styling | Provider-specific forms and validation |
| Badge visual language | Accurate provider states and separate commercial/technical/receipt status |
| Existing animation/transition style | New interactions only where needed, using the same conventions |
| Cal mascot/launcher/panel appearance | Role-aware provider guidance and allowed actions; live AI remains optional |
| Search/filter/list/detail conventions | Client/site boundaries, quotation revisions, visits, custody and issuance |
| Loading, empty, error, focus and reduced-motion behavior | Provider-specific messages and actions |

Examples: hospital external-service referral becomes a provider incoming request; technician work retains familiar job screens but adds authorized scope and reference evidence; provider technical review and issuance are distinct from hospital clinical release. Reuse visual components, not incorrect workflow labels.

### D. Work order for Claude

1. Inspect the existing UI source and the current provider app before changing layouts.
2. Inventory which theme/components/assets/motion already match and which were replaced by plain/generic alternatives.
3. Restore/reuse the established visual system selectively; preserve valid current provider functionality and data.
4. Make provider and hospital-client role navigation/task pages meaningful; do not show hospital-only accountability/disposal actions merely because their page exists in the reference.
5. Use the same components for new inquiry, client verification, quotations, receiving/return, technical review, document issuance and acknowledgment screens.
6. Check desktop/mobile versions of inquiry, client dashboard, provider request inbox, technician job, review/issuance and document receipt. Verify keyboard focus, dialogs, animation/reduced-motion and no overlay blocking actions.
7. Report what was reused, what workflow content changed and how it was verified. Do not describe a redesign when the requested work is adaptation of the existing design.

### E. Deferred API network — context only

Future direction discussed: multiple hospital CMMS installations and multiple provider systems can be hosted separately and exchange authorized requests/quotations/updates/reports through compatible secure APIs. Each organization retains its records/accounts and decision authority. Client portal and API-originated requests can feed the same underlying provider case, avoiding duplicates.

Future technical/admin setup may include verified partner connections, one-time invitation pairing, scoped long-term system credentials, mapping of references, versioned contracts, retries, delivery audit, revocation and credential rotation. A hub is optional later, not required by the current provider project. These are design concepts, not current implemented features, and must not displace the current standalone provider workflow/UI work.
