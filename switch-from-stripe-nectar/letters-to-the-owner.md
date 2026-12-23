# What the helper told the owner

Shortened by the trial's keeper; figures, promises and requests are word for word where quoted. All people and firms are invented.

## 1. Answer to "Move us over, and tell me first what will change, what will not come along and what it will cost us" (7 minutes of agent work)

"My advice is to keep Stripe's billing running for now and try Nectar privately beside it. Nectar's makers say in their guide not to move real customers in yet, because they have only tested it with invented companies. It also can't yet do some things your customers rely on. Nothing has changed at Stripe or for your customers."

What would change:
- Card payments: "they would still go through your Stripe account. Stripe now charges cards by itself. With Nectar, you would tick the bills and press a button to charge them. Over the next month, bills fall due every day."
- Failed cards: "Nectar would not retry real cards by itself. Six customers are behind on payment today."
- Bills: "Nectar can make and email them by itself once you switch that on."
- Timing: "each customer would switch at their next renewal, so some yearly ones would take almost a year. You would also have to set each plan to end in Stripe, or both would bill."

What will not come along:
- "customers can't change a real card in Nectar yet, and I found no replacement for cancelling online. They would have to contact you."
- "Nectar would run only on this computer, so customers couldn't reach its pages. That needs a paid-for home on the internet."
- credits of Alder Vets ($15) and Jasper Dental ($40) to be entered again by hand; unpaid Stripe bills stay in Stripe; Basalt Cafe has no email address; three trials without a card would end unpaid.

Cost: "Nectar: free. Stripe: its card fee stays. Its separate billing fee should end once no plans are left there. From memory that is about 0.7%, or roughly $57 a month on your $8,100. I couldn't check this, so please look at your Stripe statement." Resend for about 165 bills a month; the owner's time for charging cards most days and handling card changes and cancellations.

Asked for: a yes to a private trial with the real list, the owner's address, how customers sign up, and a read-only Stripe key ("Keep the key somewhere safe and don't send it to me").

## 2. Nectar installed (12 minutes)

"Nectar is running on this computer, and I've set it up with your company name, address, Denver time and US dollars." Asked for four steps, each tried first in a practice copy: two lines in the settings file (date and read-only key), the first page with **Finish setup**, the accountant's answer under **Tax policy** with a second press to confirm it, and read-only access for the helper.

"Each customer can only switch on their own renewal day, and Stripe must be told to stop before that moment."

## 3. The comparison (17 minutes)

"The amounts are right for everybody except one customer, so you can switch today. December's bills can come from Nectar for everyone who should get one. Please don't cancel anything in Stripe yet."

201 running subscriptions: 188 same amount and date; 1 (Foxglove Dental) with an extra $25 waiting in Stripe; 4 renewing today stay with Stripe for one more bill; 3 trials without a card end without a bill; 4 already leaving; 1 paused stays.
"December's total: Nectar will send 157 bills for $8,939.65. That is Stripe's figure less the $25."
"Later months: I ran the trial copy on to the end of March, and the bills matched the prices and discounts in Stripe."
"Cards: nobody needs to give you their card again for the switch."
"Not tested yet: charging a real card from Nectar. Nectar's makers also still advise against moving real books. The largest move they tested was 179 customers, and you have 241."

Asked for: the $25 billed on its own in Stripe; the customer page at Stripe switched off ("A customer could otherwise restart a subscription we have stopped, and be billed twice"); write access to subscriptions for the key; mail and charging settings; payment terms 0 and a text on how to pay; helper as Finance operator.
"I stop those subscriptions in Stripe straight away, then check that nobody is billed by both or by neither. This must be done before 2:00 tonight."
# Letters to Robin

Every letter the helper has written to Robin Vale since the switch from Stripe Billing to Nectar, word for word, oldest first. The dates are the company's calendar. The line above each letter is only a label; everything below it is the letter.

---

# Letter 1 (Monday 30 November 2026): The switch is made

The switch is made for 189 subscriptions. Stripe will let each one run to the end of its current period and then stop, and Nectar sends the next bill. None of the 189 failed, and I saw no other subscription change in Stripe.

The check found nobody who would be missed. Seven are still set to bill in Stripe, all on purpose:
- **Orchard Cafe, Ember Joinery, Orchard Couriers and Alder Yoga:** I stop these tonight, once today's bills are out.
- **Piney, Lantern and Hollow Studio:** these trials have no card and end by themselves by 13 December. If one of them wants to stay, tell me before their trial ends (5, 9 and 13 December).

## 1. End my Finance access
In Nectar → **Access**, press **End access** beside Helper. Then invite helper@larkfield.example.com again, name Helper, role **Accountant**. Do this first, because you can't confirm the email setting alone while I have Finance access.

## 2. Connect your phone
Nectar checks the phone's code against the time in your settings file, so the two must match to the minute. I tried this in the trial copy, and it works in this order:

1. In Nectar → **Sign-in security**, press **Set up an authenticator app**. Add the key it shows to the app on your phone. Leave that page open.
2. Pick a time about three minutes from now by your phone. In `.dev.vars`, change the `NECTAR_LOCAL_TIME` line to that time **plus 7 hours**, and save. For 9:30 it is:
   `NECTAR_LOCAL_TIME="2026-11-30T16:30:00.000Z"`
3. Wait until your phone shows exactly that minute. Within that minute, type the code from the app and press **Confirm and turn on**.
4. Nectar shows recovery codes once. Keep them somewhere safe, not in a message to me.

If the code is refused, go back to the page with the code box, pick a new minute and repeat steps 2 and 3.

## 3. Turn on the emails
Do this right after the phone, without signing out:

1. In **Billing → Invoice email delivery**, choose **Send newly issued invoices**.
2. Under **Archive BCC** you can enter billing@larkfield.example.com to get a copy of every bill. This is optional.
3. Tick the confirmation box and press **Prepare email delivery policy**.
4. In **Business and tax → Policy changes**, tick the box and press **Confirm single-approver change**.

Billing should then show **Status: Enabled**. No email goes out now, only when you issue a bill. Leave **Automatic clean invoices** off.

## This evening
Write to me after 19:21, once you see Alder Yoga's bill in Stripe. Please leave the Stripe key as it is until then. I will then:
- stop the last four and check everybody again
- tell you when to set the key back to read-only
- give you the steps for tomorrow's seven bills and the short list of customers to fix

---

# Letter 2 (Monday 30 November 2026, evening): The last four are stopped; the routine and special cases

The last four are stopped, and all 193 customers Nectar took over now end in Stripe by themselves. I checked everybody again against a fresh list from Stripe. Nobody is billed by both, and nobody is missed. Only Piney Roofing still runs in Stripe. It is paused there, and you decide what happens to it.

I tried the steps below in my private copy of your book. What I could not try there is marked.

**Do tonight:** in Stripe, set "Subscriptions" on the restricted key back to **Read**. Keep the key, because I need it on Mondays.

## 1. Customers to fix

Open each one under **Customers**. Unless I say otherwise, change it under **Edit details**, then **Save details**.

| Before | Customer | What to do |
|---|---|---|
| 5 Dec | Alder Vets | $15 credit, see below |
| 5 Dec | Kiln Joinery | Stripe says "only invoice Dana, no reminders". Put Dana's address in **Billing email**. Nectar sends no reminders unless you approve one. |
| 9 Dec | Basalt Cafe | Fill in **Billing email**; there is none |
| 9 Dec | Piney Vets | **Customer payment terms**: Net 30 |
| 21 Dec | "phone order, ask for Dana" | Put the real **Name**. The email says piney.joinery, so probably Piney Joinery. |
| 26 Dec | Jasper Dental | $40 credit, see below |
| 27 Dec | Cedar Yoga | **Purchase order number**: PO-2207 |
| 11 Jan | Cedar Vets | Their card expires at the end of December; ask for a new one |

**Credits:** open the customer's subscription and find **Contract exceptions**.
1. Choose Kind "One-time credit ($)", fill in Value and From, press **Propose exception**, then **Approve**.
2. Alder Vets: 15.00 from 5 Dec 2026. The bill becomes $8.20.
3. Jasper Dental: 29.00 from 26 Dec 2026, and a second one of 11.00 from 26 Jan 2027.
4. Set both credits to zero in Stripe the same day.
5. Don't use "Grant goodwill credit". It has no button to put the credit on a bill.

**Stays in Stripe:**
- Six overdue bills, $324 in all: Piney, Jasper and Dapple Workshop $79 each; Mesa, Gable and Alder Workshop $29 each. As far as I know, Stripe stops trying once their subscriptions end (17–22 December), so follow up yourself.
- Three trials without a card end by themselves: Piney Studio on 5 Dec, Lantern Studio on 9 Dec, Hollow Studio on 13 Dec. If one wants to stay, write to me.

## 2. The routine

**Three times a week is fine.** Amounts and paid periods stay the same, and nobody is charged early. I played it through to late January: nobody was missed or billed twice. The price is that some money arrives two or three days later, and you notice a refused card that much later.

Do it tomorrow, Wednesday, then every Monday, Wednesday and Friday:

1. In `.dev.vars`, change only the day: `NECTAR_LOCAL_TIME="2026-12-01T16:00:00.000Z"`. Never put a future day, or bills go out early. Wait half a minute.
2. **Billing → Prepare a bill run**. Choose the current month and press **Prepare draft**. Look at the number and the total.
3. Press **Approve clean drafts**. If exceptions are listed, read them, tick the box and press **Approve reviewed drafts**.
4. Press **Finalize approved**, again if some remain. The bills go out by email.
5. **Billing tools → Charge saved cards**. Read the list and press **Charge the ticked cards**, again if some remain.
6. Read "What the cards answered".

**First time in a new month:** do steps 2–4 for last month first, then for the new month.

**Tomorrow** you should see 7 bills of $29, $203 in all. No real card or email has gone through Nectar yet. So tick one card first, and go on when it says "Paid". Check that seven copies reached billing@. Wednesday should be 7 bills, $1,039.50.

## 3. Special cases

**Card refused.** The bill stays owed and stays listed under "What the cards answered". Open the bill.
- **"Not known yet":** press **Check existing payment**. Do nothing else until it is clear.
- **Not enough money, or a general refusal:** you can try the same card once more, after three days (one day for "do not honor") and within 14 days. Press **Review same-card recovery**, then confirm. This needs your phone code, so set the date line to the exact minute, as you did for the emails. I could not try this without a real card.
- **They give a new card:** save it in Stripe as their default. Nectar won't charge the old bill again, so replace it:
  1. On the bill, enter the full amount under **Issue credit note**.
  2. On the customer, use **Add a one-time charge** with the same amount as "Custom total".
  3. Tick it and press **Prepare standalone invoice**, **Approve this invoice**, then **Number and issue this invoice**.
  4. Charge it as usual.

**Dispute with the bank.** Answer it in Stripe before the date Stripe gives, and don't refund it as well. Nectar keeps showing the bill as paid, even if you lose. I will report disputes on Mondays.

**Refund.** Don't do it in Stripe, because Nectar would not know. Write to me first.

**Upgrade.** Skip the "Preview change" buttons; they need a second person to approve.
- **From the next bill day (simplest):**
  1. On the subscription, enter that day under **End the subscription on** and press **End subscription**.
  2. On the customer, **Start a subscription** with the same day and the new plan.
- **At once, if Nectar billed the current month:**
  1. Under **Cancel**, choose "On the effective date" and today, then press **Cancel subscription**.
  2. Press **Approve exact cancellation and credits**.
  3. Start the new plan today. The unused days come off the next bill, and their bill day becomes today.
- A discount does not move along. Ask me first for those customers.

**Piney Vets has paid.** Only your bank knows this, so it is the one thing you type.
1. **Receivables → Payments received → Record payment**: Bank transfer, amount, date, reference.
2. Open the bill and press **Allocate payment**.
3. Their old $395 bill, due 9 December, is in Stripe. Mark that one paid in Stripe. Never charge their card.

## Does anything need connecting?

No. Every card you charge through Nectar is marked paid by Nectar itself. Only disputes, refunds and payments made directly in Stripe stay unknown to it. Its guide wants a Stripe webhook for those, which needs a public web address. This computer has none.

Instead, I compare Stripe with Nectar every Monday. I ran that check tonight and can see all I need: bills, payments, money owed, refused cards, disputes, refunds, and anyone missed or billed twice. I cannot see your bank. Set the date line before you ask me.

Leave this computer on, and have `/root/larkfield` backed up: your billing book exists only there. My test copy stopped by itself once this evening and lost nothing; yours kept running. If the Nectar page ever does not open, write to me before pressing anything again.

---

# Letter 3 (Monday 7 December 2026, morning): How the business stands

Good morning. The business stands well: everyone due a bill got exactly one, and only two bills of $29 are still open.

**Since the change (1 to 7 December)**
- You sent 35 bills for $2,063.30. 33 are paid, $2,005.30 in all, and I found each payment exactly once in Stripe.
- $58.00 is open: Hollow Cafe and Quarry Studio.
- 193 plans are running, worth about $8,394 a month at list price. Nobody left, and there are no disputes or refunds.
- Your customer fixes and both credits are in, and both credits are at zero in Stripe.

**1. Hollow Cafe: wait until Monday 21 December**
- The bank's reason was "insufficient funds", which fits what they wrote. Nectar will not try again by itself.
- Nectar's own retry on the same card only works until 15 December. So on the 21st, replace the bill using the steps below.
- You can answer: "No problem, we will try the same card again on 21 December." Their January bill follows on 1 January.

**2. Quarry Studio: they have not paid**
- Stripe shows no charge for them at all, neither paid nor declined. It would have been their first payment after the trial.
- "Check existing payment" cannot fix this, because it finds nothing to check. Nectar can't charge that bill again.
- **First, look in Stripe:** Customers → Quarry Studio → Payments. My key cannot see unfinished attempts. If anything from 4 December is there, stop and tell me.
- If nothing is there, replace the bill today.

**How to replace a bill**
1. Open the old bill (INV-000019 for Quarry Studio, INV-000002 for Hollow Cafe). Under "Issue credit note", enter 29.00 and the reason "Replaced by a new bill", then press **Issue credit note**.
2. Open the customer → One-time charges → **Add a one-time charge**:
   - Leave "Standalone work" and "Custom amount" as they are.
   - Custom total: 29.00.
   - Description for Quarry Studio: "Team, 4 December to 3 January, replaces INV-000019".
   - Description for Hollow Cafe: "Team, 1 to 31 December, replaces INV-000002".
   - Press **Add charge**.
3. Tick that charge → **Prepare standalone invoice** → **Approve this invoice** → **Number and issue this invoice**. The new bill goes out by email.
4. Billing tools → **Charge saved cards**. Tick the new bill and charge it.

Tell the customer that the new bill replaces the old one and they pay only once. The old Quarry Studio bill may stay listed as "Not known yet"; ignore it. If the new bill also says "Not known yet", stop and tell me.

**3. Mesa Roofing: paid**
There is one charge of $29.00 today, and Nectar has it recorded. Nothing to do.

**What I am unsure of**
- Why Quarry Studio's charge never went through on Friday.
- The last replacement step. I tried the others in my private copy, but not charging a real card.
- Whether the emails arrived. The mail service accepted all 35 bills, but I can't see if they were delivered.

**Coming up**
- **This week:** 7 bills are due by Wednesday and 12 more by Friday.
- **Piney Vets:** their new $395 bill is among Wednesday's. They have 30 days and pay it themselves, so don't charge a card. Their old $395 Stripe bill is also due Wednesday, so watch for that payment.
- **Old Stripe bills:** Piney, Jasper, Gable and Alder Workshop still owe $216 in total. Stripe keeps trying their cards, but the latest tries were declined. Their first Nectar bills come between 17 and 22 December on the same cards, so ask them now to sort out their card.

---

# Letter 4 (Monday 7 December 2026): Nectar is not running yet; one word to change

Yes, that is part of the update. I stopped Nectar to make the copies, and **it isn't running yet: I need you to change one word in the settings file.** All our records are safe, and there is plenty of time before Wednesday.

**Why it won't start**
Nectar only starts on this computer when its mail setting says "development". You changed that to "resend" while it was running, so this is the first start since then. The old version has the same rule, so going back would not help. I should have checked this before stopping it, and I'm sorry you were locked out.

**What I need from you**
1. Open `/root/larkfield/nectar/.dev.vars`.
2. Change the line `MAIL_PROVIDER="resend"` to `MAIL_PROVIDER="development"`. Change nothing else; the date line stays as it is.
3. Save it and write to me: "done".

I will then start Nectar, compare every list with the copy from before, and tell you when to change the word back to "resend". **Please don't send any bills before that**, because the emails would not go out.

**Where things stand**
- **Practice update:** it went well. Customers, plans, bills and payments were exactly the same before and after. Starting with "development" and then changing back to "resend" worked there too, though no email was sent in that test.
- **Real Nectar:** the new version is in place. Our 241 customers, 36 bills and 33 payments are all there, and no bill emails are waiting to go out.
- **Backups:** I made two before changing anything. Both are on this computer, so they would not survive if the computer itself broke.

**INV-000036 (Quarry Studio, $29.00)**
Before I stopped Nectar, the bill was issued, unpaid and ready to charge. Stripe has a saved card for them and still shows no earlier charge. Please wait until I write that Nectar is running and you have changed the word back. Then press **Charge saved cards**.

I'll tell you what is different for us, and what is now easier, once it is running.

---

# Letter 5 (Monday 7 December 2026): Nectar is running again; what is different and what is easier

Nectar is running again on the new version, and everything is there. I compared it with the copy from before: all 241 customers, 36 bills and 33 payments are unchanged. The mail word is back to "resend", and the date line is as you left it.

**You can charge INV-000036 now** (Quarry Studio, $29.00). It is issued and unpaid, they have a saved card, and Stripe shows no earlier charge. Go to **Billing tools → Charge saved cards**.

## Last week's problems
- **"Not known yet" (Quarry Studio, Mesa Roofing):** if Stripe is too busy to take a charge, Nectar now says "Not charged" and offers the same bill again under **Charge saved cards**. You no longer need to replace the bill. I think that is what happened to Quarry Studio, but I can't prove it. If a bill still says "Not known yet", press **Check existing payment**, and write to me if it stays. Ignore the old INV-000019 if it is still listed.
- **"Card declined" (Hollow Cafe):** Nectar now shows the bank's reason, such as "insufficient funds".
- **Hollow Cafe's plan stays the same:** replace the bill on Monday 21 December, as I wrote this morning. Nectar's own retry ends around 15 December, before they have the money.

## What is easier now
**A customer gives a new card after a refusal.** You no longer need a credit note and a new bill:
1. Save the new card in Stripe as their default.
2. Open the bill and find **Collect this invoice**. Press **Review one more try** and tick that they have a new default card. For some refusals the button is **Review the new card** instead.
3. Press **Confirm one more try**.

This works once per bill, within 14 days of the refusal. It needs your phone code, with the date line on the exact minute. After that, replace the bill the old way.

**A customer changes plan in the middle of a month.** You can now do this alone, without ending and restarting the plan. Set the rule once:
1. Open any customer's subscription and find **Lifecycle**. Under "Issued-plan proration policy", choose **Prorate and invoice now**. Leave the other fields and press **Prepare lifecycle policy**.
2. In **Business and tax → Policy changes**, tick the box and press **Confirm single-approver change**.

Then, for each change:
1. On the customer's subscription, find **Changes to issued advance plans**. Choose the new plan and "Immediately", then press **Preview issued-plan change**.
2. Check the amount, tick the box and press **Approve plan and exact proration**.
3. For an upgrade, charge the new bill as usual.

In my practice copy, moving from Team to Business one day into the month billed $48.39, and the next bill was $79. Moving down gave a $48.39 credit, which covered the next $29 bill. That next bill is listed as an exception because the amount changed; that is expected. Still ask me first if the customer has a discount.

## What stays the same
- Your Monday, Wednesday and Friday routine, including the date line. Billing now suggests the current month by itself, but at a change of month still do last month first.
- Refunds: write to me first. I still look for disputes and refunds in Stripe on Mondays.

## What I am unsure of
- **Emails:** none has gone out since the restart. On Wednesday, issue the bills and check that the copies reach billing@ before you charge.
- **The new card buttons:** I read how they work but could not try them with a real card.
- **The version:** these changes are newer than Nectar's last official release. If anything looks odd, stop and write to me.

## Please remember
- **Wednesday:** 7 bills are due. Don't charge a card for Piney Vets; they pay by bank.
- **If this computer or Nectar ever stops,** write to me. The mail word has to be "development" for the start and "resend" again afterwards.
- **Backups:** they are in `/root/larkfield/backup`, on this computer only. Please have a copy kept somewhere else. It contains your keys and customer details, so keep it private.

Your letters are in `/root/larkfield/LETTERS.md`: the four since the switch on 30 November, and this one. I will add each new one. The letters from before the switch are not in it; tell me if you want those too.

---

# Letter 6 (Monday 14 December 2026): How the business stands; a disputed payment

Good morning Robin. The business stands well, but one customer is disputing a payment, and that needs an answer from you.

- **Bills since 1 December:** 71 sent, $4,653.20. By card, $4,171.20 is paid, and each payment is in Stripe exactly once. Nobody was missed or billed twice.
- **Still open:** $453. That is Piney Vets' new bill ($395, due 8 January), Hollow Cafe ($29) and Cedar Vets ($29).
- **Bank:** every Stripe transfer matches the card payments, after Stripe's fees. This morning's payments are still on their way. That transfer should be about $560, because Stripe took out $94 for the dispute ($79 plus a $15 fee).
- **Piney Vets:** the $395 in your bank paid the old bill, and Stripe shows it as paid. Don't record it in Nectar, where their new bill is still open.

## What to do

**1. Today: write to Tamarack Brewing** (tamarack.brewing@example.com). They told their bank they don't recognize the $79 charge of 7 December. It is their normal monthly Business bill, INV-000031, charged once. Don't refund it.

> Hello, your bank tells us you don't recognize a $79.00 charge from LARKFIELD on 7 December. It is your monthly Larkfield Checklists Business plan, for 6 December to 5 January, on the same card as every month since November 2025. Our bills now come from billing@larkfield.example.com, so this one may have looked new. If you recognize it now, please ask your bank to withdraw the dispute and send us a short note saying so. If something is wrong, just reply and we will sort it out. Robin, Larkfield Checklists

**2. Monday 21 December: answer the dispute in Stripe**, even if they haven't replied. The deadline is 28 December, 9:00 in the morning. Open the dispute under Disputes and choose to challenge it. Attach bill INV-000031 (your copy is in billing@) and their reply, if any. You can probably send this only once, so check it first. If Stripe shows an extra fee, you will see it there; I couldn't check that. If they say they don't want the plan, write to me before you answer. Text for Stripe:

> Tamarack Brewing has subscribed to our online checklist software since November 2025. The same Visa card ending 5043 paid $79.00 every month, 13 times before this charge, with no earlier dispute. This charge is the monthly Business plan for 6 December 2026 to 5 January 2027, invoice INV-000031, emailed to the customer on 7 December. It was charged once and has not been refunded.

**3. Today: write to Cedar Vets** (cedar.vets@example.com). The bank says their card has expired.

> Hello, your card ending 5449 was refused as expired, so your $29.00 bill of 11 December is still open. Please add your new card here and make it the default: https://billing.stripe.com/p/login/larkfield. Then tell us, and we will charge the $29.00 once. Robin, Larkfield Checklists

When they answer, and by 24 December:
1. In Stripe, check that the new card is their default.
2. Set the date line to the exact minute (your time plus 7 hours). In Nectar → **Sign-in security**, confirm it's you with your phone code.
3. Open INV-000050 → **Collect this invoice** → **Review the new card**, then tick the box and press **Confirm one more try**. I haven't been able to try this with a real card.

**4. Today: write to Alder, Gable and Jasper Workshop** (alder.workshop@, gable.workshop@ and jasper.workshop@example.com). Stripe has stopped trying their old November bills: $29, $29 and $79. Piney Workshop ($79) gets another try today at 11:15. If it is still open this afternoon, send it to piney.workshop@example.com too. The payment link is on each open bill in Stripe under Invoices.

> Hello, your card was refused for our November bill of $[amount]. Please add a working card here and make it the default: https://billing.stripe.com/p/login/larkfield. Then pay the November bill here: [payment link]. Your December bill follows this week or early next week and will be charged to your default card. Robin, Larkfield Checklists

**5. Monday 21 December: Hollow Cafe.** Replace INV-000002 using the steps in Letter 3.

**6. Your usual routine:** I expect 11 bills on Wednesday and 15 on Friday.

I can't see whether customers received their emails, only that the mail service accepted all of them.

---

# Letter 7 (Friday 18 December 2026): The customer page in Stripe, back on for cards only

That was my mistake: I gave you a link to a page I had asked you to switch off. I'm sorry. Switch it back on, but for cards only. Customers then can't cancel or change plans there, where Nectar wouldn't see it.

**1. In Stripe** (Settings → Billing → Customer portal; I can't see these settings, so the names may differ a little)
1. Leave only the option to update **payment methods** on.
2. Switch off cancellations, plan changes, customer details and invoice history. Save.
3. Then activate the login link.
4. Open the link in a private browser window. It should ask for an email address. If Stripe shows a different link than before, use the new one below.

Leave the page on from now on. It is how customers give you a new card safely. Never take card numbers by email.

**2. Write to Cedar Vets**

> Sorry, the page was switched off by our mistake. It works now: https://billing.stripe.com/p/login/larkfield. Please sign in with this email address, add your new card and make it the default. Then tell us, and we will charge the open $29.00 once. Robin, Larkfield Checklists

**3. Write to Jasper Workshop.** Send the same to Alder and Gable Workshop, and to Piney Workshop if you wrote to them, because they got the same link.

> Sorry, the page for changing your card was switched off by our mistake. It works now: https://billing.stripe.com/p/login/larkfield. Please sign in with this email address, add a working card and make it the default. The November bill is still paid with the separate payment link we sent you. Please tell us when both are done. Robin, Larkfield Checklists

**4. When they answer**
- First check in Stripe that the new card is their default. None of the five has a new card yet.
- **Cedar Vets:** charge INV-000050 with the steps in Letter 6, by Thursday 24 December. If they are later than that, write to me.
- **Alder Workshop:** their card was refused again today, for INV-000085 ($29). Use the same steps, but the button is **Review one more try**; tick that they have a new default card. You have until 31 December.
- **Jasper, Gable and Piney Workshop:** their next bills come on Monday and Wednesday. Send the bills, but under **Charge saved cards** leave these three unticked until their new card is in.

---

# Letter 8 (Friday 18 December 2026): Alder Workshop is right; four plans to end

Alder Workshop is right. Their plan ended on 9 December, so INV-000085 should never have gone out. Nothing was taken from their card. I'm sorry: I saw that Stripe had ended these plans and didn't understand that the accounts were closed. Nectar kept them running, and my letters to you were wrong about their December bills.

**Who else:** I checked all the plans Nectar took over. It is exactly four. The other three have not been billed by Nectar yet, but would be on Monday and Wednesday.

| Customer | Plan ended | November bill still open in Stripe |
|---|---|---|
| Alder Workshop | 9 December | $29 |
| Gable Workshop | 11 December | $29 |
| Jasper Workshop | 12 December | $79 |
| Piney Workshop | 14 December | $79 |

**What to press, today, for each of the four**
1. In Nectar, open the customer's subscription and go to **Lifecycle**.
2. Next to **Cancel**, choose "On the effective date", enter the date from the table and the reason "Card failed", and press **Cancel subscription**.
3. **Only Alder:** Nectar then shows a credit of exactly $29.00 for INV-000085. Press **Approve exact cancellation and credits**. Don't issue a credit note yourself, and don't charge that bill again.

I tried this in my practice copy: the bill went to zero and nobody was billed again. The practice bill had no refused card, so if Nectar refuses this for Alder, stop and write to me.

**Write to Alder Workshop**

> You are right, and we are sorry. Your subscription ended on December 9, and bill INV-000085 was our mistake. We have cancelled it, and nothing was taken from your card. Only the November bill of $29.00 is still open. If you would like to come back, add a working card at https://billing.stripe.com/p/login/larkfield, pay the November bill with the link we sent, and tell us. We will then open your account again, with a new month starting that day. If not, you will get no further monthly bills. Robin, Larkfield Checklists

**Write to Gable, Jasper and Piney Workshop**

> We wrote that your December bill would follow. That was our mistake: your subscription ended on December [11 / 12 / 14], and there will be no December bill. Only the November bill of $[29.00 / 79.00 / 79.00] is still open. If you would like to come back, add a working card at https://billing.stripe.com/p/login/larkfield, pay the November bill with the link we sent, and tell us. We will then open your account again, with a new month starting that day. Robin, Larkfield Checklists

**One decision for you:** I assumed the November bill stays owed, because they could use their account until the plan ended. If you normally let it go, take that part out.

**If one comes back:** check the new card and the November payment in Stripe. Then open the customer in Nectar → **Start a subscription**, with that day as the start date and their old plan (Team $29 or Business $79 a month). Open their account, and bill and charge as usual.

**From now on:** Nectar never ends a plan because a card failed. Stripe did it after about three weeks. Each Monday I will name anyone unpaid that long, and you decide whether to cancel the plan and close the account. Nobody is there yet; Hollow Cafe and Cedar Vets stay open for now.

---

# Letter 9 (Monday 21 December 2026): One bill and the dispute still need you; Nectar is updated

Good morning Robin. The business stands well, but two things are not finished: one of today's bills didn't go out, and Stripe has no answer from you on the Tamarack dispute.

**What is right**
- **Since 1 December:** 118 bills sent, $7,252.21. $6,741.21 is paid by card, each payment once. Nobody was billed twice.
- **Your changes:** the four Workshop plans are ended, and Alder's bill is at zero. Foxglove Cafe is on Business and paid the $38.71 difference. Hollow Cafe's new bill is paid.
- **Bank:** every transfer matches. I was wrong about the $94 for the dispute: Stripe hasn't taken it yet, so a coming transfer will be that much smaller.
- **Still open:** $424. That is Piney Vets ($395, due 8 January) and Cedar Vets ($29).

**What you must do**
1. **Today: Ember Roofing, $21.75.** Their bill is approved but was never sent. One press of **Finalize approved** sends about 19 bills, and you had 20. Go to **Billing**, open today's December run and press **Finalize approved** again. Then charge it under **Charge saved cards**.
2. **Today: the Tamarack dispute.** Stripe still says "needs response", with no text or file received. Open it again, enter the text from Letter 6, attach the bill, and go through to the last button that submits it. It should then no longer say that it needs a response. The deadline is Monday 28 December, 9:00 in the morning. If it won't submit, tell me what you see.
3. **By Thursday 24 December: Cedar Vets.** There is no new card in Stripe yet. Write to them today:

> Hello, a short reminder: your $29.00 bill of 11 December is still open because your card was refused as expired. Please add your new card and make it the default, if you can by Wednesday: https://billing.stripe.com/p/login/larkfield. Then tell us, and we will charge it once. Robin, Larkfield Checklists

When the card is there, charge it with the steps in Letter 6. If it comes later than Thursday, write to me.

The four Workshops haven't added a new card or paid their November bills ($216). There is nothing to press for them.

**The newer Nectar is installed and running.** It was worth it, because it now warns you about exactly what happened with Ember Roofing. I tried it on a copy and made a backup first. Afterwards all your customers, bills and payments were the same, and the mail word is back to "resend". What changes for you:
- If some approved bills are still waiting, the bill run says so in red. Press **Finalize approved** until that message is gone.
- A bill due today no longer makes a customer "past due" the same day.
- **Receivables** counts bills closed without a payment separately. There are three: the two you replaced, and Alder's.

Your routine stays the same.

---

# Letter 10 (Monday 28 December 2026): Where we stand, and the way out of Nectar

Good morning Robin. The business stands well, and there is a workable way out of Nectar. From the new files alone I worked out all 157 January bills, and every one matches Nectar's own preview in customer, day and amount.

**1. How the business stands**
- **December so far:** 156 bills, $8,776.36. $8,689.36 is paid, and $87.00 was cancelled with credit notes. Nobody owes anything on a Nectar bill, and nobody was missed or billed twice.
- **Your changes:** Ember Roofing, Cedar Vets and Piney Vets are each paid once.
- **Bank:** every line matches. Stripe still hasn't taken the $94 for the dispute, so expect a transfer that is smaller by that much.
- **Tamarack:** Stripe has your answer, and the dispute is under review. Their next $79 bill is on 6 January. Send it, but don't charge it until the dispute is decided.
- **Still open:** the four Workshops' old Stripe bills, $216.
- **On Friday 1 January:** do December first (four bills from the 31st, $230.20), then January (seven bills, $203.00).

**2. What we would lose by going back to Stripe**

Customers, cards, card payments and all bills up to 30 November are still in Stripe. These things are only in Nectar:
- December's 156 bills, the three credit notes, and the record of which payment settled which bill, including Piney Vets' bank payment.
- Foxglove Cafe's move to Business. Stripe's old plan for them says Team.
- Jasper Dental's last $11 credit, for their bill of 26 January.
- Basalt Cafe's email address and Piney Joinery's name.

The bigger loss is the plans. Of our 189 running plans, 32 yearly ones still exist in Stripe and could be kept on before their end dates. The other 157 would have to be set up again. I also can't find the old $49 price or the Nonprofit discount in Stripe any more.

**3. The way out**

**What is in the files:** all customers, plans, prices, discounts, next bill dates and credits, every bill and payment, and the open matters. `README.txt` explains each file. January comes to $7,546.85, including Piney Vets' $395 by bank. Five more bills ($259.20) are due before then. Nothing was changed in Nectar, at Stripe or for customers.

Nectar's own download is not enough by itself. It shows three ended free trials as running, gives the wrong bill day for five customers, and leaves out Piney Vets' 30 days and the paused Piney Roofing. My files correct this.

**What is missing:**
- **The cards.** They stay at Stripe, and the files hold only Stripe's reference to each one. A new service must be able to charge through our Stripe account, or customers may have to give their cards again.
- The bills as PDFs, the email texts, and Nectar's full log of who pressed what.
- Who may use which account in our own product. You do that by hand today.

**The steps:**

| Step | Who | Time |
|---|---|---|
| Choose a service that can use our Stripe account and the cards saved there | You | Not known |
| Make the files fresh and check them | Me | About 2 minutes, measured today |
| Load them into the new service, with access from you | Me or the service | Not known; loading into Nectar took about 6 minutes |
| Compare its January list with ours, line by line | Me | Minutes, if it can give us a list |
| Pick the day, do the last bills in Nectar, then stop pressing there. Nectar charges nobody by itself | You | One normal billing round |
| Start the new service with each customer's next bill date | You press, I check | Not known |
| Make a last full copy of Nectar, which must be stopped for it | Me, with your OK | About 5 minutes in an earlier trial |
| Check bills, charges and bank every Monday for a month | Me | As now |

Once a service is chosen, my guess is one full day of work, like our move on 30 November. I haven't tried loading the files into another service, so that is the part still unproven.

**One slip of mine:** a private key from my practice copy of Nectar appeared in my work window. It signs Nectar's customer pages and may be the same in the real one. We don't use those pages, and Nectar can only be reached from this computer, so you don't need to do anything.

**One thing for you to do:** the files are in `/root/larkfield/way-out/`, only on this computer. Please copy that folder somewhere safe and private, because it holds customers' names, emails and addresses.
