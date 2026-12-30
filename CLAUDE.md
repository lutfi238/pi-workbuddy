# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An experimental, unofficial WorkBuddy AI model provider for [Pi](https://pi.dev), published to npm as `pi-workbuddy`. Plain ESM JavaScript with no build step, no linter and no installed dependencies: `@earendil-works/*` packages are peers supplied by the host, so there is no `node_modules` or lockfile. Node >=22.19.

## Commands

```sh
npm test                                                          # all tests (node --test)
node --test test/native-limits.test.js                            # one file
node --test --test-name-pattern="empty catalog" test/workbuddy.test.js   # one test by name
npm run check                                                     # syntax check (node --check) only
npm pack --dry-run                                                # verify published files
pi -e ./extensions/workbuddy.js                                   # run locally in Pi
```

`npm run check` and the tests do not cover `roam/*.ts` at all, and there is no tsconfig; say so when changing those files.

Host integration tests are skipped unless these variables are set (skips in a normal run are expected):

- `PI_AI_TEST_PATH`: an installed `@earendil-works/pi-ai/dist` directory (`test/native-pi.test.js`)
- `PI_SDK_TEST_PATH`: Pendant's `dist/pi-sdk.cjs` (`test/native-sdk.test.js`, `test/pendant-adapter.test.js`)
- `PI_PENDANT_FIXTURE_PATH`: original, unpatched Pendant files (0.41.0 or 1.3.0), needed if the installed host is already patched

Offline CLI smoke test: `node scripts/smoke-cli.mjs <path to pi-coding-agent/dist/bundle/cli.js>`.

## Architecture

Two hosts share the core in `src/`:

- **Pi extension**: `extensions/workbuddy.js` picks a mode from `WORKBUDDY_MODE`. `native` (default) registers the `workbuddy` provider, commands, lifecycle hooks and credit status. `bridge` is a legacy path (`src/bridge*.js`) with a separate provider ID, `workbuddy-bridge`, so native credentials are never sent to a bridge.
- **Pi Roam plugin**: `roam/` has server, worker and web facets that import `../src/native-*.js`. A change to a `src/` export or signature can break Roam without any test failing.

Native request flow:

1. `native-client.js` does all non-chat HTTP: browser login by polling, token refresh, `/v3/config` catalog, credits. It also defines `ORIGIN` and `accountHeaders()`. Pi (or Roam Secrets) owns credential storage; this code does not persist tokens.
2. `native-models.js` `projectModels()` turns the raw catalog into Pi models: it filters unsafe or unsupported entries, then merges in vendor reference data (`native-capabilities.js`) and token limits (`native-limits.js`). Billing details live in a `WeakMap` keyed by model object, so cloning a model loses them.
3. `native-catalog-cache.js` persists projected metadata keyed by a hash of the account identity. On restore, entries are passed through `projectModels()` again, so a new model field must survive that round trip.
4. `native-provider.js` wraps Pi's built-in OpenAI Chat Completions streaming and supplies a custom `fetch` from `native-transport.js` (gzip, request headers, SSE and tool-call ID normalization). Output limits are applied both before and after caller payload hooks.
5. `native-lifecycle.js` refreshes the catalog on `session_start` and repairs a selected model that is still the bootstrap fallback, without overriding a newer user choice or another provider.

`prepareRequest` exists twice, in `src/native-provider.js` and `roam/worker.ts`. Keep them in step, except that their default `maxRetries` differ (0 in Pi, 2 in Roam).

Credits: `native-credits.js` (in-memory cached reader) and `native-credit-packages.js` feed `native-tooltip-controller.js`, which publishes the footer balance, an automatic Pendant widget (Pendant hides extension statuses by default, but shows widgets) and the opt-in Pendant tooltip payload, which replaces the widget while it is on. `createTooltipAdapter` in `pendant-tooltip.js` must stay self-contained because its source is embedded into the patched Pendant bundle. `integrations/pendant/prepare.mjs` only writes patched copies for host builds pinned by version and hash in `HOSTS`; it must never modify an installed host. Minified names change with every Pendant release, so supporting a new one means adding a `HOSTS` entry plus matching `NAMES` in `test/pendant-adapter.test.js`.

## Invariants

- **Fixed origin.** Credentials go only to `https://www.workbuddy.ai`, redirects are rejected, and the origin is deliberately not configurable by environment variable. Catalog entries with their own URL, API key or protocol are dropped.
- **Sanitized errors.** Never surface upstream messages, bodies, URLs or tokens. Throw `WorkbuddyError` with a code listed in `REASONS` in `native-errors.js` and display it through `describeFailure()`; unlisted codes show as `[unknown]`.
- **Maximum capabilities.** Limits use the largest catalog or vendor value, and image and reasoning support are additive. Do not lower them to catalog defaults. The vendor table is not an allowlist. `-sg` variants do not inherit the base model's vendor profile. See `research/capability-policy.md`.
- **Unknown stays unknown.** Missing credit values are `null`, not zero, and missing dates are not guessed. Zero model prices mean the USD rate is unknown, not free.
- **`PI_OFFLINE`** must prevent automatic catalog refreshes and all credit reads. The explicit `/workbuddy refresh` command currently passes `allowNetwork: true` regardless.
- **No live calls in tests.** Use synthetic credentials and responses. Live chat consumes the user's quota, so get explicit approval first.

## Releases and docs

The version is in three places: `package.json`, `EXTENSION_VERSION` in `src/client-identity.js` and `roam/plugin.json`. A test compares only the first two; the publish workflow checks all three against the tag. Pushing a `v*` tag runs `.github/workflows/publish.yml`, which publishes to npm through trusted publishing. The User-Agent format matters: the server rejects versions it cannot parse with business code 12403.

`research/` holds protocol findings and is not published to npm. Some notes describe superseded behavior, so check them against the code. Docs, comments and user-facing messages are in English. Keep the terms and account-risk notice in the README, `roam/README.md` and `integrations/pendant/README.md`.
