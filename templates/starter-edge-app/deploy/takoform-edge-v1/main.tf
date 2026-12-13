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
  source = "git::https://github.com/takos-inc/takoform-edge-modules.git//modules/edge-sqlite-app?ref=v0.1.0"

  project_name           = var.project_name
  worker_manifest_url    = var.worker_manifest_url
  worker_manifest_sha256 = var.worker_manifest_sha256
  schema_manifest_url    = var.schema_manifest_url
  schema_manifest_sha256 = var.schema_manifest_sha256

  vars = {
    APP_TITLE = var.app_title
  }
}
