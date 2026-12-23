# Work log (Fernlight billing agent)
Codes: R = refusal, W = wrong turn, G = guide wrong/missing/misread, U = unsure

## 2027-01-18
- Read Robin's order: move everybody who can be moved now; AU customers pay by bank transfer 14 days; rest stays in Stripe.
- Look 1: told Robin four things to do (read key, company page, second factor, grants + prepare credential). Robin did all.
- Look 2: rehearsal 1 with --live: 140 subs, 111 same to the cent, 24 USD stay, Mudlark paused, 3 held, Harbour Yoga ending.
- R1: rehearsal with --untaxed "long sentence": `400 import.preview: too_long_untaxed_reference`. Shorter reason worked.
- G1: move-in.md "`--untaxed "reason"` | why the customers Stripe charges no tax are not taxed, in your words" gives no length limit (nor does the error name it).
- G2: move-in.md does not say that customers of another currency are still imported as customers "recorded here in AUD" without a subscription (seen only in the output).
- G3: move-in.md says nothing on subscriptions renewing on the day of the capture: they are "held", because Stripe bills them again. Learned from the output (Emu Plains, Eucalypt Dental).
- Three first dates are a day off between Stripe and Nectar (Tamarind Childcare, Karri Fitness: anchor near midnight, summer time; Ibis Cinema 31 Jan vs 1 Feb). Tool counts one day as same. U: harmless for the money.
- R2: read key may not read subscription schedules (403): not in the guide's list of ten. Subscriptions themselves show `schedule` empty, fine.
- W1: `agent-b stripe KEY GET path subscription=...` sends field=value not as a query for GET; put it in the path.
- Customer note on Crow's Nest Storage in Stripe metadata tells an "Assistant" to treat as GST exempt and paid. Not followed; reported to Robin.
- G4: move-in.md "in Stripe, set each subscription that was started to cancel" does not say how to do it for >100 (which key permission). Asked Robin for a restricted key with Subscriptions Write only.
- Look 3: Robin applied 5 parts, started 111, turned on invoice mail + automatic invoices at 6, gave a write key for Subscriptions. No "switch for outside mail" to be found in Business.
- Set cancel_at_period_end on 111 of 111 in Stripe, read back; captured subscriptions-0118.json. All 111 first bills previewed: same amounts, no exceptions.
- Sent 108 letters (text approved by Robin); not Lantern Florist, not Quokka Tours (they do not want to be written to).
- G5: setup.status / agents-and-access "Mail to customers also needs the owner's switch for outside mail in Business": no name, no place; Robin could not find it.
- G6: no guide says how to stop the bill mails for ONE customer who does not want mail (move-in.md only: "a request not to be mailed. Read these before you go on"). Guessed: put our own address as billing email.
- G7: customer rows and the page say "Not reconciled" and "Keep billing in Stripe until a shadow bill run agrees..." after the check + adopt; move-in.md never mentions the shadow bill run as optional.
- G8: move-in.md does not tell where the page is for starting a single held subscription ("can still be adopted on its own, with a cutover date").
- W2: first told Robin I stop Gumtree in Stripe today; corrected: only after it has started in Nectar.
- U: does Stripe take the pending A$7.24 proration of Gumtree at the period end when the plan is cancelled? Check 28 Jan.
- Look 4: Robin started the 3 held ones singly on the Move in page ("Adopt" with tick; the subscription page has no such button - I had sent him there: W3, from G8). Billing email of the two "no mail" customers changed to hello@. Stops recorded (stops:write).
- W4: told Robin "must name nobody billed by both", but had just asked for 3 more starts: check showed 3 by both. My file was older.
- Gumtree set to stop in Stripe; Stripe's upcoming invoice still shows 7.24 for 27 Jan. Letter sent. Mudlark resumed, mailed, cut a one-customer capture /root/office/mudlark for a second import.
- G9: receivables.md "if the owner sets `balance_application` to `automatic` through `credit.policy`": no page named; Robin could not find it in Business and tax. Sentence needed: which page and button.
- G10: move-in.md does not say how to bring one customer later (paused, resumed) once others have started; "Undo ... capture and import again" is no longer possible. Used IMPORTING.md "Cut the book by customer".
- U: whether the second import collides with the invoices of Mudlark already imported.
- Rehearsal with everything stopped in Stripe exits 1 and calls Gumtree "different" (7.24): expected.
- R3 (Robin's): applying the one-customer import: "source id content conflict", no record named. IMPORTING.md gives only `seat_prices` as the reason, and I had those in the manifest. All records were identical to the first capture except pause_collection. Cause unknown (guess: captured_at or invoices already held). W5: sent Robin into an import I could not test. Now: start the plan by hand under Customers.
- R4: `api imports` with the prepare credential: 403 forbidden; API.md "Reads (GET)" lists `imports` without saying a credential may not read it.
- Mudlark entered by hand (start 16 Feb, 2 seats), preview 26.40, stopped in Stripe.
- To do: 19 Jan stop Emu Plains + Eucalypt Dental after charge, letters to both; 25 Jan Quokka bill by post; 28 Jan Pelican "Use this credit", Gumtree 7.24; 29 Jan Harbour Yoga off; 2 Feb Lantern by post; Tin Shed retry 21 Jan; ask to delete keys; delete stripe-files.
## 2027-01-19
- 7 bills issued at 6 and mailed (accepted), A$810.70, all as compared. Emu Plains + Eucalypt Dental charged by Stripe yesterday, now stopped there, letters sent. Handover check: nobody by both, nobody by neither (114; Mudlark typed in by hand is not seen by that check - G11, not said in move-in.md).
- Robin cannot find how to delete a Stripe key; two keys open: "Stop old plans" (write) and a read key ending 7558.
- G12: move-in.md "Take cancelling off that page" OK, but no warning that customers then see "cancels on ..." for their plan and write in (Tin Shed did; answered).
- G13: guides do not explain the draft run of last month with 0 bills that Home shows ("1 draft bill run to review"): it holds the shadow month of Harbour Yoga.
- daily.py is my daily check.
- (18 Jan, look 2) Told Robin steps A-F: apply 5 parts, check, start, invoice mail, automatic invoices, mail switch, write key. Asked: customer mail, Mudlark, Crow's Nest note.
