## Roles

| Role | Can |
| --- | --- |
| Owner | Everything, including exclusive control of business settings, tax policy, member access and move-in cutover |
| Finance operator | Keep records, import usage, prepare and approve bill runs, record payments and work receivables |
| Accountant | Read and export billing records, including reports |
| Collections | Work receivables and read the related billing records |
| Sales | Read customers, catalogue and subscriptions and draft changes for approval |
| Support | Read customer billing records, add notes and issue credits up to the owner-set limit |
| Developer | Read billing records and manage agent credentials and webhooks |
| Custom | Use the capabilities the owner selects under **Custom roles** |

Every page, form, API call and download checks the role itself.

## Give someone access

Open **More → Access → Give someone access** with their name, email and role,
and press **Invite**. For someone who reconciles the books, choose
**Accountant**. Choose a custom role if they should see only selected
record types. In a hosted installation with mail configured, the member
opens the invitation and subsequently signs in with their own email.
**End access** ends their access and every session they hold.

### Rehearse locally with the invited member

Local delivery stays in the outbox. The owner can rehearse on the same
computer using a separate browser profile or private window. Open the private
link printed by the ordinary `rer dev` command in that window. Once the app
opens, go to `/signin` at the same origin and choose **Sign in as** followed
by the invited person's name. The separate profile keeps the original owner
session available. Keep the owner link private and use this procedure for
local testing. Honor any configured second factor in each fresh session.

As the accountant, open **Customers**, search for a known customer and
download their records from **More → Exports**. Check that **Add a customer**
and the owner's people-management controls are absent. If your integration
calls the API, repeat its normal read and try a write with the member's
session. The write should receive HTTP 403. As owner, use **End access** and
verify that the old member session can no longer read customer records.

### Restore sign-in after a backup

A `.rer` archive retains Nectar roles and membership history. Fresh setup
establishes the owner and the restored team's native sign-in identities need
fresh invitations. In **More → Access**, select **Restore sign-in** beside
each intended member marked **Sign-in needed**. This keeps their existing
role. Use **Resend invitation** if delivery failed or the first link expired.
Use **End access** for anyone who should lose access, including members with
pending invitations. Ask each reinstated member to sign in and verify their
access. A member marked **Enterprise sign-in needed** requires enterprise
identity recovery with their provider before they can sign in again.

## Multi-factor sign-in

Under **More → Access → Multi-factor sign-in**, the owner requires a second
factor for chosen roles (the suggested selection includes Owner, Finance, Support and Developer) or for everyone. A
required member opens **More → Sign-in security**, adds an authenticator app or
a passkey, and keeps the ten one-time recovery codes shown once. Until they
have a factor and have confirmed it in their current session, every page,
form, API call and download sends them back there.

Credits, access and credential changes, changing the requirement and adopting
a moved-in subscription ask for a fresh code once the last check is more than
15 minutes old. **Reset factor** on Access removes a member's factors and
signs them out everywhere. Agent credentials can never do any of these.

Authenticator-app secrets are sealed with the installation's `MFA_KEY`, which
setup generates. Keep a copy with your archives: a restore without it puts
members back at enrollment, with the reason shown on Sign-in security.

## Delegate billing reads

Pair the installation owner through Business. Obtain the owner's permission
for each kind of work before granting it. Use signed MCP `tools/list` and
`tools/call` at `/mcp`. Each tool needs its own grant, current consent and
an answered company policy. The five book reads use `sensitive`. Billing
summary keeps its existing `standard` policy and separate grant.

**Who can sponsor a read?** The owner can sponsor all six. A staff sponsor
needs an existing active Business person ID linked to their native operator
ID and listed in the current signed team for the same Business. This edition
does not provision that link. A fresh invitation, matching email or Business
admin role cannot establish it. Without the link, keep using the owner.
Provider-managed staff and staff who require a native second factor cannot
sponsor these reads because the grant carries no session proof. Setup and
customer billing still require the owner.

Nectar checks the active operator and membership, including saved custom
permissions, on discovery, execution and approved retries. Full `read`
covers every family. Otherwise the sponsor needs every listed family.
For example, Collections can sponsor reminder plans and refund status.
A custom role with only `read.reports` can sponsor monthly revenue but
cannot read the summary. Use exact IDs from trusted installation records.
Verify the requester's association with the account independently before
disclosing customer information.

| Tool | Grant | Native read families | Arguments | What to check |
| --- | --- | --- | --- | --- |
| `nectar.invoice.preview` | `read.invoice_preview` | Subscriptions, invoices | `subscription` UUID and `period` YYYY-MM | Compare each live calculation's pretax, tax, total and exceptions. The billing date is the scheduled billing day. Only `issued` identifies an issued calculation. |
| `nectar.reminder.plan` | `read.reminder_plan` | Customers, invoices, payments | `customer` UUID | USD overdue amounts, due dates and recorded causes. Promises pause reminders and an unresolved account dispute blocks the plan. Treat an unknown cause as unknown. |
| `nectar.refund.status` | `read.refund_status` | Invoices, payments | `invoice` UUID | Local USD requests, destinations and states. A balance credit has no cash effect. Escalate claimed or uncertain requests for reconciliation. Never initiate a replacement refund. |
| `nectar.collections.detail` | `read.collection_detail` | Reports, payments, invoices | UTC `from`, `to`, `asOf` | First payment applications and verified refund evidence by currency. |
| `nectar.revenue.month` | `read.revenue_month` | Reports | `period` YYYY-MM | Business-local USD pretax opening position plus net billings less recognized revenue equals closing position. Negative is accrued and positive is deferred. |
| `nectar.billing.summary` | `read.reports` | Reports, payments, invoices | `metric`, UTC `from`, `to`, `asOf` | Check coverage and denied sources before quoting a number. |

An autonomous read runs immediately. Review returns the figures with a
linked review in `/agents`. For staff sponsorship, select `role:owner` for
human review or prior approval. Only the owner can open those screens.
For `input_required`, route the request to the designated approver. After
approval, resume with the same arguments and `requestState`. Nectar reads
current records again. Stop on restriction,
withdrawn consent, Pause or Stop. Never grant a scope or approve a request
on the agent's behalf. An unavailable result cannot establish a zero.

For example, compare this request with `nectar.billing.summary` using the
same dates and `metric` set to `confirmed_collections` under its separate
`read.reports` grant.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nectar.collections.detail","arguments":{"from":"2026-11-22T00:00:00Z","to":"2026-11-24T00:00:00Z","asOf":"2026-11-24T00:00:00Z"}}}
```

Use complete coverage for a tie-out. Sum `netCents` within each currency.
The window includes `from` and excludes `to`. First applications are positive.
Refunds are negative under their first verified date source, `native` or
`processor`. A later match keeps that source. A `legacy` amount counts once
when both possible instants fall inside. A split window with
`refund_date_unknown` needs a wider comparison. Investigate
`refund_evidence_incomplete` before quoting any figure.

These reads leave drafts, approvals, schedules and reporting queues alone.
Keep existing no-send choices. Only native billing policies authorize
scheduled work. A plan never permits customer contact. Keep checkout
credentials on the trusted receiver. Preserve customer authorization
and the required human checks for refunds, posting and access. The owner
handles provider sign-ins and approvals, account creation, payments, paid
plans and legal commitments.

## Agent credentials

Under **Agent credentials**, the owner issues a credential with a name and
scopes:

- **prepare**: read records and propose work for approval.
- **usage**: submit usage events.

The key is shown once; Nectar keeps only its fingerprint. Send it as
`Authorization: Bearer …` to `/api/nectar/`. **Revoke** ends it immediately.

A credential never approves, finalizes, issues a credit, changes a record
directly or manages access.

## Proposals

With `prepare`, an agent proposes:

- **Contract terms** from a signed agreement, quoting each clause and flagging
  anything ambiguous.
- **A price change** for selected subscriptions from an exact date.
- **A usage correction** to a draft bill run, with its sources.
- **A collections reminder.**

Nectar computes each proposal's effect on invoices itself. Open **More →
Proposals** to read it, then **Approve** or **Reject**. A proposal whose
records changed after it was prepared cannot be approved; ask for a new one.
Approving a usage correction prepares the draft run again; its invoices still
need their own approval.
