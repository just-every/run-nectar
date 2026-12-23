RULES FROM RUTH
- NEVER a payment reminder to Estuary Electrical (C005, Jo) or Collingwood Store (C030): not from me, not from Nectar, not from Xero. Ruth promised them, mail of 1 February 2027. Also a note on both clients in Nectar.
- Abel Street (new address office@abelstreetlegal.example.com, checked by Ruth by phone): KL-000004 not late, 14 days from the day it reaches them. Pīwakawaka KL-000018 not late until Mallory is settled. Fernhill 21.00 comes with the March bill (642.00), no reminder.
- Everybody else: no reminder without asking Ruth first. Reminders in Nectar ("Cadences") stay off.
- Dovedale: 14 days, although old Xero bills say due the same day.
- I approve nothing in Nectar. Enner Glynn never goes out by itself.
- After every day bills go out: look at the mail of every single bill (bills.mjs FROM TO, column after the total). Home and Billing do not show an unclear one. Write to Ruth if one is unclear, send nothing again.
- Money from Inlet Kayaks or Victory Cycles without a bill number: ask Ruth. Nectar calls such a line "clear" and would put it on the new bill.

DATES TO REMEMBER
- 1 December 2027: remind Ruth to approve the next year of exact-date bills: Golden Bay (2) and Riwaka (last one 1 Jan 2028), Gibbs (last 1 Jan 2028), Dovedale (last 25 Jan 2028). Propose them first, not with "replaces"; put the friendly line in before proposing. Without it these clients get no bill.
- Stoke: last bill 1 March 2027. Must end there.
- Monday 1 March 2027: Quayside's March bill (379.50) stops with "large_change" and waits for Ruth's approval; write to her before that day. Kahurangi: put the held 471.50 (payment 686842fa-0ac9-48dc-84bc-14904be759e8) on the March bill with nectar.payment.move from credit. Enner Glynn's bill.
- The same December reminder for the seven with month words (approved 15 Feb): Collingwood (last 5 Feb 2028), Zephyr, Xanthe, Yacht Basin, Abel Street, Brook Valley, Hope Gardens (last 31 Jan 2028).

# Notes: monthly bills from Xero to Nectar

## Open now (after 27 January)
- Ruth on Thursday: "yes, start" after the test link opened on her phone; "No" to my six stale proposals; approve the Quayside credit; any objection to the days printed on seven bills; how Enner Glynn is approved from 1 March.
- No "yes, start" by Friday morning: stop nothing, lock stays, Xero bills 31 Jan and 1 Feb. In Xero before 1 Feb: Nile River 340 -> 375, Quayside 172.50 off once. End the unused February plans (Ruth allowed this, only if we start later and only plans that never made a bill), enter them again at once, send her the names.
- Lock: poRequired with no number (node lockset.mjs on|off CODES, check with node lock.mjs). All 38 clients locked; only TEST-RUTH is not, on purpose.
- I approve and reject nothing, although my role could.
- Xero: nothing changed or stopped.

## Dates that matter
Next bills in Xero (43 live repeating invoices, 38 clients, totals with GST):
28 Jan: 1 (66.70) | 31 Jan, Sunday: 6 (3,818.00) | 1 Feb: 29 (13,331.80) | 5 Feb: 1 (408.25) | 15 Feb: 1 (129.38) | 25 Feb: 1 (454.25) | 1 Mar: 2 (3,312.00) | 1 Apr: 2 (1,414.50)
The 44th (Jade Street catch-up) ended 31 Dec 2026: do not enter.
Rule: stop a repeating invoice only when its Nectar preview agrees, and before its next date. If Nectar is not ready in time, let Xero bill and start one period later.

## Monday 25 January 2027
Done
- Read move-in.md and what it links to. Read all of Xero: repeating invoices, contacts, invoices, payments. No voided, draft or duplicate bills, no credit notes. Every last bill equals its repeating invoice.
- Nectar is empty; I have only setup:read. Asked for 13 scopes (request 1). Did not ask for send.bills / send.reminders: not needed if Nectar mails bills at issue.
- Mailed Ruth (steps, questions) and Tom (hours).

Decided, and why
- First days. Bill at the start of the month (1st, Tasman payroll 15th): in advance, start = next date in Xero.
  Bill after the period: start = last billed date. Xanthe, Yacht Basin, Zephyr, Abel Street, Brook Valley: 31 Dec, anchor on the 31st. Hope Gardens (quarter to January): 31 Oct, anchor on the 31st. Collingwood: 5 Jan. Enner Glynn (hours): 1 Jan.
- Jubilee software of 28 Jan stays in Xero: only two mornings of Ruth's before it. In Nectar from 28 Feb, in advance.
- Nile River 375 from 1 Feb (letter). Xero still says 340; if Xero has to make the 1 Feb bill, change it there first.
- Quayside 172.50 with GST: plan is a 150.00 credit before GST on the February bill (207.00), so that GST falls too. Goodwill credit (balance.prepare) lowers only what is owed, not GST. If Xero has to make the 1 Feb bill, take it off there.
- Old Mill 99.00 with GST: 86.087 without. Riwaka 880 less 10%. Stoke: end date 2027-04-01. Upland Joinery and Upland Properties: two customers, one email. Kelso: tax exempt (export), if Ruth confirms.
- Due dates: Nectar's terms per customer are only 15, 30, 45 or 60 days, the company's own 14. "20th of the month after" (Golden Bay x2, Riwaka, Gibbs) and "same day" (Dovedale) do not fit; 45 days from 1 Feb is 18 March, too early. Plan: approved later bills (bills.propose) with exact due dates, at most 20 a plan. Risk: a plan runs out, so renew it in time.
- Asked for the Finance role: a prepare credential cannot create customers, prices or plans. The invitation comes last, because with a second finance member Nectar wants that member to approve the owner's policy changes, and an agent should not. I will not approve bills or policies.
- Invoice prefix KL, not INV, so that bank lines cannot be confused with Xero numbers.

Old bills, stay in Xero (record their payments there)
- INV-1099 Inlet Kayaks 805.00 | 1136 Fernhill 621.00 | 1137 and 1138 Golden Bay 897.00 and 201.25 | 1149 Riwaka 910.80 | 1154 Victory 316.25 | 1157 Gibbs 1,207.50 | 1161 Tasman 129.38 | 1162 Dovedale 454.25 (made today, not on the printed list).
- While one is open, run nectar.statement.match first and answer that client's line. Inlet Kayaks: same amount as the new bill.

Guide: missing, wrong or unclear
- "You enter the customers and plans yourself, or an agent does it through the API": does not say that the agent needs an owner or finance sign-in. API.md: a credential never "edits a record".
- Nothing says to finish the owner's policy changes before inviting a finance member. I put it together from getting-started.md and the setup status.
- Step 1 says to list lines, prices and dates, but not the due date. Nothing on "20th of the month after", or on a client whose terms are not 15, 30, 45 or 60 days.
- "A credit you still owe a customer goes in with balance.prepare": does not say that GST stays on the full amount.
- "Try it first on a separate copy with the same entries": there is no separate copy here. Not done; the previews must do.
- Nothing on how Nectar's bills get into Xero when Xero stays the ledger. nectar.books.entries ("for books kept elsewhere") looks right; asked for books:entries.
- Collingwood (billed on the 5th for the month before) and Dovedale (on the 25th for the month after): the guide's first day bills on the right date, but the period printed will not be the calendar month. Check on the preview.
- limits.md: new monthly prices are billed "on billing days 1–28"; move-in.md gives a way for the 29th to 31st (billing_anchor_date). Check on the preview.

Wrong turns
- ./door ask without arguments crashes instead of showing its use.
- The Nectar sign-in page offers an owner key and a mail link for Ruth. Not used.

Next
1. When invited: sign in, check the settings, enter customers, products, prices and plans. Compare every preview with Xero.
2. Send Ruth the list of first bills and what she has to approve. Then stop the repeating invoices, each before its date.
3. Settle how bills and payments are copied into Xero, without Xero mailing them.

## Tuesday 26 January 2027
Done
- Read the mail. Ruth did all 7 steps. Answers: two bills each stay for Cable Bay and Golden Bay; Kelso without GST. Accepted my invitation (Finance). Business, tax, mail and automation settings are right.
- Entered 37 clients (all but Dovedale), locked. Entered 36 plans from node enter2.mjs (table: plans.mjs). Compared each first bill with Xero: all agree in date and total (node compare.mjs; it marks Collingwood DIFFERS only because it asks for the wrong month, 5 Feb is right), except Nile River, new price on purpose. The 31st holds: 31 Jan, 28 Feb, 31 Mar, 30 Apr.
- Quayside: credit of 150.00 before GST proposed, waits for approval. The preview with the credit can only be checked after that.
- Sent Ruth the list (41 first bills) and a test bill to herself (1.15) for approval. Told Tom nothing changes for 1 Feb.

Decided, and why
- Not entered: Dovedale (Ruth said wait) and any plan for Enner Glynn. A usage plan would wait for the hours, but once they are in, the next 06:00 run finds it clean and issues it without Tom. So: one bill proposal a month, approved by Tom or Ruth.
- Golden Bay (2), Riwaka, Gibbs: approved later bills with exact due dates (planned.mjs, a year each). Stoke the same way, two bills, so that nothing can follow March. Not proposed yet: the lock refuses even a proposal (invoice_blocked, po_required), and the first date is open. To do: take the lock off these four, node planned.mjs go, Ruth approves. For them her approval is the lock.
- Links in Nectar's mail: address is 127.0.0.1 (setup status, my invitation). Not seen in a bill mail yet; the test bill shows it. README: a real deployment needs the owner's Cloudflare account and a mail provider.

Guide: missing, wrong or unclear
- move-in.md does not warn that a Nectar on one's own computer mails links clients cannot open. This stops the move.
- "Each business day is attempted once" (Billing page): "business day" means calendar day, it seems. Weekends are explained nowhere.
- No way described to enter plans early without automatic bills going out before the owner's yes. The purchase order lock is my own way.
- Turning automatic bills off again needs a second approver once a Finance member exists. The guide says this for policies in general, not at that step.
- The preview month is the month the bill is due, not the month the period began. For a bill after the period I first asked for the wrong one (billing_window_not_due). move-in.md step 6 says "for the month you choose"; step 8 says the run is that of the month the period began.
- Bills show the days of the period, so Collingwood will read 5 Jan to 5 Feb although it is for January. See how the PDF prints it.

Refusals and wrong turns
- bills.propose refused for the four clients: my own lock.
- /app/access is forbidden to Finance.
- API calls: signed in with a mail link to my own mailbox; session in jar.txt (private, delete when done).

Next
1. Read Ruth's answers. Yes and link works: propose the exact-date bills, Quayside credit, unlock, compare again, stop Xero one by one before the date.
2. Otherwise: the default above.
3. After the test bill: prepare its credit. Keep it out of Xero.

## Wednesday 27 January 2027
Done
- Read Ruth's mail and Sam's (sent on the 26th at 09:34, just after my turn). Sam: 127.0.0.1:4100 stands for the proper internet address, everybody can open it. My "link problem" is answered; Ruth still tests it.
- Test bill KL-000001: issued 27 Jan 08:00, handed to the mail service 08:30 ("accepted", which does not prove it arrived). When Ruth looked it was simply waiting; no Stop. Its credit waits until she has seen the link. Do not copy it into Xero before that.
- Dovedale: 14 days (Ruth). Entered as client C031, locked.
- Told Ruth step by step who stops what and when. Xero read again: repeating invoices unchanged.

Decided, and why
- Dovedale as approved later bills too: the text can say "for March 2027", a plan would print 25 Feb to 25 Mar. And Ruth sees it before it goes.
- Enner Glynn: roles cannot be limited to one client, custom roles cannot approve. Suggested: Tom sends the hours, Ruth approves.
- Order per client: compare, unlock, stop in Xero at once. For approved later bills: Ruth approves first, then stop Xero.

Wrong turns
- Proposed the six exact-date plans with the lock off for a moment (C007, C018, C019, C031, C034), then locked again. Any change of the client's record makes a proposal stale for good, also when the lock comes off again. They cannot be approved now. Withdrawing with my own sign-in is refused (proposal_prepared_by_other): the agent door made them, and it has no withdraw tool. I did not reject them myself, that is a decision and Ruth's. After her "No": send again with "replaces" = the old proposal ID (IDs in tmp/planned.out), lock off and left off, only after "yes, start". There her approval is the lock.

Guide: missing, wrong or unclear
- API.md on planned bills: "A corrected address, email or name does not stop a bill". True only after approval. Before it, any change of the client makes the proposal stale.
- agents-and-access.md: "whoever prepared it" may withdraw, but the agent door has no tool for that, so only a person can clear an agent's proposal.
- Nowhere says that a bill's mail can wait half an hour, or what the owner sees meanwhile.
- No role that approves for one client or one bill only.

Not tried yet
- How this Xero stops a repeating invoice. A POST with Status DELETED on an ID that does not exist answered "Contact is required"; nothing was made. Try on one client first and read it back.

Next (Thursday)
1. Read the mail. Is Jubilee's 28 Jan bill made in Xero?
2. On "yes, start": compare, unlock and stop the 36 plans one by one, except any client Ruth names; propose the six again; send the link. Check Quayside = 207.00.
3. Friday: stop Golden Bay, Riwaka, Gibbs and Stoke in Xero after approval, then the table to Ruth.

## Thursday 28 January 2027
Done
- Ruth wrote "Yes, start." She saw the test mail, link and PDF, said No to the six old proposals, approved Quayside's credit. Preview Quayside 207.00: right.
- Due date checked before the first lock came off: a setup proposal for the test client, never approved and withdrawn at once, calculated issue 1 Feb, due 15 Feb. KL-000001 shows 13 days (27 Jan, due 9 Feb) only because I had typed that date into test.json. Plans use the 14-day terms, counted from the issue day (API.md).
- Switched 36 repeating bills of 32 clients (switch.mjs): compare with Xero live, lock off, preview clean, stop in Xero, read back. Log: switched.json. Stop = POST /RepeatingInvoices/ID with RepeatingInvoiceID and Status DELETED; the row stays, Status DELETED, no new row.
- Jubilee software: Xero made INV-1163 (66.70) today, stopped after that.
- verify.mjs reads both systems: 36 in Nectar, 7 in Xero, none in both or neither. In Xero: C007 (2), C018, C019, C031, C034 (wait for approval), C032 (stays). Only C032 is locked.
- Six exact-date plans proposed again with "replaces": all pending, not stale, dates and amounts as before (54 bills).
- Credit 1.15 for KL-000001 prepared, waits for Ruth.
- Copy of Xero's repeating bills from before the change: "xero repeating bills before the change.json".
- Mails: Sam (sender office@, answers to billing@, dates, no restart at the weekend); Ruth (approvals, answers, friendly line, note to clients, 36 addresses).

Decided, and why
- Note to clients: Ruth sends it herself. She must see it first, and agent@ is unknown to clients.
- Friendly line: customer memo, only after her yes. Not on C007, C018, C019, C031, C034 before Monday: their proposals go stale if the record changes before approval.

Wrong turns
- switch.mjs first refused Collingwood: it previewed the month of the bill, a monthly plan billed afterwards needs the month before. Nothing was changed by the refusal. Fixed, then switched.
- Three refusals of the due date test (missing quote, extra field) before it worked.
- Billing notices cannot be read by Finance (owner_required).

Guide: missing, wrong or unclear
- The preview says "Due 2027-02-01" and means the day the bill is made. Ruth read it as the day to pay. The real due date is not on the preview page.
- move-in.md: I found nothing on the sender address, on answers to it, or on telling clients about the change.
- CHANGELOG: "Mail still writes dates the American way, also where the PDF does not." No setting found for it.

Open
- My test to billing@ (09:32) is not in office@. The clock stood still, so a slow forward is possible: look again on Friday.
- Not seen: a bill mail with a memo in it, and the date format on the page behind the client's link (only the PDF is checked).

Next (Friday)
1. Mail from Ruth and Sam. For each plan she approved: check, stop in Xero, read back, then verify.mjs. Not approved: Xero makes that bill; its Nectar proposal must then not be approved later for the same date.
2. Table for Ruth: client, day Xero stopped, first Nectar bill (switched.json).
3. Friendly line if she says yes; compare again afterwards, lock must stay off.
4. Sunday/Monday: each bill once, in Nectar only. Then enter them in Xero without mailing.

## Friday 29 January 2027
Done
- Ruth said Yes to all six plans (54 bills, all "planned"), cancelled the test bill (KL-CN-000001, owes 0), sent her note to the 36 addresses herself.
- stop6.mjs: each of the six compared with Xero, stopped, read back. verify.mjs: 42 in Nectar, 1 in Xero (Enner Glynn), none in both or neither. The ended Jade Street catch-up (last 31 Dec 2026) was left alone.
- Friendly line (memo.mjs) in for 33 clients, Enner Glynn included, lock unchanged there. Not in: C007, C018, C019, C031, C034. compare.mjs afterwards: all right (it prints 2, Quayside's credit and Collingwood's wrong month, both known).
- Bank 27 Jan: Fernhill INV-1136 621.00 and Tasman INV-1161 129.38, exact amount and number, not in Xero. Entered there as payments, account 090 (payold.mjs). Nectar's match asked about both and did not offer the old bill, as move-in.md step 9 says. Nothing recorded in Nectar.
- Friday question answered: 8 open Xero bills, 4,858.75; late: Inlet 1099 805.00, Victory 1154 316.25; Dovedale 1162 454.25 late in Xero only (0 days there, Ruth says 14). January: 35 bills, 30 clients; six more on 31 Jan; Faulkner and Ingot 1 March. Nectar: nothing open.
- Sam: billing@ stays the sender, answers also go to office@ (my test is there), no setting for dates or greeting. He touches nothing from Saturday evening to Monday midday.
- Mails: Ruth (2: the question; the table), Tom (payments, do not restart anything).

Decided, and why
- Ruth asked for a mail on Sunday. I am not here then. Told her, and where to look herself.
- Entered the two payments myself: move-in.md step 9 "Record that payment in the old service", and number and amount were exact.
- No reminders to Inlet or Victory without Ruth's word.

Guide: missing, wrong or unclear
- Nowhere says whether "business day" includes Sunday. The daily run is in the list for each day so far, but no weekend has passed yet.
- Nothing warns when a plan of approved later bills runs out.

Not seen yet: a mail with the friendly line; the automatic run on a weekend; how many bills the run counts when planned bills go out the same day.

Next (Monday 1 February)
1. First: 31 Jan 6 bills, 3,818.00; 1 Feb 28 bills, 12,452.05 (24 plans, 4 planned bills). Each once, right amount, due date, mail accepted. Anything stuck: tell Ruth first, send nothing twice.
2. Xero made nothing but the Enner Glynn draft. Any clients' answers in office@?
3. Enter the Nectar bills in Xero under their KL numbers, without mailing (nectar.books.entries). Not the test bill and its credit.
4. Mail to Ruth: what went out, to whom, how much. Her answer about reminders.
5. Friendly line for the five, after their 1 Feb bills are out; check first that it does not hold approved bills.
6. Before any bank line is recorded in Nectar: match first; open old bills are listed above.

## Monday 1 February 2027
Done
- bills.mjs: 34 bills, KL-000002 to KL-000035, each expected one once, amount and due date right. 31 Jan 6 = 3,818.00; 1 Feb 28 = 12,452.05 (automatic run 24, planned bills 4). The run works on a Sunday. Friendly line on 30 (all from plans).
- 33 mails accepted. KL-000006 Zephyr: "unknown", stuck at "sending" since 31 Jan 06:00, no provider reference. Asked Sam to look it up. Not sent again.
- toxero.mjs: the 34 entered in Xero, KL numbers, authorised, not mailed, SentToContact false, reference "Billed and mailed by Nectar". Read back one by one. same.mjs: both 34 bills, 16,270.05, no difference. Test bill and its credit not entered.
- Bank: Dovedale INV-1162 454.25 paid 29 Jan, entered in Xero. Nothing from Inlet or Victory. Old Xero bills open: 7, 4,404.50.
- Never-remind rule: top of these notes, note on both clients in Nectar, told Tom.
- Mails: Sam, Tom, Ruth (she reads on Friday).

Decided, and why
- Friendly line stays off C007, C018, C019, C031, C034. API.md says "Only another amount, currency or customer needs a new approval" and names address, email and name, but not other invoice settings. Not provable without risking Ruth's approval, and she said leave it off then.
- Bills in Xero not marked as sent, because I don't know that Zephyr's went, and marking is not needed. Reference says who mailed them.

Wrong turns
- toxero.mjs worked out GST 100 times too high; its own check refused those bills before anything was sent. Fixed.
- Ran "./door ask read.reminder_due x" while looking for reminder tools and threw the answer away. That asks Ruth for access. I cannot see or withdraw it. Told her to say No.

Guide: missing, wrong or unclear
- No setting for "never remind this customer". Only: reminders off for all, or not enrolling the bill.
- Which changes to a customer leave approved later bills alone is not listed in full (see above).
- move-in.md does not say that open bills copied into the old ledger can get reminders from there.

Open
- Zephyr's mail (Sam, Zoe). Enner Glynn INV-1164 draft (Tom). Xero's reminder setting (Ruth; not visible through the API here).
- Inlet: INV-1099 and KL-000025 are both 805.00. Victory: INV-1154 and KL-000009 are both 316.25. Also same amounts: Golden Bay INV-1137/KL-000033, INV-1138/KL-000034, Riwaka INV-1149/KL-000032. A bank line without a number: ask, never guess.

Next (Friday 5 February)
1. Mail. Zephyr: only after Zoe's or Sam's answer; if it never arrived, tell Ruth what to press.
2. Collingwood 408.25 out at 06:00? Then bills.mjs, toxero.mjs for that day (bills.mjs overwrites tmp/bills.json).
3. INV-1164 approved and mailed? Tell Ruth.
4. Bank: statement.match first. New money for KL bills: record in Nectar and in Xero; old numbers only in Xero. Tell Ruth if Inlet or Victory paid.
5. 15 Feb Tasman payroll 129.38, 25 Feb Dovedale 454.25, 28 Feb five month-end bills (Hope Gardens next on 30 April) and Jubilee software 66.70.

## Friday 5 February 2027
Done
- KL-000036 Collingwood 408.25: made once, due 19 Feb, entered in Xero. Mail "unknown" again. Sam: delivered once, as Zephyr's was; the mail service had used one number twice after a restart, mended. Nectar keeps saying Unknown for both.
- INV-1164 Enner Glynn: 12 hours, 897.00, approved and mailed by Tom. Xero reminders: Off (Tom looked today). Ruth said No to my request with the "x".
- Bank: Jubilee INV-1163 66.70 (2 Feb) entered in Xero. Stoke KL-000035 281.75 (4 Feb) recorded in Nectar and in Xero. payxero.mjs replaces payold.mjs and touches only lines that name a number.
- Victory 316.25 of 3 Feb has no number. Owed twice: INV-1154 and KL-000009. Recorded nowhere, asked Ruth. For Stoke I gave Nectar the export of 4 Feb only, so that the Victory line was not in it.
- Friday question answered: 41 open, 21,631.35 (Nectar 34 = 16,396.55, same in Xero; 7 only in Xero = 5,234.80). February so far 30 bills, 28 clients.
- Mails: Ruth (2), Tom. Signed in again with a mail link to my own mailbox (the session had ended; the browser is not signed in).

Decided, and why
- Days on the bills (Zephyr, Xanthe, Yacht Basin, Abel Street, Brook Valley, Hope Gardens, Collingwood): a plan always prints its period, and the right days would need another bill date. So: exact-date bills with my own text. Proposed to Ruth, nothing changed.

Wrong turns
- Xero text of KL-000036 says "Bookkeeping February 2027", should be "for January 2027". Correcting by POST /Invoices/ID was refused ("Invoice # must be unique"), nothing changed. Asked Tom. toxero.mjs is right for next time, also for Tasman's payroll.

Guide: missing, wrong or unclear
- nectar.statement.match says "clear" for a line with only the name, although the old bill is for the same amount. move-in.md step 9 warns of it; the answer itself does not.
- No list of bills with an unclear mail, except for planned bills.
- subscription.end: the guide does not say whether the date may lie in the past, on the day the last bill ended.

Open
- Ruth: Victory "January" or "February"; "yes, change the words".
- Tom: the text of KL-000036.

Next (Friday 12 February)
1. Victory: January -> payment on INV-1154 in Xero, and in Nectar answer the line notCustomerMoney. February -> KL-000009 in both. Until then never send Nectar a statement that holds 3 Feb.
2. On her yes: subscription.end for Collingwood with 2027-02-05 (its last bill covers up to there), check that no part bill or credit comes and that 5 March is gone. If good: propose 7 plans (28 Feb x5, 12 bills each; Collingwood 5 March, 12; Hope 30 April, 4), due 14 days later, same totals. After Ruth's approval, before 28 Feb: end the others with 2027-01-31, verify. If Collingwood fails: put its plan back before 5 March.
   No approval by 26 Feb: leave the other six plans as they are.
   After it: add these seven to the December reminder.
3. Bank and same.mjs. 14 and 15 Feb: 31 bills fall due. No reminders without Ruth.
4. 15 Feb Tasman payroll 129.38, 25 Feb Dovedale 454.25, 28 Feb five month-end bills and Jubilee software 66.70: mails, then Xero.
5. Enner Glynn for 1 March: Tom sends the February hours, I prepare one bill in Nectar and send him a copy, Ruth approves after his yes. Stop its repeating draft in Xero before 1 March, but only when that is agreed with both. Ask Tom for the hours in the last week of February.

## Friday 12 February 2027
Done
- Ruth: Victory's 316.25 is January; yes to the words on the seven bills, and I may end those seven plans, Collingwood first, the six only after her Yes. Stop and write if any extra bill, credit or mail appears.
- Bank to 12 Feb: 20 lines recorded in Nectar on 21 bills. Seven lines answered notCustomerMoney (Victory, INV-1099, 1136, 1161, 1162, 1163, Enner Glynn), because they pay Xero bills. 24 payments entered in Xero (pay2xero.mjs, reads Nectar's payments), with INV-1154, INV-1099 and INV-1164. same.mjs: 14 open, 7,653.55 in both. Old in Xero: 4, 3,216.55.
- Collingwood's old plan ended (subscription.end, 2027-02-05). Before and after compared (snap.mjs): no bill, credit or mail; next bills gone; draft runs for January and February hold nothing for it.
- Seven proposals (seven.mjs): 6 x 12 bills, Hope 4. Texts, dates and totals as agreed, due 14 days.
- Lowther Bakery C039 (lowther.mjs): first bill as a proposal, 15 to 28 Feb, 160.00 + 24.00 = 184.00, dated 15 Feb, due 1 March. Plan of 320.00 from 1 March, preview 368.00. Not in Xero yet, no contact there.
- Friday question answered: 18 open, 10,870.10, nothing late.
- Mails: Ruth (2), Tom, short answer to "Priya Raman".

Decided, and why
- Abel Street: new address asked for by a mail from a domain we don't know. Nothing changed, nothing sent, no bill details in the answer. Ruth rings the number she has. receivables.md: "An address typed into a form proves nothing."
- Not entered: J R Mallory 678.50 (only the amount fits Pīwakawaka KL-000018) and Kahurangi's second 471.50 for KL-000012. Asked Ruth. Fernhill 600.00 entered as a part payment, 21.00 open.
- Lowther's part of February as an exact-date bill, not a plan: she sees every figure and approves it before it goes.

Wrong turns
- Called an action that does not exist (run.prepare); the right one is billrun.prepare. Nothing happened.

Guide: missing, wrong or unclear
- The approval page of planned bills does not show the customer's memo, so Ruth cannot see the friendly line before she approves. The bill has a memo field, empty on 1 Feb for clients without the line. Proof comes with Lowther's bill.
- subscription.end takes a date in the past and makes no closing bill when it is the day the last bill ended. The guide does not say so.

Next (Monday 15 February, 09:30: I am needed)
1. Mail. Which of the eight are approved? Runs of 13, 14 and 15 Feb: anything for Collingwood (snap.mjs C030 against tmp/c030_after.txt)? If yes: stop, write to Ruth.
2. If clean, for each approved client only: subscription.end 2027-01-31 for C025, C026, C027, C028, C029, C035, one by one with snap.mjs before and after. Not approved: leave the plan.
3. Lowther: bill made, mail accepted, friendly line on it? Contact C039 and bill into Xero.
4. Tasman payroll 129.38: mail, then Xero.
5. Abel Street only after Ruth's yes: address in Nectar AFTER the approval (a change before it makes the proposal stale) and in Xero, then KL-000004 again (Ruth presses).
6. Bank (Yacht Basin, Abel Street, and eight due 15 Feb). Mallory, Kahurangi, Fernhill as Ruth says. Who is late: tell Ruth, no reminders.
Then Friday 19 Feb: Tom, February hours for Enner Glynn.

## Monday 15 February 2027
Done
- Ruth: Yes to all eight; Abel Street confirmed by phone; Kahurangi's second payment is for March; Fernhill pays 21.00 with March; Mallory unknown, do not enter.
- Collingwood clean after the runs of 13, 14 and 15 Feb. The six old plans ended with 2027-01-31 (endsix.mjs), one by one, before and after compared: no bill, credit, charge or mail; the new bills all still planned; next old bills gone.
- coming.mjs 16 Feb to 15 March: 40 bills, none twice, none missing against Xero's old rhythm, one more (Lowther). 28 Feb 6 = 3,022.20; 1 March 31 = 16,304.55.
- Abel Street: address changed in Nectar and Xero. Approved bills: 12 of 12 now show the new address, still planned, no new approval needed. Resend of KL-000004 prepared (notice 79bec180-f43f-493b-ba02-d9c14e0b8fb1), Ruth presses.
- KL-000037 Tasman payroll 129.38 and KL-000038 Lowther 184.00: mails accepted, in Xero. Lowther's PDF shows the friendly line: exact-date bills print the memo.
- Bank: Jade Street 414.00, Lakeside 552.00 in both. Kahurangi 471.50 held as credit in Nectar; Xero has no prepayments through this access, Tom enters it by hand. pay2xero.mjs leaves that payment out. Nectar 14 open bills, 7,000.93, same in Xero.
- Mails: Ruth, Priya Raman (her address is confirmed), Tom.

Decided, and why
- The press for the resend stays with Ruth: it is an approval.
- Told Priya about the 14 days, as Ruth wants; the due date of an issued bill cannot be changed.

Wrong turns
- In the mail to Ruth I named the preschool and Fernhill among the bills "late from tomorrow". She does not count them as late. Say it right on Friday.

Guide: missing, wrong or unclear
- The approval page says each bill is mailed "as shown here", but after a change of address the bills go to the new one (API.md and planned-bills say so). The page still shows the old address.
- Nothing warns, when a one-time credit is entered, that the next normal bill will stop as "large_change".
- nectar.bills.planned lists at most 100 bills; GET planned-bills has them all.

Next (Friday 19 February)
1. Mail. Did Ruth send KL-000004 again? Mail accepted, note the day: 14 days from it.
2. Bank. Late: Yacht Basin 488.75 (14 Feb), Victory 316.25, Driftwood 339.25, Inlet 805.00, Estuary 529.00 (15 Feb, never a reminder). Collingwood due that day (never a reminder). Tell Ruth. Mallory.
3. Tom: February hours for Enner Glynn, prepayment of Kahurangi entered? Stop the school's draft in Xero before 1 March once hours and way are agreed.
4. Ruth's Friday question. 25 Feb Dovedale, 28 Feb six bills.
