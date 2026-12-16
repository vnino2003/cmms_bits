# 20. Six roles (9 Dec 2026)

Supersedes the role part of docs/18. Decided by the owner: the roles that an ISO/IEC 17025-style service lab
keeps apart are their own roles, and there are no more than that.

## The roles

| Role | Does | Never |
|---|---|---|
| **System admin** | Staff accounts and roles, settings, e-mail, hospital connections | Client, commercial or technical work |
| **Service coordinator** | Requests (including the service checklist per line; assessment terms and permission to assess, docs/23), quotations, agreements, scheduling, custody, billing, follow-up | Closes jobs, reviews, signs |
| **Service manager** | Assignment, pricing approval, attaching service checklists, quality concerns, document control, final closure | Reviews or signs (unless also given that role) |
| **Technician** | Does the assigned work and records the result | Reviews or signs |
| **Technical reviewer** | Writes and publishes the service checklists (docs/21); checks a submitted result against the assigned service checklist, the reference certificates and the decision rule; approves it or returns it | Reviews their own work (only under the recorded self-review exception policy) |
| **Authorized signatory** | Signs and issues the certificate or report for reviewed work, within their signing scope | Issues for work they performed |

**Separation of duties** is enforced by the server, however roles are combined. The person who did the work
does not review it and does not sign it. Signed client evidence is accepted by a second person, and nobody
grants themself a role. A small provider may give one person several roles (for example Service manager
and Authorized signatory). The rules above still apply to each job.

## What changed

- `reviewer` and `signatory` are active roles again (`ACTIVE_ROLES`). They are no longer retired.
  - Technical reviewer → `jobs.review`, `jobs.read_all`.
  - Authorized signatory → `documents.issue`, `jobs.read_all`.
- Granting either role needs a recorded basis (the company's designation), like Service manager and
  Service coordinator.
- **Signing scope.** The Authorized signatory role comes with signing scopes for:
  - calibration certificates;
  - electrical safety reports;
  - service reports;
  - service summaries.

  The admin narrows a scope by removing a kind (under "What this signatory signs"). Removing the role
  revokes the scopes. Issuing still needs the role **and** a scope for that document kind.
- The old "technical-review authorization" and "signatory scope on a Service manager" no longer grant
  anything by themselves. `POST /admin/users/:id/review-authorization` answers 422: "give the Technical
  reviewer role".
- **Migration 012 (additive).** Everyone with an active review authorization gets the Technical reviewer
  role. Everyone with an active signatory scope gets the Authorized signatory role. Each conversion is in
  the audit log (`user.role_converted`). No access was lost and no rows were deleted.
- **Menus.**
  - Technical reviewer: Review queue, Service checklists, Reference instruments, Client equipment.
  - Authorized signatory: Issue queue, Issued documents, Client equipment.

## Showcase

`npm run showcase:six-roles -w backend` moved the existing showcase. It used the admin API, so every step
is audited:

- reviewer@ became only a Technical reviewer, and signatory@ only an Authorized signatory.
- sales@, custody@, billing@, quality@ and revsign@ were **deactivated**, not deleted; their history stays.

There is now one account per role: `coord`, `ops`, `tech1`/`tech2`, `reviewer`, `signatory`, `admin`. The
password is in `backend/data/showcase-credentials.txt`. A backup taken before the move is in
`backend/data/backup-2026-12-09-before-six-roles/`.

## Walkthrough, in the order the work flows

1. `coord` opens the WALKTHROUGH request, checks the service checklist, confirms the scope and quotes.
2. `ops` approves pricing if the policy requires it and assigns a technician.
3. `tech1` (on a phone) works through the steps and submits.
4. `reviewer` reviews: approves or returns.
5. `signatory` previews the draft and issues the certificate.
6. `coord` follows up the client receipt and the signed completion form.
7. `ops` closes the job.

## Demo work for every role

`npm run showcase:role-demo -w backend` added work to the showcase so that every account opens to something to
do. Every step went through the real API, so all of it is audited. The script deleted nothing and changes
nothing if it is run again. Its marker is requests that start with "ROLE DEMO (fictional)". A backup taken
first is in `backend/data/backup-2026-12-09-before-role-demo/`.

All the work is at Example General Hospital (fictional), Main Campus.

- **Technical reviewer:** published two service checklists (earlier versions of this demo had the Service manager write them):
  - DEMO-ES-GEN, electrical safety;
  - DEMO-PM-PMON, PM of patient monitors (for that equipment category).
- **Service coordinator:** handled two requests, each with a quotation and a client PO:
  - PO-ROLEDEMO-01: electrical safety of 4 defibrillators;
  - PO-ROLEDEMO-02: PM of 4 patient monitors.
- **Technicians:**

  | Unit | Who | State |
  |---|---|---|
  | D5-A-0004 | tech2 | Visit tomorrow |
  | PM9-A-0003 | tech2 | In progress |
  | D5-A-0003 | tech2 | **Returned for correction** by the reviewer |

- **Technical reviewer:** 3 results waiting: D5-A-0001 (tech2), PM9-A-0001 (tech1), PM9-A-0004 (tech2).
- **Authorized signatory:** 2 more reviewed jobs to issue:
  - D5-A-0002, a test report;
  - PM9-A-0002, a service report.
- **System admin:** has no daily queue by design. Their demo is Staff and access (7 active, 5 deactivated with
  history) and the audit log of the role changes.
