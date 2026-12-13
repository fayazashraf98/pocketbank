#!/usr/bin/env bash
set -euo pipefail
GW=${GATEWAY_URL:-http://localhost:8080}
ALICE=b8fe7ef1-156b-42c8-875c-dc8d47fa7208
BOB=17bcb1f2-fd19-406a-a87a-c3b643031790

curl -fsS "$GW/health" > /dev/null && echo "gateway ok"
curl -fsS "$GW/api/accounts/$ALICE" > /dev/null && echo "accounts ok"
KEY=$(uuidgen | tr 'A-Z' 'a-z')
curl -fsS -X POST "$GW/api/transfers" \
  -H 'content-type: application/json' -H "Idempotency-Key: $KEY" \
  -d "{\"fromAccountId\":\"$ALICE\",\"toAccountId\":\"$BOB\",\"amountMinor\":1}"
echo
INV=$(curl -fsS "$GW/api/ledger/ledger/invariant")
echo "$INV"
echo "$INV" | grep -q '"ok":true' && echo "SMOKE TEST PASSED"
