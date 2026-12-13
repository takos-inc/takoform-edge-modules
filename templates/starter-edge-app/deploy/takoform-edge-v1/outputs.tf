output "launch_url" {
  description = "Primary HTTPS URL for launching this app from Takosumi."
  value       = module.app.launch_url
}

output "app_url" {
  description = "Canonical application origin without trailing slash."
  value       = module.app.app_url
}

output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = module.app.worker_name
}

output "edge_resource_ids" {
  description = "Host-issued Edge 1.0.0 Resource UIDs created for this installation."
  value       = module.app.edge_resource_ids
}
