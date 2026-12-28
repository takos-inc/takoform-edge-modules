variable "project_name" {
  description = "Unique resource-name prefix for this static app in the target Edge Space (3-52 lowercase ASCII letters, digits, or hyphens)."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "assets_manifest_url" {
  description = "Public HTTPS URL of the immutable StaticAssetBundle/1.0.0 JSON manifest (direct HTTP 200, zero redirects, identity encoding)."
  type        = string
  nullable    = false

  validation {
    condition = (
      length(var.assets_manifest_url) <= 8192 &&
      can(regex("^https://[A-Za-z0-9][A-Za-z0-9.-]*\\.[A-Za-z0-9-]+(/[^?#[:space:]]*)?$", var.assets_manifest_url)) &&
      !can(regex("^https://[0-9]+(\\.[0-9]+){3}(/|$)", var.assets_manifest_url)) &&
      !can(regex("^https://[^/:?#]+\\.(localhost|local|internal|lan|home\\.arpa|test|invalid|example)(/|$)", lower(var.assets_manifest_url))) &&
      !can(regex("(\\\\|/\\.\\.?(/|$)|%(2[ef]|5c))", lower(var.assets_manifest_url)))
    )
    error_message = "assets_manifest_url must be a public-DNS https URL with no port, credentials, query, fragment, or path traversal."
  }
}

variable "assets_manifest_sha256" {
  description = "Lowercase 64-character hexadecimal SHA-256 digest of the StaticAssetBundle/1.0.0 JSON manifest bytes."
  type        = string
  nullable    = false

  validation {
    condition     = can(regex("^[0-9a-f]{64}$", var.assets_manifest_sha256))
    error_message = "assets_manifest_sha256 must be a 64-character lowercase hexadecimal SHA-256 digest."
  }
}

variable "not_found_handling" {
  description = "Behavior when no static asset matches a request path: \"single_page_application\" (default) or \"none\"."
  type        = string
  default     = "single_page_application"
  nullable    = false

  validation {
    condition     = contains(["single_page_application", "none"], var.not_found_handling)
    error_message = "not_found_handling must be \"single_page_application\" or \"none\"."
  }
}
