# 32 — Asset & instrument officer; Equipment intake & return

Status: implemented (provider staff app). The integration-v1 contract and the hospital project are untouched.

## 1. Role boundaries

| Work | Who |
|---|---|
| Company inventory: items, locations, custodians, status, checkout/return of company items | **Asset & instrument officer** (`asset_officer`, permission `assets.manage`) |
| Reference instrument register and calibration certificates | **Asset & instrument officer** (`instruments.manage`) |
| Planning the instruments a job needs (reserve, choose suitable) | Service coordinator / Service manager (`jobs.assign`, unchanged) |
| Confirming the instruments actually used | Technician, in the job (unchanged) |
| Instrument suitability confirmation in review | Technical reviewer (unchanged) |
| Withdrawing an instrument / invalidating a certificate | Service manager (`instruments.invalidate`, unchanged) |
| Client equipment pickup, intake, return, lab board | Service coordinator (`custody.manage`, unchanged) |

* The coordinator no longer holds `instruments.manage`, and can no longer edit company inventory. The coordinator still
  reads both (planning and custody need them); the menu's "Company assets" group moved to the new role.
* Service managers keep reading inventory and instruments (oversight).
* Usage stays on the instrument's own history (planned vs actual, per job): one record, no duplicate registers.
* The role is granted to a personal staff account by the System admin (Staff and access), like any other. It may be
  given to an existing person; it carries no client, technical-review or signing authority.
* Retired roles keep exactly their former access.

**Officer's workspace.** Overview queues:

* "Reference instruments: certificate expired or due in 30 days";
* "Company items out: on a job, at calibration or under repair".

Menu: Company inventory · Reference instruments. Phone bar: Today · Inventory · Instruments · More.

## 2. Equipment intake & return (client units only)

One row per client unit instead of cards:

* **Unit:** model, serial, asset tag; links to the unit's history.
* **Client · site.**
* **Stage:** Expected, Pickup scheduled, Collected, With us, Ready to return, Return scheduled, Out for delivery,
  Returned, with the task number.
* **Schedule · who:** planned date/time and collector, or received/returned time and the client's person.
* **Jobs.**
* **Next:** one primary action — Arrange pickup, Confirm arrival, Open pickup/delivery, Arrange return. Secondary
  actions (Client brought it in, Client collects it, Link a job) and the details (condition, accessories, requests)
  open under **More**.

Stage tabs with counts and a search (serial, client, job, task) sit in one row. On phones each unit is a compact list
item with its main action on the right. Company-owned instruments and tools never appear here; their movements are
check-out/return in Company inventory.

## 3. Showcase

`npm run showcase:asset-officer -w backend` (idempotent, through the admin API). It reactivates the earlier personal
account of Cora Santiago (`custody@provider.test`) and gives it the Asset & instrument officer role. Backup:
`backend/data/backup-2026-12-11-before-asset-officer/`.
