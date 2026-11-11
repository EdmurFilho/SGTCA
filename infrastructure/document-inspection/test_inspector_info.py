import unittest
import importlib.util
from pathlib import Path

spec = importlib.util.spec_from_file_location("inspector_info", Path(__file__).with_name("inspector-info.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
metadata = module.metadata


class MetadataTests(unittest.TestCase):
    def test_reads_database_date_instead_of_current_time(self):
        result = metadata("qpdf version 12.2.0\nLicense notice", "ClamAV 1.4.3/27800/Wed Oct 28 06:33:27 2026\n")
        self.assertEqual(result["databaseTimestamp"], "2026-10-28T06:33:27Z")
        self.assertEqual(result["databaseVersion"], 27800)
        self.assertEqual(result["qpdfVersion"], "12.2.0")
        self.assertEqual(result["clamavVersion"], "1.4.3")

    def test_database_absent_or_unknown_format_cannot_supply_evidence(self):
        for value in ["ClamAV 1.4.3", "ClamAV 1.4.3/0/Wed Oct 28 06:33:27 2026", "ClamAV 1.4.3/27800/invalid", "", "unexpected output"]:
            with self.subTest(value=value), self.assertRaises((ValueError, IndexError)):
                metadata("qpdf version 12.2.0", value)

    def test_unknown_qpdf_cannot_supply_evidence(self):
        with self.assertRaises(ValueError):
            metadata("unknown version", "ClamAV 1.4.3/27800/Wed Oct 28 06:33:27 2026")


if __name__ == "__main__":
    unittest.main()
