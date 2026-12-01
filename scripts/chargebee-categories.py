"""Fill an installation's named customer category from a completed Chargebee CSV move."""

import argparse
import csv
import hashlib
import io
import json
import sys
from pathlib import Path

from nectar_local import LocalNectar


def category_plan(client, job_id, column):
    business = client.api("business")
    if not business or not business["customer_category_label"]:
        raise ValueError("Set the customer category label in Business and tax first")
    job = next((row for row in client.api("imports") if row["id"] == job_id), None)
    if not job or job["source"] != "Chargebee" or job["state"] != "completed":
        raise ValueError("Choose a completed Chargebee customer CSV move from the journal")
    files = job["originalFiles"]
    if len(files) != 1 or not files[0]["available"] or not files[0]["name"].lower().endswith(".csv"):
        raise ValueError("This move needs one available original customer CSV")
    original = files[0]
    data, _ = client.request(f"/app/import/{job_id}/originals/{original['id']}")
    if hashlib.sha256(data).hexdigest() != original["sha256"]:
        raise ValueError("The original CSV digest changed")
    rows = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""), strict=True)
    if not rows.fieldnames or column not in rows.fieldnames or "customer[id]" not in rows.fieldnames:
        raise ValueError("Choose an exact header from the original customer CSV")
    if len(rows.fieldnames) != len(set(rows.fieldnames)):
        raise ValueError("Ambiguous CSV headers")
    categories = {}
    for row in rows:
        if None in row or None in row.values():
            raise ValueError(f"Wrong number of columns on line {rows.line_num}")
        source_id = row["customer[id]"].strip()
        category = row[column].strip()
        if not source_id or len(category.encode("utf-16-le")) // 2 > 120:
            raise ValueError(f"Missing customer ID or category over 120 characters on line {rows.line_num}")
        external_id = "chargebee:" + source_id.replace(":", "%3A")
        if external_id in categories and categories[external_id] != category:
            raise ValueError(f"Conflicting categories for the same customer on line {rows.line_num}")
        categories[external_id] = category
    # Only handle whole, clean moves. A retained original can also contain
    # rejected rows or customers skipped because an earlier job owns them.
    if len(categories) != job["effects"] or job["counts"] is None or job["counts"]["rejected"]:
        raise ValueError("This file includes skipped or rejected accounts. Reconcile them individually.")
    customers = {row["external_id"]: row for row in client.api("customers")}
    assignments = []
    for external_id, category in categories.items():
        row = customers.get(external_id)
        if not row or row["origin"] != "import" or row["status"] != "active":
            raise ValueError(f"Expected an active moved-in customer for {external_id}")
        if not category:
            continue
        current = row["metadata"].get("customer_category", "")
        if current and current != category:
            raise ValueError(f"{external_id} already has a different category. Review the customer record.")
        if current != category:
            assignments.append((row, category))
    return business["customer_category_label"], assignments


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="RER_READY origin for this checkout")
    parser.add_argument("job", help="completed customer move ID")
    parser.add_argument("column", help="exact Chargebee customer custom-field header, e.g. customer[cf_route]")
    parser.add_argument("--apply", metavar="DIGEST", help="apply the reviewed category plan")
    args = parser.parse_args()
    if not args.column.startswith("customer[cf_") or not args.column.endswith("]"):
        parser.error("Choose a Chargebee customer custom-field header (customer[cf_...])")
    client = LocalNectar(args.origin, Path.cwd())
    label, assignments = category_plan(client, args.job, args.column)
    basis = [args.origin, args.job, args.column, label]
    for row, value in assignments:
        basis.append([row["id"], row["metadata_revision"], value])
        print(json.dumps([row["external_id"], value], ensure_ascii=True))
    digest = hashlib.sha256(json.dumps(basis).encode()).hexdigest()
    print(f"{len(assignments)} pending for {label}")
    if not assignments:
        return
    if args.apply is None:
        print(f"Review the rows, then repeat with --apply {digest}")
        return
    if args.apply != digest:
        raise ValueError("The plan changed. Preview again before applying.")
    for row, value in assignments:
        client.api("metadata.write", {"kind": "customer", "record": row["id"], "revision": row["metadata_revision"],
                                      "metadata": {**row["metadata"], "customer_category": value}})
    print(f"Applied {len(assignments)} categories")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, csv.Error) as error:
        sys.exit(str(error))
