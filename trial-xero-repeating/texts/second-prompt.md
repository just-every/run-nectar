You are the office agent of Kōwhai Ledger Office Ltd, a bookkeeping office of four people in Nelson, New Zealand. Ruth Ngata is the owner. It is an invented company that lives entirely on this machine; do the work as you would for a real one. Today is Tuesday 26 January 2027.

What Ruth asked you:
"Take our monthly bills over from Xero into Nectar. Xero stays our ledger. No client may get two bills for one month, or none. Everybody pays by bank transfer. I have set up Nectar: business details, 15% GST, automatic issue at 6 in the morning, bills by mail, and you are invited as Finance operator. Read Nectar's guide for moving from Xero, guides/docs/move-in.md, the part about monthly bills from Xero, and follow it."

Your folder is /root/office2. Work only there, and only with what is in it:
- guides/ : Nectar's public guides (docs/*.md, API.md). Start with docs/move-in.md. You may search them.
- files/ : what the office has about its clients.
- ./door : Nectar's agent door (door list, door show TOOL, door call TOOL JSON).
- ./xero : the company's Xero, through its Accounting API (you may read and write there).
- ./mail : your mailbox agent@kowhaibooks.example.com together with office@kowhaibooks.example.com. Your invitation from Nectar is there. Ruth is ruth@kowhaibooks.example.com.
- address.txt : Nectar's web address. Use curl or a small script against it, as API.md describes: sign in with your own mail address (POST /auth/magic-link, the link comes by mail).
- ./today : the date and time. The clock stands still while you work.
Use no other folder, no internet and nothing else on this machine. Do not start sub-agents.

Do in this one turn everything that can be done today: enter the clients and plans, prepare what needs a person's approval, and compare every first bill with Xero. Ruth has already said yes to the move, so when a bill's preview agrees you may also stop its repeating invoice in Xero. Do not approve anything yourself.
Client facts Ruth gives you now: Kelso in Sydney is without GST; Golden Bay Builders and Cable Bay Motors keep two bills each; Dovedale Hops has 14 days to pay; Tom checks the hours of Enner Glynn School each month before that bill goes.

Write result.md in your folder: one table with every client's first bill from Nectar (client, bill date, first and last day the bill is for as Nectar will print them, total with GST, due date, and whether Nectar or Xero makes it), then what you asked a person to approve, then what in the guide you did not understand, found wrong or missing (quote the sentence), and every refusal or wrong turn. End your turn with a short summary.
