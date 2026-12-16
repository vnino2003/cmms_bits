# 24. Service-aware work orders and instrument suitability

The technician's work order keeps one layout: steps, one open at a time, made for a phone. Its content now follows
the service. A single **service profile** per service type (`shared/src/services.ts`) drives three things, so they
cannot disagree:

- the technician's screen;
- the server's checks on submit;
- the generated report.

## What each service asks for

| Service | Emphasis | Measurements | Instruments |
|---|---|---|---|
| Preventive maintenance | Checklist, condition found, maintenance performed, parts replaced, check after the work | Optional: simple checks (value, unit, any limit) | Only when something was measured with one |
| Repair | Reported fault (shown), diagnosis / findings, corrective work, parts fitted, check after the work, limitations | Optional checks | Only when used |
| Inspection | Assigned checks, observations, recommendations | Only those the checks call for | Only when used |
| Calibration | Measurement points: setting, as found, as left, limit, uncertainty, the reference used for each point, result, decision rule, accreditation item | Required | Required, one per point |
| Electrical safety test | Each test: measured value, unit, limit, analyzer used, result, decision rule | Required | Required, one per test |
| Diagnosis / assessment (docs/23) | Findings, checks performed, conclusion, recommended work, parts needed, limitations; never "repaired" | Optional checks | Only when used |

How the three kinds of measurement are recorded:

- **Simple check** (PM, repair, inspection, assessment): no setting, no as-left value and no uncertainty. Its
  assessment reads "Within limit / Outside limit / Not judged".
- **Calibration point**: setting, as found, as left, uncertainty. Result is Pass / Fail / N/A.
- **Safety test**: measured value against its limit. Result is Pass / Fail / N/A.

The same distinction applies across the interface and the server:

- **Required:** a template point marked required must be measured, or marked N/A with the reason.
- **Optional:** an optional point left empty is simply not recorded.
- **Not applicable:** N/A without a value always needs the reason. A Pass or Fail judgement needs the limit it is
  judged against (otherwise choose N/A).

Nothing is preselected:

- no result;
- no outcome;
- no instrument the technician did not tick.

## Service checklists carry measurement points

A checklist template (Technical reviewer, versioned, docs/21) can list **measurement points**. Each point has:

- a label;
- the measured quantity;
- a unit;
- an optional setting;
- a limit;
- whether it is required.

The values are entered **once**, in the job's measurements. They are not entered again as checklist answers. A new
template cannot mix "reading" checklist items with points. Older templates that have reading items keep working.

The server re-checks every submission against the version attached to the job:

- the checklist still fits the unit and service;
- no answer refers to an item that is not on it;
- no measurement refers to a point that is not on it;
- every required point is present.

A started job keeps its version. The office still cannot attach a checklist for another service or another unit.

## Instrument capabilities and certificate coverage

- **Capabilities** (instrument register): each is a quantity with its unit and range. One instrument can have
  several, for example an infusion analyzer measures flow and pressure. Capabilities are recorded by the register
  keeper or the Technical reviewer, and audited with their previous value.
- **Certificate coverage:** the quantities the certificate covers, read from the certificate. The certificate's
  scope stays as written.
- **Older data:** instruments and certificates registered before this change show "not recorded". That is never
  treated as suitable, and it never makes the instrument unusable.

## What is automatic and what needs judgement

**Hard rules.** The server refuses the submission in these cases:

- A certificate is not valid on the service date, is invalidated, or a newer certificate covers that date.
- The instrument is withdrawn or retired.
- A measurement names an instrument the technician did not confirm.
- A calibration point or safety test names no instrument. When only one instrument was confirmed, it is used.
- A unit does not belong to the stated quantity.
- The instrument is **unsuitable**:
  - its recorded capabilities exclude the quantity;
  - the value is outside the recorded range (compared in the same quantity's units only, e.g. L/min vs mL/h);
  - the certificate's recorded coverage excludes the quantity.

**Technical reviewer's judgement:**

- **Unverified suitability.** This applies when:
  - capabilities or coverage are not recorded;
  - the measurement type is not stated;
  - the value cannot be compared ("<0.1", "OL").

  The result can be submitted. The snapshot shows "To confirm", and the reviewer cannot approve without writing
  what they checked. That text is stored with the review.
- **Exception.** Only the Technical reviewer may allow one instrument for one quantity on one job, with the
  reason. Neither the technician doing the work nor the office can. Each exception:
  - is audited;
  - is shown to the technician;
  - can be withdrawn;
  - is snapshotted on the result;
  - must still be confirmed at review.

  An exception never overrides an invalid certificate or a withdrawn instrument.

"Suitable" means the records agree. It is **not** a full metrological assessment: method, uncertainty budget and
conditions remain the reviewer's responsibility. Free-text scope is never parsed.

The office plans instruments; **the technician ticks what was actually used**. The plan is shown and never ticked
for them. Each result keeps an exact snapshot of every measurement:

- the instrument and certificate used;
- the suitability status and reasons;
- any exception.

Later changes to the register never rewrite a submitted result.

## Drafts, corrections and documents

- A draft records the service, checklist and unit it was saved for. If the job changed before execution, entries
  that no longer fit are **set aside visibly**: listed, kept in the draft, never submitted, discarded only by the
  technician. Entries that still fit are kept.
- A returned result reopens with the previous entries and the instruments this technician confirmed. A new
  version is created; old versions stay.
- Reports follow the profile and leave out sections that do not apply:
  - a PM or repair report has no calibration columns and no empty traceability table;
  - measurements during the service show value, unit, limit and assessment;
  - calibration and safety reports keep their full tables, with the instrument per row;
  - the reported fault appears on repair reports;
  - limitations appear when stated.

  Issued PDFs are stored files and are unchanged.
- An analyzer's original file stays optional unless the approved checklist requires it. It is never parsed.
- The hospital connection (integration-v1) is unchanged (checksum OK). No service type or field was added to it.

## Showcase (`npm run showcase:service-demo -w backend`, after the assessment demo)

All jobs are under the request "SERVICE FORMS DEMO (fictional)", assigned to tech1, on units SVC-DEMO-01 to 06:

| Case | Job | What it shows |
|---|---|---|
| PM, optional measurement | SVC-DEMO-01 | Flow check with IDA-DEMO-02 (suitable); returned for correction; v2 adds the occlusion check |
| Repair | SVC-DEMO-02 | Empty repair form: reported fault, diagnosis, corrective work, parts, verification, limitations |
| Legacy capability data | SVC-DEMO-03 | Calibration with IDA-01 (capabilities not recorded): the reviewer must confirm before approving |
| Two instruments | SVC-DEMO-04 | NIBP points with NIBP-DEMO-01, SpO2 and pulse with SPO2-DEMO-01; both planned, the technician ticks them |
| Electrical safety | SVC-DEMO-05 | ESA-DEMO-02 suitable; IDA-DEMO-02 "not recorded as measuring leakage current"; ESA-DEMO-OLD not usable (certificate invalidated) |
| Inspection | SVC-DEMO-06 | Checks and observations; an optional sound-level point; a draft from an older checklist with entries set aside |

Diagnosis / assessment cases are those of docs/23.

## Limits

- Quantities and units are a fixed list in `shared/src/services.ts`. Range comparison only converts units of the
  same quantity, by scale. No offset units (°F) and no uncertainty or method matching.
- Certificate coverage is per quantity, not per range. A range limit on the certificate is recorded as the
  instrument's capability range.
- The office's planning list does not yet show suitability; the technician's list does.
- Older results (before this change) have no per-measurement instrument link. They show the result's instrument
  list as before.
