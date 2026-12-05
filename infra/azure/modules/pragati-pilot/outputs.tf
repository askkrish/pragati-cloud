output "app_url" {
  value = "https://${azurerm_container_app.web.ingress[0].fqdn}"
}

output "acr_name" {
  value = azurerm_container_registry.this.name
}

output "acr_login_server" {
  value = azurerm_container_registry.this.login_server
}

output "container_app" {
  value = azurerm_container_app.web.name
}

output "db_job" {
  value = azurerm_container_app_job.db.name
}

output "seed_job" {
  value = azurerm_container_app_job.seed.name
}

output "resource_group" {
  value = local.rg
}

output "postgres_server" {
  value = azurerm_postgresql_flexible_server.this.name
}

output "custom_domain_dns" {
  description = "The DNS records each custom address needs at the domain's registrar, before it is added to custom_hostnames. Read with: terraform output -json custom_domain_dns"
  sensitive   = true # the verification ID may be marked sensitive by the provider
  value       = {
    cname = "<address>  CNAME  ${azurerm_container_app.web.ingress[0].fqdn}"
    txt   = "asuid.<address>  TXT  ${azurerm_container_app.web.custom_domain_verification_id}"
    bound = [for d in azurerm_container_app_custom_domain.community : d.name]
  }
}
