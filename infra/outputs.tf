output "repository_url" {
  description = "Where the API image is pushed."
  value       = aws_ecr_repository.api.repository_url
}

output "name_servers" {
  description = "The name servers to set where the domain is registered."
  value       = aws_route53_zone.main.name_servers
}

output "web_bucket" {
  description = "Where the web app's files are uploaded."
  value       = aws_s3_bucket.web.bucket
}

output "web_url" {
  description = "The web app's address."
  value       = "https://${local.domain}"
}

output "image_tag" {
  description = "The API version Terraform released last."
  value       = var.image_tag
}
