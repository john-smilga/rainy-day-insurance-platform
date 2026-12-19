output "repository_url" {
  description = "Where the API image is pushed."
  value       = aws_ecr_repository.api.repository_url
}

output "task_definition_arn" {
  description = "The version of the API that Terraform released."
  value       = aws_ecs_task_definition.api.arn
}

output "api_host" {
  description = "The API's public name."
  value       = local.api_host
}

output "name_servers" {
  description = "The name servers to set where the domain is registered."
  value       = aws_route53_zone.main.name_servers
}

output "zone_id" {
  description = "The domain's hosted zone."
  value       = aws_route53_zone.main.zone_id
}

output "certificate_arn" {
  description = "The API's HTTPS certificate, once it is issued."
  value       = aws_acm_certificate_validation.api.certificate_arn
}

output "target_group_arn" {
  description = "Where the load balancer sends requests."
  value       = aws_lb_target_group.api.arn
}

output "public_subnet_ids" {
  description = "The subnets of the load balancer."
  value       = [aws_subnet.public.id, aws_subnet.public_b.id]
}

output "load_balancer_security_group_id" {
  description = "The firewall of the load balancer."
  value       = aws_security_group.load_balancer.id
}

output "web_bucket" {
  description = "Where the web app's files are uploaded."
  value       = aws_s3_bucket.web.bucket
}

output "web_url" {
  description = "The web app's address."
  value       = "https://${local.domain}"
}
