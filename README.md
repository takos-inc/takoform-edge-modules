# takoform-edge-modules

Reusable OpenTofu modules, a zero-dependency **`create-takosumi-app`** scaffold CLI, and a reusable **`verify-edge-app`** GitHub Action for building and publishing portable **Edge Forms `1.0.0`** applications onto any **Takoform v1** (`takoform.com/v1`) Host (including Takoserver and Takosumi workspaces) using [`takos-inc/edge`](https://search.opentofu.org/provider/takos-inc/edge/latest).

> **New here?** Follow the **[End-to-End Developer Guide: Pure-Edge SQLite + MCP App](docs/end-to-end-mcp-app-guide.md)** to scaffold with `create-takosumi-app`, wire `@takos-inc/edge-kit@v0.1.0`, test locally with `takosumi-dev-server` (`bun run mcp:smoke`), verify in CI with `verify-edge-app@v0.2.0`, publish to Takosumi Store, and invoke your tools from `takos`.

Every module enforces Takoform's zero-downtime deployment invariants by default:

- **Content-addressed resource names** on every rotatable artifact and version (`edge_worker_bundle`, `edge_worker_version`, `edge_static_asset_bundle`, `edge_sqlite_migration_set`, `edge_sqlite_migration_application`).
- **Direct `lifecycle { create_before_destroy = true }`** so replacements stage alongside live traffic before `edge_worker_deployment` switches weight atomically.
- **Zero-script static delivery** in `edge-static-app` (`handlers = []`, 5 resources total, 0 Worker scripts).
- **Write-Only ephemeral secrets** (`private_inputs_wo`) that never enter OpenTofu state.
- **Standard Takosumi outputs** (`launch_url`, `app_url`, `worker_name`, `edge_resource_ids`).

## Scaffold a New App (`create-takosumi-app`)

Generate a ready-to-deploy Edge app repository with zero external dependencies (Node.js `>= 22` or Bun):

```sh
# 1. Static-only SPA (0 Worker scripts, handlers = [])
npx --yes github:takos-inc/takoform-edge-modules#v0.2.0 my-static-app --template static

# 2. Pure-Edge Worker + static assets
npx --yes github:takos-inc/takoform-edge-modules#v0.2.0 my-edge-api --template worker

# 3. Full-stack SQLite + Streamable-HTTP MCP (2025-11-25) + static UI
npx --yes github:takos-inc/takoform-edge-modules#v0.2.0 my-mcp-app --template sqlite-mcp
```

Or invoke the CLI directly from a local checkout:

```sh
node bin/create-takosumi-app.mjs my-app --template sqlite-mcp --dir ./my-app
```

Every scaffolded repository vendors the selected OpenTofu module locally under `deploy/takoform-edge-v1/modules/` (matching Takosumi's local-module repository discovery contract) along with `.well-known/takosumi.json`, `.well-known/tcs.json`, a `safeSvg`-compliant icon, a multi-platform `.terraform.lock.hcl`, `scripts/build-and-pin.mjs`, and a CI workflow calling `verify-edge-app`.

## Verify Any Edge App in CI (`verify-edge-app`)

Add the reusable composite GitHub Action to `.github/workflows/ci.yml` in any 1st- or 3rd-party Takosumi Edge app repository:

```yaml
name: CI
on:
  push:
    branches: [main]
    tags: ["v*"]
  pull_request:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: takos-inc/takoform-edge-modules/actions/verify-edge-app@v0.2.0
        with:
          require-pinned: ${{ startsWith(github.ref, 'refs/tags/v') }}
```

### Action Inputs

| Input | Default | Description |
| --- | --- | --- |
| `working-directory` | `.` | Repository root directory to verify. |
| `module-path` | `""` | OpenTofu module path (`"."` for repo root; defaults to `modulePath` in `.well-known/tcs.json` or `deploy/takoform-edge-v1`). |
| `run-tofu-validate` | `"true"` | Run `tofu fmt -check -recursive`, `tofu init -backend=false -lockfile=readonly`, and `tofu validate`. |
| `tofu-version` | `"1.11.0"` | OpenTofu version installed when `run-tofu-validate` is `"true"`. |
| `allow-unpinned` | `"false"` | Allow non-pinned or local URLs in `artifacts/*-manifest.json` during pre-pin development. |
| `require-pinned` | `"false"` | Release mode (e.g., on `v*` tags): require `artifacts/*-manifest.json` files to exist and validate that present `*_manifest_url`/`*_manifest_sha256` defaults use immutable 40-hex `raw.githubusercontent.com` URLs and match the committed manifest SHA-256 digests. |

### What `verify-edge-app` Checks

- **`.well-known/takosumi.json`**: Valid JSON, `apiVersion: "takosumi.com/v2.6"`, declared `modulePath`, valid unique `inputs[]` matching declared variables, and every interface `outputName` (and `requires[].originOutput`) exists as a non-sensitive, non-ephemeral `output` in `<modulePath>` (`.tofu` and `.tf` files with OpenTofu extension precedence).
- **`.well-known/tcs.json`**: Valid JSON, `schemaVersion: "tcs.repo/v1"`, valid `id`, matching `modulePath`, `provider: "edge"`, bilingual `name` and `description` (`en` + `ja`), existing local `iconUrl` `<= 512 KiB` with magic-byte validation and `takosumi-store`-matching `safeSvg` checks for `.svg` icons.
- **OpenTofu Edge invariants**: `.terraform.lock.hcl` present, every rotatable Edge resource (root and vendored local submodules) has `lifecycle { create_before_destroy = true }`, zero volatile HCL functions (`timestamp()`, `uuid()`, `plantimestamp()`), and optional read-only `tofu fmt -check -recursive` + `tofu validate`.
- **Artifact caps, Worker purity & pin consistency**: Enforces Edge 1.0.0 bundle caps (`<= 512` files, `<= 16 MiB/file`, `<= 128 MiB` total), zero `node:*` or `bun:*` imports in `artifacts/worker/`, bundle-specific manifest validation (`StaticAssetBundle/1.0.0` parameterless media types, `WorkerBundle/1.0.0` closed media types, `SQLiteMigrationSet/1.0.0` `application/sql`, strict UTF-8 without BOM), exact payload SHA-256 verification, and deployment `variables.tf` pin consistency.

Run the verifier locally with Node.js 22+ or Bun:

```sh
node scripts/verify-edge-app.mjs /path/to/my-app --run-tofu-validate
# Release-tag mode (require all manifests & variables.tf defaults to be pinned):
node scripts/verify-edge-app.mjs /path/to/my-app --run-tofu-validate --require-pinned
# Pre-pin local development mode:
node scripts/verify-edge-app.mjs /path/to/my-app --allow-local
```

## Modules

All `v0.1.0` module interfaces and outputs remain 100% backwards-compatible in `v0.2.0`.

| Module | Resources | Compute & Storage | Best For |
| --- | ---: | --- | --- |
| [`modules/edge-static-app`](modules/edge-static-app) | 5 | Static-only `WorkerVersion` (`handlers = []`, 0 scripts) | SPAs, static docs, client-side tools (Excalidraw, editors, dashboards) |
| [`modules/edge-worker-app`](modules/edge-worker-app) | 5+ | `ModuleWorker` + optional Static Assets, KV, ObjectBucket, Cron, Write-Only secrets | APIs, webhooks, BFFs, proxies, stateless web apps |
| [`modules/edge-sqlite-app`](modules/edge-sqlite-app) | 8+ | `ModuleWorker` + `SQLiteDatabase` + atomic `SQLiteMigrationApplication` + optional Assets, KV, Bucket, Cron, Write-Only secrets | Full-stack apps, personal workspaces, MCP-enabled tools |

> **Takosumi repository note:** For standalone OpenTofu usage you can reference these modules via `git::https://github.com/takos-inc/takoform-edge-modules.git//modules/<name>?ref=v0.2.0`. For repositories installed through Takosumi's Git discovery parser, vendor the selected module locally (as `create-takosumi-app` does automatically under `deploy/takoform-edge-v1/modules/`).

## Requirements

- **OpenTofu `>= 1.11.0`** (required for `ephemeral` variables and Write-Only `private_inputs_wo`)
- **Node.js `>= 22`** or **Bun `>= 1.2`** (for `create-takosumi-app`, `verify-edge-app`, and `build-and-pin.mjs`)
- **`registry.opentofu.org/takos-inc/edge` `~> 1.0`**
- A Takoform v1 Host (`TAKOFORM_ENDPOINT`, `TAKOFORM_TOKEN`, and `TAKOFORM_ALLOWANCE_ID` when using metered/included Offerings)

## Quick Usage

### 1. Static App (0 Worker Scripts)

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-static-app?ref=v0.2.0"

  project_name           = "my-static-app"
  assets_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "<64-hex-sha256>"
  not_found_handling     = "single_page_application"
}

output "launch_url" { value = module.app.launch_url }
```

### 2. Worker App (Optional Assets, KV, Bucket, Secrets)

```hcl
variable "api_secret" {
  type      = string
  sensitive = true
  ephemeral = true
}

module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-worker-app?ref=v0.2.0"

  project_name              = "my-api"
  worker_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256    = "<64-hex-sha256>"
  kv_bindings               = { CACHE = "cache" }
  bucket_bindings           = { UPLOADS = "uploads" }
  required_sensitive_vars   = ["API_SECRET"]
  private_inputs_wo         = { API_SECRET = var.api_secret }
  private_inputs_wo_version = "1"
}

output "launch_url" { value = module.app.launch_url }
```

### 3. Full-Stack SQLite App

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-sqlite-app?ref=v0.2.0"

  project_name           = "my-notes"
  worker_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256 = "<64-hex-sha256>"
  schema_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  schema_manifest_sha256 = "<64-hex-sha256>"
  assets_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "<64-hex-sha256>"
  run_worker_first       = true
  not_found_handling     = "none"
}

output "launch_url" { value = module.app.launch_url }
```

## Local Testing & Edge Auth

- **Local OIDC & MCP control-plane simulator:** Run [`takosumi-dev-server`](https://github.com/takos-inc/takosumi-dev-server) (`http://127.0.0.1:8792`) to test OIDC Authorization Code + PKCE login, workspace/capsule fixtures, and short-lived MCP invocation tokens without a live Takosumi Workspace.
- **Production Edge auth & MCP toolkit:** Use [`@takos-inc/edge-kit`](https://github.com/takos-inc/edge-kit) (`v0.1.0`) in your Worker to verify opaque Takosumi Interface OAuth tokens (`taksrv_*` via `/oauth/userinfo`), serve RFC 9728 OAuth protected-resource metadata, and guard Streamable-HTTP MCP (`2025-11-25`) endpoints with zero Node/Bun runtime dependencies (bundle dependencies into your Worker ESM entrypoint before staging).

## Publish Your App to Takosumi Store

- **End-to-End MCP Developer Guide:** [`docs/end-to-end-mcp-app-guide.md`](docs/end-to-end-mcp-app-guide.md) — full runnable tutorial from `create-takosumi-app --template sqlite-mcp` and `@takos-inc/edge-kit@v0.1.0` through `takosumi-dev-server` (`taksrv_dev_*` + `bun run mcp:smoke`), 3-commit SHA pinning + `verify-edge-app@v0.2.0` CI, Takosumi Store (TCS 2.0) submission, and tool invocation in `takos`.
- **5-Minute Quickstart:** [`docs/publish-in-5-minutes.md`](docs/publish-in-5-minutes.md) — fast-path reference for `static`, `worker`, and `sqlite-mcp` templates, 3-commit artifact pinning, and SemVer tagging.
- **Starter Skeleton:** [`templates/starter-edge-app`](templates/starter-edge-app) — minimal full-stack SQLite Worker skeleton with manifests and `scripts/build-and-pin.mjs`.
- **Examples:** [`examples/static-app`](examples/static-app), [`examples/worker-app`](examples/worker-app), [`examples/sqlite-app`](examples/sqlite-app).

## Repository Validation (from a Git Checkout)

Run `bun run check` or `npm run check` for syntax, formatting, tests and the starter template. It uses the installed Node.js and OpenTofu. To also validate against the actual providers, run the following commands.

```sh
for dir in modules/* examples/*; do
  (cd "$dir" && tofu init -backend=false && tofu validate)
done
```

## License

[MIT](LICENSE) — Copyright (c) 2026 Takos Inc.
