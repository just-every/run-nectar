# Saltmarsh Outdoor Co. billing desk

Saltmarsh sells outdoor gear online and supplies guide services from its
Rockland, Maine warehouse. This example moves two wholesale accounts from a
fictional Chargebee customer export. The storefront keeps orders and inventory.
Nectar handles the billing desk’s USD invoices. Warehouse staff look up the
handoff for each account. Wholesale customers pay within 14 calendar days.

## Start the local installation

From a fresh checkout, install the launcher and export its PATH as described
in the [local guide](../../RUN-LOCALLY.md). Run these commands before the first
review launch so Saltmarsh owns the installation from the start.

```sh
rer install
mkdir -p .rer/local
install -m 600 examples/saltmarsh-outdoor/setup.answers.json .rer/local/answers.json
rer setup --answers .rer/local/answers.json --non-interactive
rer dev
```

On Linux containers with an unreaping PID 1, prefix both setup and dev with
`python3 scripts/with-linux-reaper.py` and use `rer dev --foreground`.
Open the private sign-in link locally and confirm setup. In a second shell
in this checkout, run `export ORIGIN=http://127.0.0.1:8787`, substituting
the actual `RER_READY` address.
The following applies the [billing profile](business.json) and the customer
portal name and color to the fresh installation.

```sh
PYTHONPATH=scripts python3 - <<'PY'
import json, os
from pathlib import Path
from nectar_local import LocalNectar
owner = LocalNectar(os.environ["ORIGIN"])
profile = json.loads(Path("examples/saltmarsh-outdoor/business.json").read_text())
if owner.api("business") is not None:
    raise SystemExit("Business already configured. Review its settings before making changes.")
owner.api("business.configure", profile)
owner.api("portal.configure", {"hosts": [owner.origin], "brand_name": profile["legal_name"],
                               "brand_color": profile["invoice_branding"]["color"]})
PY
```

## Move the accounts and hand off to the warehouse

1. In **More → Move in → Chargebee customers**, upload [customers.csv](customers.csv).
   Expect two new accounts, zero rejected rows and two values for
   `customer[cf_handoff]` under **Fields kept only in the original CSV**.
   Apply the exact preview. Copy its **Move ID** from the journal into the
   shell variable `MOVE_ID`.
2. Run the command below. Expect `chargebee:1007` → **Rockland pickup** and
   `chargebee:1012` → **Parcel**. Repeat it with the displayed `--apply DIGEST`
   to save those assignments. A fresh preview should report zero pending.
   After these edits the original move is protected from undo.

   ```sh
   python3 scripts/chargebee-categories.py "$ORIGIN" "$MOVE_ID" 'customer[cf_handoff]'
   ```

3. In **Customers → Add a customer**, add **Fog Bell Guides**, ID `SM-103`,
   billing email `bookings@fogbell.example.test`, handoff **Rockland pickup**.
   Search for `rockland pickup` and download the filtered customer CSV. It
   should contain Muscongus Guide Service and Fog Bell Guides.
4. In **More → Access → Custom roles**, define **Warehouse desk** with only
   **Read customers** (`read.customers`). Give Robin Hall,
   `warehouse@saltmarsh.example.test`, that role. Robin can read the pickup
   list. The owner handles exports, billing changes and access.

## Issue and check the pickup invoice

For this fictional in-state sale, in **Business and tax** prepare Maine flat
tax at **5.5%** with the basis “Taxable gear picked up in Rockland.” Confirm
the proposal under **Policies** as the sole eligible approver, then review
the saved tax policy in settings. On Muscongus’s customer record, add a
taxable **$100.00** one-time charge for four dry bags effective **2026-12-01**.
Select it under **Bill selected charges immediately**, use that service date,
approve the draft and issue it on **2026-12-01**. Expect **SM-000001**,
**$5.50** tax, **$105.50** total, due **2026-12-15**.

```sh
python3 examples/saltmarsh-outdoor/check.py "$ORIGIN"
```

The check signs in as Robin, tests the access limits, downloads the owner’s
filtered CSV and opens the invoice in a separate customer session. For daily
use, restart with `rer dev`. To back up, stop with `rer dev --stop`, then run
`rer export --output exports/saltmarsh.rer`. On the Linux fleet use the same reaper prefix for
export. Keep the setup choices and
private recovery configuration with the owner. [Restore into a fresh checkout](../../RUN-LOCALLY.md#restore-into-a-fresh-checkout)
