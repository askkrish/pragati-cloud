# Tamil wording: what is done and what the reviewer checks

Every word on every screen now has Tamil: 778 phrases (`web/src/i18n.ts` for the first screens, `web/src/i18n-ta.ts` for the screens added in the rebuild and Phase 5). A check run during the review found no screen phrase without Tamil and no Tamil phrase missing a `{placeholder}` its English has. The guard's, housekeeping's and technician's screens, which were partly English before, are now fully Tamil.

It is still a first draft by Claude. A native Tamil speaker who knows apartment and facility work should read it before real residents use it, especially people who will read it on a phone in a hurry: guards and housekeeping staff.

## The words we chose, and why

Use these the same way everywhere. If the reviewer changes one, change it in both files.

| English | Tamil | Note |
| --- | --- | --- |
| Job (work order) | பணி | not வேலை, which reads as "employment" |
| Planned check | திட்டமிட்ட சோதனை | |
| Request (from a home) | கோரிக்கை | |
| Incident | சம்பவம் | |
| Committee | குழு | |
| Site manager | தள மேலாளர் | |
| The list (the site manager's ranked list) | பட்டியல் | |
| Review (of the list) | மறுஆய்வு | |
| Queue | வரிசை | |
| Area (of responsibility) | பகுதி | |
| Area owner | பொறுப்பாளர் | not உரிமையாளர், which is kept for property owners |
| Safety (a hazard on the list) | அபாயம் | "Security" is already பாதுகாப்பு (guards); a safety hazard is அபாயம் so the two never mix |
| Daily update | தினசரி அறிக்கை | |
| Renewal | புதுப்பித்தல் | |
| Visitor | வருகையாளர் | |
| Pass (entry code) | அனுமதிச் சீட்டு | |
| Checkpoint | சோதனைப் புள்ளி | |
| Patrol, round | ரோந்து, சுற்று | |
| Shift | பணிநேரம் | |
| Shift handover | பணிநேர ஒப்படைப்பு | |
| Check in / check out | வருகை பதி / வெளியேற்றம் பதி | |
| Booking, deposit, fee | முன்பதிவு, வைப்புத்தொகை, கட்டணம் | |
| Dues | நிலுவைத் தொகை | |
| Invoice | விலைப்பட்டியல் | |
| Service credit | சேவைக் கழிவு | |
| Scorecard | மதிப்பெண் அட்டை | |
| Operator (facility management company) | இயக்கும் நிறுவனம் | |
| AGM | பொதுக்குழு | |

## What to look at

1. **The phone screens of the people on their feet**: the guard (Murugan Sekar, +91 90000 50011), housekeeping (Meena Kannan, +91 90000 50021, already set to Tamil), the technician. Sign in on the pilot, choose தமிழ் under Me, and walk through a day. Buttons must fit on one or two lines on a small phone.
2. **Phrases built from pieces.** A few screens join short words with numbers ("3 of 9 done", "8 days to the review"). Most are whole-phrase templates with `{n}`; a few older ones join fragments such as "of" and "by", which may read oddly in Tamil word order. Mark any that do; we turn them into whole phrases.
3. **Tone**: polite and plain, the way a helpful office would write, not literary Tamil. Imperatives on buttons (பதிவு செய், அனுப்பு) are deliberate: they are short.
4. **Print packs** (the monthly report, the AGM pack, the review pack) are read by committees; check that they read naturally when printed in Tamil.

## How to send corrections

A spreadsheet with three columns (English, current Tamil, better Tamil) is enough; the English column is the key. Names of people, places and jobs are data, not wording, and stay as typed.
