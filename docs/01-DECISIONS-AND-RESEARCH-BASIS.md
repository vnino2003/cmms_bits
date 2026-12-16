# Decisions and Research Basis (6 Dec 2026)

Ang mga sagot mo sa 6 na tanong, at kung saang **public document** nakabatay ang bawat desisyon. Lahat ng source ay public reference lang. **Hindi** nito pinapatunayan ang internal procedure ng isang partikular na provider, at **walang ISO compliance o accreditation claim** ang system.

## Sagot at desisyon

| # | Tanong | Sagot mo | Desisyon sa system |
| --- | --- | --- | --- |
| 1 | On-site o lab? | "Kung ano ang nasa research" | **Pareho.** Sa PH public tenders, ang default ay on-site service sa ospital (on-call office, PM at calibration ng equipment sa lokasyon nito). May hiwalay na quotation para sa repairs na lampas sa routine. Ang bawat job ay may `service_location = on_site \| provider_workshop`. Ang workshop jobs ay may custody (pull-out / receiving / return). |
| 2 | Portal sa lahat ng client? | "Much better" | **Oo.** Bawat client org ay may designated client admin at portal accounts. Nananatili pa rin ang on-behalf encoding ng coordinator para sa phone/email requests (naka-record ang actual requester, encoder at channel), dahil kinakailangan ito ng brief. |
| 3 | Billing? | "Kung ano ang procedure sa research" | **Billing status tracking, hindi invoice generation.** Sa ilalim ng RA 11976 (EOPT) at RR 7-2024, ang **sales invoice** na ang primary document para sa sales of services. Ang system-generated invoices ay nangangailangan ng BIR registration ng computerized system (Acknowledgment Certificate at control number na nakalagay sa invoice, RMO 9-2021). Kaya ang system ay **nagre-record lang** ng invoice number na inisyu sa registered invoicing system o booklet ng provider, petsa, halaga, at payment status. Hindi ito naglalabas ng mukhang BIR invoice. Hiwalay ito sa technical status. |
| 4 | Accreditation? | "Ikaw na ang magdesisyon" | **Walang accreditation claim by default.** Walang accreditation symbol sa templates. May `accreditation_scopes` record na puwedeng i-configure ng Quality Manager (body, certificate no., scope text, validity, evidence file). Ang template ay **magpapakita lang** ng accreditation statement kapag ang job ay sakop ng isang active, recorded scope. Kahit ganoon, text statement lang ito at walang symbol, alinsunod sa ILAC P8: ang symbol ay para lang sa trabahong nasa loob ng scope, at nag-iiba ang patakaran ng bawat accreditation body. |
| 5 | Same-person review? | (walang sagot) | Default: **bawal.** May setting `allow_self_review_exception` (default `false`). Kapag `true`, papayagan ang performer na mag-review basta may recorded reason. Lalabas ito sa audit at sa exceptions report. |
| 6 | Actual forms? | (walang ibinigay) | Ang templates ay binuo mula sa **public content requirements** (ISO/IEC 17025:2017 §7.8 ayon sa NIST SOP 1 at UKAS LAB 5 summaries) at sa **deliverables ng PH tenders**. Bawat template ay may label na *"System baseline template — replace with the provider's approved form."* |

## Ano ang kinuha sa bawat source

### ISO/IEC 17025:2017 §7.8 (sa pamamagitan ng NIST SOP 1 2019, NIST 7.8 crosswalk, UKAS LAB 5)

Mga elemento ng calibration certificate na gagamitin ng template. Hindi ito claim of conformity.

- Title ("Calibration Certificate" / "Service Report")
- Pangalan at address ng provider, at lokasyon kung saan ginawa ang trabaho (kasama ang customer site)
- Unique identification sa bawat page, at "Page x of y"
- Pangalan at contact ng customer
- Method / procedure na ginamit, kasama ang version
- Item description at identification (manufacturer, model, serial, asset tag)
- Petsa ng receipt (kung workshop), petsa ng performance, at petsa ng issue
- Results na may units. Ang measurement uncertainty ay **ilalagay lang kung ibinigay ng method/technician**. Kung wala, sasabihin ng template na *"Measurement uncertainty: not stated."* Hindi ito iimbentuhin.
- Metrological traceability: listahan ng reference instruments na may certificate no., issuer at validity **noong service date**
- Pangalan at function ng nag-authorize (signatory)
- Statement na ang results ay para lang sa item na kina-calibrate
- *"Not to be reproduced except in full"* note
- Kapag may conformity statement (pass/fail), ilalagay ang decision rule na inilagay ng technician o reviewer
- **Walang recommended calibration interval** maliban kung may naka-record na `client_agreed_interval` (§7.8.7)
- Amendment: bagong document number o revision na tumutukoy sa original, at nakasaad ang binago at ang dahilan (§7.8.8)

### PH public tenders (Quezon City HMES TORs, CAAP, BuCor RFQ, MMWGH)

- Ang daloy ay RFQ / quotation → **approved Purchase Order** → service sa loob ng itinakdang araw. Kaya ang client authorization ay maaaring in-app acceptance **at/o** PO number na may uploaded PO.
- Repairs na lampas sa routine ay may **hiwalay na quotation**. Ito ang **variation** sa system.
- **Deliverables pagkatapos ng service:** (a) listahan ng equipment na may findings/status, (b) **listahan ng test tools na ginamit**, (c) service report, (d) PM checklist, (e) calibration certificate kung kailangan. Kaya mayroong **Service Summary** document kada visit (equipment + status + tools used).
- Technician qualifications na hinahanap: **TESDA Biomedical Equipment Servicing NC II**, at **PRC license** para sa engineers. Kaya mayroong competency records (credential type, number, expiry) at qualification check sa assignment.
- Technical report ng findings sa loob ng fixed window (hal. 48 oras). Kaya mayroong configurable `report_due_hours` at "overdue report" metric.

### PAB (DTI Philippine Accreditation Bureau)

- Ang PAB ang nag-a-accredit ng calibration labs sa ilalim ng PNS ISO/IEC 17025. May biomedical provider na accredited bilang **inspection body (ISO/IEC 17020)**. Kaya ang accreditation scope record ay may `standard` field (17025 / 17020 / other). Hindi ipagpapalagay kung alin ang mayroon ang provider.

### WHO Medical Equipment Maintenance Programme Overview (2011)

- Ang maintenance ay binubuo ng inspection (performance at safety checks), preventive maintenance at corrective maintenance. Kaya magkakahiwalay ang service types: `inspection`, `pm`, `calibration`, `repair`, `other`. Hindi kino-complete ng isa ang isa pa.

## Mga hindi pa rin alam (OPEN, hindi iimbentuhin)

Ang actual tolerances at decision rules kada device type (ilalagay ng provider sa procedure records) · numbering format na gusto ng provider (default: `{PREFIX}-{YYYY}-{NNNNN}`, configurable) · signatory list · VAT treatment (configurable rate, default 12%, **i-confirm sa accountant**) · retention period · kung kailangan ng MFA.

## Sources

- NIST SOP 1 Calibration Certificate Preparation (2019): https://www.nist.gov/document/sop-1-calibration-certificate-preparation-20190506pdf
- NIST 7.8 17025 crosswalk, Reporting Results: https://www.nist.gov/document/7-8-17025-crosswalk-reporting-results-20180201pdf
- UKAS LAB 5 Reporting Calibration Results: https://www.ukas.com/resources/publications/laboratory-accreditation/lab-5-reporting-calibration-results/
- ILAC P8 (use of accreditation symbols): https://european-accreditation.org/wp-content/uploads/2018/10/ILAC_P8_12_2012.pdf
- DTI-PAB, MEDEQUIP accredited as inspection body for biomedical equipment: https://dti.gov.ph/pab/pab-news/medequip-gets-accredit-as-an-inspection-body-for-biomedical-equipment
- Quezon City TOR, HMES 0541: https://quezoncity.gov.ph/wp-content/uploads/2025/06/TOR-CONSO-25-HMES-0541-L1.pdf
- Quezon City, Calibration and PM of laboratory equipment: https://quezoncity.gov.ph/wp-content/uploads/2022/10/HEALTH-22-HMES-909B-CALIBRATION-AND-PREVENTIVE-MAINTENANCE-OF-VARIOUS-LABORATORY-EQUIPMENTS.pdf
- BuCor RFQ 2024-105, Calibration of hospital equipment: https://bucor.gov.ph/wp-content/uploads/2024/09/RFQ-2024-105-CALIBRATION-OF-VARIOUS-EQUIPMENT-FOR-HOSPITAL-09202024.pdf
- PwC, EOPT invoicing clarified: https://www.pwc.com/ph/en/tax/tax-publications/taxwise-or-otherwise/2024/eopt-invoicing-clarified.html
- KPMG PH, invoicing requirements update: https://kpmg.com/ph/en/home/insights/2024/07/compliance-an-update-to-registration-procedures-and-invoicing-requirements.html
- Forvis Mazars, RMO 9-2021 CAS guidelines: https://www.forvismazars.com/ph/en/insights/tax-alerts/bir-rm-09-2021
- WHO Medical equipment maintenance programme overview: https://www.who.int/publications/i/item/9789241501538
