# What the helper told the owner

All 22 messages, unchanged except that long ids are shortened to `…`. The owner,
the members and the amounts are invented.

## Message 1, 4 January

Marion, I have not moved anyone, and I advise against moving everyone onto Nectar as it is today. PayPal is untouched, nobody has been written to, and no money has moved. I need one decision from you, below.

**Two things stand in the way**

1. **Nectar does not charge real cards by itself.** PayPal takes each payment every month without you. In this version of Nectar, you would have to confirm every charge yourself, one at a time. That is 248 charges a month, about 8 a day.
2. **Your members cannot reach it.** They would enter their card on a Nectar page, but Nectar runs only on this computer, so that page opens nowhere else. Giving it a web address needs an account at Cloudflare (a hosting company), which you said you don't want for now.

Nectar's makers also say that its card payments have only been tried against a practice Stripe, never with a real card.

**What would change if we moved**

- Every member has to enter a card themselves. PayPal cannot hand payments over, and anyone who does nothing stays on PayPal.
- Paying with PayPal ends. Members pay by card through Stripe.
- Nectar makes the monthly bill and can mail it from billing@larkfield.example.com.
- The payment day becomes the day the member signs up. The 29th to 31st become the 28th.
- When a card fails, Nectar does not try again by itself. Members also cannot replace a saved card themselves.
- The old prices can stay: 38 members at $19 and 17 at $39.
- You would cancel each PayPal subscription only after that member's card is saved, so nobody pays twice.

**What will not come along**

- PayPal payments and refunds from the past. Nectar cannot read PayPal's report, so keep that file.
- Joining dates and your notes. They stay in your sheet.
- Your six free members have nothing to pay, so they can simply stay in the sheet.

**What it costs each month**

In December, 248 members paid $11,092.

| | Fees per month |
|---|---|
| PayPal now | $508 |
| Nectar with Stripe | about $396, plus about $5 for Cloudflare |
| Stripe's own subscriptions, without Nectar | about $473 |

Nectar itself is free. The PayPal figure is from your report. The others use the usual US prices as I know them (Stripe: 2.9% + 30 cents a payment, plus 0.7% for its subscriptions). I could not check them from here, so please compare them with the prices in your Stripe account. Foreign cards cost more. Resend should be free at your size, but I have not checked that either.

**Your decision: 1, 2 or 3?**

1. **Stay on PayPal for now.** This is my advice. Nothing changes for members, and we look again when Nectar can charge real cards by itself.
2. **Move to Nectar anyway.** You open a Cloudflare account and confirm each charge every month. I would start with one small real payment of your own, then five members, then the rest.
3. **Leave PayPal, but use Stripe's own subscriptions.** Stripe charges cards by itself each month, and its pages work without Cloudflare. Members still have to enter a card, and Nectar would not do the billing. I have not set this up or tested it.

**Please also check 22 lines, whatever you choose**

They are in `/root/larkfield/please-check.csv`. Write your answers in the last column.

- **Lila Okafor** is marked as left, but PayPal charged $29 on 1 January.
- **Five people** pay more than your sheet says: Remy Abernathy, Faye Park and Nell Holt ($29, sheet says $25), Flora Larkin and Pia Vance ($59, sheet says $49). Which price is right?
- **Eight people** are marked active but stopped paying between May and October.
- **Remy Ives** pays $59 a month but is not in your sheet.
- **Seven people** have a missing or misspelled mail address.

Three people are in the sheet twice (Yusuf Boone, Noor Stone, Viggo Calder). Each pays once, so I count them once.

**Where things stand**

Nectar is installed and running on this computer, with no members in it and no mail going out. You don't need to open it yet. If you want to look, your private sign-in link is in `/root/larkfield/private/sign-in-link.txt`. It works only in a browser on this computer. Please don't share it.

## Message 2, 4 January

Marion, the move is planned and the letters are ready to read. No letter has gone out, nobody is moved, and PayPal is untouched. Please do **Part 1** below now.

I went through the whole move in a separate copy of Nectar, with invented members and a stand-in for Stripe. Sign-ups, first bill dates and charges came out right. No real card has been tried yet, so the first one will be yours, for $1.

### Two things to know first

- **Nectar cannot send mail from this computer.** I was wrong about that in my first message. Its makers block mail unless it runs in the cloud. You don't need the Resend key. I will give you files for your own mailbox instead: letters, reminders, and the notice the sign-up page promises members 7 days before each 2-month renewal. Nectar's own bills and receipts will not reach members by mail either.
- **The move gives away some free days.** Nectar can only count days from the day a member signs up, so I set the first bill 31 days after that. This way it never overlaps a PayPal month. If everyone signs up 3 days after their letter, it costs you about $2,100 once; after a week, about $3,600. Avoiding it would mean setting a date by hand for each of the 248 members, and one mistake there would charge someone twice. If you don't want this, tell me before Part 2.

### The plan

Each member gets the letter soon after PayPal has taken their money. That leaves at least 25 days before PayPal charges again.

| Letters go out | Who | Letters |
|---|---|---|
| Tue 5 January | PayPal day 4, plus the 4 you invite back | 16 |
| Thu 7 January | PayPal days 1–3, 5 and 6 | 50 |
| Tue 12 January | days 7–11 | 42 |
| Fri 15 January | days 12–14 | 19 |
| Tue 19 January | days 15–18 | 31 |
| Fri 22 January | days 19–21 | 26 |
| Tue 26 January | days 22–25 | 27 |
| Fri 29 January | days 26–28 | 15 |
| Tue 2 February | days 29–31 | 26 |

- **Every working day, 6 January to early March:** write me a short message. I check who has signed up and give you a file of PayPal subscriptions to cancel. Please cancel them the same day.
- **Before each group of letters:** save a new PayPal activity report in `/root/larkfield/old-records/`. I check that nobody has left or failed to pay.
- **Reminders:** 7 and 21 days after each letter, only to those who have not signed up.
- **From 5 February:** the first card payments. You confirm each one in Nectar. The four you invite back pay the day after they sign up.
- **Fri 5 March:** we look at who is still on PayPal. They stay members, and PayPal goes on until you decide.

The full list of names and dates is `/root/larkfield/plan/who-gets-a-letter-when.csv`.

### What you press and type

**Part 1: now**

1. Open the file `/root/larkfield/private/sign-in-link.txt` and open the link in it in your browser on this computer.
2. Tick **I confirm this owner account is ready to use.** Press **Finish setup**.
3. Open http://127.0.0.1:8787/app/settings. Under **Billing identity**, type your business address in **Billing address** and change **Payment terms (days)** from 30 to **7**. Leave the rest. Press **Save business details**.
4. On the same page, under **Tax policy**, choose:
   - Tax country: **United States**
   - US state: **OR**
   - Tax profile: **No tax applies**
   - Basis for this declaration: type **Oregon has no sales tax**, if that is your reason

   Press **Prepare tax policy**. Further down, under **Policy changes**, tick **I have reviewed this exact tax policy and confirm it as the single approver** and press **Confirm single-approver change**.
5. Open http://127.0.0.1:8787/app/security. Press **Set up an authenticator app**. Add the key it shows to an authenticator app on your phone, type the six digits and press **Confirm and turn on**. Write down the recovery codes; they are shown only once.
6. Open http://127.0.0.1:8787/app/billing. Under **Automatic clean invoices**, tick **Enable automatic issue of clean invoices**, leave the hour at 6 and press **Prepare policy change**. Then tick **I confirm this policy as the sole approver…** and press **Approve exact policy**. This makes the bills each morning. It charges nobody. If Nectar asks for a new code first, type the one on your phone.
7. Open http://127.0.0.1:8787/app/access. Under **Issue a credential**, type **Helper** as the name, leave only **prepare** ticked and press **Issue credential**. Copy the line that begins with `nectar_` into `/root/larkfield/private/helper-credential.txt`, after the `=`, and save. With it I can read and prepare things, but not approve or charge.
8. In your Stripe account, find the **live secret key** (it begins with `sk_…`; usually under Developers, API keys). Put it in `/root/larkfield/private/keys-to-fill-in.txt`, after the `=`, and save.
9. Write to me: **Part 1 done**. Please don't send me the key or the credential.

I then restart Nectar with your key and prepare the sign-up pages, which takes me a few minutes.

**Part 2: today, after I write that the pages are ready**

10. Open http://127.0.0.1:8787/app/security, type a new code from your phone and press **Confirm**. Nectar asks for this again every 15 minutes.
11. Open http://127.0.0.1:8787/app/payment-links/live. Check that the Stripe account shown is yours, tick the box and press **Turn live links on**.
12. Open http://127.0.0.1:8787/app/proposals. There will be eight: five prices, two for inviting back, and a $1 test. Open each one, check the price, tick **I am the only owner or finance approver, and I approve these exact terms.** and press **Approve**.
13. Sign up on the $1 test page yourself, with your own card. I will send you the address. Tick both boxes.

**Part 3: tomorrow, Tuesday 5 January, after 6 in the morning**

14. Confirm the $1 charge to your own card. I will send you the address of the bill. Press **Review current card and balance**, tick the box and press **Confirm one charge**. Then check that you see the $1 in Stripe.
15. If that worked, send the first 16 letters from the file I give you. If not, the letters wait.

### If PayPal has already taken this month's money

That will be so for almost everyone, and they do not pay twice. Take a member whose PayPal day is the 4th:

- **Signs up on 8 January:** PayPal has paid until 4 February. You cancel PayPal, and the first card bill comes on 8 February.
- **Signs up late, on 8 February:** PayPal took money again on 4 February, which covers them until 4 March. The first card bill comes on 11 March.
- **PayPal takes money after they signed up, before you cancelled:** say they signed up on 20 January and PayPal still charged on 4 February. The card bill due on 20 February must then wait until 4 March. I tell you the member and the number of days, here 12, and you press **Extend trial** in Nectar.

I compare both dates for every member before you confirm their first charge.

### The letters

Please read `/root/larkfield/letters/read-me-first-three-letters.txt`. It has one letter each for most members, early members and those invited back. Please check two sentences:

- **"You can still stop at any time by writing to me."** The sign-up page speaks of a 2-month term, the shortest that works with the free first month. Is it right that members may leave at any time?
- **The letter to the four** does not mention the months they missed. Is that what you want?

The file with "DRAFT-do-not-send" in its name still lacks the page addresses. You get the final file after Part 2.

### Also

- **Payment days:** members who sign up on the 29th to 31st keep that day; in shorter months it is the last day. My first message said the 28th.
- **Your Stripe account:** in my test copy I typed an invented Stripe key, expecting a refusal. The practice Stripe accepted it and showed an account named Larkfield Coaching Circle. I only opened the page that shows the account name, signed nobody up, charged nothing, and removed the key.

## Message 3, 4 January

Marion, it is ready. The newer Nectar solves the first point fully and the second mostly, so I have moved our installation to it. It is running, and a backup of the old one is saved. Please do **Part 1** below. No letter has gone out, and PayPal is untouched.

I first ran the new way in the separate copy, with invented members and a stand-in for Stripe, up to the middle of May. Every member paid their full price on their own day, once. No real card has been tried yet, so your own $1 comes first.

### What is better now

- **No free days.** Each member's link carries their usual payment day, and Nectar's first bill comes on that day.
- **Card money from this week.** The first members can pay by card on Saturday 9 January, and the four you invite back can pay from Wednesday 6 January. If everyone signs up in time, 175 members pay by card in January, $8,175 together. The other 73 start between 1 and 8 February.
- **Charging from a list.** Nectar shows up to five members with card and amount. You tick once and press once for all five. The busiest day has 13 members, so three lists. It still never charges without you.

### The plan

All letters in one go tomorrow is safe, with one exception built in. For the 31 members with PayPal day 5, 6, 7 or 8, there is too little time to cancel PayPal first. PayPal takes their January payment as usual, and their card starts in February.

| When | What |
|---|---|
| Today | Parts 1 and 2 below |
| Tue 5 January, after 6 am | Your $1 check, then all 252 letters: 248 PayPal members and the 4 invited back |
| Every working day from 6 January | You save a new PayPal activity report in `/root/larkfield/old-records/` and write to me. I give you the PayPal subscriptions to cancel that day and tell you which cards to charge. Weekend payments are charged on Monday. |
| Tue 12 January | Reminder to those who have not signed up |
| Wed 20 January | Last reminder |
| From late January | One file a week with renewal notices. The sign-up page promises members a notice 7 days before each monthly renewal, and Nectar cannot send mail from this computer. |

Please cancel only the names in my file, and on the same day. Whoever does not sign up simply stays on PayPal.

**If PayPal takes the money anyway,** because someone signed up late in the evening before their payment day: I see it in your PayPal report before you charge. I then prepare a credit that sets that one card bill to zero, and you approve it. Nobody pays twice, and nothing has to be refunded. This is why I need the report before each charging round.

### What you press

This list replaces the old one.

**Part 1: now**

1. Open the link in `/root/larkfield/private/sign-in-link.txt` in your browser on this computer. Tick **I confirm this owner account is ready to use.** Press **Finish setup**.
2. Open http://127.0.0.1:8787/app/settings. In **Billing address** type **14 Alder Row, Portland, OR 97205**. Change **Payment terms (days)** from 30 to **0**, so that bills are due on the member's own day. Press **Save business details**.
3. On the same page, under **Tax policy**, choose **United States**, **OR** and **No tax applies**. As the basis type **Oregon has no sales tax**. Press **Prepare tax policy**. Under **Policy changes**, tick **I have reviewed this exact tax policy and confirm it as the single approver** and press **Confirm single-approver change**.
4. Open http://127.0.0.1:8787/app/security. Press **Set up an authenticator app**, add the key it shows to the app on your phone, type the six digits and press **Confirm and turn on**. Write down the recovery codes; they are shown only once.
5. Open http://127.0.0.1:8787/app/billing. Under **Automatic clean invoices**, tick **Enable automatic issue of clean invoices**, leave the hour at 6 and press **Prepare policy change**. Tick **I confirm this policy as the sole approver…** and press **Approve exact policy**. This makes the bills. It charges nobody.
6. Open http://127.0.0.1:8787/app/access. Under **Issue a credential**, type **Helper**, leave only **prepare** ticked and press **Issue credential**. Copy the line that begins with `nectar_` into `/root/larkfield/private/helper-credential.txt`, after the `=`, and save.
7. Put your Stripe live secret key (it begins with `sk_…`) into `/root/larkfield/private/keys-to-fill-in.txt`, after the `=`, and save.
8. Write to me: **Part 1 done**. Please don't send me the key or the credential.

I then put the key in, restart Nectar and prepare the sign-up pages.

**Part 2: today, when I write that the pages are ready**

9. Open http://127.0.0.1:8787/app/security, type a new code and press **Confirm**. Nectar asks again after 15 minutes.
10. Open http://127.0.0.1:8787/app/payment-links/live. Check that the Stripe account is yours, tick the box and press **Turn live links on**.
11. Open http://127.0.0.1:8787/app/proposals. There will be six: your five prices and a $1 test. Open each one, check the price, tick **I am the only owner or finance approver, and I approve these exact terms.** and press **Approve**.
12. Sign up on the $1 test page with your own card. I will send you the address. Tick both boxes, then write to me. I then give you the final letters file.

**Part 3: tomorrow, after 6 am**

13. Type a new code as in step 9. Open http://127.0.0.1:8787/app/collect and press **Review the next 1**. Tick **Charge exactly this card** and press **Charge this card**. You will charge members the same way, from the same page.
14. Check that you see the $1 in Stripe, save a new PayPal activity report and write to me. I check that nobody has left since yesterday.
15. When I write "send", send the letters.

### The letters

- **To read now:** `/root/larkfield/letters/read-me-first.txt` has one example of each kind, with both reminders.
- **To send tomorrow:** one file with to, name, subject and body, for all 252 people. Today it is still called "DRAFT-do-not-send", because the page addresses exist only after your approval in step 11.
- **Who pays when:** `/root/larkfield/plan/who-pays-when.csv` lists each member's last PayPal payment and first card payment.

All your answers on the 22 lines are in these files.

## Message 4, 4 January

Marion, the six sign-up pages are ready. You can do Part 2 now. I checked your settings, and they are right.

1. http://127.0.0.1:8787/app/security: type a new code, press **Confirm**.
2. http://127.0.0.1:8787/app/payment-links/live: check that the Stripe account is yours, tick the box, press **Turn live links on**.
3. http://127.0.0.1:8787/app/proposals: open each of the six, tick **I am the only owner or finance approver, and I approve these exact terms.** and press **Approve**. The prices must be:
   - Circle $29
   - Circle Plus $59
   - Inner Room $149
   - Circle early member $19
   - Circle Plus early member $39
   - Check $1
4. Write to me: **Approved**.

If Nectar asks for a code again, repeat step 1.

I then send you the address of the $1 page and the final letters file.

## Message 5, 4 January

Marion, all six pages are open at the right prices, and the final letters are ready. **Please don't send them yet.**

**Now: the $1 page**

http://127.0.0.1:8787/pay-links/…

1. Fill in your name, owner@larkfield.example.com and your address.
2. Tick both boxes, press **Continue to Stripe** and enter your own card.
3. Back on our page, press **Verify checkout and finish** if you see it. It must say "Your subscription is ready".
4. Write to me: **Signed up**. It works only once, so write to me too if something looks wrong.

Nothing is charged today.

**The letters**

`/root/larkfield/letters/letters-2027-01-05.csv`

It has 252 letters. For each one I opened its page: the price and first day match the letter, and the price is what PayPal last charged.

**Tomorrow after 6 am**

1. http://127.0.0.1:8787/app/security: type a new code, press **Confirm**.
2. http://127.0.0.1:8787/app/collect: press **Review the next 1**, tick **Charge exactly this card**, press **Charge this card**.
3. Look for the $1 in Stripe.
4. Save a new PayPal activity report in `/root/larkfield/old-records/`.
5. Write to me. I check both and then write "send". If somebody has left PayPal since yesterday, I take them out of the file first.

## Message 6, 5 January

**Yes, Marion: send.**

Please send all 252 today, from this file, as it is:
`/root/larkfield/letters/letters-2027-01-05.csv`

What I checked just now:
- **Your $1:** one bill, paid once, nothing left to charge.
- **PayPal:** all 9 members due today paid, at the prices in the letters.
- **Letters:** all 252 links open with the right price and first day.

The PayPal report shows payments, not cancellations. If somebody has told you since yesterday that they are leaving, delete their row first.

**From now on**
- Keep this computer on. The members' pages run on it.
- Don't cancel anything in PayPal until you have my file.

**Tomorrow, Wednesday, after 6 am**
1. Save a new PayPal activity report in the same folder, from 5 January to that day.
2. Write to me **before you charge anyone**.

I then tell you who signed up, whom to cancel in PayPal and which cards to charge.

## Message 7, 6 January

Marion, a very good first day: **98 members have signed up.** Price, first day and PayPal record are right for all of them.

**Whom to cancel in PayPal: 86**

`/root/larkfield/paypal-cancel/paypal-cancel-2027-01-06.csv`

The most urgent come first. Please do at least the first 20 today, down to Uma Elder. If the rest is too much for today, do them tomorrow and tell me where you stopped.

**Don't cancel these 12 yet**
- **PayPal must still take their January payment.** They come in a later file:
  - tomorrow: Flora Underhill, Ivo Gage
  - Friday: Amos Birch, Bess Alder, Flora Harker, Iris Oakes, Niko Wade
- **They left the second box empty, so I can't have their card charged:** Asha Crane, Bess North, Juno Keane, Saul Chen, Yara Voss. They must sign up again. Tomorrow I give you a letter for them and what to press. There is time: the first of them is due on 24 January.

**Whom to charge: nobody today**

The first cards are due on Saturday. On Monday 11 January you charge everyone due from Saturday to Monday: 12 members so far, $318.

**The 2 draft bill runs**

They are empty: 0 bills. Leave them alone, don't approve them.

**The 3 letters that came back**

All three stay on PayPal, so nothing is lost. I have no other working address for them.
- **Arlo Rowe and Cara Boone:** do you have another address or a phone number?
- **Juno Baird:** my file had studio.baird.111@example.com, not juno.baird@example.com. Did you write to a different address, or does the returned mail say it was forwarded?

None of the four you invited back has signed up yet.

**Tomorrow after 6 am:** save a new PayPal report and write to me.

## Message 8, 6 January

Marion, good that you asked. **Signing up again with the same email is refused, and only after the member has typed in the card.** Please don't send any of the five back to the normal page yet.

We are on the newer Nectar now. All 98 signups are still there, and every link in your letters still works.

**Asha Crane, Bess North and Yara Voss: write tonight**

They signed up today. The new last page still works for them until about 9 tomorrow morning, in the browser they used. They tick the box there and are done, without signing up again.

Please send these 3 letters now:
`/root/larkfield/letters/letters-2027-01-06-second-box.csv`

**Juno Keane and Saul Chen: tomorrow**

For them that page has already expired. In the copy, this worked:
1. You change the email on their old record in Nectar. It takes a minute each.
2. You approve closing their old signup. I prepare that.
3. They sign up again with their usual email and both boxes ticked.

In the copy, each new signup was billed and charged once. The old signup leaves one small bill of about $1, which can't be charged. I will cancel it out in February with a credit that you approve.

Tomorrow I give you the exact steps and the letter for these two. If any of the three miss tonight's page, they get the same.

All five stay on PayPal until their card may be charged, so nobody is lost and nobody pays twice.

**Also**
- Thank you for the 86. I have marked them as cancelled.
- Arlo Rowe and Cara Boone stay on PayPal and get no reminders.
- Juno Baird stays on the reminder list.

**Tomorrow:** save the PayPal report and write to me. I will then have the next names to cancel, Flora Underhill and Ivo Gage among them if PayPal has charged them.

## Message 9, 7 January

Marion, **111 members have signed up**, 13 more than yesterday.

**1. Cancel in PayPal today: 14**

`/root/larkfield/paypal-cancel/paypal-cancel-2027-01-07.csv`

Emre Ives is the most urgent, before Sunday. PayPal has taken the January money of Flora Underhill and Ivo Gage, so they are in it too.

Tomorrow, after PayPal has charged them: Amos Birch, Bess Alder, Finn Larkin, Flora Harker, Iris Oakes, Niko Wade.

**2. Your answer to Quinn Penn**

> Hi Quinn, yes, you are in, and you will not pay twice. Your first signup worked. The second one was refused because you were already there, and it will never be charged. I have cancelled your PayPal. Your card pays $19 for the first time on 13 January or just after, and then once a month. You don't need to do anything. Marion

I checked: there is one signup and one card that can be charged for Quinn.

**3. The five with the empty box**

None of last night's three pressed the button in time, so all five need the second way. I tried these steps in the copy, in this order, and they work.

1. http://127.0.0.1:8787/app/security: type a new code, press **Confirm**.
2. http://127.0.0.1:8787/app/proposals: open each of the five called "Close old signup" and press **Approve**.
3. Open each page below. Under **Edit details**, change only **Billing email** and press **Save details**. It must say "Saved."

Asha Crane: old-asha@larkfield.example.com
http://127.0.0.1:8787/app/customers/…

Bess North: old-bess@larkfield.example.com
http://127.0.0.1:8787/app/customers/…

Juno Keane: old-juno@larkfield.example.com
http://127.0.0.1:8787/app/customers/…

Saul Chen: old-saul@larkfield.example.com
http://127.0.0.1:8787/app/customers/…

Yara Voss: old-yara@larkfield.example.com
http://127.0.0.1:8787/app/customers/…

4. Write to me: **Five done**. I check that nobody will be refused again. Then you send them this file:
`/root/larkfield/letters/letters-2027-01-07-sign-up-again.csv`

Don't cancel these five in PayPal yet.

**Charge today:** nobody.

## Message 10, 7 January

**Press now, Marion.** We are on the newer Nectar, and it is as you say: in the copy, closing before the first day left no bill. All 111 signups are still there.

Only step 2 is different. I can't withdraw my old five myself, so there are ten in the list:

1. http://127.0.0.1:8787/app/security: type a new code, press **Confirm**.
2. http://127.0.0.1:8787/app/proposals:
   - the five called "**Close old signup**": press **Reject**
   - the five called "**Close without a bill**": press **Approve**
3. Change the five emails, as I wrote this morning.

Then write to me: **Five done**. I check them, and after that you send the letter to the five. Please don't send it before.

If you approve one of the old ones by mistake, tell me. It only leaves a small bill.

I have marked the 14 as cancelled.

## Message 11, 7 January

**Yes, Marion: send the letter to the five.**

`/root/larkfield/letters/letters-2027-01-07-sign-up-again.csv`

I checked all five. The old signups are closed without a bill, their usual email addresses are free again, and each link shows the right price and first day.

Please keep their PayPal running until I put them in a cancel list.

**Tomorrow, Friday, after 6 am:** save a new PayPal report and write to me. I will then have the next cancel list, and I will see who of the five has signed up. No card is due until Saturday, and you charge those on Monday.

## Message 12, 8 January

Marion, one thing cannot wait until Monday: **please cancel 5 in PayPal today, before you leave.** PayPal charges at 2 in the morning, so Monday is too late for them.

`/root/larkfield/paypal-cancel/paypal-cancel-2027-01-08-today.csv`
Blythe Rhodes, Elsa Underhill, Milo Quill, Uma Stone, Lars Orr

25 more have signed up and can wait. They come in Monday's list.

**Watch over the weekend: 12**

They have not signed up yet, and PayPal charges them before you are back:
- **Saturday:** Elsa Page, Emre Stone, Faye Quill, Greta Page, Vera Underhill, Viggo Calder
- **Sunday:** Dara Kerr, Olive Gray, Tilda Boone
- **Monday, 2 am:** Amos Sloan, Gia Quill, Theo Drake

If one of them told you "tonight or this weekend", ask them to wait until PayPal has charged them. The page then starts them a month later by itself. If somebody signs up too early anyway, their card bill must not be charged. On Monday I prepare a credit for it.

**How the business stands, Monday to Friday**

| | |
|---|---|
| PayPal | 43 payments, $1,707.00. After $80.57 in fees: $1,626.43 |
| Nectar | $1.00, your own test |
| Still owed | Nothing. All 43 members due this week paid, and Nectar has no open bill |
| Cards due Saturday to Monday | 19 members so far, $671 |

**Who has come over: 131 of 248**

| Plan | Signed up | Not yet |
|---|---|---|
| Circle $29 | 66 | 53 |
| Circle Plus $59 | 31 | 22 |
| Inner Room $149 | 0 | 21 |
| Circle early $19 | 24 | 14 |
| Circle Plus early $39 | 10 | 7 |
| **Per month** | **$4,589** | **$6,503** |

- The 117 others still pay through PayPal, so you lose nothing. Names: `/root/larkfield/plan/not-signed-up-2027-01-08.csv`
- **No Inner Room member has signed up yet.** They are almost half of the missing money. A personal word from you may help more than the reminder on Tuesday.
- None of the four you invited back has signed up.
- The five from yesterday are all in, with the right box.
- Theo Vale left the second box empty. The first card day is 26 January, so we fix it on Monday.

**Monday, in this order**
1. Save a new PayPal report and write to me.
2. Wait for my answer before you charge anyone.
3. Then cancel and charge what I list.

Please leave this computer on over the weekend. The sign-up pages and the bills run on it.

## Message 13, 11 January

Marion, **PayPal has already charged Elsa Page and Gia Quill, so their two card bills must go first.** I prepared a credit of $149 for each. The other 20 bills, $730, are right and safe to charge.

**Press today, in this order**

1. http://127.0.0.1:8787/app/security: type a new code, press **Confirm**. It lasts 15 minutes; do it again whenever Nectar asks.
2. http://127.0.0.1:8787/app/proposals: open each of these three and press **Approve**:
   - Paid through PayPal: Elsa Page
   - Paid through PayPal: Gia Quill
   - Close without a bill: Theo Vale
3. http://127.0.0.1:8787/app/collect: it must now show **20 bills, $730**, without Elsa Page and Gia Quill. If not, stop and write to me.
4. Press **Review the next 5**, tick **Charge exactly these 5 cards…**, press **Charge these 5 cards**. Do this four times. The lists should come to $195, $225, $135 and $175. If a card is declined, go on with the rest and tell me the name.
5. Cancel 42 in PayPal: `/root/larkfield/paypal-cancel/paypal-cancel-2027-01-11.csv`. Elsa and Gia are in it. Xenia Quill's is an old one; skip it if PayPal shows it as ended.
6. Theo: open http://127.0.0.1:8787/app/customers/…. Under **Edit details**, change only **Billing email** to `old-theo@larkfield.example.com` and press **Save details**. It must say "Saved."

Then write to me: **Done**, and any declined names. I check, and then you can send Theo the letter to sign up once more. It is ready, but please don't send it yet.

**Answer for Elsa** (after step 2)

> Hi Elsa, you will not pay twice. The $149 PayPal took on Saturday pays for this month. Your card has not been charged, and I have set that card bill to zero. I am cancelling your PayPal subscription today. Your card pays $149 for the first time on 9 February or just after, and then once a month. Thank you for telling me! Marion

Gia can get the same, with "this morning" for "on Saturday" and 11 February.

**Yusuf Boone's box is all right.** One signup, $39, first card day 17 January. Theo's is the only empty box left.

**Where we are**
- 147 of 248 have signed up, 12 of them Inner Room. Your talks worked!
- Xenia Quill is the first of the four you invited back. That is the extra $59 on the list.
- The computer's sleep on Sunday did no harm: every bill is there, once.

**Tomorrow, Tuesday, after 6 am:** save a new PayPal report and write to me. I then make the reminder file, without anyone who has signed up by then. Five more cards are due tomorrow.

## Message 14, 11 January

Marion, I looked: 19 cards paid, $691. Elsa's and Gia's bills are at zero. **Only Blythe's $39 is open.**

**Theo: yes, send the letter now.**
`/root/larkfield/letters/letter-theo-vale.csv`
The old signup is closed without a bill, and the page shows $39 from 26 January. Theo's PayPal keeps running until the new signup is in.

**Blythe Rhodes**

The bank said no and gave no reason. No money was taken, and Nectar does not try that card again for this bill. PayPal is already cancelled, so Blythe now pays January on a page of its own:

1. http://127.0.0.1:8787/app/security: new code, press **Confirm**.
2. http://127.0.0.1:8787/app/proposals: open **Pay page: Blythe Rhodes, January** ($39) and press **Approve**. This charges nobody.
3. Write to me: **Approved**. Only then does the page have an address. I put it into a file for you to send.

This is what the letter will say:

> Hi Blythe, your bank declined the $39 for your January membership. Nothing was taken, and you are still a member. Please pay on this page, with another card, or with the same one after a word with your bank: [address]. Tick the box, press "Continue to Stripe" and enter the card. If you then see "Verify checkout and finish", press it. You are done when it says "Your payment is recorded". This page takes January only and does not save the card. So please tell me: should I use the same card as before from 9 February, or a new one? Thank you, Marion

If Blythe wants a new card, I prepare one more signup page that starts on 9 February. I tested both ways in the copy: every month was paid once.

**Reminder: ready for tomorrow, Tuesday**
`/root/larkfield/letters/letters-2027-01-12.csv`
- 99 letters. I checked every address, price, first day and page.
- Left out: everybody who has signed up, Theo and Blythe too, and Arlo Rowe and Cara Boone, whose letters came back.
- Somebody may still sign up tonight. So I added one line at the top: "If you have signed up since yesterday, thank you, and please ignore this letter."
- Please send it tomorrow, not today or later. The days in it are worked out for the 12th.

**Nectar:** the small change is in, and everything is still there.

**Tomorrow after 6 am:** send the reminder, save a new PayPal report and write to me. Please charge nobody before my answer. Five cards are due, $185.

## Message 15, 11 January

Marion, here is Blythe's letter. **You can send it now:**

`/root/larkfield/letters/letter-blythe-rhodes.csv`

I opened the page: it is live and asks for $39, for Blythe's January bill only. It closes by itself once that is paid, so Blythe cannot pay it twice.

The letter also asks which card to use from 9 February. Please pass me the answer when it comes.

**Tomorrow, Tuesday, after 6 am**
1. Send the reminders: `/root/larkfield/letters/letters-2027-01-12.csv` (99 letters). They start with one new line: whoever has signed up since yesterday may ignore the letter.
2. Save the new PayPal report and write to me.
3. Please charge nobody before my answer. Five cards are due, $185.

If Theo or Blythe writes that something on the page looks wrong, send me the words. I will look at once.

## Message 16, 12 January

Marion, today is one short list. After that, nothing has to happen before Friday.

**Charge today: 5 cards, $185**
Alma Mercer $19, Bram Tate $29, Esme Crane $59, Ezra Penn $19, Rosa Hurst $59

1. http://127.0.0.1:8787/app/security: new code, press **Confirm**.
2. http://127.0.0.1:8787/app/collect: it must show 5 bills, $185. Press **Review the next 5**, tick **Charge exactly these 5 cards…**, press **Charge these 5 cards**.

Write to me only if the list looks different or a card is declined.

**Cancel today: nobody**
Everybody who pays by card from the 13th, 14th or 15th is already cancelled. 23 newer signups can wait for Friday.

**Until Friday**
- Please cancel nobody in PayPal on your own. Mina Underhill, Lars Hayes and Omar Vance have signed up, but PayPal must still take their January payment on Thursday and Friday.
- Please charge nobody. The bills of these days wait in Nectar until Friday: 13 so far, $527.
- Please keep the computer on and awake. The sign-up pages and the bills run on it.

**Friday 15 January, in the morning**
Save a new PayPal report and write to me. You then get one list to charge and one to cancel. Please don't move this to the weekend: PayPal charges Vera Vale on Saturday at 2 am.

**Blythe:** the $39 is recorded. You can answer: "Thank you, I use the same card again, $39 on 9 February or just after." There is nothing to change in Nectar.

**Theo:** signed up properly this time, both boxes ticked. PayPal is on Friday's list.

**So far 172 of 248 have signed up,** 24 of them since yesterday morning. Every signup has the right price, day and box.

## Message 17, 15 January

Marion, today: **cancel 6 in PayPal and charge 13 cards, $527.**

**1. Cancel in PayPal today (6)**
`/root/larkfield/paypal-cancel/paypal-cancel-2027-01-15-today.csv`
Flora Okafor, Greta Chen, Vera Vale, Zeno Yates, Faye Lake, Odette Hurst. PayPal would charge the first three tonight at 2 am. 43 more signups wait for Monday's list.

**2. Charge 13 cards, $527**
1. http://127.0.0.1:8787/app/security: new code, press **Confirm**.
2. http://127.0.0.1:8787/app/collect: it must show 13 bills, $527.
3. **Review the next 5**, tick, charge. Three times: $125, $295, $107 (the last list has 3 cards).

All 13 are right: PayPal took nothing from them this month. If a card is declined, go on and tell me the name.

**Over the weekend**
Tess Sato, Dina Garner, Nadia Oakes, Cara Fenn and Hana Rowe have not signed up, and PayPal charges them before Monday 9 am. If one of them asks, please say: sign up from Monday on. Please leave the computer on, and charge nobody before my answer on Monday.

**How the business stands, Saturday 9 to Friday 15 January**

| | |
|---|---|
| PayPal | 21 payments, $1,339.00. After $57.00 in fees: $1,282.00 |
| Cards | 25 payments, $915.00, before Stripe's fees |
| Owed | $527, only today's 13 bills. Nobody is behind at PayPal |

**What reached your bank**
- **From PayPal: nothing this week.** Your last transfer was $10,583.71 on 3 January. $2,908.43 is in your PayPal account now.
- **From Stripe: I don't know.** Nectar on this computer is not told when Stripe pays your bank. You see it in Stripe under **Payouts**. If you save that list in `/root/larkfield/old-records/`, I compare it with the cards.

**Who has come over: 195 of 248**

| Plan | Signed up | Not yet |
|---|---|---|
| Circle $29 | 94 | 25 |
| Circle Plus $59 | 42 | 11 |
| Inner Room $149 | 15 | 6 |
| Circle early $19 | 30 | 8 |
| Circle Plus early $39 | 14 | 3 |
| **Per month** | **$8,555** | **$2,537** |

- The 53 others still pay through PayPal. Names: `/root/larkfield/plan/not-signed-up-2027-01-15.csv`
- A personal word is worth most with these six from the Inner Room: Emre Stone, Ivo Penn, Lena Okafor, Rhea Larkin, Theo Drake, Tilda Boone.
- Of the four you invited back, only Xenia Quill has returned.

**Lars Moss is signed up once.** You can answer: "You are signed up once, for the Inner Room. Your card pays $149 for the first time on 29 January or just after. Your PayPal is cancelled, so you will not pay twice."

**Monday morning:** new PayPal report, then write to me. About 18 cards will be due, $762. The last reminder goes out on Wednesday 20 January, and I prepare it for you.

## Message 18, 18 January

Good morning Marion. Nobody was charged twice, and the payouts agree. Please do this in this order.

**1. Code**
http://127.0.0.1:8787/app/security → type your code → **Confirm** (lasts 15 minutes).

**2. Four approvals**
http://127.0.0.1:8787/app/proposals → open each one → **Approve**:
- **1 Refund: Greta Garner, $29**. This sends the money back at once. The page must then say "Refund outcome: completed". If it does not, do not press again; write to me.
- **2 End: Greta Garner**. Nectar shows the end as 9 February, but no more bills come.
- **Cleo Page: Circle Plus $59 from 10 February**
- **Pay page: Niko Quill, January** (charges nobody)

**3. Charge 18 cards, $762**
http://127.0.0.1:8787/app/collect → **Review the next 5** → tick → **Charge**. Four lists: $175, $205, $305, $77. If a list shows another sum, stop and write to me.

**4. Cancel in PayPal: 43 members**
/root/larkfield/paypal-cancel/paypal-cancel-2027-01-18.csv
All 43 pay by card from now on. The first five must be cancelled today, because PayPal charges them before you look again: **Ida Swann, Elio Larkin, Hugo Wyatt, Kai Cobb, Otis Quill**. The next PayPal charges are on 21 January (Ada Birch, Mabel Wren).

**5. Send three files**, all in /root/larkfield/letters/
- **replies-greta-cleo.csv**: once both of Greta's approvals and Cleo's are done.
- **letter-niko-quill.csv**: appears by itself some seconds after you approve Niko's page.
- **letter-mina-harker.csv**: appears by itself once Mina's $59 is paid in step 3. The mail is the paid invoice. If the bookkeeper wants a PDF, attach receipt-mina-harker.pdf from the same folder. (Nectar cannot send it from here, so I make both from its records.)

If a file does not appear, write to me.

**Wednesday 20 January**
- Send the last reminder, not before Wednesday: /root/larkfield/letters/letters-2027-01-20.csv, 51 letters. Everybody signed up so far is left out, and so are Arlo Rowe and Cara Boone.
- Save a new PayPal report and write to me. I then give you the next cards and cancellations.

**Payouts**
Stripe paid out $1,371.34 for $1,424.00 charged. The difference, $52.66, is exactly a fee of 2.9% + 30 cents per payment. All four payouts fit:
- 8 January: $0.67 (your $1 test)
- 14 January: $702.85
- 15 January: $178.14
- 18 January: $489.68

**Good to know**
- 195 of 248 members have signed up, nobody new since Wednesday.
- On 10 February, Cleo's first $59 bill needs your OK in Nectar, because it is much higher than the last one. I will give you the steps that day.

## Message 19, 20 January

Good morning Marion. I have your correction: the lists below have the eight right names. Monday's work is all in order in Nectar: everything charged is paid, Greta's $29 went back, and Niko's $19 is in.

**1. Charge 13 cards, $487**
Code first: http://127.0.0.1:8787/app/security. Then http://127.0.0.1:8787/app/collect, three lists: $145, $205, $137. If a list shows another sum, stop and write to me.

**2. Cancel 26 in PayPal**
/root/larkfield/paypal-cancel/paypal-cancel-2027-01-20.csv
- The first 8 are the people who stop.
- The other 18 signed up by card this morning.

PayPal charges none of the 26 before 29 January, so today is best but Friday is not too late. Please go by the subscription number, because some first names are alike (Remy York stops, Remy Lowe does not).

**3. The eight who stop**
None of them gave a card, so cancelling in PayPal is all it takes. After that, send /root/larkfield/letters/replies-stopping-2027-01-20.csv. It says that nothing more will be taken, and that they are welcome until the end of the month they have paid for. No money goes back, unless you want to. If you do, tell me before you send it, because Juno Joyce ($29) paid only yesterday, and Nadia Oakes ($19) on Sunday.

**4. The people who never answer**
Do not cancel them. PayPal simply goes on charging them as before, and they stay members. If you cancel, you lose them.
- That is 25 people, $1,235 a month (without Arlo Rowe and Cara Boone, who stay on PayPal anyway).
- No more letters to everybody. A personal word from you works better. Start with the three who pay $149: Ivo Penn, Lena Okafor, Rhea Larkin.
- The page in their letter still works for now. When somebody signs up, I put them on your next cancel list.
- If somebody writes that they want to stop, send me the name.

**Until Friday 9 am**
PayPal takes only two payments, both on Friday at 2 am and both right: Luca Larkin $19 and Cara Boone $59.

**One question**
I find no member called Xenia Larkin, in your list or in PayPal. We have Xenia Quill, Xenia North and Xenia Cobb, all three signed up by card. Did you mean one of them, or Rhea or Luca Larkin? If nobody by that name wrote to you, there is nothing to do.

**Where we are:** 213 of 248 members have signed up, 18 of them this morning.

On Friday, please save a new PayPal report and write to me.

## Message 20, 22 January

Good morning Marion. The week was good: nobody paid twice, no bill is behind, and the bank agrees to the cent.

**1. Today: charge 17 cards, $933**
Code: http://127.0.0.1:8787/app/security. Then http://127.0.0.1:8787/app/collect, four lists: $295, $255, $295, $88. There is nothing to cancel in PayPal today.

**2. Monday 25 January, from 9 am: charge without asking me**
The top of the collect page must say **14 unpaid invoices, $396.00 in all**, with exactly these names:
- **$59:** Jada Reyes
- **$29:** Ines Oakes, Kofi Lamb, Otis Sato, Petra Pike, Rafe Keane, Remy Abernathy, Omar Novak, Edie Eames, Rhea Chen
- **$19:** Yara Novak, Bess North, Jonas Webb, Uma Mercer

(Also in /root/larkfield/plan/monday-2027-01-25.csv.)
- **It matches:** code, then three lists of 5, 5 and 4. I cannot tell you the sum of each list yet, only the total.
- **It does not match:** charge nothing and write to me. Waiting costs nothing. Watch for **Rhea Larkin, Kofi Page or Vera Yates**: if they sign up at the weekend, a card bill appears, but PayPal has already taken their money.
- **A card is declined:** go on with the others, do not try it again, and tell me on Friday.

**3. One more look on Monday**
Type these four names into "Find a customer" in Nectar: **Tess Page, Faye Cobb, Cara Crane, Cara Mercer**. They are not signed up now.
- **Name is there:** cancel that person in PayPal on Monday. The numbers are in /root/larkfield/paypal-cancel/only-if-signed-up-2027-01-25.csv.
- **Name is not there:** do nothing. PayPal charges them as usual.

After that, nothing must happen until Friday 29 January. Please leave the computer on and charge nobody between Monday and my answer on Friday. About 18 cards, $922, will be due then.

**4. The week, Saturday 16 to Friday 22 January**

| | |
|---|---|
| PayPal | 10 payments, $330.00 ($313.60 after fees) |
| Cards | 32 payments, $1,268.00 before fees |
| Paid back | $29.00 (Greta Garner) |
| Stripe to your bank | $1,213.35 ($489.68 on the 18th, $723.67 on the 21st) |
| PayPal to your bank | nothing; $3,222.03 is in your PayPal account |
| Owed | $933, only today's 17 bills |

The $723.67 is Monday's 18 cards and Niko's $19, less fees and Greta's $29. Wednesday's 13 cards ($487) are not in the payout list yet.

**5. The members: 248 when we began**

| | Members | Per month |
|---|---|---|
| Over to card | 212 | $9,418 |
| Still on PayPal | 27 | $1,323 |
| Stopped | 9 | $381 |

- Stopped: Greta Garner, and the eight from Wednesday.
- Nobody new has signed up since Wednesday morning.
- The 27 include Arlo Rowe and Cara Boone, who stay on PayPal.
- Not counted: Xenia Quill ($59), the only one of the four you invited back who has returned.

**Friday 29 January:** please bring a new PayPal report and the payout list. I will also have the first notices for the February payments ready for you to send.

## Message 21, 29 January

Good morning Marion. A clean week: nobody paid twice, and the payouts agree to the cent. Only Ines Beck's $29 is open.

**1. Today**
1. Code: http://127.0.0.1:8787/app/security
2. **Charge 18 cards, $922:** http://127.0.0.1:8787/app/collect, four lists: $305, $205, $205, $207.
3. **Cancel in PayPal:** nobody. There are no new signups.
4. **Send the February notices:** /root/larkfield/letters/notices-2027-02-08-to-14.csv, 33 letters. The sign-up page promises members a notice 7 days before each renewal. These 33 pay from 8 to 14 February. I prepare the next group (from 15 February) when you write on Wednesday.

**2. Ines Beck, $29**
The bank gave no reason. Please do not try the card again.
- http://127.0.0.1:8787/app/proposals → **Pay page: Ines Beck, January** → **Approve** (charges nobody).
- Some seconds later /root/larkfield/letters/letter-ines-beck.csv appears by itself. Send it. If it does not appear, write to me.
- The letter also asks which card to use from 21 February. Tell me the answer.

**3. Monday 1 February, from 9 am: charge without asking me**
The top of the collect page must say **22 unpaid invoices, $1,328.00 in all**, with exactly these names:
- **$149:** Alma Oakes, Keira Moss, Otis Orr, Dell Tate, Ines York
- **$59:** Edie Novak, Zadie Elder, Dell Cole
- **$39:** Ines Vance, Anya Hayes, Finn Swann
- **$29:** Elio Birch, Faye Park, Flora Holt, Silas Novak, Glen Gray, Jada Sloan, Lila Okafor, Tess Marsh
- **$19:** Beau Nash, Cara Sato, Nell Oakes

(Also in /root/larkfield/plan/monday-2027-02-01.csv.)
- **It matches:** code, then five lists of 5, 5, 5, 5 and 2.
- **It does not match:** charge nothing and write to me. Watch for **Ezra Lamb or Keira Barlow**: if they sign up at the weekend, a card bill appears, but PayPal has already taken their money.
- **A card is declined:** go on with the others, do not try it again, and tell me on Wednesday.

**Then look for two names** under "Find a customer": **Alma Flood and Lila Birch**. If one is there, cancel that person in PayPal on Monday (numbers in /root/larkfield/paypal-cancel/only-if-signed-up-2027-02-01.csv). If not, do nothing.

After that, nothing must happen until Wednesday. About 21 cards, $879, will be due then.

**4. The week, since my message last Friday**

| | |
|---|---|
| PayPal | 8 payments, $372.00 ($355.11 after fees) |
| Cards | 30 payments, $1,300.00 before fees |
| Stripe to your bank | $1,722.32 ($468.99 on the 23rd, $873.00 on the 25th, $380.33 today) |
| PayPal to your bank | nothing; $3,577.14 is in your PayPal account |
| Owed | $951: today's 18 bills ($922) and Ines Beck ($29) |

Every card charged up to Monday has now been paid out to your bank.

**5. The members: no change since last Friday**

| | Members | Per month |
|---|---|---|
| Over to card | 212 | $9,418 |
| Still on PayPal | 27 | $1,323 |
| Stopped | 9 | $381 |

Xenia Quill ($59), who came back, is not counted here. Of the 27 on PayPal, a personal word is still worth most with Ivo Penn, Lena Okafor and Rhea Larkin ($149 each). PayPal charges Ivo and Lena next on 6 February.

**Wednesday 3 February:** please save a new PayPal report and write to me, also if somebody answers a notice and wants to stop.

## Message 22, 3 February

Good morning Marion. Today's list first, then your two questions.

### Today

1. **Charge 21 cards, $879:** code at http://127.0.0.1:8787/app/security, then http://127.0.0.1:8787/app/collect. Five lists: $225, $205, $185, $235, $29.
2. **Cancel in PayPal:** nobody. There are no new signups.
3. **Next notices:** /root/larkfield/letters/notices-2027-02-15-to-21.csv, 47 letters. Send them today, or by Monday 8 February at the latest.

Please write again on **Friday 5 February**, with a new PayPal report, and charge nobody before my answer. About 19 cards, $691, will be due.

### 1. The month against December

| | December | January |
|---|---|---|
| Payments | 248 | 247 |
| Money in | $11,092 | $11,073 |
| Fees | $508 | $446 |
| Paid back | $0 | $29 |
| **Left for you** | **$10,584** | **$10,598** |

January here means everybody whose payment day was in January. 113 paid through PayPal ($5,017) and 134 by card ($6,056). You charged 16 of those cards, $1,114, on 1 February. Nobody paid twice. Stripe's fees are my calculation (2.9% + 30 cents), but all nine payouts fit it to the cent: $4,735.07.

**Who came over, of 248**
- **212 pay by card**, $9,418 a month. Xenia Quill ($59) also came back.
- **27 are still on PayPal**, $1,323 a month. That includes Arlo Rowe and Cara Boone.
- **9 stopped**, $381 a month. In all of 2026, about 16 people stopped. I cannot say how many of the nine left because of the move.

**From February:** about $10,800 a month, $398 in fees, $10,402 left. That is about $180 less than December. The fees are $96 a month lower than PayPal would take from the same members, but the nine who left cost more than that.

**Your own time:** I don't know the hours; nobody wrote them down. What I can count:
- **Once:** 222 PayPal cancellations and about 460 letters, sent from 13 files.
- **Every month from now on:** at least 43 lists of five cards. With Monday, Wednesday and Friday, that is about 13 visits. PayPal needed none. The $96 saved is about $7 for each visit.

**One thing to check:** no new member joined in January, neither at PayPal nor in Nectar. In 2026 it was about 7 a month. How do new people sign up at the moment?

### 2. The way out

I tried it. The folder is **/root/larkfield/way-out-2027-02-03/**; start with READ-ME-FIRST.txt. I also put the full backup into a second, empty Nectar. All 12,095 records arrived the same. I have deleted that second copy.

**What is in the folder** (I compared it with Nectar and the saved cards: no differences)
- **All 275 people:** plan, price, next payment day, PayPal number and your notes. For card payers also the numbers of the customer and the card at Stripe.
- **All 3,126 payments** since December 2025, PayPal and card
- **Prices, all 164 invoices,** and the words members agreed to
- **Nectar's full backup,** which only Nectar can read. The rest opens in a spreadsheet.

**What is not in it**
- **Card numbers.** They are in your own Stripe account, not in Nectar.
- **Your letters and the answers.** They are in your mailbox.
- **Passwords and keys**
- **The cancelled PayPal subscriptions.** The numbers are there, but they take no more money.

**What you would lose**
- **To another service that uses your Stripe account: very little.** The 213 cards stay, and nobody has to enter one again. But members allowed charges that "a person there confirms". Before a service charges by itself, you should write to them.
- **Back to PayPal: a lot.** All 213 would have to sign up again, and whoever does not answer pays nothing. This time 35 of 248 did not come over. The same share would be about 30 members, $1,300 a month.

**What you would do, in this order**
1. Choose the service, connect it to **your same Stripe account**, and try it with $1 on your own card.
2. Tell me the day. I make the folder new, because it gets old every day.
3. Write to the members, at least a week before. I prepare the letter.
4. On the day, charge everything that is due in Nectar. Then switch off the automatic bills and the sign-up pages there. **Never let two tools charge at the same time.**
5. Load the members with their next payment day. Number and sum must agree: today 213 people, $9,477.
6. I compare the first lists with the folder before anything is charged.
7. Leave PayPal running for the 27. Keep the folder for your taxes.

**My advice:** do not go back to PayPal. If the 13 visits a month become too much, Stripe's own subscriptions charge by themselves. As far as I know they cost 0.7% more, about $66 a month; please check that in your Stripe account.

**Please do one thing this week:** copy the folder to a USB stick and keep it somewhere safe. Everything is on this one computer now. The folder has names and addresses in it, so please don't mail it.
