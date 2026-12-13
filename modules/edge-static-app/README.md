# edge-static-app

Deploys a static-only Edge application using **5 resources** and **0 Worker scripts** (`handlers = []` on `WorkerVersion/1.0.0`):

1. `edge_module_worker`
2. `edge_static_asset_bundle` (content-addressed name, `create_before_destroy = true`)
3. `edge_worker_version` (content-addressed name, `create_before_destroy = true`, `handlers = []`, `bundle` omitted)
4. `edge_worker_deployment`
5. `edge_worker_endpoint` (`depends_on = [edge_worker_deployment.app]`)

## Usage

```hcl
module "app" {
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-static-app?ref=v0.1.0"

  project_name           = "my-static-app"
  assets_manifest_url    = "https://raw.githubusercontent.com/OWNER/REPO/<40-hex-sha>/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "<64-hex-sha256>"
  not_found_handling     = "single_page_application" # or "none"
}
```

## Outputs

- `launch_url` — Canonical HTTPS URL (`https://<hostname>/`)
- `app_url` — Origin without trailing slash (`https://<hostname>`)
- `worker_name` — Deployed `ModuleWorker` name
- `edge_resource_ids` — Map of Host-issued UIDs (`worker`, `static_assets`, `worker_version`, `worker_deployment`, `worker_endpoint`)
