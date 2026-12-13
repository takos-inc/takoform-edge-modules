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
  source = "../../modules/edge-worker-app"

  project_name           = "my-worker-app"
  worker_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-worker-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  worker_manifest_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

  assets_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-worker-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "1111111111111111111111111111111111111111111111111111111111111111"
  run_worker_first       = true

  vars = {
    LOG_LEVEL = "info"
  }

  kv_bindings = {
    CACHE = "cache"
  }

  bucket_bindings = {
    UPLOADS = "uploads"
  }

  required_sensitive_vars = ["API_SECRET"]
  private_inputs_wo = {
    API_SECRET = var.api_secret
  }
  private_inputs_wo_version = "1"
}
