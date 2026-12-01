"""Check the completed Saltmarsh example against a running local installation."""

import csv
import io
import json
import sys
from pathlib import Path
from urllib.parse import urlencode, urlsplit

example = Path(__file__).resolve().parent
sys.path.insert(0, str(example.parents[1] / "scripts"))
from nectar_local import LocalNectar


def check(origin):
    owner = LocalNectar(origin)
    settings = json.loads((example / "business.json").read_text())
    business = owner.api("business")
    for name in ("legal_name", "address_region", "currency", "timezone", "customer_category_label", "payment_terms_days"):
        assert business[name] == settings[name], name
    app, _ = owner.request("/app/customers")
    assert any(f" · {settings['legal_name']}{suffix}</title>".encode() in app for suffix in ("", " Dev"))
    assert b'name="customer_category"' in app and b'Warehouse handoff' in app

    warehouse = LocalNectar(origin, member="warehouse@saltmarsh.example.test")
    me = warehouse.api("me")
    assert me["role_name"] == "Warehouse desk" and me["capabilities"] == ["read.customers"]
    query = urlencode({"search": "rockland pickup"})
    customers = warehouse.api("customers?" + query)
    pickup = {"chargebee:1007", "SM-103"}
    assert {row["external_id"] for row in customers} == pickup
    listing, _ = warehouse.request("/app/customers?" + query)
    assert b"Muscongus Guide Service" in listing and b"Fog Bell Guides" in listing
    assert b"Spruce Cove" not in listing and b"Add a customer" not in listing
    warehouse.api("customer.create", {"external_id": "SM-103"}, expected=403)
    warehouse.api("members", expected=403)
    warehouse.request("/app/exports/customers.csv?" + query, expected=403)

    download, _ = owner.request("/app/exports/customers.csv?" + query)
    rows = list(csv.DictReader(io.StringIO(download.decode("utf-8-sig"))))
    assert {row["external_id"] for row in rows} == pickup
    assert all(json.loads(row["metadata_json"])["customer_category"] == "Rockland pickup" for row in rows)
    records = {row["external_id"]: row for row in owner.api("customers")}
    assert records["chargebee:1012"]["metadata"]["customer_category"] == "Parcel"
    customer = owner.api("customers/" + records["chargebee:1007"]["id"])
    invoice = next(row for row in customer["ledger"]["invoices"] if row["number"] == "SM-000001")
    details = owner.api("invoices/" + invoice["id"])
    assert (details["status"], details["due_date"], details["tax_cents"], details["total_cents"]) == (
        "issued", "2026-12-15", 550, 10550)
    session = owner.api("portal.session.issue", {"customer": customer["id"], "origin": origin, "audience": "hosted"})
    try:
        # Portal requests run without the operator cookie.
        public_query = urlsplit(session["url"]).query
        public = LocalNectar(origin, member=None)
        overview, _ = public.request("/portal?" + public_query)
        assert settings["legal_name"].encode() in overview
        color = settings["invoice_branding"]["color"].lower().encode()
        theme, _ = public.request("/portal/theme.css?" + public_query)
        assert color in theme.lower()
        content, _ = public.request("/portal/invoices/" + invoice["id"] + "?" + public_query)
        theme, _ = public.request("/portal/theme.css?" + public_query + "&invoice=" + invoice["id"])
        assert color in theme.lower()
        for phrase in (settings["legal_name"], settings["invoice_branding"]["footer"],
                       settings["invoice_branding"]["remitTo"], "Net 14"):
            assert phrase.encode() in content, phrase
    finally:
        owner.api("portal.session.revoke", {"session": session["id"]})
    print("Verified warehouse access, pickup list and CSV, portal brand and the $105.50 Net 14 invoice.")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 examples/saltmarsh-outdoor/check.py ORIGIN")
    check(sys.argv[1])
