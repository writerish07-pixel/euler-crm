# WhatsApp templates to submit in BotSpace → Meta

Submit these **exactly** in BotSpace → WhatsApp Templates.  
Language: **Hindi (`hi`)**. Template **names** stay English (Meta requires that).

Until Meta approves them, Euler CRM still books and delivers as today. Auto WhatsApp will show as failed on the lead until approval.

Use your real Google review URL in template C before submit.

---

## A. `lead_followup_3day`

| Field | Value |
|---|---|
| Category | **Marketing** |
| Language | Hindi (`hi`) |
| Name | `lead_followup_3day` |

**Body**
```
नमस्ते {{1}} जी,

आपने हमारे शोरूम में {{2}} के लिए रुचि दिखाई थी। लीड नंबर: {{3}}।

क्या आप टेस्ट ड्राइव या बुकिंग के लिए बात करना चाहेंगे? इस मैसेज का जवाब दें, हमारी टीम आपसे संपर्क करेगी।
```

| Variable | Meaning | Sample for Meta |
|---|---|---|
| {{1}} | Customer name | सुरेन्द्र |
| {{2}} | Model | Turbo Max |
| {{3}} | Lead ID | LD26000008 |

**Buttons (quick reply):** `हाँ, कॉल करें` · `बाद में`  
**Footer:** `जवाब न हो तो STOP लिखें`

---

## B0. `booking_deal_confirm` (use this — includes deal amount)

Submit this **new** name. Do not change `booking_confirm` in place — Meta will reject a variable-count change on an existing template.

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | Hindi (`hi`) |
| Name | `booking_deal_confirm` |

**Body**
```
नमस्ते {{1}} जी,

आपकी {{2}} की बुकिंग कन्फर्म हो गई है। बुकिंग डेट: {{3}}। आपके कार्यकारी: {{4}}।

फाइनल डील राशि: {{5}}।

अगर यह राशि आपके साथ तय राशि से अलग है तो अभी जवाब दें।
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Customer | सुरेन्द्र |
| {{2}} | Model | Turbo Max |
| {{3}} | Booking date | 15-08-2026 |
| {{4}} | Executive | अमित |
| {{5}} | Final deal amount | ₹4,85,000 |

Euler CRM sends this on Convert to Booking and on GM / Owner Approve (same 5 variables). Until Meta marks it Active, the app falls back to `booking_confirm` (no amount).

---

## B. `booking_confirm`

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | Hindi (`hi`) |
| Name | `booking_confirm` |

**Body**
```
नमस्ते {{1}} जी,

आपकी {{2}} की बुकिंग कन्फर्म हो गई है। बुकिंग डेट: {{3}}। आपके कार्यकारी: {{4}}।

अगली प्रक्रिया के लिए हमारी टीम आपसे संपर्क करेगी। धन्यवाद।
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Customer | सुरेन्द्र |
| {{2}} | Model | Turbo Max |
| {{3}} | Booking date | 15-08-2026 |
| {{4}} | Executive | अमित |

---

## C. `delivery_review`

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | Hindi (`hi`) |
| Name | `delivery_review` |

**Body**
```
नमस्ते {{1}} जी,

आपका {{2}} डिलीवर हो गया है। डिलीवरी डेट: {{3}}।

हमारे साथ अपने अनुभव की Google रेटिंग और रिव्यू ज़रूर दें। नीचे लिंक पर टैप करें।
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Customer | सुरेन्द्र |
| {{2}} | Model | Turbo Max |
| {{3}} | Delivery date | 15-08-2026 |

**Button:** URL — label `Google रिव्यू दें` → **paste your real Google review link here**

---

## D. `finance_overdue_exec`

This goes to the **executive**, not the customer.

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | Hindi (`hi`) |
| Name | `finance_overdue_exec` |

**Body**
```
फाइनेंस रिमाइंडर

ग्राहक: {{1}}
फाइनेंसर: {{2}}
फाइल: {{3}}
बकाया: ₹{{4}}
डिलीवरी: {{5}}

डिलीवरी के 2 दिन बाद भी फाइनेंसर पेमेंट पेंडिंग है। कृपया रिकवरी फॉलो-अप करें।
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Customer | सुरेन्द्र कुमार |
| {{2}} | Financer | HDFC |
| {{3}} | File no. | FN260012 |
| {{4}} | Outstanding | 170000 |
| {{5}} | Delivery date | 10-08-2026 |

---

## After Meta approves

1. Euler Settings → WhatsApp: confirm template names match (defaults are the four names above).
2. Paste BotSpace **Channel ID** (Settings → channel for the WhatsApp number).
3. In BotSpace webhooks, set callback to  
   `https://euler-crm-production.up.railway.app/api/integrations/botspace/webhook`
4. Add each executive name (as typed on the lead) + their WhatsApp number.
5. Paste the Google review URL.

---

# Internal daily reports (staff only)

These four go to **your own team**, not customers. Category **Utility**,
language **English (`en`)** — chosen so ₹ amounts, financer names and model
names read unambiguously.

### Two rules govern every body

**A body may not START or END with a variable.** Meta rejects it with
"Leading or trailing params not allowed". Every body below therefore opens and
closes with plain text — that is why each report ends with an "Open the app…"
line rather than the top-executives variable.

### The rule that governs every variable

**A template variable may not contain a newline, a tab, or 4+ consecutive
spaces.** Meta rejects the whole send with a parameter-format error. That is why
none of these templates contains a list: totals and a single-line "top
executives" string go in the message, and the **button links to the app** for the
full breakdown. `botspace._one_line()` enforces this on every value, and
`test_iter29_daily_reports.py` asserts it on real payloads.

Recipients, roles and targets are managed in the app at **Settings → Staff &
Reports** — nothing here is hard-coded.

---

## E. `exec_morning_statement` (replaces `exec_day_ahead`)

| Field | Value |
|---|---|
| Category | **Utility** — see the note under H |
| Language | English (`en`) |
| Name | `exec_morning_statement` |
| Sent | every executive, 08:30 IST |

**Body**
```
Daily task summary for {{1}}, dated {{2}}.

Deliveries pending completion: {{3}}
Amount pending collection: Rs {{4}}
Follow-ups scheduled for today: {{5}}
Follow-ups past their due date: {{6}}

Open the Euler CRM app to view these records.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Executive name | Amit |
| {{2}} | Statement date | 2026-08-31 |
| {{3}} | Booked, not yet delivered | 6 |
| {{4}} | Outstanding on those bookings | 4,20,000 |
| {{5}} | Follow-ups dated today | 3 |
| {{6}} | Follow-ups already past due | 2 |

> **Why this one changed too.** `exec_day_ahead` was believed to be Utility
> because it kept arriving. It was not. It is the first send of the day, so it
> consumed the recipient's marketing allowance and the EOD reports were refused
> after it. Once the cap tightened it failed as well, labelled **"Re-engagement
> message"** in WhatsApp — that phrase is WhatsApp's own wording for a marketing
> send, and it is the plainest confirmation you will get of a template's real
> category.
>
> "Good morning {{1}}" was the giveaway: a friendly greeting reads as
> conversational marketing, not as an account notice.

---

## F. `exec_eod_statement` (replaces `exec_eod_scorecard`)

| Field | Value |
|---|---|
| Category | **Utility** — see the note below |
| Language | English (`en`) |
| Name | `exec_eod_statement` |
| Sent | every executive, 20:00 IST |

**Body**
```
Daily activity summary for {{1}}, dated {{2}}.

Bookings recorded today: {{3}}
Bookings recorded this month: {{4}}
Deliveries completed this month: {{5}}
Follow-ups past their due date: {{6}}

Open the Euler CRM app to view these records.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Executive name | Amit |
| {{2}} | Statement date | 2026-08-27 |
| {{3}} | Bookings dated today | 2 |
| {{4}} | Bookings MTD | 11 |
| {{5}} | Deliveries MTD vs target | 8 of 10 (80.0%) |
| {{6}} | Overdue follow-ups | 1 |

> {{5}} carries the target inline when one is set on the staff master, and just
> the count when it is not — a single variable either way.
> The number in {{5}} is now OEM tax invoices billed this month, not Mark
> Delivered. The approved Meta body still says "Deliveries completed" until the
> template is resubmitted with "OEM billed this month". Session fallback text
> already says OEM billed.

---

## G. `manager_eod_statement` (replaces `manager_eod_volume`)

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `manager_eod_statement` |
| Sent | every RM and ASM, 20:00 IST |

**Body**
```
Daily activity summary for the dealership, dated {{1}}.

Bookings recorded today: {{2}}
Bookings recorded this month: {{3}}
Deliveries completed today: {{4}}
Deliveries completed this month: {{5}}

Open the Euler CRM app for the executive-wise records.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Statement date | 2026-08-27 |
| {{2}} | Bookings today | 4 |
| {{3}} | Bookings MTD | 37 |
| {{4}} | OEM billed today | 3 |
| {{5}} | OEM billed MTD | 29 |

> {{4}} and {{5}} are OEM billing counts. The approved body still reads
> "Deliveries completed" until the template is resubmitted.

> **No money in this template, by design.** Revenue, customer outstanding and
> finance amounts are owner-only; `/api/reports/daily/manager` strips them
> server-side, so a manager cannot receive them even by accident.

---

## H. `owner_eod_statement` (replaces `owner_eod_summary`)

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `owner_eod_statement` |
| Sent | owner, 20:00 IST |

**Body**
```
Daily account statement for the dealership, dated {{1}}.

Bookings recorded today: {{2}}
Bookings recorded this month: {{3}}
Deliveries completed today: {{4}}
Deliveries completed this month: {{5}}

Billed value this month: Rs {{6}}
Amount receivable from customers: Rs {{7}}
Amount receivable from financers: Rs {{8}}

Open the Euler CRM app for the record-wise statement.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Statement date | 2026-08-27 |
| {{2}} | Bookings today | 4 |
| {{3}} | Bookings MTD | 37 |
| {{4}} | Deliveries today | 3 |
| {{5}} | Deliveries MTD vs target | 29 of 40 (72.5%) |
| {{6}} | Value billed MTD | 1,84,50,000 |
| {{7}} | Open customer receivable | 21,40,000 |
| {{8}} | Financer money not yet received | 12,40,000 (6 files) |

> **Billed value** = customer payable on vehicles retailed this month. Cash
> actually collected is a different number (`collectedMtd` on
> `/api/reports/daily/owner`).
>
> The per-financer split cannot be a variable (it is a list). {{8}} carries the
> total and file count; the Finance Register's "By financer" card has the
> breakdown.

---

## Why these three were rewritten, and what changed

The originals were categorised **Marketing** by Meta and hit the per-user
marketing frequency cap — accepted, then not delivered. Meta categorises from
the body text and its decision overrides the category you pick at submission, so
the body had to change.

**Submit these under the NEW names.** A template already classified Marketing
keeps that classification; editing it re-opens review but starts from a body Meta
has already judged. New names get a clean assessment. Leave the old three in
place until the new ones are approved — the app will simply use whichever names
are configured.

`exec_day_ahead` is **not** changed. It was categorised Utility and delivers, and
the reason is instructive: it reads as a task list ("pending deliveries",
"follow-ups due"), not as a performance report.

What changed, and why each thing matters:

| Change | Reason |
|---|---|
| **The "Top today" leaderboard is gone** | A ranking of people is the strongest Marketing signal in these bodies. It is still on the report pages, which have no category to lose. |
| Opens "Daily activity summary / account statement … dated {{n}}" | Meta names *recurring billing statements* as Utility. A dated statement for a named account reads that way; "Euler CRM - EOD" reads as a branded broadcast. |
| "Revenue" → "Billed value" | Account-ledger language rather than business-performance language. |
| "Customer outstanding" → "Amount receivable from customers" | Same reason, and it is plainer English. |
| "Finance pending" → "Amount receivable from financers" | Same. |
| Neutral closing line, no exclamation, no promotional verb | "Open the app for the full breakdown" is fine; anything urging action is not. |

**No guarantee.** Meta's categoriser is not published and not deterministic. This
removes the signals that are known to push a body into Marketing, but if a
template still comes back Marketing, appeal the category in WhatsApp Manager, and
use the session-message route below in the meantime.

---

## Scheduling — read this before going live

The in-process ticker only fires if the API happens to be awake in the right
hour. **An idle or restarting host silently skips a day**, which is not
acceptable for reports people rely on. Point an external cron at:

```
POST https://<your-api>/api/integrations/botspace/cron?slot=morning&token=<cronToken>   # 08:00 IST
POST https://<your-api>/api/integrations/botspace/cron?slot=ta&token=<cronToken>        # 10:30 IST
POST https://<your-api>/api/integrations/botspace/cron?slot=eod&token=<cronToken>       # 20:00 IST
```

cron-job.org or Railway cron both work. Every job is idempotent per day and
slot, so the ticker and cron can run together and nobody gets messaged twice.

To resend a slot after fixing something:
`DELETE /api/integrations/botspace/daily-report-marker?slot=eod`, then
**Settings → Staff & Reports → Send EOD now**.

**Cost:** roughly 6 staff x 2 messages x 30 days = ~360 Utility messages/month.
In India that is around ₹40/month. Trade Advance adds one daily statement (plus
occasional day-25 / low-balance alerts) to owner + finance manager.

---

## I–K. Trade Advance (Botspace submit sheet)

Paste-ready bodies + Meta sample values: **`docs/ta-whatsapp-botspace-submit.md`**.
Category **Utility**, language **English (`en`)** for all three.

## I. `ta_daily_statement`

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `ta_daily_statement` |
| Sent | owner + Finance Manager mobile, **10:30 IST**, one message listing every open Trade Advance |

**Body**
```
Trade Advance statement dated {{1}}.

Open tranches: {{2}}
Total balance: Rs {{3}}

Open Euler CRM → Finance to clear or renew.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Statement date | 2026-11-26 |
| {{2}} | One-line summary of every open tranche (financer, drawn, due, balance, days left) | Shriram drawn 2026-11-01 due 2026-12-01 drawn Rs 1,00,00,000 consumed Rs 12,00,000 bal Rs 88,00,000 days left 5 |
| {{3}} | Sum of open tranche balances | 88,00,000 |

> {{2}} is a single line (pipe-separated when several tranches are open). Meta
> rejects newlines inside a variable.

---

## J. `ta_day25_clear`

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `ta_day25_clear` |
| Sent | once per tranche, on **day 25** after drawn (5 days before the 30-day due) |

**Body**
```
Trade Advance clear window for {{1}}.

Tranche drawn {{2}}, due {{3}}. Balance Rs {{4}}.

Clear by the due date so a new Trade Advance can be taken.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Financer | Shriram |
| {{2}} | Drawn date | 2026-11-01 |
| {{3}} | Due date (drawn + 30) | 2026-12-01 |
| {{4}} | Remaining balance | 8,50,000 |

---

## K. `ta_low_balance`

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `ta_low_balance` |
| Sent | once per tranche when that tranche’s balance drops **under ₹10 lakh** |

**Body**
```
Trade Advance low for {{1}}.

Balance Rs {{2}} is under 10 lakh. {{3}} days left on tranche drawn {{4}}.

Renew or raise a new Trade Advance.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Financer | Shriram |
| {{2}} | Remaining balance | 9,50,000 |
| {{3}} | Days left until due | 12 |
| {{4}} | Drawn date | 2026-11-01 |

---

## L. `sip_balance_alert` (Family SIP Balance)

| Field | Value |
|---|---|
| Category | **Utility** |
| Language | English (`en`) |
| Name | `sip_balance_alert` |
| Sent | Owner’s SIP notify numbers only, **10 days before** a member’s first unpayable 6th debit. **No send when balance is OK.** Message **names the member**. |

**Body** (submit exactly)
```
SIP Balance alert for member {{1}}.

{{2}} account ending {{3}} has balance Rs {{4}}, which covers {{5}} month(s) at Rs {{6}}. Next short SIP debit is {{7}}.

Please deposit at least Rs {{8}} before then so this SIP does not fail.
```

| Variable | Meaning | Sample for Meta |
|---|---|---|
| {{1}} | Member name | Amit |
| {{2}} | Bank name | HDFC |
| {{3}} | Account last 4 | 4821 |
| {{4}} | Closing balance | 1,500 |
| {{5}} | Months covered (`floor(balance / SIP)`) | 0 |
| {{6}} | Monthly SIP amount | 2,000 |
| {{7}} | First short debit date (YYYY-MM-DD) | 2026-12-06 |
| {{8}} | Minimum deposit needed | 500 |

> Staff/internal alert (like Trade Advance). Not a customer Marketing template.  
> Variables must stay single-line (no newlines). Body must not start or end with a variable.

After Meta marks it **Active**, map it in BotSpace / Euler WhatsApp settings as template key **`sipLow`** → `sip_balance_alert` (default in app).

---

## Template M — `lead_model_interest` (MARKETING)

**This is the only Marketing-category template in the app.** Everything above is
Utility. That difference matters more than it looks:

* Marketing templates need the customer to have opted in, count against a
  per-number marketing send limit, and are the ones people report as spam.
* Enough reports and Meta cuts your WABA quality rating; at the bottom of that
  scale you lose template sending altogether — including the Utility templates
  that run your booking confirmations and delivery reviews.

So this one is sent deliberately from **Settings → WhatsApp → Model interest
campaign**, never on a schedule, and the app shows you exactly who would receive
it before anything leaves.

**Category:** Marketing
**Language:** English
**Name:** `lead_model_interest`

```
Namaste {{1}}, thank you for your interest in Euler Motors electric vehicles.

Could you tell us which vehicle you are looking for? Just reply with the number:

{{2}}

Reply STOP to stop receiving messages.
```

| Variable | Meaning | Sample |
|---|---|---|
| {{1}} | Customer name | Ramesh |
| {{2}} | Numbered model menu, built from Price Master | 1 Hi-Load / 2 Neo HiRange / 3 Storm / 4 Turbo Max |

**Both Meta rules this template already respects:**

1. The body does **not** start or end with a variable — it opens with "Namaste"
   and closes with the STOP line. This is what got three of the earlier
   templates rejected.
2. `{{2}}` contains no newline, tab, or run of 4+ spaces — the menu is joined
   with " / " for exactly this reason. **Do not** reformat it into a vertical
   list inside the variable; Meta rejects the send.

**Optional quick-reply buttons.** WhatsApp allows up to 3. Adding your three
highest-volume models as buttons is worth doing — a tap returns an exact value,
where typed text has to be parsed. The numbered menu stays in the body for
everything else, and both paths are handled.

### What happens to the reply

The reply is matched against Price Master. It understands a tapped button, a
menu number, the model name in any spacing or case ("hi load", "HILOAD",
"Hi-Load"), and a name inside a sentence ("mujhe storm chahiye").

It writes a model onto the lead **only** when all three of these hold:

* the lead's Interested Model is currently **empty** — a model an executive
  entered is never overwritten;
* exactly one model matches — "storm or turbo max?" updates nothing;
* the value is stamped `modelSource = whatsapp-reply`, so a customer-stated
  model is always distinguishable from a staff-entered one.

Anything else is left alone and shows up in the WhatsApp Inbox for a human. A
wrong model written onto a lead is worse than an empty one: the executive stops
asking, and nobody notices until someone quotes the wrong vehicle.

When a model IS captured, the customer gets an immediate confirmation. That
needs no template — they just messaged you, so the 24-hour session is open and
free-form text is allowed.

**Cool-off:** the same lead is not asked again for 45 days.
