"""Exercise reviewed, retryable category edits. Run with Python 3."""

import hashlib
import importlib.util
import io
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "scripts"))
spec = importlib.util.spec_from_file_location("categories", root / "scripts/chargebee-categories.py")
categories = importlib.util.module_from_spec(spec)
spec.loader.exec_module(categories)


class ReviewedCategories(unittest.TestCase):
    def setUp(self):
        self.csv = (root / "examples/saltmarsh-outdoor/customers.csv").read_bytes()
        self.file = {"id": "file", "name": "customers.csv", "available": True,
                     "sha256": hashlib.sha256(self.csv).hexdigest()}
        self.job = {"id": "move", "source": "Chargebee", "state": "completed", "effects": 2,
                    "counts": {"rejected": 0}, "originalFiles": [self.file]}
        self.rows = [{"id": str(n), "external_id": f"chargebee:{n}", "origin": "import",
                      "status": "active", "metadata_revision": 1, "metadata": {"aisle": "A"}}
                     for n in (1007, 1012)]
        self.client = Mock()
        self.client.request.return_value = self.csv, {}
        self.client.api.side_effect = lambda door: {
            "business": {"customer_category_label": "Handoff"},
            "imports": [self.job], "customers": self.rows}[door]

    def run_command(self, *args):
        out = io.StringIO()
        argv = ["categories", "http://localhost:8787", "move", "customer[cf_handoff]", *args]
        with patch.object(categories, "LocalNectar", return_value=self.client), patch.object(sys, "argv", argv), redirect_stdout(out):
            categories.main()
        return out.getvalue()

    def test_resume_and_preserve_other_metadata(self):
        reviewed = self.run_command().split("--apply ")[1].strip()
        # Simulate another operator committing the first row before our apply.
        self.rows[0]["metadata"]["customer_category"] = "Rockland pickup"
        self.rows[0]["metadata_revision"] += 1
        with self.assertRaisesRegex(ValueError, "plan changed"):
            self.run_command("--apply", reviewed)
        remaining = self.run_command().split("--apply ")[1].strip()
        read = self.client.api.side_effect
        self.client.api.side_effect = lambda door, *body: read(door) if not body else {}
        self.run_command("--apply", remaining)
        self.client.api.assert_called_with("metadata.write", {"kind": "customer", "record": "1012",
            "revision": 1, "metadata": {"aisle": "A", "customer_category": "Parcel"}})
        self.rows[1]["metadata"]["customer_category"] = "Parcel"
        self.assertIn("0 pending", self.run_command())

    def test_conflict_and_partially_imported_file(self):
        self.rows[1]["metadata"]["customer_category"] = "Back entrance"
        with self.assertRaisesRegex(ValueError, "already has a different category"):
            self.run_command()
        self.job["effects"] = 1
        with self.assertRaisesRegex(ValueError, "skipped or rejected"):
            self.run_command()


if __name__ == "__main__":
    unittest.main()
