output "name_servers" {
  description = "The name servers to set where the domain is registered."
  value       = aws_route53_zone.main.name_servers
}

output "web_bucket" {
  description = "Where the web app's files are uploaded."
  value       = aws_s3_bucket.web["production"].bucket
}

output "web_bucket_staging" {
  description = "Where the web app's files for staging are uploaded."
  value       = try(aws_s3_bucket.web["staging"].bucket, null)
}

output "web_url" {
  description = "The web app's address."
  value       = "https://${local.domain}"
}
