# What outlives the platform: the bucket with the Terraform state of both folders, the zone of the domain, the images
# of the API and the address for alerts. It is kept apart, so "pnpm aws:down" leaves it alone.
terraform {
  required_version = "~> 1.17"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "us-east-1"

  default_tags {
    tags = {
      Project = "rainy-day-insurance-platform"
    }
  }
}

resource "aws_s3_bucket" "state" {
  bucket        = "rainy-day-insurance-platform-terraform-state"
  force_destroy = false

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_public_access_block" "state" {
  bucket                  = aws_s3_bucket.state.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# Every change keeps the version before it, so a broken state can be put back.
resource "aws_s3_bucket_versioning" "state" {
  bucket = aws_s3_bucket.state.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "state" {
  bucket = aws_s3_bucket.state.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "state" {
  bucket = aws_s3_bucket.state.id

  rule {
    id     = "delete-old-versions"
    status = "Enabled"

    # Empty, so the rule covers every file.
    filter {}

    noncurrent_version_expiration {
      noncurrent_days           = 90
      newer_noncurrent_versions = 10
    }
  }

  depends_on = [aws_s3_bucket_versioning.state]
}

resource "aws_s3_bucket_policy" "state" {
  bucket = aws_s3_bucket.state.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "HttpsOnly"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = [aws_s3_bucket.state.arn, "${aws_s3_bucket.state.arn}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.state]
}

# The zone of the domain. A new one would get other name servers, which would have to be set where the domain is
# registered.
resource "aws_route53_zone" "main" {
  name = "rainydayplatform.com"
}

# The domain sends no mail. These two tell receivers to reject anything that claims to come from it.
resource "aws_route53_record" "no_mail_senders" {
  zone_id = aws_route53_zone.main.zone_id
  name    = aws_route53_zone.main.name
  type    = "TXT"
  ttl     = 3600
  records = ["v=spf1 -all"]
}

resource "aws_route53_record" "reject_forged_mail" {
  zone_id = aws_route53_zone.main.zone_id
  name    = "_dmarc.${aws_route53_zone.main.name}"
  type    = "TXT"
  ttl     = 3600
  records = ["v=DMARC1; p=reject"]
}

# The images of the API. They are small, and the next start can use them again.
resource "aws_ecr_repository" "api" {
  name                 = "rainy-day-api"
  image_tag_mutability = "IMMUTABLE"

  image_scanning_configuration {
    scan_on_push = true
  }
}

# Where the alarms of infra/alerts.tf go. It stays, because AWS asks the owner of an address to confirm it once.
data "aws_caller_identity" "current" {}

variable "alert_email" {
  description = "Who gets the alerts. It belongs into terraform.tfvars, which stays out of git."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[^@ ]+@[^@ ]+\\.[^@ ]+$", var.alert_email))
    error_message = "alert_email must be an e-mail address."
  }
}

resource "aws_sns_topic" "alerts" {
  name = "rainy-day-alerts"
}

resource "aws_sns_topic_policy" "alerts" {
  arn = aws_sns_topic.alerts.arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AlarmsOfThisAccount"
      Effect    = "Allow"
      Principal = { Service = "cloudwatch.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = aws_sns_topic.alerts.arn
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:cloudwatch:us-east-1:${data.aws_caller_identity.current.account_id}:alarm:rainy-day-production-*" }
      }
    }]
  })
}

resource "aws_sns_topic_subscription" "alerts" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# AWS splits the bill by these tags. A key can only be switched on once AWS has seen it on a resource, so a new account
# starts with an empty list, see COMMANDS.md.
variable "cost_tags" {
  description = "The tags that AWS counts the cost by."
  type        = set(string)
  default     = ["Environment", "Project"]

  validation {
    condition     = length(setsubtract(var.cost_tags, ["Environment", "Project", "PullRequest"])) == 0
    error_message = "cost_tags may name Environment, Project and PullRequest."
  }
}

resource "aws_ce_cost_allocation_tag" "main" {
  for_each = var.cost_tags

  tag_key = each.key
  status  = "Active"
}

output "name_servers" {
  description = "The name servers to set where the domain is registered."
  value       = aws_route53_zone.main.name_servers
}
