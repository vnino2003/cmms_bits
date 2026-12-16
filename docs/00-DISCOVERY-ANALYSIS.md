# Discovery Analysis — Biomedical Service-Provider Platform (Phase 0)

Prepared: 6 December 2026 (Asia/Manila). Status: **analysis lang, walang code.** Wala ring binago sa `cmms` folder.

Sources na binasa: `PROJECT_BRIEF.md` (kopya ng `cmms/docs/SERVICE_PROVIDER_SYSTEM_STANDALONE_HANDOFF.md`), `cmms/README.md`, `cmms/docs/CMMS_AUDIT_AND_IMPROVEMENT_PLAN_2026-12-05.md` (Section 16 muna, saka ang findings), `cmms/docs/policy-decisions.md`, `cmms/docs/security.md`, `cmms/docs/external-service.md`, at ang `problem-first-ai-design` skill.

## Evidence labels

| Label | Ibig sabihin |
| --- | --- |
| **[CONFIRMED]** | Sinabi mo sa kasalukuyang instructions, o explicit sa brief at hindi sinalungat mo |
| **[REF]** | Nasa lumang CMMS (docs o audit). Pattern o aral lang, hindi patunay na umiiral na ito sa bagong project |
| **[PROP]** | Disenyong mungkahi ko; kailangan pang i-validate |
| **[ASSUME]** | Ipinagpapalagay ko para tuloy-tuloy ang analysis; puwedeng mali |
| **[OPEN]** | Desisyon ng provider o ng ospital; hindi ko iimbentuhin |

Note sa folder: ang brief ay nagmungkahi ng `biomed-service-provider/`. Ang ginagamit natin ay ang kasalukuyang folder na `cmms_service_provider/` [CONFIRMED, ayon sa instruction mo].

---

## 1. Pag-unawa sa problema (Taglish)

**Sino at ano.** Ang central organization ay isang **biomedical service provider**: isang kumpanya na nagre-repair, nagpi-PM, nag-i-inspect at nagka-calibrate ng medical equipment ng **maraming client hospitals/sites**. Hindi ito hospital CMMS na may outside vendor. Baligtad ang perspective: ang provider ang "bahay", at ang mga ospital ang mga kliyente na **hiwalay ang records at access** sa isa't isa [CONFIRMED].

**Ang problema, kahit walang AI.** Ngayon, ang isang service job ay dumadaan sa maraming hiwalay na papel: request, quotation, job order, receiving slip, worksheet, service report, calibration certificate, delivery/acceptance. Paulit-ulit na tina-type ang parehong equipment at client info. Mahirap masagot ang mga tanong na ito:

- "Saan na ang 10 infusion pumps ng Hospital A? Alin ang tapos na, alin ang failed, alin ang naghihintay ng parts?"
- "Aprubado ba talaga ng tamang tao sa ospital ang quotation na ito, at aling revision?"
- "Anong reference analyzer ang ginamit sa calibration na ito, at valid ba ang certificate nito **noong araw ng service**?"
- "Na-review na ba ito bago na-issue ang certificate? Sino ang pumirma?"
- "Natanggap na ba ng ospital ang unit at ang certificate?"

(Ang mga tanong na ito ay hinango ko sa brief. **[ASSUME]** na totoo itong pain points ng provider. Wala pa tayong interview o actual forms na nagpapatunay.)

**Running example (fictional).** Ang *Hospital A – Main Campus* ay nagre-request ng calibration ng 10 infusion pumps.

1. Si *Nurse Supervisor A* (Authorized Requester) ay nagsa-submit ng **isang request** na may 10 units.
2. Tini-triage ito ng Service Coordinator. Hindi kilala ang 2 units (wala sa registry), kaya nagpadala ng clarification. Nagbigay ang ospital ng serial at photos.
3. Gumawa ang Commercial Officer ng **Quotation Rev 0**. Humingi ang ospital ng bawas, kaya nag-issue ng **Rev 1**. Tinanggap ni *Hospital A Approver* (may recorded delegation) ang **Rev 1 lang**, at naka-lock ito.
4. Na-schedule ang on-site visit. Na-assign si *Tech B*. Pagdating, ang isang unit ay **in use** (hindi magalaw), at ang isa ay **not found**.
5. Sa 8 na nagawa: pinili ni Tech B ang *Infusion Device Analyzer #IDA-02*, binuksan ang **mismong certificate** nito (Cert No. X, valid noong service date), at ni-record ang as-found/as-left readings. **Isang unit ang FAILED**.
6. Ni-review ng Technical Reviewer (hindi si Tech B). Ibinalik ang isang job dahil kulang ang reading. Itinama ito ni Tech B, at in-approve sa second pass.
7. In-issue ng Authorized Signatory ang 7 calibration certificates at 1 report na **tapat na nagsasabing failed** ang unit. Hindi ito "pass" at hindi rin pahintulot gamitin ang unit.
8. Nag-acknowledge si Hospital A Receiver ng documents. Para sa failed unit, gumawa ng linked repair recommendation o quotation.
9. Ang 2 unresolved jobs (in use, not found) ay **nananatiling bukas** na may reason. Hindi ito natatabunan ng "visit completed".
10. Kung gagamitin ulit ng ospital ang unit sa pasyente, **ospital ang magdedesisyon**, hindi ang provider system.

**Ano ang "tapos".** Walang iisang "Completed". Hiwalay ang siyam na outcome sa brief §2 (quotation accepted, work performed, technical review, document issued, equipment returned, client receipt, provider job closed, invoice/payment, hospital clinical return-to-service) [CONFIRMED]. Tingnan ang §4.4.

---

## 2. Primary users at pages per role

### 2.1 Organization model [PROP, batay sa brief §4]

```
Provider (iisa, ang home org)
 ├─ Provider staff accounts + role assignments (may scope: client, service type, qualification)
 └─ Client organization (hospital / clinic / lab)        ← isolation boundary
     └─ Site / branch                                      ← sub-boundary
         └─ Department                                     ← optional filter
             └─ Client equipment (client-owned)
Provider reference instruments (provider-owned, HINDI kasama sa client tree)
```

Magkahiwalay ang **account**, **organization unit** at **role assignment**. Ang client account ay laging nakatali sa **isang** client organization at may site scope. Ang provider account ay hindi kailanman nagiging client account, at vice-versa (pattern mula sa [REF] external-service.md).

### 2.2 Roles (responsibility-based) at kailangang pages

Puwedeng pagsamahin ang ilang responsibilities sa maliit na provider sa pamamagitan ng **explicit permissions**, hindi ng all-access Admin. Ang no-self-review ay mananatili maliban kung may recorded exception policy [CONFIRMED brief §5].

**Provider side**

| Role | Pangunahing gawain | Kailangang pages / queues | Hindi puwede |
| --- | --- | --- | --- |
| Provider Administrator / IT | Accounts, access, config, health | Users & roles, Client accounts (activation), Settings, Audit log, System health | Maging signatory, reviewer o commercial approver dahil lang admin |
| Operations Manager | Overview, workload, escalation | Dashboard, Scheduling board, Exceptions queue (overdue, no-response, orphaned), Reports | Mag-authorize ng hospital spending o disposal |
| Service Coordinator | Triage, clarification, schedule, assign, custody coordination | Request inbox, Request detail, Visits/schedule, Assignment, Custody, Client messages | Mag-certify o mag-review ng results |
| Commercial / Quotation Officer | Quotations, revisions, variations, contract refs | Quotations list/editor, Contract coverage, Price list/catalog | Mag-record ng hospital approval na walang ebidensya |
| Technician / Service Engineer | Gumawa ng assigned jobs | My jobs, Job workspace (checklist, readings, instrument picker + certificate viewer, parts, evidence), Returned-for-correction queue | Mag-review ng sariling gawa, mag-issue, mag-grant ng sariling permissions |
| Technical Reviewer / Technical Manager | Review ng results, failed work, procedures, competency | Review queue, Failed/retest queue, Procedures & checklists (versioned), Competency/qualification, Reference-impact review | Mag-review sa labas ng assigned service/category scope |
| Authorized Signatory | Mag-issue ng controlled documents | Issuance queue, Document preview (draft watermark), Issue/Amend/Supersede | Mag-edit ng technical data |
| Quality Manager | Document control, complaints, NCW, CAPA | Templates & revisions, Complaints/NCW, Audit views | — |
| Asset / Custody Officer | Provider instruments, receiving/dispatch | Reference instruments & certificates, Instrument status/withdrawal, Receiving/Dispatch log | Magdesisyon sa client property |
| Billing Officer *(later phase)* | Invoice/payment | Billing records | Mag-edit ng technical records |

**Client (hospital) portal side**

| Role | Gawain | Pages | Hindi puwede |
| --- | --- | --- | --- |
| Hospital Designated Admin/Contact | Profile, mag-nominate ng users | Org profile, Our users (nominate o deactivate, kailangan ng provider activation [OPEN]), Overview | Mag-manage ng ibang client, mag-grant ng provider authority |
| Authorized Requester | Mag-request, sumagot sa clarification, sumubaybay | Our equipment, New request, My requests/progress, Messages | Mag-authorize ng gastos (maliban kung approver din) |
| Authorized Approver | Tumanggap o tumanggi ng quotation/variation sa loob ng delegation | Quotations awaiting decision, Quotation detail (exact revision), Authorization history | Makita ang provider internal cost/margin |
| Authorized Receiver | Kumpirmahin ang natanggap na units/documents, mag-report ng concern | Pending receipts, Released documents, Raise concern | Mag-certify ng technical safety (receipt ≠ release) |
| Read-only Viewer *(optional)* | Tumingin | Released documents, Progress | Anumang action |

### 2.3 Page inventory [PROP]

Provider: Dashboard · Clients/Sites/Contacts · Client equipment registry · Request inbox · Quotations · Contracts/coverage · Visits & scheduling · My jobs · Technical review · Document issuance · Custody (receiving/dispatch) · Reference instruments & certificates · Procedures/checklists · Catalog (models + **review/merge queue**) · Quality (complaints/NCW) · Reports · Users & access · Templates · Settings/Audit/Health.

Client portal: Our equipment · New request · Requests · Quotations · Visits · Documents · Receipts & concerns · Our users/profile.

Iisang job engine at queues/tabs ang gagamitin, hindi hiwalay na engine kada role [CONFIRMED brief §5].

---

## 3. Core records at relasyon [PROP]

```
ClientOrg 1─* Site 1─* Department
ClientOrg 1─* ClientEquipment (stable id; model_id; serial; site/dept)
ClientOrg 1─* ClientAuthority (user, kind: requester|approver|receiver|admin, basis, scope, effective_from/to, revoked)
ServiceRequest (client_org, site, requested_by, encoded_by, channel) 1─* RequestLine (equipment | pending-unknown-equipment, service_type, problem)
ServiceRequest 1─* Quotation 1─* QuotationRevision (immutable once issued) 1─* QuoteLine
QuotationRevision ─ accepted_by ClientAuthority (exact revision, time, evidence: in-app / PO ref / uploaded paper)
Contract (client_org, sites, covered services, period) ── may authorize RequestLines in lieu of quotation (recorded basis)
Variation (linked to job + new QuotationRevision) for extra parts/services
Visit/Batch 1─* ServiceJob   (grouping lang; walang sariling "pass")
ServiceJob = 1 equipment × 1 service type; links: request line, authorized revision/contract, assignee(s)
ServiceJob 1─* WorkResult version (performer, service date, procedure+checklist version, readings, parts, outcome, evidence)
WorkResult *─* ReferenceUse (instrument_id + certificate_version_id snapshot, validated vs service date)
WorkResult 1─* TechnicalReview (approve | return + reason, reviewer)
ControlledDocument (template_id+rev, doc_no, kind, status, source result version(s), pdf bytes hash, issued_by, supersedes_id)
CustodyEvent (received | dispatched | returned, unit, accessories, condition, counterparties, evidence)
ClientReceipt (who, as which authority, which documents/units+versions, hash, or paper evidence; or concern)
Complaint/NCW (linked job/document; original history preserved)
ReferenceInstrument 1─* InstrumentCertificate (number, issuer, cal date, stated validity, provider-assigned due, scope/ranges, file) — immutable versions
AuditLog (append-only)
```

Mahalagang paghihiwalay: ang **ClientEquipment** at **ReferenceInstrument** ay magkaibang table, magkaibang permissions, search at reports. Hindi sila pinaghihiwalay sa pamamagitan lang ng naming convention [CONFIRMED].

---

## 4. Complete workflow

### 4.1 Normal path

| # | Stage | Actor | Input | Action / decision | Output / status |
| --- | --- | --- | --- | --- | --- |
| A1 | Client onboarding | Provider Admin + Coordinator | Verified hospital contact + designation evidence | Gumawa ng client org/site at initial contact; mag-invite | Client active; contact user invited |
| A2 | Equipment registration | Coordinator / client admin / import | List, model picker | Mag-register; unknown model → **pending catalog entry** → review/merge queue | Client equipment (identity reviewed) |
| B1 | Request | Requester (o Coordinator on-behalf) | Service type, site, units, problem, availability, attachments | Submit (idempotent) | Request `submitted` |
| B2 | Triage | Coordinator | Request | Accept scope / needs clarification / decline | `scoped` o `needs_clarification` |
| C1 | Quotation | Commercial Officer | Scoped lines, price list | Draft → internal pricing approval kung required [OPEN] → issue revision | QuotationRevision `issued` (immutable) |
| C2 | Client authorization | Client Approver | Exact revision | Accept / decline / request revision | Accepted revision **locked**; lines `authorized` |
| C2' | Contract basis | Coordinator | Active contract na sakop ang service/unit/site/period | Mag-record ng contract basis (walang quotation) | Lines `authorized (contract)` |
| D1 | Schedule & assign | Coordinator | Authorized lines | Visit/batch; mag-assign ng qualified at available tech | Jobs `scheduled` |
| D2 | Receive / site access | Tech / Custody Officer | Unit on site o dinala sa lab | Mag-record ng identity, incoming condition, accessories, contact | CustodyEvent; job `ready` |
| E1 | Perform | Technician | Procedure/checklist version, reference instrument + certificate | Mag-record ng actual findings, readings, parts, outcome, evidence → submit | WorkResult v1; job `awaiting_review` |
| F1 | Technical review | Reviewer (≠ performer) | Complete evidence | Approve / return with reason | `reviewed` o `returned` |
| F2 | Document generation | System + Signatory | Reviewed result version + approved template | Draft PDF (watermarked) → issue | Document `issued`, PDF bytes + hash naka-persist |
| G1 | Return / dispatch | Custody Officer / Tech | Unit + docs | Dispatch/return event | CustodyEvent `returned` |
| G2 | Client receipt | Client Receiver (o paper evidence) | Specific units at document versions | Acknowledge / raise concern | Receipt `acknowledged` o `concern` |
| G3 | Provider job closure | Coordinator / Ops | Lahat ng obligations | Close, o close-with-exception (attributable, may reason) | Job `closed` |
| G4 | Request completion | System (derived) | Lahat ng lines/jobs closed, excepted o cancelled | — | Request `completed` (derived, hindi manual) |
| — | Hospital clinical return-to-service | **Hospital** (labas ng system) | — | Hindi ito tina-track o itinatakda ng provider | Nakasaad sa documents bilang disclaimer |

### 4.2 Independent state machines [PROP]

Hiwalay na columns at hiwalay na transitions ang bawat isa. Hindi kayang palitan ng isang dimension ang iba.

- **Service request:** `draft → submitted → in_triage ⇄ needs_clarification → scoped → (awaiting_authorization) → in_delivery → completed` · side exits: `declined` (provider, reason), `withdrawn` (client, reason), `cancelled`.
- **Quotation revision:** `draft → pending_internal_approval → issued → accepted | declined | revision_requested | expired`; ang lumang revision ay `superseded` lang kung **hindi pa accepted**. Ang accepted revision ay hindi kailanman nagbabago.
- **Service job:** `awaiting_authorization → ready_to_schedule → scheduled → in_progress → awaiting_review → reviewed → closed`, kasama ang `returned_for_correction` loop, `on_hold` (may reason: waiting_parts, waiting_client_authorization, waiting_access, unit_in_use, unit_not_found, waiting_reference_instrument), `cancelled (reason)`, `closed_with_exception (reason, actor)`.
- **Technical outcome (per result version):** depende sa method: `pass | fail | pass_with_limitation | measurements_only | not_performed`. Ang "pending" na pass ay hindi kayang i-override ang naunang reviewed fail [CONFIRMED brief §7F].
- **Controlled document:** `draft → ready_for_issue → issued → superseded | withdrawn`. Ang issued bytes ay immutable.
- **Custody (per unit):** `with_client → received_by_provider → in_provider_custody → dispatched → returned` (ang on-site work ay walang custody transfer).
- **Client receipt (per return/document set):** `not_required | pending → acknowledged | concern_raised | closed_without_receipt (exception)`.
- **Reference instrument:** `in_service | out_for_calibration | withdrawn | retired`. Ang "valid on date D" ay **computed** mula sa certificate versions, hindi naka-store na flag.
- **Financial** *(later)*: `not_invoiced → invoiced → paid | disputed`. Walang epekto sa technical states.

### 4.3 Correction loops

1. **Clarification:** Coordinator ⇄ Requester sa request. Ang bawat sagot ay naka-log, at hindi nawawala ang original text.
2. **Quotation revision:** Kapag humingi ng revision ang client, lalabas ang bagong revision. Read-only ang mga dati.
3. **Variation:** May dagdag na parts o service habang ginagawa ang job → `on_hold: waiting_client_authorization` → variation quotation → client approve → tuloy. Hindi puwedeng ma-bill o ma-perform ito nang walang authorization (maliban sa recorded emergency policy [OPEN]).
4. **Review return:** Reviewer → returned (reason) → tech gumawa ng **bagong result version**. Hindi nade-delete ang lumang version.
5. **Post-issue correction:** Gumawa ng amendment → bagong document revision → `supersedes` ang dati. Nananatiling downloadable ang dati at may markang superseded.
6. **Client concern after receipt:** Gumawa ng linked follow-up job o complaint. Hindi binubuksan o binabago ang original.

### 4.4 Failures at exceptions

| Sitwasyon | Behavior [PROP] |
| --- | --- |
| Unit in use / not found / walang access | Mananatiling bukas ang job na may reason at bagong target date. Hindi ito na-co-complete ng visit |
| Failed calibration/PM/inspection | Mananatiling `fail` ang outcome. Puwede pa ring mag-issue ng report na tapat na nagsasabing failed. Gagawa ng retest o repair recommendation (repair = bagong authorized scope) |
| Safety concern sa unit | Explicit containment record at notification sa client contact. Ospital ang magdedesisyon sa paggamit |
| Reference instrument invalid sa service date | Ire-refuse ang selection, o dadaan sa authorized exception lang [OPEN kung papayagan] |
| Reference instrument na-withdraw o out-of-tolerance | Ma-ba-block ang bagong paggamit. Gagawa ng **affected-jobs list** (lahat ng results na gumamit ng certificate window) para sa technical review |
| Backdated service entry | Iche-check laban sa certificate version na valid **noong service date**. Kailangan ng reason at reviewer attention |
| Tech na-deactivate o nawalan ng scope | Mapupunta ang open jobs sa **reassignment queue** (hindi orphan) |
| Client user na-revoke o na-transfer | Ma-re-recheck ang pending approvals/receipts. Lilipat sa ibang authorized person o escalation. Hindi nawawala ang history |
| Quotation expired | Hindi na ma-accept. Kailangan ng bagong revision |
| Walang client response (quote o receipt) | Reminder → escalation → optional attributable exception closure. **Walang auto-accept** |
| Double-click / concurrent actions | Idempotency keys + row locks: iisang issuance, iisang decision |
| Paper receipt o signed copy | Upload na may signer/date, uploader, review. Ire-reject kung soft-deleted, wrong owner o wrong version |

### 4.5 Completion boundaries (ano ang ibig sabihin ng bawat "tapos")

| Outcome | Sino | Ano ang hindi nito ibig sabihin |
| --- | --- | --- |
| Quotation accepted | Client Approver | Hindi pa nagawa ang trabaho; hindi bayad |
| Work performed | Technician | Hindi pa reviewed |
| Technical review approved | Reviewer | Hindi pa issued |
| Document issued | Signatory | Hindi "pass" kung fail ang laman; hindi pa natanggap |
| Equipment returned | Custody | Hindi pa nakumpirma ng ospital |
| Client receipt | Client Receiver | Hindi clinical release; hindi technical certification |
| Provider job closed | Coordinator/Ops | Hindi invoice/payment; hindi clinical release |
| Invoice/payment | Billing *(later)* | Walang epekto sa technical status |
| Clinical return-to-service | **Hospital** | Hindi kailanman ginagawa ng provider system |

---

## 5. Reuse / Change / New (kumpara sa lumang CMMS)

### 5.1 Reuse bilang pattern (re-implement nang malinis, hindi kopya ng buong folder) [REF→PROP]

- Monorepo `shared / backend / frontend`, Zod schemas sa `shared`, permission matrix + server-computed `allowedActions`.
- Auth: scrypt, hashed session tokens, HttpOnly/SameSite cookies, custom-header CSRF, rate limits, one-time invite/reset links (hash only, `#fragment`), forced password change, session end on disable.
- Append-only audit at history tables (DB triggers), row locks sa transitions, optimistic locking, idempotency keys.
- Attachments: content-sniffed types, private storage, random names, per-file CSP, SHA-256, soft-remove na may audit.
- Pattern ng external portal guard (company accounts na naka-block sa hospital routes). Dito, magiging **client-portal guard + per-client scoping**.
- Versioned provider submissions (corrections = bagong version), published checklist versions na naka-freeze sa job.
- P1 acceptance design: receipt-only wording, exact text + hash, paper-evidence path, exception closure, at **walang silent acceptance**.
- P4 (failed ≠ completion → retest) at P5 (calibration needs as-found/as-left + valid reference).
- PGlite/PostgreSQL dual mode, migration advisory lock, startup profile checks, Docker/Caddy, isolated restore-drill script idea.
- Email eligibility re-check bago mag-send. Notifications na generic ang title at link lang.

### 5.2 Kailangang baguhin

- **Org model baligtad:** ang provider ang home org at ang mga client ang mga tenant (org → site → dept). Ang bawat client-owned query ay dumadaan sa iisang scoping helper.
- **Alisin** ang hospital-internal authority: Biomed Head/Management approval routing, PHP approval limits, property/COA forms, condemnation/disposal, commissioning, at hospital release gate (`assertReleasable`). Hindi ito pag-aari ng provider [CONFIRMED].
- **Acceptance → Client receipt:** ang receiver ay mula sa **client authority designation** (may basis at effective dates), hindi department coverage.
- **Test equipment → Reference instruments** na may **certificate versions** at service-date validation. Hindi sapat ang "as-left OR certificate number" (aral sa F17).
- **Referral flow baligtad:** ang client ang nagre-request sa provider. Ang provider ang may-ari ng job lifecycle hanggang closure, pero hindi ng clinical release.
- **Estimate (one-off amount) → full quotation** na may revisions, lines, validity, terms at variations.
- **Cal assistant at AI layer:** hindi kasama sa build na ito [CONFIRMED].

### 5.3 Bago (wala sa lumang CMMS)

Multi-client isolation · quotation revisions at variations · contract coverage basis · multi-unit request → per-unit jobs → visit grouping · hiwalay na technical review queue · **controlled document engine** (templates + revision, numbering, draft watermark, server PDF, persisted bytes/hash, amendment/supersession, paper signed-copy path) · reference certificate versions, per-job linkage at affected-job impact · custody/handover · client authority designations · complaints/NCW · catalog review/merge queue **mula sa simula**.

### 5.4 Mga gap ng lumang CMMS na hindi dapat maulit (batay sa audit §16 at mga finding na hindi nabanggit na naayos)

Ayon sa Section 16, naayos na ang S0–S6 (authority grants, cost hiding, release gate, acceptance, traceable cal, file hash, atbp.). **Hindi pa tapos o hindi pa na-verify:**

1. Catalog `needs_review` entries na **walang review queue** (F12 partial). → Kasama ang queue sa Phase 1.
2. Role-based landing at navigation (F23, S7). → Explicit workspace per role mula Phase 1.
3. **Browser journeys, real PostgreSQL run at restore drill: "Not run."** → Gagawing acceptance gate, hindi optional.
4. Transfer habang may open job → nawawalan ng access ang original requester (F7) at deactivated technician → orphan jobs (F15). Nasa plan ang dalawa (S4) pero **hindi nabanggit sa §16 report**, kaya ituturing kong *hindi verified na naayos*. → Explicit tests 5 at 14.
5. Acceptance actor at "acting for" (F11): bahagi lang ang na-address (requester o dept head).
6. MFA at malware scanning: hindi pa implemented (security.md).
7. In-memory rate limits (F24): OK sa single instance; dapat i-document.
8. Iwasan ang docs na nagsasabing tapos na kahit plano pa lang (F28).

---

## 6. Confirmed vs Proposals vs Assumptions vs Questions

### 6.1 Confirmed (mula sa iyo / brief)
- Hiwalay na project, read-only ang `cmms`. Same tech family. Independent runtime resources.
- Isang provider, maraming client hospitals/sites na isolated.
- Ang hospital personnel ay nagre-request ng repair/PM/inspection/calibration/others. Ang provider ang humahawak ng quotation hanggang follow-up.
- Client equipment ≠ provider reference instruments.
- Multi-equipment request na may individual job results.
- Nakikita at nali-link ng technician ang **eksaktong** reference certificate.
- Controlled printable documents/PDFs: templates, numbering, revisions, issuance at supersession.
- Hiwalay ang quotation approval, technical review, issuance, client receipt, billing at clinical return-to-service.
- Isolation sa APIs, files, search, exports, notifications at documents.
- Walang hospital spending/disposal authority ang provider. Gumagana nang walang AI. Walang ISO claim o inimbentong scope/limits.

### 6.2 Proposals (akin, pending validation)
State machines sa §4.2; records sa §3; role/page matrix sa §2; derived request completion; reassignment queue; affected-job impact list; client authority designations na may effective dates; server-side PDF mula sa HTML templates (renderer TBD sa §7); ports 5174/8788 at hiwalay na cookie name `bsp_session`.

### 6.3 Assumptions (ginamit ko para tuloy-tuloy)
- **[ASSUME-1]** Kasama ang on-site **at** in-workshop (dinadala ang unit sa provider) service, kaya kailangan ng custody.
- **[ASSUME-2]** Hindi lahat ng client ay gagamit ng portal. Puwedeng mag-encode ang coordinator on-behalf, at may paper receipt path.
- **[ASSUME-3]** Ang billing/invoicing ay **wala sa first release**. PO/reference number lang bilang authorization evidence.
- **[ASSUME-4]** Ang certificate template ay **non-accredited wording** maliban kung may ma-verify na accreditation scope. Walang accreditation symbol sa v1.
- **[ASSUME-5]** Signature: authenticated in-app issuance + optional uploaded wet-signed scan. Walang cryptographic digital signature sa v1, at hindi ito ila-label na ganoon.
- **[ASSUME-6]** Maliit na provider, kaya kailangan ng combined responsibilities. No-self-review ang default, at may recorded exception kung iisa lang ang qualified.
- **[ASSUME-7]** PHP currency, VAT/fees configurable. Walang hardcoded tax rule.
- **[ASSUME-8]** Ang provider ang nag-a-activate ng hospital-nominated users (walang self-signup).

### 6.4 Questions na materyal sa disenyo
1. **Service location:** On-site lang ba, o may workshop/lab din (custody, transport, loaners)? *(Apektado ang custody module at Phase 3.)*
2. **Client portal adoption:** Inaasahan bang may portal accounts ang **lahat** ng client, o madalas ang coordinator ang mag-e-encode at paper ang receipt? *(Apektado ang priority ng portal vs. on-behalf at paper flows.)*
3. **Billing sa first release?** Technical service lang, o kasama ang invoice/payment status?
4. **Accreditation:** May verified ISO/IEC 17025 (o iba pang) scope ba ang provider na dapat lumabas sa certificate? Kung wala o hindi pa alam, non-accredited template muna.
5. **Self-review exception:** Kapag iisa lang ang qualified na tao, papayagan ba ang same-person review na may recorded exception, o laging kailangan ng pangalawang tao?
6. **Actual forms:** Puwede mo bang ibigay ang sample ng request, quotation, job sheet, service report, calibration certificate at receiving/acceptance forms (kahit redacted)? Kailangan ito bago ang Phase 4 templates.

---

## 7. Phased implementation at acceptance tests

Prinsipyo: ang usable first release ay **kumpletong journey mula request hanggang document at receipt**, kasama ang denied actions at corrections. Hindi ito sinusukat sa dami ng menu pages [CONFIRMED brief §13].

| Phase | Deliverable | Exit / acceptance tests (brief §14 numbers + bago) |
| --- | --- | --- |
| **0 — Validate** (ngayon) | Itong analysis; sagot sa §6.4; sample forms; policy defaults draft | Na-review mo; na-label ang open decisions |
| **1 — Foundation** | Scaffold workspaces; `.env.example`; independent ports/cookie/DB/uploads; auth, invites, CSRF; client org/site/dept; client authority designations; client equipment vs reference instruments; catalog + review/merge queue; audit; scoped query helper; fresh fictional fixtures (1 provider, ≥2 hospitals, multi-site); role landing pages | #1, #2 (lists/IDs/search/files), #3, #5 (self-grant), #7, #39, #40; **bago:** N1 Hospital A admin ay hindi makakapag-nominate sa Hospital B; N2 ang deactivated user ay nawawalan agad ng session |
| **2 — Request → Authorization** | Requests (portal + on-behalf), clarification, multi-unit lines, quotations + immutable revisions, internal pricing approval (configurable), client accept/decline/revise, contract basis, variations, expiry | #4, #6, #8 (line→job generation), #9, #10, #11, #36, #37 (approval) |
| **3 — Technical delivery** | Visits/batches, assignment + reassignment queue, custody, procedure/checklist versions, job workspace, reference instrument picker + **certificate viewer**, service-date validation, failed/hold handling, affected-job impact | #12–#22, #37 (assignment); **bago:** N3 ang deactivated tech ay napupunta sa reassignment queue; N4 ang site transfer ng unit ay hindi nag-aalis ng access ng original requester sa open request |
| **4 — Review → Receipt** | Review queue, returns; document engine (templates, numbering, draft watermark, server PDF, persisted bytes/hash, supersession); client downloads; return/receipt (in-app + paper); concerns/complaints; job closure + exceptions; no-response escalation | #23–#35, #37 (issuance/receipt), #38 |
| **5 — Operational readiness** | Reports/metrics, recurring contract services, quality follow-up, PostgreSQL migration on copy, **isolated restore drill (DB + files + key)**, security review, Playwright full journeys, UAT | #41, #42; buong Playwright journey ng Hospital A na may 10 units; denied-action suite; side-by-side run kasama ang lumang CMMS |
| Later | Billing, stock, advanced scheduling, loaners, multi-provider, offline, **AI (hiwalay na discussion)** | — |

Test policy: unit tests (Vitest) sa shared rules (state transitions, arithmetic, date validity); API tests (PGlite) **sa bawat route para sa cross-client denial**; Playwright journeys bawat phase. Kailangan din ng smoke test na **nag-i-start ng packaged entrypoint** (aral sa F1: na-pass ang tests habang sira ang `main.ts`).

PDF renderer: **[OPEN technical]**. Kandidato ang HTML templates + headless Chromium (nasa toolchain na ang Playwright) kumpara sa programmatic library. Kailangang i-check ang pagination at continuation tables, fonts, licensing, Docker image size at runtime. Magde-desisyon sa simula ng Phase 4 gamit ang maliit na spike.

### Resource isolation (Phase 1) [PROP]

| Resource | Lumang CMMS | Bagong project |
| --- | --- | --- |
| Web / API port | 5173 / 8787 | 5174 / 8788 |
| Local DB | `backend/data/*.db.gz` sa `cmms` | `cmms_service_provider/backend/data/provider-demo.db.gz` |
| Cookie | existing | `bsp_session` (kailangang iba dahil hindi ina-isolate ng port ang localhost cookies) |
| Secrets | existing | bagong generated, `BSP_SECRETS_KEY` |
| Compose project / volumes | existing | `bsp` + sariling volumes; walang published PostgreSQL port; i-check ang 80/443 conflict |

---

## 8. Provider forms at policy decisions na kailangan pa

**Actual forms (samples, puwedeng redacted):**
1. Service request / job request form
2. Quotation (kasama ang terms, validity, exclusions) at revision practice
3. Job order / service worksheet
4. Receiving / pull-out / delivery (handover) slip, kasama ang accessories at condition
5. PM / inspection report per equipment type
6. Repair service report
7. Calibration certificate / report (layout, measurement table, decision statement, signatories)
8. Client acceptance / completion form
9. Reference instrument list + sample external calibration certificate (para malaman ang fields)

**Policy decisions:**
1. Sino sa provider ang puwedeng mag-approve ng quotation pricing at discounts (may threshold ba)?
2. Client authorization: ano ang tinatanggap na ebidensya (in-app accept, PO number, signed quotation scan)? Sino ang nagde-designate ng client approver/receiver, at kailangan ba ng effective dates?
3. Emergency, warranty at contract-covered work: puwede bang magsimula bago ang written authorization? Ano ang recorded basis?
4. Technical review: sino ang qualified per service/category; self-review exception rule.
5. Signatory list at scope per document type. Signature method (in-app, wet-signed scan, image).
6. Document numbering format bawat document type; amendment/supersession wording.
7. Decision rules at tolerances: **galing sa approved methods ng provider**. Hindi ko ito iimbentuhin. Paano kung measurements-only ang method?
8. Reference instruments: provider-assigned interval vs certificate-stated validity; ano ang gagawin kapag out-of-tolerance (containment, affected-job review, client notification).
9. Anong reference evidence ang ibinabahagi sa client (certificate number lang o buong file)?
10. Client receipt: required ba sa lahat ng service types o sa returned units at documents lang? Ilang araw bago ang reminder at escalation? Sino ang puwedeng mag-close-without-receipt?
11. Custody: transport responsibility, accessories checklist, paano ang unit na hindi kinuha.
12. Complaints/NCW process owner at timelines.
13. Retention ng records at paper originals; data privacy (staff names lang, walang patient data); hosting at backup ownership.
14. Accreditation: verified scope, permitted symbols at wording (kung mayroon).

---

## 9. AI

Wala sa scope na ito [CONFIRMED]. Lahat ng forms, arithmetic, authorization, reminders, document generation at isolation ay deterministic code. Pag-uusapan ang AI nang hiwalay pagkatapos ma-validate ang core workflow, gamit ang problem-first approach (anong user task ang hindi kayang lutasin ng rules lang).
