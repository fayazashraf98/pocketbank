.PHONY: up down reset logs smoke test contract

up:
	docker compose up -d --build --wait
	@echo "PocketBank is up: http://localhost:8080/health"

down:
	docker compose down

reset:
	docker compose down -v

logs:
	docker compose logs -f

smoke:
	./scripts/smoke.sh

test:
	./scripts/full-test.sh

contract:
	npx --yes @apidevtools/swagger-cli validate services/accounts/openapi.yaml
	npx --yes @apidevtools/swagger-cli validate services/transfers/openapi.yaml
	npx --yes @apidevtools/swagger-cli validate services/ledger/openapi.yaml
	cd contract && npm install --silent && node check.mjs
