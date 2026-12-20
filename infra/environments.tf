# Everything that exists once per environment is made from this list. The network, the load balancer, the cluster,
# the image store and the domain are shared. The databases have a list of their own in database.tf.

locals {
  environment_settings = {
    production = {
      api_name         = local.api_name
      api_host         = local.api_host
      api_release_role = "rainy-day-api-release"
      first_version    = var.api_task_definitions.production
      host             = local.domain
      web_hosts        = [local.domain, "www.${local.domain}"]
      web_name         = local.web_name
      web_release_role = "rainy-day-web-release"
    }
    staging = {
      api_name         = "rainy-day-api-staging"
      api_host         = "api-staging.${local.domain}"
      api_release_role = "rainy-day-api-staging-release"
      first_version    = var.api_task_definitions.staging
      host             = "staging.${local.domain}"
      web_hosts        = ["staging.${local.domain}"]
      web_name         = "rainy-day-web-staging"
      web_release_role = "rainy-day-web-staging-release"
    }
  }

  environments = { for name, settings in local.environment_settings : name => settings if name == "production" || var.staging_enabled }

  # What only a copy of production needs, so requests and search engines never mistake it for the real one.
  copies = { for name, settings in local.environments : name => settings if name != "production" }
}
