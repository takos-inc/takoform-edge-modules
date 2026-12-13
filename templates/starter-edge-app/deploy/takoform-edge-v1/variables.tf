variable "project_name" {
  description = "Unique resource-name prefix for this installation in the target Edge Space."
  type        = string
  default     = "starter-edge-app"
  nullable    = false

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,50}[a-z0-9]$", var.project_name))
    error_message = "project_name must be 3-52 lowercase letters, numbers, or hyphens, starting with a letter and ending with a letter or number."
  }
}

variable "app_title" {
  description = "Display heading shown in the starter app UI."
  type        = string
  default     = "Starter Edge App"
  nullable    = false
}

# Run scripts/build-and-pin.mjs to replace these placeholders with your
# repository's immutable 40-hex commit SHA URLs and manifest SHA-256 digests.
variable "worker_manifest_url" {
  description = "Public HTTPS URL of the immutable WorkerBundle/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/worker-manifest.json"
  nullable    = false
}

variable "worker_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of worker-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}

variable "schema_manifest_url" {
  description = "Public HTTPS URL of the immutable SQLiteMigrationSet/1.0.0 JSON manifest."
  type        = string
  default     = "https://raw.githubusercontent.com/OWNER/REPO/0000000000000000000000000000000000000000/deploy/takoform-edge-v1/artifacts/schema-manifest.json"
  nullable    = false
}

variable "schema_manifest_sha256" {
  description = "Lowercase 64-hex SHA-256 digest of schema-manifest.json."
  type        = string
  default     = "0000000000000000000000000000000000000000000000000000000000000000"
  nullable    = false
}
