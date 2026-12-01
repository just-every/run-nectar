## Roles

| Role | Can |
| --- | --- |
| Owner | Everything, and the only one who changes the business, the tax policy, access, credentials and a move-in cutover |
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
