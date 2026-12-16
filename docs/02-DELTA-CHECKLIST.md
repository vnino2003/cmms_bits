# Delta checklist vs. updated handoff (6 Dec 2026)

Ikinumpara ito sa updated [PROJECT_BRIEF.md](../PROJECT_BRIEF.md), Sections 0, 7, 14 at 17. Lahat ng "Existing" ay may file o test na ebidensya; tingnan ang "Evidence" column. Ang status ay galing sa aktuwal na code, hindi sa plano.

Mga label: **Existing** = gumagana at may test · **Partial** = may bahagi pero kulang · **Missing** = wala pa · **Open** = desisyon ng provider/client, hindi iimbentuhin.

## A. Mga bagong requirement (Section 0 at 17)

| # | Requirement | Status | Evidence (kasalukuyan) | Gap | Next action | Validation |
| --- | --- | --- | --- | --- | --- | --- |
| 0.1 | Huwag gumawa ng duplicate marketing website | **Existing** (sa pamamagitan ng hindi paggawa) | Walang marketing pages sa `frontend/src/views/`; login lang ang public route (`frontend/src/router.ts`) | — | Panatilihin. Ang public area ay magkakaroon lang ng Inquiry, Apply, Login at Confirmation | Scenario 52: walang file sa labas ng folder na ito ang nabago |
| 0.2 | Public Request a Quote / Service Inquiry sa bagong app; automatic na papasok sa provider inbox; may reference at confirmation; walang re-encoding | **Existing (ginawa 7 Dis 2026)** — `/inquiry`, `/submitted`, Web inquiries inbox, convert (`backend/src/modules/intake.ts`, `migrations/002_public_intake.sql`); tests sa `intake-and-documents.test.ts` at e2e #3. Ang sumunod na column ay ang dating evidence: | Walang `inquir*` module sa `backend/src/modules/`. Lahat ng route maliban sa `/auth` at `/health` ay naka-likod sa session guard (`backend/src/app.ts:62-69`) | Walang public endpoint, table, inbox o page | Bagong `inquiries` + `inquiry_lines` + public `POST /public/inquiries`, provider Inbox page, confirmation page | Scenarios 43, 44, 48 |
| 0.3 | Puwedeng mag-inquire nang walang account; optional account application; i-verify bago bigyan ng access | **Existing (ginawa 7 Dis 2026)** — `/apply`, Access applications queue (verify/clarify/reject/approve), link sa inquiry ng parehong e-mail. Dating evidence: | Ang login page ay nagsasabing "There is no self-registration" (`frontend/src/views/LoginView.vue:38`). May *client-admin nomination* na (`POST /portal/nominations`, inactive hanggang i-verify ng provider) pero para lang sa existing client | Walang application form at verification queue | Bagong `account_applications` table at state machine (submitted → awaiting_verification → clarification → approved/rejected) | Scenarios 45, 46 |
| 0.4 | Existing client: request sa sariling portal na naka-prefill ang site at equipment | **Existing** | `frontend/src/views/RequestNewView.vue` (requester sites at equipment ng site lang); server check sa `backend/src/modules/requests.ts:172-182` at `validateLines` | — | — | `isolation-and-authority.test.ts`: "cannot submit a request with another client's unit or site" |
| 0.5 | May link ang existing website papunta sa inquiry/portal | **Open** (owner approval) | Walang ginawa sa corporate site | Kailangan ng approval ng owner ng website | Magbibigay lang ng stable URL (`/inquiry`, `/apply`); hindi ikokonekta | — |
| 0.6 | Isang provider, maraming isolated client; walang hiwalay na deployment kada hospital | **Existing** | `scopeClause`, `assertInScope` (`backend/src/core/access.ts`); site restriction ng authorities | — | — | `isolation-and-authority.test.ts` (16 tests) |
| 0.7 | Internal sa provider ang work orders; nakikita lang ng hospital ang pinapayagang progress at released outputs | **Existing** — na-trim na ang job list/detail at visits payload para sa client (test sa `intake-and-documents.test.ts`). Dating evidence: | Para sa client: `results: []`, `client_visible` events lang, walang internal notes o draft (`backend/src/modules/jobs.ts` GET `/:id`); test na "client users never reach provider-only data" | Ibinabalik pa ng API ang `assignee_name` at ang buong `visits.*` row sa client (hindi ipinapakita ng UI) | I-trim ang client payload ng job list at visits | Bagong assertion sa isolation test |
| 0.8 | Isang request, maraming unit at service job; puwedeng hiwalay ang PM at calibration ng iisang unit | **Existing** | Isang job kada request line (`createJobsForLines`); 10-pump journey test | — | — | `journey.test.ts` (scenario 8) |
| 0.9 | Ang failed calibration ay gagawa ng follow-up need, hindi automatic na paid repair | **Existing**, may test na (scenario 49) | Pagka-review ng fail: nadadagdag ang **pending** na repair line na kailangan pang i-authorize (`jobs.ts` review handler; `journey.test.ts:78`) | Walang test na tahasang nagpapakitang walang job o billing na nalilikha hangga't walang quotation o contract | Magdagdag ng test (scenario 49): walang job, walang billing record; tinatanggihan ng contract na hindi sakop ang repair | Scenario 49 |
| 0.10 | Ang mga dokumento ay galing sa app at naka-link sa eksaktong version | **Existing**; may Service Request PDF at Job Order/Worksheet PDF na (`backend/src/core/printouts.ts`) | `backend/src/core/documents.ts` (template key/rev, number, SHA-256, DRAFT watermark, supersession); ang receipt ay naka-bind sa document ids at hash | Wala pang PDF ng service request/inquiry at ng job order/worksheet (Section 17D) | Idagdag ang Service Request PDF (galing sa stored request) at Job Order/Worksheet (internal) | Unit tests sa PDF build at scenario 26 |
| 0.11 | Electronic acknowledgment AT physical sign + upload; walang pekeng signature | **Existing** | `POST /receipts/:id/acknowledge` (exact docs) at `record-paper` (active file ng receipt na ito, designated receiver, dates); `form.pdf` | — | — | `journey.test.ts` paper path; e2e receipt |
| 0.12 | Itugma sa official services: repair, PM, calibration/testing, inspection; hiwalay na workflow ang commissioning, training at consultancy | **Partial** | `SERVICE_TYPES` = repair, pm, inspection, calibration, other (`shared/src/domain.ts`). Ang PM ay naglalabas ng service report, hindi calibration certificate (`jobDocKind`, `documents.ts:77`) | Kailangan ng equipment ang `other`; walang training/project workflow | **Later phase** kapag na-confirm (Section 17C #10). Sa ngayon, hindi ipapakita ang "other" bilang training | Scenarios 50, 51 |
| 0.13 | Parehong stack; hiwalay na runtime | **Existing** | Ports 5174/8788, `bsp_session`, sariling DB at uploads; `startupBlockers` | Hindi pa nasusubok ang sabay na pagtakbo ng dalawang app | Sabay na run check (scenario 39) | Scenario 39 |

## B. Section 7 workflows

| Workflow | Status | Evidence | Gap |
| --- | --- | --- | --- |
| A. Client onboarding at equipment | **Partial** | Clients, sites, departments, authorities na may basis at dates, nominations, catalog review/merge (`clients.ts`, `equipment.ts`, `CatalogReviewView.vue`) | Walang onboarding mula sa account application o inquiry (tingnan ang 0.3); walang bulk equipment import |
| B. Hospital request (portal, on-behalf, unknown equipment) | **Existing** para sa portal at on-behalf; **Missing** para sa public inquiry | `requests.ts`, journey test "phone request" | Public inquiry, application at pag-link ng inquiry → client → request (scenario 46) |
| C. Quotation at authorization | **Existing** | Revisions, internal approval, issue PDF, client decision na may `confirm_total_cents`, PO evidence, variation, contract coverage | — |
| D. Schedule, assign, receive | **Existing** | Visits (napapanatili ang orihinal na petsa), assign na may competency check, hold reasons, reassignment queue, custody slips | **Naayos ngayon:** ang "visit moved" notification ay papunta sa `/visits`, na dati ay hindi nakikita ng hospital. Ngayon ay nakikita na ng client ang "Agreed visits" (scoped) |
| E. Perform service | **Existing** | WorkForm: procedure/checklist version, readings, parts, exact reference certificate na sinusuri sa service date | — |
| F. Review at issuance | **Existing** | Bawal ang self-review, signatory scope, amendment/supersession, isang issuance lang kahit sabay | — |
| G. Return, receipt, closure, concerns | **Existing** | Receipt, reminders at escalation, exception closure, concern → complaint → follow-up line | — |
| H. Provider tools | **Existing** | Instrument certificates, invalidation → listahan ng affected jobs | Recurring contract scheduling: **Missing** (later phase) |

## C. Section 14 acceptance scenarios

| Scenarios | Status | Evidence |
| --- | --- | --- |
| 1–3, 29 (isolation: lists, IDs, search, files, docs, site) | Existing | `isolation-and-authority.test.ts` |
| 1 (QR) at 2 (exports) | N/A pa | Wala pang QR route at export feature, kaya walang ma-leak. Kailangan ng test kapag idinagdag |
| 4, 5, 9, 10, 11, 14, 24, 25, 32, 37 | Existing | `isolation-and-authority.test.ts` |
| 6, 8, 13, 15–17, 23, 26, 28, 30, 31, 33, 35, 36 | Existing | `journey.test.ts` |
| 7, 18–22, 34 | Existing | `references-and-records.test.ts` |
| 12 (notify on schedule change) | Existing | Inayos at tinest ngayon (visit test) |
| 27 (long tables/page breaks) | Existing | 80-line na request PDF at 150-row table ay lumalampas sa isang page (`intake-and-documents.test.ts`) |
| 38 (email eligibility) | Partial | In-app lang; nire-recheck ang eligibility sa pagbasa. Walang email |
| 39 (sabay na run kasama ang CMMS) | Not verified | — |
| 40 (typecheck/test/build/packaged start) | Existing | `npm run typecheck`, `npm test`, `npm run build`, `npm run smoke` |
| 41 (totoong PostgreSQL + restore) | Existing (7 Dis 2026) | Sa throw-away na PostgreSQL 17.12 container: 39/39 backend tests (`BSP_TEST_DATABASE_URL`), 3/3 e2e (`BSP_E2E_DATABASE_URL`). Sa `pg_dump`/`pg_restore`, tugma ang counts, hashes at 14 triggers; tumakbo ang built server sa restored DB. Tinanggal na ang container. Hindi pa nasusubok ang staging server ng provider |
| 42 (UAT na may actual samples) | Open | Walang ibinigay na sample forms ang provider |
| 43–48 (inquiry at application) | Existing | `intake-and-documents.test.ts` (idempotent submit, walang ibinabalik na data, honeypot/timing/files, rate limits, convert na walang retyping, approval na may verification, walang auto-link, link ng inquiry ng parehong tao) at e2e #3 |
| 49 (walang silent extra charge pagkatapos ng fail) | Existing | Pending repair line lang; walang job, walang billing record; tinatanggihan ng PM contract (`intake-and-documents.test.ts`) |
| 50 (walang calibration certificate ang PM) | Existing | PM job → `service_report` (`intake-and-documents.test.ts`) |
| 51 (training ≠ calibration) | Partial | Walang training workflow; nangangailangan ng equipment ang `other` |
| 52 (hindi nagagalaw ang corporate site) | Existing | Walang integration |

## D. Proposed design ng bagong scope (inaprubahan; ipinatupad 7 Dis 2026)

Mga pagkakaiba sa aktuwal na implementasyon: ang confirmation page ay `/submitted`; ang inquiry statuses ay `new → in_review → clarification → converted / closed`; ang approval ay gumagawa ng **active** na user na may temporary password (kailangang palitan sa unang sign-in); at ang "quote without account" ay gumagamit ng client contact na walang portal access (`portal_access: false`) na ang approver designation ang binabanggit kapag nire-record ang PO. Hindi pa rin ginagawa ang #7 (kailangan ng hiwalay na pahintulot).

1. **Public area (walang login):** `/inquiry`, `/apply`, `/inquiry/submitted` at login. Minimal na pagkakakilanlan ng app at isang configurable na link pabalik sa corporate site (`settings.corporate_site_url`, blangko by default). Walang logo o accreditation mark.
2. **`inquiries` table.** Hiwalay sa `service_requests` dahil wala pang verified client:
   - organization name, site/address, contact name, position, email, phone, preferred location/date at message
   - mga line: service type at equipment (description, brand, model, serial, qty)
   - mga attachment
   - status: `new → triaged → clarification → quoted / converted / closed`
   - non-enumerable reference (random, hal. `INQ-7KQ2-M9XD`) at idempotency key
3. **Mga proteksyon sa public endpoint:**
   - CSRF header, Zod validation at size limits
   - honeypot field at minimum fill-time
   - per-IP at per-email rate limit
   - attachments: PDF/JPG/PNG lang, max 3 × 10 MB, `untrusted` ang marka, at hindi nakikita ng sinuman maliban sa provider staff
   - walang ibinabalik na data maliban sa reference
   - **walang email na ipapadala** (wala pang email channel, at kailangan ng authorization)
4. **Provider Inbox (coordinator):** listahan at detalye ng mga inquiry. Ang mga aksyon:
   - **Convert to request** para sa isang verified client: gagamitin ang existing client/site/equipment o irerehistro ito, at awtomatikong kokopyahin ang mga line, kaya walang retyping. Ang bagong request ay may `origin = web_inquiry`, `inquiry_id`, at ang orihinal na contact at channel.
   - **Quote without account:** ida-draft ang quotation mula sa na-convert na request.
   - Mag-record ng clarification o isara nang may reason.
5. **`account_applications`:** organization, site, applicant, position, designation basis, hinihinging authority kinds at optional na evidence file.
   - Ang provider queue ay may tatlong aksyon: **verify** (match sa existing client o gumawa ng bago, may verification note), **clarify** at **reject** (may reason).
   - Ang approval ay gagawa ng *inactive* na user at authorities (parehong path ng nominations), tapos ng temporary password o activation.
   - Hindi kailanman nagli-link nang automatic batay sa domain o pangalan.
6. **Mga fix sa authorized scope na kasama sa batch na ito:**
   - i-trim ang client payloads (0.7)
   - test para sa scenario 49 at 50
   - Service Request PDF at Job Order/Worksheet PDF (0.10)
   - test ng long-table PDF (scenario 27)
7. **Mga hiwalay na follow-up na kailangan ng pahintulot:**
   - totoong PostgreSQL test sa Docker (scenario 41; magda-download ng `postgres:17` image)
   - training/commissioning workflows (kapag na-confirm ang forms)
