variable "signing_key" {
  description = "Write-Only application signing key delivered at apply time (never stored in state)."
  type        = string
  sensitive   = true
  ephemeral   = true
}
