#!/bin/sh
# SYNTHETIC TEST ONLY. Reports a fabricated signature-base version/date so converter.py's
# freshness gate can be exercised without official ClamAV signatures. Scans use an UNSIGNED
# test database containing a single marker signature. NOT antimalware. Never ship this image.
if [ "$#" -eq 1 ] && [ "$1" = "--version" ]; then
  printf 'ClamAV %s/99001/%s\n' "$(/usr/libexec/sgtca-test/clamscan.real --version | sed -n 's/^ClamAV \([0-9.]*\).*/\1/p')" "$(cat /usr/local/share/sgtca-test/db-time)"
  exit 0
fi
exec /usr/libexec/sgtca-test/clamscan.real "$@"
