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

output "dashboards" {
  description = "Where to see whether each environment is well. AWS asks for a sign-in."
  value       = { for name, board in aws_cloudwatch_dashboard.main : name => "https://${local.region}.console.aws.amazon.com/cloudwatch/home?region=${local.region}#dashboards/dashboard/${board.dashboard_name}" }
}
