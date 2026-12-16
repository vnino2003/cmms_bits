# 22. Supporting files, results and sharing

## Uploads are internal

- Ordinary request and job uploads have no "Internal only / Visible to client" choice any more. This covers
  photos, worksheets, supporting files and analyzer output.
- Staff uploads are stored as internal. An old client that still sends `visibility=client` is ignored.
- These keep their earlier rules and are unchanged:
  - the client-provided evidence kinds (signed PO on a quotation revision, signed receipt);
  - issued documents;
  - historical visibility values.
- The hospital integration never used `files.visibility` and is unchanged. Job attachments are never sent
  through the connection.

## Sending is a deliberate act

- The coordinator sends through **Correspondence** on the request or job, as before: named recipient, the
  record, explicit Send, the company outbox and the audit.
- The composer now also offers **"Also send supporting files"**. Only files of that same request or job can be
  ticked; removed files cannot.
- A draft sends nothing.
- Once sent, the file list shows "sent to …, date". The audit records the file ids.
- Sending does not reclassify a file. A file's classification never means it was sent.

## Issuing versus sending

- The **Authorized signatory** issues the official document.
- The **Coordinator** sends it.
- Connected hospital cases keep the existing artifact-release process. The frozen contract is unchanged.

## What the technician sees

- **While working:** the work order steps.
  - The analyzer box says **(optional)**, or **(required by <checklist>)** when the checklist requires the file.
  - Files are uploaded digitally and stored unchanged, with no parsing and no OCR.
- **After submitting:** a "Your submitted work" box with one of three states:
  - Waiting for technical review
  - Returned to you for correction (with a link to the reason)
  - Approved by the Technical reviewer
- **Once issued:** the official document is shown read-only, with "Open the issued PDF". The technician has no
  issue or edit action, and the server refuses it with 403.
- **Labels:**
  - "Technician's results" means what was recorded on the job. It is not the official document.
  - "Official documents (issued)" means the released documents.
  - "Supporting files" means internal evidence.
  - "Draft preview (not official)" is the watermarked draft PDF. It is hidden once the main document is issued.

## Analyzer output

The typed results are the primary record:

- readings with units and limits;
- references;
- checklist answers;
- findings;
- work performed.

Findings never replace required measurements, and the per-service validation is unchanged.

The analyzer's original file is optional. It becomes required only when the approved checklist says so
(`requires_original_output`, a checkbox in the checklist editor). Existing analyzer files are not deleted.

## Showcase

| Case | Where to see it |
|---|---|
| Manual results, issued without an analyzer file | D5-A-0002, test report TST… issued from typed readings only. tech1 sees it read-only. |
| Optional original output attached | D5-A-0001 has an ESA export CSV as supporting evidence. |
| Returned correction | D5-A-0003 (from the role demo). |
| Uploads not auto-sent | PM9-A-0003 has an internal photo, plus a coordinator **draft** message with it ticked. Nothing is sent. |
