#!/usr/bin/python3
import json
import sys
from converter import Budget, metadata

try:
    print(json.dumps(metadata(Budget(15)),separators=(',',':')))
except Exception:
    print('{"error":"conversion_metadata_unavailable"}')
    sys.exit(2)
