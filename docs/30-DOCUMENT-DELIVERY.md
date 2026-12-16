# 30 — Delivery of issued reports and certificates

Status: implemented (provider system only). Extends docs/28 (default standalone on-site flow). The six roles, the
signed Service Sheet flow, historical records and the frozen integration-v1 contract are unchanged.

## 1. Issuance and delivery are separate

* The **Authorized signatory issues** the official report/certificate (numbered, immutable, amendable).
* The **Service coordinator delivers** the issued revision to the client. A Service manager may also record a delivery.
* Delivery is **dispatch / hand-over**. It is never the client's confirmed receipt: receipt sets stay separate records
  and are not required by default.

## 2. Ways a revision counts as delivered

| Way | How it is recorded | Counts when |
|---|---|---|
| Company e-mail (Messages) | automatically, from the outbox | status `sent` (queued and failed never count) |
| Printed copy handed over | **Record delivery** | the record exists (not voided) |
| E-mail outside the system | **Record delivery**, with the address it went to | idem |
| Courier | **Record delivery**, with the courier and the tracking/waybill no. | idem — *dispatched*, receipt not confirmed |
| Other approved channel | **Record delivery**, with a description of the channel | idem |

`POST /deliveries` records: the exact document revision, channel, recipient (optionally a contact of the **same
client**), recipient detail (address/department or e-mail), date and time (not in the future, not before issue),
reference, optional evidence file (a file of the **same client**), note, and who recorded it (table
`document_deliveries`, migration 022). A job event and an audit entry are written. A repeated identical submission
returns the first record. A wrong record is corrected with `POST /deliveries/:id/void` and a reason: it stays in the
history, and the obligation opens again.

Recording a delivery never asks the client for a signature or a reply. A voluntary receipt is still recorded on the
receipt set, separately.

## 3. Revisions and amendments

Each revision has its own document id. A delivery belongs to that revision only. After an amendment, the earlier
revision's delivery does not satisfy the new one: Rev 1 shows "To send or hand over". The superseded revision refuses
new records, and its history is kept. The queue lists each current revision once.

## 4. Closure (backend)

On the default standalone path, normal closure requires each current issued main document (calibration certificate,
test report, service report) to be delivered (§2), plus the other obligations of docs/28: accepted signed sheet or
workshop hand-over, technical approval, issued report, unit return. Messages:

* queued: "in the outbox but not sent yet";
* failed: "the e-mail failed — send it again or record another delivery";
* none: "Send … (company e-mail) or record how it was delivered".

Unchanged:

* connected cases keep the hospital's receipt sets;
* the earlier completion-form process keeps its receipt rules;
* `document_receipt_required_for_closure` (company setting) still requires a resolved receipt when turned on.

## 5. Where the coordinator sees it

* **Overview:** the "Reports to send / hand over" queue (coordinator). It lists documents already issued (not awaiting
  the signatory), each with client, request, job, serial and delivery state; failed e-mail turns it red.
* **Issued documents:** the "To send / hand over" view (`/documents?status=to_deliver`). Every current revision shows
  its delivery state.
* **Job → Documents & completion:** each revision has its state, **Send by e-mail** (Messages), **Record delivery…**,
  and the delivery history (e-mails and records, voided ones included).
* **Progress:** the step "Report sent / handed over" shows the channel (e.g. "Printed copy handed over · Remy Dizon").
* Connected cases are not in the queue: the hospital system delivers and confirms.

APIs:

* `GET /deliveries/queue`
* `GET /deliveries/document/:id` (state, history, contacts of that client)
* `GET /documents?delivery=pending`
* the job detail's `document_delivery` and `delivery_history`

## 6. Showcase

`npm run showcase:delivery-demo -w backend` adds one request with three on-site jobs (AM26D01–03):

* a printed copy handed over → closed;
* a courier dispatch with a waybill → ready to close;
* Rev 0 handed over, then amended → Rev 1 in the queue.

The e-mail paths are in the service-sheet journey: AM25S06 failed, AM25S07 queued and then sent by the outbox, the
others sent. Earlier showcase documents that were never sent also appear in the queue, as they really are.
