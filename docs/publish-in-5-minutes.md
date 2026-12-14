# Publish Your App to Takosumi Store in 5 Minutes

This guide walks through scaffolding, testing, verifying, and publishing any static web app or portable Edge 1.0 Worker so anyone can install it into their own Takosumi Workspace with a single click—using immutable content-addressed artifacts, zero lock-in, and zero idle compute cost.

## Prerequisites

- **OpenTofu `>= 1.11.0`** (`tofu version`)
- **Node.js `>= 22`** or **Bun `>= 1.2`** (for `create-takosumi-app`, `verify-edge-app`, and `build-and-pin.mjs`)
- A public Git repository on GitHub (MIT / Apache-2.0 / BSD or compatible license for Store distribution)

## Step 1: Scaffold Your App (30 seconds)

Pick the template that matches your architecture and run `create-takosumi-app`:

| App Type | Template | Vendored Module | What You Get |
| --- | --- | --- | --- |
| Static SPA / HTML+CSS+JS (no backend) | `static` | `edge-static-app` | Static `public/` starter (`<= 512` files). Runs with `handlers = []` (0 Worker scripts). |
| API / Proxy / Stateless Worker (+ UI) | `worker` | `edge-worker-app` | Pure Web-Standard `src/worker.mjs` + static UI + optional KV, Bucket, Cron, Write-Only secrets. |
| Full-stack app with SQLite + MCP | `sqlite-mcp` | `edge-sqlite-app` | Pure-Edge `src/worker.mjs` + ordered SQL migration + Streamable-HTTP MCP (`2025-11-25`) + static UI. |

```sh
npx --yes github:takos-inc/takoform-edge-modules#v0.2.0 my-app --template sqlite-mcp
cd my-app
git init -b main
```

Every scaffolded repository comes pre-configured with:

- `deploy/takoform-edge-v1/` with the chosen Edge module **vendored locally** under `deploy/takoform-edge-v1/modules/` (required by Takosumi's local-module repository discovery parser) plus a multi-platform `.terraform.lock.hcl`
- `.well-known/takosumi.json` (`takosumi.com/v2.6`) and `.well-known/tcs.json` (`tcs.repo/v1`)
- A `safeSvg`-compliant icon at `public/icon.svg`
- `scripts/build-and-pin.mjs` for the 3-commit immutable pinning workflow
- `.github/workflows/ci.yml` invoking `takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0` (automatically enforcing `require-pinned: true` on `v*` tags)

> **Portable Worker API rule:** Workers must use standard Web APIs (`fetch`, `Request`, `Response`, `crypto.subtle`) and Edge Forms 1.0.0 bindings (`env.DB.query` / `env.DB.execute` / `env.DB.transaction`, `env.KV.get` / `put`, `env.BUCKET.get` / `put`). Static assets are served by the Edge Host via `WorkerVersion` Host-managed lookup rules (with `run_worker_first = true` and `not_found_handling = "none"`, returning HTTP `404` on `GET`/`HEAD` lets the Host serve matching static files while preserving JSON `404`s for unknown `/api/*` routes). Never import `node:*` or `bun:*` modules—`verify-edge-app` enforces this automatically.

## Step 2: Develop & Test Locally with OIDC and MCP (1 minute)

For apps that authenticate workspace members or expose a Streamable-HTTP MCP (`2025-11-25`) server:

1. **Add [`@takos-inc/edge-kit`](https://github.com/takos-inc/edge-kit)** to your Worker for pure-Edge Takosumi Workspace OIDC/JWT verification, RFC 9728 OAuth protected-resource metadata (`/.well-known/oauth-protected-resource`), and MCP bearer-token guards without any Node.js or Bun dependencies.
   - Because Edge `ModuleWorker/1.0.0` bundles do not resolve `node_modules` at runtime, bundle any external npm packages into a single ESM file before staging (for example: `bun build src/worker.mjs --target=browser --format=esm --outfile=dist/worker.mjs`, then pass `--worker dist/worker.mjs` to `build-and-pin.mjs stage`).
2. **Run [`takosumi-dev-server`](https://github.com/takos-inc/takosumi-dev-server)** locally to simulate the Takosumi OIDC issuer and Workspace API on loopback (`http://127.0.0.1:8792`):

   ```sh
   git clone https://github.com/takos-inc/takosumi-dev-server.git
   cd takosumi-dev-server
   bun install && bun run dev
   ```

   Point your local Worker environment at `OIDC_ISSUER_URL=http://127.0.0.1:8792` (bootstrap token: `takosumi-dev-token`, principal: `developer@local.test`, workspace: `ws_local`) to test browser login (Authorization Code + PKCE S256) and short-lived MCP invocation tokens end-to-end before deploying.

## Step 3: Build and Pin Artifacts in 3 Immutable Commits (2 minutes)

Takoform v1 Hosts verify every artifact by fetching a direct HTTP 200 JSON manifest (zero redirects, `identity` encoding) whose exact bytes match `sha256`. Because a Git commit hash depends on the files inside it, immutable pinning uses **3 small commits**:

1. **Commit 1 — Stage payload files and commit the complete repository**:

   ```sh
   # Static-only app:
   node scripts/build-and-pin.mjs stage --assets public

   # Worker + static UI app (use dist/worker.mjs if bundled with external deps):
   node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public

   # Full-stack SQLite + MCP app:
   node scripts/build-and-pin.mjs stage --worker src/worker.mjs --assets public --migrations migrations

   git add -A
   git commit -m "build: initial app and edge artifacts"
   ```

2. **Commit 2 — Generate immutable JSON manifests referencing Commit 1's SHA**:

   ```sh
   PAYLOAD_SHA="$(git rev-parse HEAD)"
   node scripts/build-and-pin.mjs manifests --repo OWNER/REPO --sha "$PAYLOAD_SHA"

   git add deploy/takoform-edge-v1/artifacts/*-manifest.json
   git commit -m "build: pin edge manifests"
   ```

   Every entry in `worker-manifest.json`, `assets-manifest.json`, and `schema-manifest.json` now points to `https://raw.githubusercontent.com/OWNER/REPO/<PAYLOAD_SHA>/...` with spec-compliant parameterless media types and verified SHA-256 digests.

3. **Commit 3 — Pin Commit 2's manifest URLs and digests in `variables.tf`**:

   ```sh
   MANIFEST_SHA="$(git rev-parse HEAD)"
   node scripts/build-and-pin.mjs pin --repo OWNER/REPO --sha "$MANIFEST_SHA"

   git add deploy/takoform-edge-v1/variables.tf
   git commit -m "release: pin manifest defaults"
   ```

Why 3 commits? Every URL in `variables.tf` resolves to an immutable 40-character Git commit SHA on `raw.githubusercontent.com` (direct HTTP 200, zero redirects), and every byte from `variables.tf` down to individual JS/SQL/HTML files is cryptographically anchored by SHA-256.

## Step 4: Verify Automatically in CI and Locally (1 minute)

### 5-Line GitHub Action (`verify-edge-app@v0.2.0`)

Every scaffolded repo already includes a workflow in `.github/workflows/ci.yml` (or drop this into any existing Edge app repo):

```yaml
name: CI
on: [push, pull_request]
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0
```

The action checks:

- **`.well-known/takosumi.json`** (`apiVersion: "takosumi.com/v2.6"`, declared `modulePath`, every interface `outputName` exists as a non-sensitive, non-ephemeral `output` in `deploy/takoform-edge-v1/`).
- **`.well-known/tcs.json`** (`schemaVersion: "tcs.repo/v1"`, `provider: "edge"`, bilingual `en`/`ja` `name` & `description`, local `iconUrl <= 512 KiB`, and `safeSvg` checks matching `takosumi-store` for `.svg` icons—no `<script>`, `<style>`, `<use>`, `<foreignObject>`, `on*=`, `href=`, or `style=`).
- **`deploy/takoform-edge-v1/`** (`.terraform.lock.hcl` present, `create_before_destroy = true` on every rotatable Edge resource, zero `timestamp()`/`uuid()`/`plantimestamp()` calls, read-only `tofu fmt -check -recursive`, and `tofu init -backend=false -lockfile=readonly && tofu validate`).
- **Artifact caps, purity & pin consistency** (`<= 512` files, `<= 16 MiB/file`, `<= 128 MiB` total, zero `node:*`/`bun:*` imports in `artifacts/worker/`, bundle-specific media types, valid pinned manifests `<= 1 MiB`, and `variables.tf` defaults matching manifest SHA-256 digests).

Run the same check locally before pushing:

```sh
node /path/to/takoform-edge-modules/scripts/verify-edge-app.mjs . --run-tofu-validate --require-pinned
# During pre-pin development before running Commit 2/3:
node /path/to/takoform-edge-modules/scripts/verify-edge-app.mjs . --allow-local
```

## Step 5: Push, Smoke-Test, and Tag a SemVer Release (30 seconds)

Push your 3 commits to GitHub first so the pinned `raw.githubusercontent.com` URLs are reachable:

```sh
git remote add origin https://github.com/OWNER/REPO.git
git push -u origin main
```

Optional live smoke test against any Takoform v1 Host:

```sh
cd deploy/takoform-edge-v1
export TAKOFORM_ENDPOINT="https://api.takoserver.com"
export TAKOFORM_TOKEN="<bearer-token>"
export TAKOFORM_ALLOWANCE_ID="<allowance-id>"

tofu init -lockfile=readonly
tofu plan
tofu apply
curl -fsS "$(tofu output -raw launch_url)"
tofu destroy
```

Tag and push your SemVer release:

```sh
git tag -a v0.1.0 -m "v0.1.0"
git push origin v0.1.0
```

Your repository can now be installed directly into any Takosumi Workspace by repository URL (`https://github.com/OWNER/REPO` at tag `v0.1.0`), or submitted to the public Takosumi Store catalog.

## Checklist Before Tagging

- [ ] `verify-edge-app@v0.2.0` passes with `run-tofu-validate: "true"` and `require-pinned: "true"`.
- [ ] All commits (including `.well-known/`, vendored modules, lockfile, artifacts, and manifests) are pushed to `origin/main`.
- [ ] `StaticAssetBundle` uses parameterless RFC 9110 media types (`text/html`, `text/css`, etc.) and contains `<= 512` files (`<= 16 MiB/file`, `<= 128 MiB` total).
- [ ] Built Worker scripts contain zero `node:*` or `bun:*` imports and bundle any npm dependencies.
- [ ] Every manifest URL in `artifacts/*-manifest.json` and `variables.tf` uses a 40-character lowercase Git commit SHA on `raw.githubusercontent.com` (never `main` or a mutable branch/tag).
- [ ] `outputs.tf` exposes `launch_url`, `app_url`, `worker_name`, and `edge_resource_ids` (plus `mcp_url` when declaring an `mcp.server` interface).
- [ ] Secrets are never hardcoded in `vars` or `variables.tf`; pass them via `ephemeral = true` variables into `private_inputs_wo`.
- [ ] `.well-known/tcs.json` points `iconUrl` to a committed local PNG/SVG (`<= 512 KiB`) that passes `safeSvg` (for SVG).
