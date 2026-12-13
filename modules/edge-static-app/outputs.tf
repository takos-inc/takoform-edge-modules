output "launch_url" {
  description = "Canonical HTTPS URL assigned by the Edge WorkerEndpoint."
  value       = edge_worker_endpoint.app.url
}

output "app_url" {
  description = "Canonical application origin without a trailing slash."
  value       = trimsuffix(edge_worker_endpoint.app.url, "/")
}

output "worker_name" {
  description = "Portable Edge ModuleWorker name."
  value       = edge_module_worker.app.name
}

output "edge_resource_ids" {
  description = "Host-issued Edge 1.0.0 Resource UIDs created for this static application."
  value = {
    worker            = edge_module_worker.app.id
    static_assets     = edge_static_asset_bundle.assets.id
    worker_version    = edge_worker_version.app.id
    worker_deployment = edge_worker_deployment.app.id
    worker_endpoint   = edge_worker_endpoint.app.id
  }
}
