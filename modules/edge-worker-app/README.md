# edge-worker-app

Deploys a portable Edge `ModuleWorker` with optional `StaticAssetBundle`, optional `EdgeKVNamespace` bindings, optional `ObjectBucket` bindings, optional `WorkerCronTrigger`, and Write-Only `private_inputs_wo` secrets.

All rotatable artifacts (`edge_worker_bundle`, `edge_static_asset_bundle`, `edge_worker_version`) use content-addressed names and `lifecycle { create_before_destroy = true }`.

## Usage

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-worker-app?ref=v0.1.0"

  project_name              = "my-worker-app"
  worker_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256    = "<64-hex-sha256>"
  assets_manifest_url       = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256    = "<64-hex-sha256>"
  run_worker_first          = true
  vars                      = { LOG_LEVEL = "info" }
  kv_bindings               = { CACHE = "cache" }
  bucket_bindings           = { UPLOADS = "uploads" }
  required_sensitive_vars   = ["API_SECRET"]
  private_inputs_wo         = { API_SECRET = var.api_secret }
  private_inputs_wo_version = "1"
}
```

## Outputs

- `launch_url`, `app_url`, `worker_name`, `edge_resource_ids`
