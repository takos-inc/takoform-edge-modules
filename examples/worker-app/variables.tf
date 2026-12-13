variable "api_secret" {
  description = "Write-Only API signing secret delivered at apply time (never stored in state)."
  type        = string
  sensitive   = true
  ephemeral   = true
}
