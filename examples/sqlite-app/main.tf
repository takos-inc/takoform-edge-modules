terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
  }
}

provider "edge" {}

module "app" {
  source = "../../modules/edge-sqlite-app"

  project_name           = "my-sqlite-app"
  worker_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-sqlite-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  schema_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-sqlite-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  schema_manifest_sha256 = "2222222222222222222222222222222222222222222222222222222222222222"

  assets_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-sqlite-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "3333333333333333333333333333333333333333333333333333333333333333"
  run_worker_first       = true

  vars = {
    APP_TITLE = "My SQLite Edge App"
  }

  kv_bindings = {
    SESSIONS = "sessions"
  }

  bucket_bindings = {
    ATTACHMENTS = "attachments"
  }

  required_sensitive_vars = ["SIGNING_KEY"]
  private_inputs_wo = {
    SIGNING_KEY = var.signing_key
  }
  private_inputs_wo_version = "1"
}
