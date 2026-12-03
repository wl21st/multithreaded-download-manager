NODE ?= node
NPM ?= npm
PYTHON ?= python3
UV ?= uv

.DEFAULT_GOAL := help

.PHONY: help install build watch xpi xpi-7z typecheck \
	test-build test test-unit test-integration test-smoke \
	generate-unicode check release github-release clean distclean

help: ## Show available targets
	@awk 'BEGIN {FS = ":.*##"; printf "Usage: make <target>\n\nTargets:\n"} \
		/^[a-zA-Z0-9_-]+:.*##/ { printf "  %-18s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

install: ## Install npm dependencies
	$(NPM) install

build: ## Build unpacked extension into dist/
	$(NODE) build.js

watch: ## Watch and rebuild extension with source maps
	$(NODE) build.js --watch

xpi: ## Build and package unsigned XPI (requires zip)
	$(NODE) build.js --xpi

xpi-7z: ## Build and package unsigned XPI using 7z
	$(NODE) build.js --xpi --7z

typecheck: ## Type-check extension and test TypeScript sources
	$(NODE) tests/prepare-test.cjs
	./node_modules/.bin/tsc --noEmit
	./node_modules/.bin/tsc -p tsconfig.test.json --noEmit

test-build: ## Compile test suite into .test-dist/
	$(NPM) run test:build

test: ## Build and run all unit and integration tests
	$(NPM) test

test-unit: test-build ## Build and run unit tests only
	$(NODE) --test ".test-dist/tests/unit/**/*.test.js"

test-integration: test-build ## Build and run integration tests only
	$(NODE) --test ".test-dist/tests/integration/**/*.test.js"

test-smoke: build ## Run live headless Firefox filename smoke test (requires Firefox & uv)
	$(UV) run --with selenium python tests/firefox-filename-smoke.py

generate-unicode: ## Regenerate src/common/filename-unicode.ts from Unicode data
	$(PYTHON) scripts/generate-filename-unicode.py

check: typecheck test build ## Run typecheck, tests, and extension build

release: ## Validate version & CHANGELOG.md, test, and build versioned XPI (optional VERSION=X.Y.Z)
	@set -e; \
	if [ -n "$(VERSION)" ]; then \
		$(NODE) scripts/release-meta.cjs set-version "$(VERSION)" >/dev/null; \
	fi; \
	VER="$$($(NODE) scripts/release-meta.cjs version)"; \
	$(NODE) scripts/release-meta.cjs check-changelog "$$VER"; \
	$(NPM) test; \
	$(NODE) build.js --xpi; \
	XPI="$$($(NODE) scripts/release-meta.cjs xpi-name "$$VER")"; \
	echo ""; \
	echo "Release artifact: $$XPI"; \
	echo "Release notes ($$VER):"; \
	$(NODE) scripts/release-meta.cjs notes "$$VER"

github-release: ## Tag v<version> and publish GitHub Release with extracted changelog notes (requires gh)
	@set -e; \
	git diff --quiet && git diff --cached --quiet || { echo "Working tree has uncommitted changes." >&2; exit 1; }; \
	VER="$$($(NODE) scripts/release-meta.cjs version)"; \
	XPI="$$($(NODE) scripts/release-meta.cjs xpi-name "$$VER")"; \
	NOTES="$$($(NODE) scripts/release-meta.cjs notes "$$VER")"; \
	if [ ! -f "$$XPI" ]; then $(MAKE) release; fi; \
	if ! git rev-parse "v$$VER" >/dev/null 2>&1; then git tag "v$$VER"; fi; \
	printf '%s\n' "$$NOTES" | gh release create "v$$VER" "$$XPI" --title "v$$VER" --notes-file -

clean: ## Remove generated build and test artifacts
	rm -rf dist *.unsigned.xpi .test-dist typings/generated

distclean: clean ## Remove generated artifacts and node_modules
	rm -rf node_modules
