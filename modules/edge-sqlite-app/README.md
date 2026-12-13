# edge-sqlite-app

Deploys a full-stack portable Edge application with:

- `edge_module_worker` + `edge_worker_bundle` + `edge_worker_version` + `edge_worker_deployment` + `edge_worker_endpoint`
- `edge_sqlite_database` + `edge_sqlite_migration_set` + `edge_sqlite_migration_application` (guaranteed to run before the new `WorkerVersion` is created)
- Optional `StaticAssetBundle`, `EdgeKVNamespace` bindings, `ObjectBucket` bindings, `WorkerCronTrigger`, and Write-Only `private_inputs_wo` secrets

All rotatable resources (`edge_worker_bundle`, `edge_static_asset_bundle`, `edge_sqlite_migration_set`, `edge_sqlite_migration_application`, `edge_worker_version`) use content-addressed names and `lifecycle { create_before_destroy = true }`.

## Usage

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-sqlite-app?ref=v0.1.0"

  project_name              = "my-sqlite-app"
  worker_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256    = "<64-hex-sha256>"
  schema_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  schema_manifest_sha256    = "<64-hex-sha256>"
  assets_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256    = "<64-hex-sha256>"
  run_worker_first          = true
  kv_bindings               = { SESSIONS = "sessions" }
  bucket_bindings           = { ATTACHMENTS = "attachments" }
  required_sensitive_vars   = ["SIGNING_KEY"]
  private_inputs_wo         = { SIGNING_KEY = var.signing_key }
  private_inputs_wo_version = "1"
}
```

## Outputs

- `launch_url`, `app_url`, `worker_name`, `edge_resource_ids`
