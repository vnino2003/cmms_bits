# 31 — Equipment QR labels, scanning and the phone experience

Status: implemented (provider staff app). The six roles, the service checklists, service-specific inputs, instrument
records, the signed Service Sheet, review/issuance, document delivery and closure rules are unchanged. The frozen
integration-v1 contract and the hospital project are untouched (the hospital app was only read, as a reference).
Nothing here is offline or a PWA.

## 1. Label identity

* A registered client unit gets a permanent **label code**: 8 characters, Crockford base32 (no I, L, O, U), shown as
  `EQ K7M2-Q9XA`. It identifies the **physical unit**, not a job: every job on the unit, past and future, is found
  through it.
* It is stored on `client_equipment.label_code` (migration 023, unique), issued once when the office first opens the
  unit's label (or prints it), and **never changed by ordinary edits** (site, department, asset tag, status).
* The QR holds only `BITS1:EQ:<code>`. It contains no link, no credential, no client name and no technical result. The
  printed text shows the provider name, the code, manufacturer + model, serial number, the client's asset tag if any,
  and "Service ID · scan in the BITS app".

## 2. Printing

* **Individual:** on the unit's page (QR label section), with an on-screen preview and a choice between a single
  50 × 30 mm label (label printer) or a slot on an A4 sheet of 24 (63.5 × 33.9 mm).
* **Batch:** Client equipment → **Print QR labels…** → pick units (checkboxes on desktop and phone) → Print labels.
  Inactive units are refused.
* **Print preview** returns the PDF and records nothing. A real print records each unit, batch, layout, person and
  time (`equipment_label_prints`) and is audited.
* **Controlled reprint:** a unit printed before is a reprint and needs a reason (≥ 5 characters, one reason per batch).
  The reason is shown in the unit's print history.
* Every screen that prints reminds: attach provider labels only with the hospital's permission, and never over the
  manufacturer's or the hospital's own labels.
* Printing is limited to office roles (coordinator / manager); technicians do not print.

## 3. Identifiers already on the unit

The office can map a hospital QR, a hospital asset sticker, a manufacturer UDI or another identifier to the unit
(`equipment_external_ids`).

* Only the exact text is matched; it is unique per client.
* A BITS code cannot be mapped as "external".
* Removal keeps the row (`removed_at`).
* A scanned hospital code is never assumed to be ours and never opened as a link.

## 4. Scan lookup (`POST /scan/resolve`)

* Accepts the scanned or typed text (`via: camera | typed`) and an optional `job_id`.
* Order: our label (QR payload or the typed code, case-insensitive, with or without "EQ" and the dash); otherwise a
  mapped identifier (exact); typed only, a serial number or asset tag.
* Applies the session, the client scope and **job access**: a technician resolves only units of their own jobs. For
  any other code, they get the same answer as an unknown code ("does not match a unit in your jobs"), with no unit
  details.
* **Answer, one unit:** its identity, plus the open jobs the viewer may open.
  * One job: a big "Open JOB-… · service" button.
  * Several jobs: each told apart by number, request, service, place, life stage and visit date.
  * None: an accurate message.
* **Answer, several units** (a typed serial shared by two clients' units): choose one.
* **Answer, none:** unknown code, or a link from another system ("It was not opened").
* **Inside a job:** the answer says match or mismatch.
  * The technician's check is noted as a job event (`unit_scan_matched` / `unit_scan_mismatch`, not client-visible).
  * **Nothing else changes:** no start, no equipment switch, no result, no completion.

## 5. Scanner (staff app)

* **Library:** `qr-scanner` 1.4.2 (MIT, decoding in a web worker; same as the hospital app). Labels are made with
  `qrcode` 1.5.4 (MIT) on the server.
* **States:**
  * start on request ("Scan with the camera");
  * "Starting the camera…";
  * scanning (reads by itself, ignores the same code held in view);
  * **permission refused**;
  * **no camera**;
  * **not a secure (https) address**;
  * **camera could not start**.
  Each one says what to do, and the typed fallback (code, serial or asset tag) is always on screen.
* **Where:**
  * `/scan` ("Scan or find a unit"), in the technician's bottom bar and in the coordinator's and manager's menus;
  * **Scan to confirm** on a technician's job (a dialog that starts the camera);
  * the unit's page (label and mapped identifiers).

## 6. Phone and tablet navigation

Below the desktop breakpoint, every role gets a **bottom bar** of at most four frequent places plus **More**, which
opens the full menu as before:

| Role | Bottom bar |
|---|---|
| Technician | Today · My jobs · **Scan** (highlighted) · Sheets · More |
| Service coordinator | Today · Requests · Schedule · Jobs · More |
| Service manager | Today · Jobs · Completion · Approvals · More |
| Technical reviewer | Today · Review · Checklists · More |
| Authorized signatory | Today · Issue · Documents · More |
| System admin | Today · Staff · Settings · Audit · More |

* The bar respects the safe area (`env(safe-area-inset-bottom)`), marks the current place, keeps 52 px touch targets,
  and pages get extra bottom space so nothing ends under it.
* On a job's **work form**, the form's own sticky save/submit bar owns the bottom edge and the bottom bar steps aside
  (`pageContext.ownsBottom`). The two never stack or hide fields, messages, uploads or Submit.
* Desktop keeps the sidebar and top bar only; the bottom bar is hidden at the desktop size.

## 7. Showcase (`npm run showcase:qr-demo -w backend`)

* AM27Q01–04 labelled in one A4 batch; AM27Q02 reprinted once with a reason.
* AM27Q01 has two open jobs for tech1 (calibration and electrical safety), so a scan lists both. AM27Q02 has one, so a
  scan offers "Open job".
* AM27Q03 has only a tech2 job: tech1's scan says it is not among their jobs.
* AM27Q04 has the hospital's QR `SCGH-BME:IP-704` mapped.
* Inside the AM27Q02 job, tech1 scanned AM27Q01 first (mismatch noted), then the right unit.
* Unknown code to try: `BITS1:EQ:ZZZZZZZZ`.

## 8. Limits

* Live camera scanning could not be tested here: this environment's headless browser has no camera, and its fake
  camera device is not supported. Label QR codes were decoded from their images with the same decoder the app uses
  (a static decode, not proof of live scanning). The camera states shown to users were checked for the no-camera case.
* The camera needs a secure address (https, or localhost during development); on plain http the scanner explains this
  and offers typing.
* No offline mode; nothing is cached for use without a connection.

## 9. Technician work page and Today (2026-12-11)

* **The job opens on a brief.** The card shows:
  * what to do (the office's scope);
  * the unit as on its labels: model, serial, asset tag, location, client, visit, checklist;
  * the instructions;
  * **Start work** (or **Continue: …**) inside the card. On a 390 × 844 phone the button sits at about 490 px, with no
    scrolling.
* **Steps are a compact grid** (2 columns on phones, 3 wider) of tiles with number, title and status. One step opens
  at a time, as before.
* **Signed service sheet is a step** of the work (on-site, standalone jobs). The technician uploads the signed copy
  there before Result and submit. The submit gate and the server check are unchanged.
* **Less frequent actions** (hold, more work found, reassignment) sit folded under "Something stopping the work?",
  below the scan-to-confirm line.
* **The office prepares and prints the sheet before the visit.**
  * Technicians no longer see Prepare/Print or a Service completion page (removed from their menu and bottom bar).
  * Their "Service sheets to get signed" items open the job's sheet step.
  * The server still allows the assignee to prepare a sheet (unchanged API); only the prompts and buttons are removed.
* **Today:** "Next up" is one compact row (unit, service, serial, place + Open/Continue/Correct) instead of a large
  card.
* **New notifications** that arrive while someone works show as a toast ("New notification", with Open). Up to 2 are
  shown one by one; 3 or more are grouped with "See all". The bell is checked every 30 s.
* The LAN self-signed certificate was removed. `npm run showcase:lan` (plain http on the PC's Wi-Fi address) remains
  for phones on the same network; the camera works only on https or localhost.

## 10. Shared Service Sheet and office preparation (2026-12-11)

* **One paper for work done together.**
  * The office (coordinator / manager) prepares one sheet for several jobs of **one request, one site and one visit**
    (jobs with no visit yet count as one group).
  * Jobs of another visit are listed but cannot be added. The server refuses mixed visits ("prepare one sheet per
    visit").
  * The candidate list shows each job's technician, visit and existing sheet, and picks the same-visit jobs that still
    need one.
  * The paper lists each job, unit and scope. The client signs only for the jobs listed.
* **Upload once.**
  * Any technician assigned to an included job uploads the signed copy; the coordinator is the backup and states how it
    arrived.
  * It counts for every included job. A second upload of the same paper while one is waiting is refused (no
    duplicates).
  * A technician with no job on the paper cannot open it or upload a file to it. Job pages stay limited to each
    technician's own jobs.
  * The signed paper shows the other jobs' numbers and units, as the printed paper does.
* **Each job continues on its own.** One Service manager review accepts the paper for all listed jobs; technical
  review, report issue, delivery and closure stay per job. Nothing is closed by the shared paper.
* **Readiness.**
  * Assigned on-site jobs before the visit appear in the coordinator's "Service sheets to prepare".
  * With no sheet, the technician's "Signed service sheet" step says "No service sheet prepared yet — the office
    prepares and prints it"; the server message says the same.
  * The technician sees "Your sheet SS-…" (with the jobs it covers) and the upload control, and "View sheet" rather
    than Print.
* **Prerequisites (unchanged, now explained):**
  * the signer must be a contact of this client designated to receive for the site on the signed date (only those in
    force today are offered; with none, staff are told to record the designation, or a technician to ask the
    coordinator);
  * the signed date is not in the future and not before the sheet was prepared;
  * the file must be uploaded to that exact sheet (an ordinary job attachment is refused);
  * a returned identical scan is refused.
* **Showcase:** `npm run showcase:sheet-prep -w backend` is idempotent; sheets and signatures are dated today and
  nothing historical is re-dated. Backup: `backend/data/backup-2026-12-11-before-sheet-prep/`. It adds:
  * a shared sheet SS-2026-00012 for SV22K01–05 (tech1, Annex Clinic), not uploaded;
  * separate sheets for VIS-2026-00003 (AM23R06) and VIS-2026-00006 (AM23R09);
  * a single sheet for PM9-A-0005;
  * IPA-0008 uploaded and awaiting review;
  * IPA-0009 returned for correction;
  * left unprepared on purpose: IPA-0010, PM9-A-0003 (tech2) and AM27Q01/02 (for the coordinator).
* **Technician job page:** the steps are the earlier stacked list again, under one line of progress
  ("Your steps ▬▬▬ 1/7 done"); the job card keeps the equipment details and the Start/Continue button.
