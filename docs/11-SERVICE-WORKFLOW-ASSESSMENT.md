# 11. Service workflow assessment (research-led, 8 Dec 2026)

**Status (updated 8 Dec 2026): D1–D4 accepted and implemented; D5–D9 not decided, nothing built
for them.** The rest of this document is the original assessment, kept as written.

### Implementation status of the accepted decisions

| Decision | What was built |
| --- | --- |
| **D1** Verification inside repair/PM | A repair or PM result must state the post-service verification: performed (method and result), not applicable or not performed (with a reason). It is stored with the result (`work_results.verification`) and printed in the service report under "Post-service verification". The report notes that a calibration certificate or test report is issued only when separately quoted. |
| **D2** Public copy | The calibration point now says pass/fail is stated only where a decision rule was agreed. The repair and maintenance points describe the included verification. The maintenance point says a calibration certificate is quoted as its own line. The assistant chat says the same. No accreditation, ISO or FDA claim was added to the public site (the e2e check still enforces this). |
| **D3** Scope per parameter and range | New table `accreditation_scope_items` (migration 007, additive). The Accreditation page records, lists, adds and withdraws items with a reason. The technician picks a scope item per reading; the server accepts only a live item of the job's service type, valid on the service date. Documents mark each result "Accredited: Yes/No" and claim only the scopes those readings fall under. |
| **D4** Electrical safety test | New service type `electrical_safety` and document kind `test_report` (numbered `TST-…`, template `TST-TPL` rev 1, title "Electrical Safety Test Report"). Readings need a parameter, unit, measured value, limit and result; a reference instrument is required; pass/fail needs a decision rule. Signatory scopes per doc kind include `test_report`. Neither the new type nor the new kind is sent on integration-v1 (frozen contract unchanged, checksum verified). |

**Action for the company:** existing accreditation records that have no parameter or range items
no longer produce any claim on a document. Enter the items from the actual ANAB scope schedule and
the FDA certificate (section 8). Documents already issued are unchanged.

Evidence labels used throughout:

| Label | Meaning |
| --- | --- |
| **[OFFICIAL]** | Stated on the official BITS Biomedical website (read 8 Dec 2026, pages listed in section 9) |
| **[STD]** | Authoritative technical or regulatory requirement (standard, accreditation guidance, regulator) |
| **[PRACTICE]** | Comparable industry practice: what similar software or providers commonly do |
| **[PROPOSAL]** | This assessment's recommended implementation |
| **[CONFIRM]** | Company-specific fact or policy that is not public and must not be invented |

---

## 1. What this product is (and is not)

**Finding.** "Provider CMMS" is a misleading name for what this system does.

- **[PRACTICE]** A CMMS maintains assets that the organization owns or operates: its own
  inventory, maintenance plans and repair history. Field service management (FSM) software runs the
  people who serve *customers'* equipment: requests, quotations, scheduling and dispatch, on-site
  work, customer communication. The two are often used side by side (Salesforce, Mendix and
  BlueFolder comparisons in section 9).
- **[STD]** A calibration and testing laboratory has its own process requirements under ISO/IEC
  17025:2017: review of requests and contracts (7.1), handling of items (7.4), technical records
  (7.5), reporting with review and authorization (7.8), complaints (7.9) and nonconforming work
  (7.10).
- **[OFFICIAL]** BITS sells services on equipment it does not own: calibration and testing, repair,
  PM, technical support, consultancy and training.

**What the current code combines:**

1. **Customer service desk / FSM:** inbox, correspondence, quotations and revisions, client
   decisions, visits and scheduling, jobs, completion forms.
2. **Laboratory process (17025-style):** procedures, readings, uncertainty field, decision rules,
   reference-instrument evidence, technical review, controlled issuance, amendments and
   withdrawals, custody, complaints, audit.
3. **A thin, CMMS-like equipment history:** units the provider has actually serviced, per client.
4. **Training administration:** programs, sessions, registrations and a waitlist.

**[PROPOSAL] Boundary to keep.** The hospital owns its equipment-management programme and
inventory. That is what their own hospital CMMS is for, and the frozen integration contract already
connects to it.

The provider system keeps only:

- the units it was asked to service, and their service history;
- the documents it issued.

It does **not** own:

- the client's PM schedule (unless a service contract says so);
- lifecycle or replacement planning, except as a consultancy *deliverable*;
- a full inventory.

**[PROPOSAL] Naming.** Describe it internally as a *service desk and laboratory operations system*.
No code change is needed; the user-facing copy already avoids "CMMS". This is a description, not
scope growth.

---

## 2. Facts from the official site that change earlier assumptions

| # | [OFFICIAL] fact | Earlier project assumption | Consequence |
| --- | --- | --- | --- |
| F1 | ISO/IEC 17025:2017 accreditation for calibration **and testing** of medical and test equipment. The FDA blog post names **ANAB** (ANSI National Accreditation Board) as the accreditation body. | docs/01 discussed **PAB** as the likely accreditation body. | The accreditation-scope record must allow ANAB. The certificate and scope document still need checking (**[CONFIRM]**, see F7). |
| F2 | **Philippine FDA accreditation (13 Aug 2026)** for electrical testing of medical equipment: **ground resistance and leakage current**. | Not modelled. | This is a distinct *testing* service with its own report (section 3.2). |
| F3 | Repair: "calibration and performance verification are conducted after repair and before the equipment is returned to service." PM: "Following preventive maintenance, Calibration and Verification are performed." | The public landing page says calibration is a separate line, added only when authorized. | Conflict to decide (D1). |
| F4 | The white paper "The Myth of Pass/Fail Only Calibration" argues for reporting measurement results, uncertainty and trends, not only verdicts. | The landing page promises "a plain pass, fail or limited result for every unit". | Copy and certificate emphasis should change (D2). |
| F5 | Training: two scheduled programmes (ITBM; MDRA & BEST: Medical Device Risk Assessment and Electrical Safety Testing). Registration is through a **Google Form**; contact is `training@bitsbiomedical.com`. Customized training is arranged on request. | Native training registration exists in this system. | Whether to replace the Google Form is a company decision (D7). |
| F6 | Office hours Mon–Fri 8:00–17:00; **weekends on call**. Contact `enquire@bitsbiomedical.com`, 049 535 6158. | No urgency or on-call path. | Small ADD candidate (D8). |
| F7 | About page: the company also does **sales and rental** of medical equipment. | Already marked out of scope (PROJECT_BRIEF §17). | Keep out of scope (D9). |
| F8 | Technical support covers many items: troubleshooting and **remote assistance**, corrective and preventive maintenance, **installation and commissioning with acceptance testing**, **biomedical inspection** (before procurement, acceptance, relocation, disposal), performance verification. It also covers a large **consultancy** catalogue: department development, facility design, asset management, process improvement, documentation, QMS support, projects, technical advisory. | Collapsed into `inspection` / `other` service types. | This needs different records (sections 3.5 and 3.6). |

**Accreditation claims stay company claims.** I could not find BITS in a public ANAB directory
result, and I did not open the certificate PDFs. Before any document prints an accreditation
statement, the actual ANAB scope (parameters, ranges, CMCs) and the FDA certificate must be entered
from the documents themselves (**[CONFIRM]**). **[STD]** An ANAB certificate is valid only together
with its current scope document.

---

## 3. Service-by-service assessment

For each service, the assessment covers:

- **Trigger:** the need or event that starts the service.
- **Client info:** what is needed from the client and about the equipment.
- **People:** provider roles involved.
- **Authorization:** approval and coordination.
- **Location:** on site versus laboratory.
- **Records:** technical records and supporting evidence.
- **Deliverables:** review, issued documents and the completion boundary.
- **Exceptions:** complaints, failures and follow-up.
- **Fit:** how well the current system supports it.

### 3.1 Calibration (accredited and non-accredited)

- **Trigger:** due date in the client's own programme, a regulator or licence inspection, after
  repair or PM, or an accuracy doubt.
  - **[STD]** DOH licensing tools require a calibration, PM and repair programme, with records.
    The exact wording of the current hospital tool is **[CONFIRM]**.
- **Client info:** organization and contact; per unit: type, make and model, serial or asset tag,
  location; requested parameters and ranges; whether a **statement of conformity** is wanted, and
  against which specification.
  - **[STD]** 17025 7.1.3: when a conformity statement is requested, the specification and decision
    rule must be defined and agreed *before* measuring (ILAC-G8:09/2019).
- **People:** coordinator (contract review, scheduling), technician (measurement), reviewer
  (technical review), signatory (authorization), custody (lab items), quality (complaints, NC work).
- **Authorization:** quotation revision accepted in writing, or a service contract. Contract review
  is repeated if scope changes (**[STD]** 7.1).
- **Location:** both on site and in the laboratory.
  - **[OFFICIAL]** The lab is used for stable, controlled conditions.
  - **[STD]** Item handling and environmental conditions must be recorded.
- **Records:** as-found and as-left readings, uncertainty, reference instruments with valid
  certificates on the service date, environment, procedure and revision, performer, date.
- **Deliverables:**
  - The calibration certificate is released after review and authorization (**[STD]** 7.8.1.2).
  - Amendments are issued as new identified documents (7.8.8).
  - Completion is the provider's closure after documents are delivered and units returned. The
    client's signature confirms *receipt*, not clinical fitness (this boundary is already in the
    code).
- **Exceptions:** out-of-tolerance as-found results (client notification), damaged unit,
  reference-instrument invalidation (recall of affected certificates), complaint.
- **Fit: strong.** Readings with uncertainty, decision rule per procedure, `measurements_only`
  outcome, reference evidence, separation of review and issuance, amendments and withdrawals,
  custody and complaints are all present.
- **Gap:** accreditation is matched by **service type and date only**
  (`accreditation_scopes.service_type`). The real scope is per parameter and range. A certificate
  could therefore claim accreditation for a measurement outside scope.
  - **[STD]** ANAB scopes list accredited items; accreditation-symbol rules require out-of-scope
    results to be identified. Check ANAB's specific rule, **[CONFIRM]**.
- **[PROPOSAL] CHANGE:**
  - Record the scope as parameters and ranges.
  - Let each reading be marked "within accredited scope" (default no).
  - Print the accreditation statement only for those readings, and mark the rest as
    non-accredited.

### 3.2 Electrical safety testing (new accredited testing scope)

- **Trigger:** recurrent safety testing, **test after repair** (the IEC 62353 title itself),
  acceptance of new or used equipment, licensing or audit evidence.
- **Client info:** unit identity and protection class or applied-part type (needed to select the
  limits).
- **People:** technician competent for the test, reviewer, signatory.
- **Authorization:** as for calibration, but quoted as its **own line**. It is a different
  accredited activity.
- **Location:** usually on site; also in the lab after repair.
- **Records:**
  - Ground (protective earth) resistance and leakage current measurements, limits applied, test
    equipment used.
  - **[STD]** IEC 62353:2014 clause 6 "Results of test and evaluation"; Annex G gives an example
    test documentation. The exact fields need the standard text (**[CONFIRM]** which standard and
    edition the FDA-accredited method cites).
- **Deliverables:** an **accredited test report**, not a calibration certificate. A failed test
  means the unit is reported unsafe and the client is informed. It is not "repaired silently".
- **Exceptions:** a fail result needs an immediate client notice and possibly a repair quotation as
  a variation.
- **Fit: partial.**
  - It can be forced into `inspection` with readings.
  - But there is no test-report document type, and no FDA or ANAB testing scope distinct from
    calibration.
- **[PROPOSAL] ADD:**
  - A service type "Electrical safety test".
  - A document kind "Test report".
  - A procedure template with the standard's test sequence.
  - The accreditation scope is linked to this service type (and narrowed per 3.1).
  - This is the most concrete gap against what BITS advertises *now*.

### 3.3 Repair (corrective maintenance)

- **Trigger:** breakdown or malfunction.
- **Client info:** unit identity, fault description, urgency, accessories.
- **People:** coordinator, technician, commercial (parts and cost), reviewer, signatory.
- **Authorization:**
  - **[OFFICIAL]** Diagnosis comes first.
  - **[PROPOSAL]** The current flow is right: diagnosis, then a quotation, then authorization.
    Extra work found later becomes a **variation**, and nothing is charged silently.
- **Location:** on site or in the lab (**[OFFICIAL]**). Lab repairs need custody slips; this
  already exists.
- **Records:** findings, parts used, work performed, and **post-repair verification**.
- **Deliverables:** a service report. Where verification includes accredited measurements, there is
  also a certificate or test report.
- **Exceptions:**
  - Parts delay (the hold reason `waiting_parts` exists).
  - Unit beyond economical repair: **[PROPOSAL]** report it as an outcome with a recommendation,
    and do not close it silently.
  - Client declines the repair.
- **Fit: good.** The only open question is the post-repair step (D1).

### 3.4 Preventive maintenance

- **Trigger:** schedule (contract) or an ad-hoc request.
- **Client info:** unit list for the visit, manufacturer PM requirements where known.
- **People:** coordinator, technician, reviewer.
- **Authorization:** quotation or **service contract with schedule** (the channel
  `contract_schedule` exists).
- **Location:** mostly on site.
- **Records:**
  - **[OFFICIAL]** A checklist per equipment type and manufacturer requirements.
  - Records cover condition, safety checks, cleaning and functional tests, worn parts, and minor
    adjustments.
- **Deliverables:** a PM report per unit, with recommendations.
- **Exceptions:** unit not found or in use (hold reasons exist); failure found, which becomes a
  repair variation.
- **Fit: good.** Procedures with checklists exist. Open question D1 applies.

**[PRACTICE] Do not take over the client's maintenance programme.** The provider keeps the visit
schedule for its *contract*, not the hospital's whole PM plan. That plan belongs to their own CMMS
or programme.

### 3.5 Technical support tied to specific equipment

This covers troubleshooting and remote assistance, installation and commissioning, acceptance
testing, inspection (pre-procurement, used equipment, relocation, disposal) and performance
verification.

- **Trigger:** fault, new delivery, relocation, a purchase decision, or disposal.
- **Records:** findings and the test results relevant to the **purpose**.
- **Deliverables:** differ by purpose:
  - a **technical condition report** (inspection);
  - **commissioning / acceptance documentation** (installation);
  - **verification results** (performance verification).
- **Fit: partial.**
  - Everything lands in `inspection` or `other`, with no purpose recorded.
  - There is no `remote` location.
- **[PROPOSAL] CHANGE (small):**
  - Add an **inspection purpose** (routine, acceptance, pre-purchase or used, relocation, disposal,
    post-repair) that drives the report title and wording.
  - Add a service type **Installation and commissioning**.
  - Add a service location **Remote**: remote assistance has no visit and no custody.
  - No new module is needed.

### 3.6 Consultancy and projects

This covers department development, facility design, asset-management programmes, process
improvement, documentation and SOP development, QMS support, projects and advisory work.

- **Nature:** these are **not equipment work orders**.
  - **[OFFICIAL]** The deliverables are plans, SOPs, layouts, inventories and evaluations.
  - The completion boundary is **acceptance of deliverables / milestones**, not unit return.
- **Fit: none, except inquiry + quotation + correspondence.** This is acceptable today.
- **[PROPOSAL] DEFER a project module.** Handle consultancy as follows:
  - Inquiry, then a lump-sum or milestone quotation.
  - **One "engagement" record** holding the agreed deliverables list, the delivered files and a
    client acceptance.
  - Build that record only if the company confirms enough volume (**[CONFIRM]**, D5).
  - Forcing consultancy through the job workflow would create fake "units".

### 3.7 Training

- **Scheduled programmes:**
  - **[OFFICIAL]** Fixed dates; individuals and organizations register.
  - Native support exists: programmes, sessions, seats, waitlist, registrations reviewed by staff,
    and an inbox alert.
  - **Fit: strong.**
- **Customized training:**
  - **[OFFICIAL]** "Contact us": scope, equipment and competency needs of the organization.
  - Currently this arrives as a general inquiry.
  - **[PROPOSAL] ADD (small):** an inquiry kind "Customized training". After agreement, the
    training team creates a private, unlisted session.
- **Records:**
  - Attendance and completion certificates.
  - Whether CPD units apply (and which accreditor) is **[CONFIRM]**. Do not print CPD claims
    without it.
- **Open decision D7:** keep the Google Form, or move public registration to this system.

### 3.8 Sales and rental

- **[OFFICIAL]** These are part of the business (About page).
- **[PROPOSAL] Keep out of scope** (D9). A sales or rental inquiry is captured as a general inquiry
  and handled outside the system. Inventory, rental contracts and deliveries are ERP territory.

---

## 4. Intake paths (internal-first direction preserved)

| Path | Current support | Recommendation |
| --- | --- | --- |
| Public website quote or contact | Yes (public app → inbox) | **KEEP** |
| Phone, e-mail, walk-in | Yes (staff-encoded channels) | **KEEP**. Inbound e-mail is encoded by staff; automatic mailbox import is not needed now (**DEFER**). |
| Paper (signed quotation or PO, signed completion form) | Yes (uploaded evidence of the client decision, signed scan) | **KEEP** |
| Contract schedule | Channel exists | **KEEP**. Make schedule-generated visits clearly marked (already a channel). |
| Hospital system integration | Frozen contract v1 | **KEEP** unchanged. Only hospitals that have software use it; none is required. |
| Client portal | Retired | **KEEP retired.** The `portal` channel value stays only for historical records. |

Clients are not assumed to have software, an account or a full inventory. Units are registered when
they are first serviced. This is already the behaviour, and it should stay (**KEEP**).

---

## 5. Roles and pages

| Item | Recommendation | Evidence and reason |
| --- | --- | --- |
| 10 provider roles as permission bundles; a person may hold several | **KEEP + SIMPLIFY setup** | [STD] 17025 needs defined responsibilities and authorizations, not separate people for each. [PROPOSAL] Add a "small team" role preset (e.g. coordinator + commercial; reviewer + signatory) so a small company is not forced into ten people. |
| Second-person technical review, with a recorded same-person exception (`allow_self_review_exception`) | **KEEP** | [STD] 7.8.1.2 requires review and authorization before release. The recorded exception covers small teams honestly. |
| Accreditation page (`/accreditation`) | **CHANGE** | Per 3.1: parameter and range scope; ANAB and FDA bodies. |
| Complaints and quality | **KEEP** | [STD] 7.9 and 7.10. |
| Instruments, with invalidation and affected-certificate trace | **KEEP** | [STD] metrological traceability; the white paper "Traceability is not accreditation". |
| Service types `repair / pm / inspection / calibration / other` | **CHANGE** | Add `electrical_safety_test` and `installation_commissioning`, plus an inspection purpose (3.2, 3.5). |
| Locations `on_site / provider_workshop` | **ADD** `remote` | 3.5 |
| Outcome set (pass / fail / pass with limitation / measurements only / not performed) | **KEEP** the set, **CHANGE** the public emphasis | F4 / D2 |
| Billing page | **KEEP (light)** | Invoice status only; accounting stays in the company's accounting system. |
| Sales or rental features | **REMOVE from consideration** | F7 / D9 |
| Project / engagement module | **DEFER** | 3.6 / D5 |

---

## 6. Public website copy affected (no change made yet)

The redesigned public site states two things that conflict with official pages:

1. The services list says *"A plain pass, fail or limited result for every unit"* (conflicts with
   F4).
   - **[PROPOSAL]** Replace with: *"Measured readings for every unit, with a conformity statement
     only where a decision rule has been agreed."*
2. The maintenance item says *"Calibration is a separate service line, added only when the unit
   needs it and you authorize it"* (conflicts with F3, depending on D1).

Both are copy edits plus their e2e assertions. They wait for D1 and D2.

---

## 7. Decisions needed (please choose)

| # | Decision | Options | Recommendation |
| --- | --- | --- | --- |
| **D1** | Post-repair and post-PM verification | **(a)** an included verification step inside the repair or PM job, reported in the service report; plus a **separately quoted** calibration certificate or accredited test report only when the client wants accredited evidence. **(b)** Always quote calibration as its own line (current copy). **(c)** Always include a full calibration in PM or repair. | **(a)**. It matches the official wording ("performed after repair/PM") without forcing every unit into a certificate. The earlier brief's "not every unit gets calibration" principle still holds. **[CONFIRM]** how BITS actually prices this. |
| **D2** | Pass/fail emphasis | Keep the copy / change the copy and certificate emphasis | **Change** (section 6.1), consistent with the company's own white paper. |
| **D3** | Accreditation granularity | Service type (current) / parameter and range | **Parameter and range**, entered from the real ANAB and FDA scope documents. |
| **D4** | Electrical safety testing | Leave it under `inspection` / own service type + test report | **Own type + test report.** |
| **D5** | Consultancy and projects | Defer (inquiry + quotation only) / light engagement record / full project module | **Defer now**, then a light engagement record if volume justifies it. |
| **D6** | Roles | Keep 10 / merge roles / keep + small-team presets | **Keep + presets.** |
| **D7** | Training registration | Keep the Google Form / move to the native public form (already built) | **Company choice.** The native form gives a reference number, seat control and inbox triage; the Google Form is what is published today. |
| **D8** | Urgent and weekend on-call requests | None / an urgency flag on inquiries + an on-call note on the contact page | **Urgency flag + on-call note**, if the company confirms the on-call process. |
| **D9** | Sales and rental | Out of scope / add | **Out of scope.** |

---

## 8. Company facts still required (not invented)

- The ANAB certificate number, its **scope document** (parameters, ranges, CMCs) and its expiry.
- The FDA accreditation certificate, scope and validity, and the test method or standard it cites.
- Pricing practice for post-repair and post-PM verification (D1).
- Decision rules per device type and procedure, and the default when the client does not ask for a
  conformity statement.
- Who are the authorized signatories, by scope.
- Training: completion-certificate wording, any CPD accreditation, the refund and cancellation
  policy.
- The on-call process (who answers, and how requests are logged).
- The volume of consultancy and project work (D5).

---

## 9. Sources

**Official company pages (read 8 Dec 2026)**

- https://www.bitsbiomedical.com/services/iso-17025-accredited-calibration-services/
- https://www.bitsbiomedical.com/services/medical-equipment-repair-services/
- https://www.bitsbiomedical.com/services/preventive-maintenance-services/
- https://www.bitsbiomedical.com/services/biomedical-technical-support/
- https://www.bitsbiomedical.com/services/biomedical-training/
- https://www.bitsbiomedical.com/about-us/
- https://www.bitsbiomedical.com/accreditations/
- https://www.bitsbiomedical.com/blog/bits-biomedical-fda-accredited-electrical-safety-testing/
- https://www.bitsbiomedical.com/blog/calibration-vs-preventive-maintenance/
- https://www.bitsbiomedical.com/blog/bits-biomedical-inc-receives-iso-iec-17025-accreditation-for-medical-biomedical-instrument-calibration-in-the-philippines/
- https://www.bitsbiomedical.com/blog/medical-device-risk-assessment-and-electrical-safety-testing-training-philippines/
- https://www.bitsbiomedical.com/white-papers/the-myth-of-pass-fail-only-calibration/

**Standards and regulators**

- ISO/IEC 17025:2017 clause 7.1 (contract review): ANAB blog, https://blog.ansi.org/anab/importance-contract-review-iso-iec-17025/ ; PJLA slides, https://www.pjlabs.com/downloads/webinar_slides/2.22.2022_17025-Section-7-1.pdf ; IAEA process-requirements slides, https://www.iaea.org/sites/default/files/21/12/day_3_l13_process_requirements_revpv.pdf
- ILAC-G8:09/2019 decision rules: https://ilac.org/latest_ilac_news/revised-ilac-g8-published/ ; UKAS LAB 48, https://ukas.com/wp-content/uploads/2023/05/LAB-48-Decision-rules-and-statements-of-conformity.pdf
- ANAB scopes of accreditation: https://www.slideshare.net/ANABLabs/anab-guidancescopesaccreditation ; ANAB laboratory accreditation, https://anab.ansi.org/accreds/laboratory/
- IEC 62353:2014 (recurrent test and test after repair): https://webstore.iec.ch/publication/6913 ; preview, https://cdn.standards.iteh.ai/samples/18967/b3462bc9567a460db85e82a7bdbf2c99/IEC-62353-2014.pdf
- Philippine FDA private testing laboratory accreditation (FDA Order 2012-001): https://www.fda.gov.ph/wp-content/uploads/2023/07/11.-Laboratory-and-Radiologic-Services-Accreditation-of-Private-Testing-Laboratory.pdf ; DTI-PAB, DOH and FDA agreement, https://www.dti.gov.ph/pab/dti-pab-doh-and-fda-seals-agreement-to-harmonize-accreditation-and-conformity-assessment-functions/
- DOH licensing (calibration, PM and repair programme and records): DC 2018-0131 reference, https://doh-hospital-manuals.vercel.app/docs/dc2018-0131-licensing-assessment/ ; blood bank tool, https://formsphilippines.com/downloads/DOH/Blood_Service_Facility/Assessment_Tools/01-Assessment(Blood-Bank).pdf
- ANSI/AAMI EQ56 (medical equipment management programme): https://webstore.ansi.org/standards/aami/ansiaamieq562024
- WHO Medical equipment maintenance programme overview (2011): already cited in docs/01

**Industry practice (CMMS versus FSM)**

- https://www.salesforce.com/service/field-service-management/cmms-vs-eam-vs-crm-fsm-guide/
- https://www.mendix.com/blog/cmms-eam-fsm-erp-whats-in-a-name/
- https://bluefolder.com/field-service-management/field-service-software-vs-cmms-software-whats-the-difference/

**Limits of this research**

- I did not read the full ISO/IEC 17025, IEC 62353 or AAMI EQ56 texts; they are paid standards.
  Clause references come from the official tables of contents and from accreditation-body and
  training summaries.
- The DOH hospital licensing tool's exact equipment indicators were not confirmed.
- BITS's ANAB scope was not found in a public directory search.
