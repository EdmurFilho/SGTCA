#!/usr/bin/python3
"""Metadata of installed tools/database; contains no document data or credentials."""
import datetime
import json
import re
import subprocess
import sys


def metadata(qpdf_output, clamav_output):
    qpdf = re.fullmatch(r"qpdf version ([A-Za-z0-9.+_-]{1,60})", qpdf_output.splitlines()[0])
    clamav = re.fullmatch(r"ClamAV ([A-Za-z0-9.+_-]{1,60})/([1-9][0-9]{0,11})/(.{1,80})", clamav_output.strip())
    if not qpdf or not clamav:
        raise ValueError("invalid_tool_metadata")
    # clamscan -V reports the effective database revision/date, not build time.
    published = datetime.datetime.strptime(clamav.group(3), "%a %b %d %H:%M:%S %Y").replace(tzinfo=datetime.timezone.utc)
    return {"schemaVersion": 1, "qpdfVersion": qpdf.group(1), "clamavVersion": clamav.group(1),
            "databaseVersion": int(clamav.group(2)), "databaseTimestamp": published.isoformat().replace("+00:00", "Z")}


def main():
    try:
        def version(command):
            result = subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    text=True, timeout=10, env={"LC_ALL": "C", "TZ": "UTC", "PATH": "/usr/bin:/bin"})
            if len(result.stdout) > 4096:
                raise ValueError("metadata_oversize")
            return result.stdout
        print(json.dumps(metadata(version(["/usr/bin/qpdf", "--version"]), version(["/usr/bin/clamscan", "--version"]))))
        return 0
    except Exception:
        print('{"error":"inspection_metadata_unavailable"}')
        return 2


if __name__ == "__main__":
    sys.exit(main())
