# Everything that exists once per environment is made from this list. The network, the load balancer, the cluster,
# the image store and the domain are shared. The databases have a list of their own in database.tf.

locals {
  environments = {
    production = {
      api_name         = local.api_name
      api_host         = local.api_host
      first_version    = var.api_task_definition
      host             = local.domain
      web_hosts        = [local.domain, "www.${local.domain}"]
      web_name         = local.web_name
      web_release_role = "rainy-day-web-release"
    }
  }
}
