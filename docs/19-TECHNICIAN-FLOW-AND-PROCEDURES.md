# 19. Technician flow, procedures and instruments

> **Superseded in part by docs/21.** Procedures are now called **service checklists** on screen; the Technical reviewer (not the Service manager) writes and publishes them, and the office attaches one before work can start.

Follows docs/18 (four roles). This note records what changed after the technician walkthrough. Field-service
apps in practice (Salesforce Field Service, Dynamics 365 Field Service, ServiceTitan, MaintainX) were the
reference. In those apps the office dispatches the work order together with its checklist, and the
technician gets a short "today" list and works one step at a time.

## 1. What was wrong

- The technician chose the procedure (worklist) on site. In practice the office decides the worklist when it
  scopes the work, and the technician follows it.
- The work page flagged "No reference instrument chosen" for every service. Certified reference instruments
  are a calibration and electrical-safety matter (traceability). PM, inspection and repair do not need them.
- The work page was one long form with nine sections, and the job list used big cards with a button each.
  Both felt scattered on a phone.

## 2. The procedure is decided on the request

- `procedures.equipment_category` (migration 011): a procedure may be written for one equipment category
  (catalog `models.category`). An empty value means any unit of that service type.
- `request_lines.procedure_id` (migration 011). On the request page each pending line shows the procedure.
  It is **automatic** when exactly one procedure fits: first one written for the unit's category, otherwise
  one for any unit. The coordinator can choose another one (`PUT /requests/:id/lines/:lid/procedure`, needs
  `requests.manage`, audited).
- **Confirm scope** fills in the automatic procedure for every line. It refuses, listing the lines, when
  several procedures fit and none was chosen, or when a calibration line has no procedure at all.
- The job is created with the line's procedure, or the one obvious procedure.
- `POST /jobs/:id/procedure` now needs `jobs.assign` (coordinator or Service manager). It works only until
  the result is submitted, and it is audited (`job.procedure_set`). The technician gets 403.
- A submitted result must use the job's procedure. Another `procedure_id` gets 422.
- A new revision of a procedure moves lines and jobs that have **not started** to the new revision. Work that
  has started keeps the revision it used.
- A wrong procedure noticed on site goes through "Something stopping the work? → Put the job on hold →
  Other" with a note. The office then corrects it on the job.

## 3. Instruments only where they belong

- Calibration and electrical safety have a "Reference instruments" step. It can be done before starting,
  and the service date is set there because certificates are checked for that date. The server rule is
  unchanged: calibration needs at least one reference with a certificate valid on the service date.
- PM, inspection and repair have no instruments step. In Measurements (optional for these services) a link,
  "Used a test instrument? Add it", records one when it was used.
- Uncertainty, environment and decision rule are shown only for calibration and electrical safety. The
  decision rule is still filled in from the procedure.

## 4. Technician job page: a list of steps

- A job card at the top shows the unit, where it is, the visit, the procedure (read-only, "set by the
  office") and the complaint.
- "Before you start" / "Your steps" is a list with a tick, a number or a warning for each step and one line
  of status. The steps are: Reference instruments (calibration and electrical safety only) → Checklist (when
  the procedure has one) → Measurements → Findings, work and parts → Check after the work (repair and PM) →
  Photos and files → Result and submit.
- One step is open at a time (`?step=…`). The job shrinks to one line, and there are "All steps" and "Next: …"
  buttons. The phone's Back button returns to the list. The page stays mounted between steps
  (`meta.keepOnQuery`), so nothing typed is lost.
- The large button reads "Start work" before starting. After that it reads "Continue: <first open step>", and
  "Review and submit" when nothing is left.
- Hold and "found more work" sit under the steps, as "Something stopping the work?". Office sections
  (history, results, closure, summary) are not shown while working.
- Saving is unchanged: it goes to the server automatically, a dot and a line show the honest state, and
  nothing is kept offline.

## 5. Technician home and job list

- **Next up** shows the one job to do now (returned for correction first, then in progress, then today's),
  with a single large button.
- The groups are: Needs correction · Today · Coming up · Date not agreed yet · On hold. On the jobs page,
  "Submitted and finished" is collapsed at the end.
- Each row is compact, with no button per row. It shows the day tile, service, unit, site · department ·
  serial, and one plain line on what happens next.
- Office queues are no longer repeated on the technician's home.

## 6. Other roles

- Service manager / coordinator job page:
  - "Procedure the technician follows", with "Change procedure", is in Current step.
  - "Close job" appears only once the result is reviewed. Before that the section is "End the job early"
    (exception close or cancel).
  - The assign field shows "Reassign (now: …)".
- Procedures page: an "Equipment category" field, and a "For" column.
- Request next step: "…check the procedure for each line and confirm the scope".

Not changed: permissions per role, integration-v1 (checksum unchanged), server validation rules.
