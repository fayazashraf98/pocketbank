# PocketBank

Wallet and transfers. Backend: accounts, ledger, transfers, gateway.

## Run locally
Requires Docker Desktop and make.

    make up       # build and start everything (first run is slow)
    make smoke    # end-to-end check: a transfer and the ledger invariant
    make down     # stop (keeps data)
    make reset    # stop and delete all data, then `make up` reseeds

Public entry point: http://localhost:8080 (the gateway). Only the gateway is exposed.

## API
- OpenAPI files: services/*/openapi.yaml
- Base URL: http://localhost:8080/api
- Money is integer cents (amountMinor).
- POST /api/transfers needs an Idempotency-Key header (lowercase UUID, new per submit).
  On 502/504 retry with the same key.
- Every response has x-correlation-id; quote it when reporting a problem.

## Seed data
Alice 100.00, Bob 50.00, Carol 20.00. ids are in services/accounts/db/init.sql.

## Failure behavior
Each outgoing call has a 2 s timeout (gateway 3 s). If a service is down the gateway
returns 502 with a JSON error. A transfer interrupted midway stays `pending` and is
completed by retrying with the same Idempotency-Key.
