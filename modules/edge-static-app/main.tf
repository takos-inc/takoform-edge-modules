terraform {
  required_version = ">= 1.11.0"

  required_providers {
    edge = {
      source  = "registry.opentofu.org/takos-inc/edge"
      version = "~> 1.0"
    }
  }
}

locals {
  assets_artifact = {
    url    = var.assets_manifest_url
    sha256 = var.assets_manifest_sha256
  }

  assets_rev = substr(sha256(jsonencode(local.assets_artifact)), 0, 16)
  version_rev = substr(sha256(jsonencode({
    assets             = local.assets_rev
    not_found_handling = var.not_found_handling
  })), 0, 16)
}

resource "edge_module_worker" "app" {
  name = var.project_name
}

resource "edge_static_asset_bundle" "assets" {
  name = "${var.project_name}-a-${local.assets_rev}"
  spec = {
    artifact = local.assets_artifact
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "edge_worker_version" "app" {
  name = "${var.project_name}-v-${local.version_rev}"

  spec = {
    worker   = { resource_uid = edge_module_worker.app.id }
    handlers = []
    assets = {
      bundle             = { resource_uid = edge_static_asset_bundle.assets.id }
      run_worker_first   = false
      not_found_handling = var.not_found_handling
    }
  }

  lifecycle {
    create_before_destroy = true
  }
}

resource "edge_worker_deployment" "app" {
  name = "${var.project_name}-deploy"
  spec = {
    worker = { resource_uid = edge_module_worker.app.id }
    versions = [{
      worker_version = { resource_uid = edge_worker_version.app.id }
      weight         = 10000
    }]
  }
}

resource "edge_worker_endpoint" "app" {
  name = "${var.project_name}-endpoint"
  spec = {
    worker = { resource_uid = edge_module_worker.app.id }
  }

  depends_on = [edge_worker_deployment.app]
}
