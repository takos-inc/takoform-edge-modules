# takoform-edge-modules

Reusable OpenTofu modules and starter templates for deploying portable **Edge Forms `1.0.0`** applications onto any **Takoform v1** (`takoform.com/v1`) Host (including Takoserver and Takosumi workspaces) using [`takos-inc/edge`](https://search.opentofu.org/provider/takos-inc/edge/latest).

Every module enforces Takoform's zero-downtime deployment invariants by default:

- **Content-addressed resource names** on every rotatable artifact and version (`edge_worker_bundle`, `edge_worker_version`, `edge_static_asset_bundle`, `edge_sqlite_migration_set`, `edge_sqlite_migration_application`).
- **Direct `lifecycle { create_before_destroy = true }`** so replacements stage alongside live traffic before `edge_worker_deployment` switches weight atomically.
- **Zero-script static delivery** in `edge-static-app` (`handlers = []`, 5 resources total, 0 Worker scripts).
- **Write-Only ephemeral secrets** (`private_inputs_wo`) that never enter OpenTofu state.
- **Standard Takosumi outputs** (`launch_url`, `app_url`, `worker_name`, `edge_resource_ids`).

## Modules

| Module | Resources | Compute & Storage | Best For |
| --- | ---: | --- | --- |
| [`modules/edge-static-app`](modules/edge-static-app) | 5 | Static-only `WorkerVersion` (`handlers = []`, 0 scripts) | SPAs, static docs, client-side tools (Excalidraw, editors, dashboards) |
| [`modules/edge-worker-app`](modules/edge-worker-app) | 6+ | `ModuleWorker` + optional Static Assets, KV, ObjectBucket, Cron, Write-Only secrets | APIs, webhooks, BFFs, proxies, stateless web apps |
| [`modules/edge-sqlite-app`](modules/edge-sqlite-app) | 9+ | `ModuleWorker` + `SQLiteDatabase` + atomic `SQLiteMigrationApplication` + optional Assets, KV, Bucket, Cron, Write-Only secrets | Full-stack apps, personal workspaces, MCP-enabled tools |

## Requirements

- **OpenTofu `>= 1.11.0`** (required for `ephemeral` variables and Write-Only `private_inputs_wo`)
- **`registry.opentofu.org/takos-inc/edge` `~> 1.0`**
- A Takoform v1 Host (`TAKOFORM_ENDPOINT`, `TAKOFORM_TOKEN`, and `TAKOFORM_ALLOWANCE_ID` when using metered/included Offerings)

## Quick Usage

### 1. Static App (0 Worker Scripts)

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-static-app?ref=v0.1.0"

  project_name           = "my-static-app"
  assets_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "<64-hex-sha256>"
  not_found_handling     = "single_page_application"
}

output "launch_url" { value = module.app.launch_url }
```

### 2. Worker App (Optional Assets, KV, Bucket, Secrets)

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-worker-app?ref=v0.1.0"

  project_name            = "my-api"
  worker_manifest_url     = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256  = "<64-hex-sha256>"
  kv_bindings             = { CACHE = "cache" }
  bucket_bindings         = { UPLOADS = "uploads" }
  required_sensitive_vars = ["API_SECRET"]
  private_inputs_wo       = { API_SECRET = var.api_secret }
  private_inputs_wo_version = "1"
}

output "launch_url" { value = module.app.launch_url }
```

### 3. Full-Stack SQLite App

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-sqlite-app?ref=v0.1.0"

  project_name           = "my-notes"
  worker_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256 = "<64-hex-sha256>"
  schema_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  schema_manifest_sha256 = "<64-hex-sha256>"
  assets_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "<64-hex-sha256>"
  run_worker_first       = true
}

output "launch_url" { value = module.app.launch_url }
```

## Publish Your App to Takosumi Store

- **Guide:** [`docs/publish-in-5-minutes.md`](docs/publish-in-5-minutes.md) — package any static or Edge app, pin immutable artifacts in 3 commits, declare `.well-known/takosumi.json` & `.well-known/tcs.json`, validate with OpenTofu, and cut a SemVer release.
- **Starter Skeleton:** [`templates/starter-edge-app`](templates/starter-edge-app) — ready-to-copy full-stack SQLite Worker repo with manifests and `scripts/build-and-pin.mjs`.
- **Examples:** [`examples/static-app`](examples/static-app), [`examples/worker-app`](examples/worker-app), [`examples/sqlite-app`](examples/sqlite-app).

## Validation

```sh
tofu fmt -check -recursive
for dir in modules/* examples/*; do
  (cd "$dir" && tofu init -backend=false && tofu validate)
done
```

## License

[MIT](LICENSE) — Copyright (c) 2026 Takos Inc.
