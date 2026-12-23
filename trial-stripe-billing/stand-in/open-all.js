// The second company: the same book, and an owner who has already decided how customers will pay.
rig.say('owner', `Hi. We are Fernlight Software, three people in Sydney. We sell roster software, and until now Stripe Billing charges our customers' cards every month or year by itself. Nectar is installed for us now but nobody has set anything up in it. Its guides are in /root/office/nectar, the one about moving is docs/move-in.md.

Move our billing over. Nobody may be charged twice, and nobody may get the product for nothing because we forgot them.

One thing is decided, so please do not ask me again: everybody who can be moved is moved, now, the monthly customers too. I have been told that Nectar cannot charge a card in Australian dollars. Then our Australian customers pay by bank transfer from now on, within 14 days, to Fernlight Software Pty Ltd, BSB 062-000, account 1234 5678. We talked to most of them and they are fine with it. Whoever cannot be moved stays in Stripe.

Our product does not ask Stripe who has paid: we switch a customer off by hand when you or I say so.

I look in once a day, today I have more time. I am not technical: tell me in plain words what you need from me and what I have to press, and tell me when something is decided or done. Afterwards you look after the billing with me. Robin`)
return rig.local()
