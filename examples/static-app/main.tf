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
  source = "../../modules/edge-static-app"

  project_name           = "my-static-app"
  assets_manifest_url    = "https://raw.githubusercontent.com/takos-inc/example-static-app/0123456789abcdef0123456789abcdef01234567/deploy/takoform-edge-v1/artifacts/assets-manifest.json"
  assets_manifest_sha256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
  not_found_handling     = "single_page_application"
}
