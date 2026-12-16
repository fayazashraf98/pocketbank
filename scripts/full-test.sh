#!/usr/bin/env bash
cd "$(dirname "$0")/.."
GW=${GATEWAY_URL:-http://localhost:8080}
ALICE=b8fe7ef1-156b-42c8-875c-dc8d47fa7208
BOB=17bcb1f2-fd19-406a-a87a-c3b643031790
PASS=0
FAIL=0
STATUS=""
BODY=""

uuid() { uuidgen | tr 'A-Z' 'a-z'; }

req() {
  local method=$1 path=$2 body=${3:-} key=${4:-}
  local args=(-s -o /tmp/pb_body -w '%{http_code}' -X "$method" "$GW$path" -H 'content-type: application/json')
  if [ -n "$key" ]; then args+=(-H "Idempotency-Key: $key"); fi
  if [ -n "$body" ]; then args+=(-d "$body"); fi
  STATUS=$(curl "${args[@]}")
  BODY=$(cat /tmp/pb_body)
}

ok()  { PASS=$((PASS+1)); echo "PASS  $1"; }
bad() { FAIL=$((FAIL+1)); echo "FAIL  $1  -> $2"; }

expect() {
  local name=$1 want=$2 sub=${3:-}
  if echo "$STATUS" | grep -Eq "^($want)$" && { [ -z "$sub" ] || echo "$BODY" | grep -q "$sub"; }; then
    ok "$name"
  else
    bad "$name" "status $STATUS body $BODY"
  fi
}

check() {
  local name=$1; shift
  if "$@"; then ok "$name"; else bad "$name" "condition was false"; fi
}

balance() {
  curl -s "$GW/api/ledger/accounts/$1/balance" | sed -E 's/.*"balanceMinor":(-?[0-9]+).*/\1/'
}

tbody() { echo "{\"fromAccountId\":\"$1\",\"toAccountId\":\"$2\",\"amountMinor\":$3}"; }

gw_ok() { [ "$(curl -s -o /dev/null -w '%{http_code}' "$GW$1")" = "200" ]; }

wait_for() {
  local n=$1; shift
  for _ in $(seq 1 "$n"); do
    if "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

flags() { docker compose exec -T fraud wget -qO- http://127.0.0.1:3004/flags; }
flag_seen() { flags | grep -q "\"transfer_id\":\"$1\""; }

echo "== 1. Gateway basics =="
req GET /health; expect "gateway health" 200 '"ok"'
HDRS=$(curl -si -H 'Origin: http://localhost:5173' "$GW/health")
check "correlation id header present" grep -qi 'x-correlation-id' <<<"$HDRS"
check "CORS allows the frontend origin" grep -qi 'access-control-allow-origin: http://localhost:5173' <<<"$HDRS"

echo "== 2. Accounts =="
req POST /api/accounts '{"ownerName":"QA User"}'; expect "create account" 201 owner_name
NEW=$(echo "$BODY" | sed -E 's/.*"id":"([^"]+)".*/\1/')
req POST /api/accounts '{}'; expect "reject missing ownerName" 400
req POST /api/accounts '{"ownerName":""}'; expect "reject empty ownerName" 400
req GET "/api/accounts/$ALICE"; expect "read Alice" 200 Alice
req GET /api/accounts/00000000-0000-0000-0000-000000000000; expect "unknown account is 404" 404
req GET /api/accounts/abc; expect "bad id is 400" 400

echo "== 3. Transfers =="
A0=$(balance $ALICE); B0=$(balance $BOB)
K1=$(uuid)
req POST /api/transfers "$(tbody $ALICE $BOB 100)" $K1; expect "transfer completes" 201 completed
A1=$(balance $ALICE); B1=$(balance $BOB)
check "sender debited" [ "$A1" -eq $((A0-100)) ]
check "receiver credited" [ "$B1" -eq $((B0+100)) ]
req POST /api/transfers "$(tbody $ALICE $BOB 100)" $K1; expect "same key returns the earlier result" 200 completed
check "repeat did not move money again" [ "$(balance $ALICE)" -eq "$A1" ]
req POST /api/transfers "$(tbody $ALICE $BOB 200)" $K1; expect "same key with different amount rejected" 409
req GET "/api/transfers/$K1"; expect "read transfer by id" 200 completed
req POST /api/transfers "$(tbody $ALICE $BOB 100)"; expect "missing Idempotency-Key rejected" 400
req POST /api/transfers "$(tbody $ALICE $BOB 0)" $(uuid); expect "amount 0 rejected" 400
req POST /api/transfers "$(tbody $ALICE $BOB -5)" $(uuid); expect "negative amount rejected" 400
req POST /api/transfers "$(tbody $ALICE $BOB 1.5)" $(uuid); expect "decimal amount rejected" 400
req POST /api/transfers "$(tbody $ALICE $ALICE 100)" $(uuid); expect "same sender and receiver rejected" 400
req POST /api/transfers "$(tbody $NEW $BOB 100)" $(uuid); expect "insufficient funds rejected" 422 insufficient
req POST /api/transfers "$(tbody $(uuid) $BOB 100)" $(uuid); expect "unknown sender rejected" 422 "not found"
check "money conserved between Alice and Bob" [ "$(( $(balance $ALICE) + $(balance $BOB) ))" -eq $((A0+B0)) ]

echo "== 4. Ledger =="
req GET "/api/ledger/accounts/$ALICE/balance"; expect "balance readable" 200 balanceMinor
req GET "/api/ledger/accounts/$ALICE/entries"; expect "entries readable" 200
req GET /api/ledger/ledger/invariant; expect "invariant holds" 200 '"ok":true'
req POST /api/ledger/transactions '{}'; expect "ledger writes blocked at the gateway" 405
OUT=$(docker compose exec -T ledger-db psql -U postgres -d ledger -c "UPDATE ledger_entries SET kind = kind WHERE id = (SELECT min(id) FROM ledger_entries);" 2>&1)
check "database refuses to change ledger history" grep -q 'append-only' <<<"$OUT"

echo "== 5. Failure behavior =="
docker compose stop accounts >/dev/null 2>&1
req GET "/api/accounts/$ALICE"; expect "accounts down gives a clear 502/504" "502|504" error
docker compose start accounts >/dev/null 2>&1
check "accounts recovers" wait_for 60 gw_ok "/api/accounts/$ALICE"

docker compose stop ledger >/dev/null 2>&1
K2=$(uuid)
req POST /api/transfers "$(tbody $ALICE $BOB 50)" $K2; expect "ledger down: transfer stays pending" "502|504" pending
docker compose start ledger >/dev/null 2>&1
check "ledger recovers" wait_for 60 gw_ok "/api/ledger/accounts/$ALICE/balance"
A2=$(balance $ALICE)
req POST /api/transfers "$(tbody $ALICE $BOB 50)" $K2; expect "retry with the same key completes" 201 completed
check "retry applied exactly once" [ "$(balance $ALICE)" -eq $((A2-50)) ]

echo "== 6. Asynchronous events (fraud) =="
if docker compose ps --services 2>/dev/null | grep -q '^fraud$'; then
  K3=$(uuid)
  req POST /api/transfers "$(tbody $ALICE $BOB 1500)" $K3; expect "large transfer completes" 201 completed
  check "fraud flags the large transfer" wait_for 20 flag_seen $K3
  docker compose stop fraud >/dev/null 2>&1
  K4=$(uuid)
  req POST /api/transfers "$(tbody $ALICE $BOB 2000)" $K4; expect "fraud down: transfer still completes" 201 completed
  docker compose start fraud >/dev/null 2>&1
  check "event delivered after fraud returns" wait_for 60 flag_seen $K4
  COUNT=$(flags | grep -o "\"transfer_id\":\"$K4\"" | wc -l | tr -d ' ')
  check "event delivered exactly once" [ "$COUNT" -eq 1 ]
else
  echo "SKIP  fraud service is not in docker compose"
fi

echo "== 7. Final invariant =="
req GET /api/ledger/ledger/invariant; expect "total money in the system is still zero" 200 '"ok":true'

echo
echo "Passed: $PASS   Failed: $FAIL"
[ "$FAIL" -eq 0 ]
