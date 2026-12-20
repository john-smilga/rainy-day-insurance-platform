mock_provider "aws" {
  mock_data "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" }
  }
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_s3_bucket.web["production"]
    values          = { arn = "arn:aws:s3:::made-up-bucket" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_distribution.web["production"]
    values          = { arn = "arn:aws:cloudfront:::distribution/MADEUP" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_function.web_router
    values          = { arn = "arn:aws:cloudfront:::function/web-router" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_cache_policy.web
    values          = { id = "files-policy" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_origin_access_control.web
    values          = { id = "signed" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "only_this_distribution_reads_the_bucket" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket_public_access_block.web["production"].block_public_acls &&
      aws_s3_bucket_public_access_block.web["production"].block_public_policy &&
      aws_s3_bucket_public_access_block.web["production"].ignore_public_acls &&
      aws_s3_bucket_public_access_block.web["production"].restrict_public_buckets
    )
    error_message = "The bucket must block all public access."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.web["production"].policy).Statement == [{
      Sid       = "ReadByThisDistributionOnly"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "arn:aws:s3:::made-up-bucket/*"
      Condition = { StringEquals = { "AWS:SourceArn" = "arn:aws:cloudfront:::distribution/MADEUP" } }
    }]
    error_message = "Only this distribution may read files, and nothing else."
  }

  assert {
    condition = (
      aws_cloudfront_origin_access_control.web.signing_behavior == "always" &&
      one([for origin in aws_cloudfront_distribution.web["production"].origin : origin.origin_access_control_id if origin.origin_id == "files"]) == "signed"
    )
    error_message = "CloudFront must sign every request to the bucket."
  }
}

run "api_requests_are_never_cached" {
  command = plan

  assert {
    condition     = [for rule in aws_cloudfront_distribution.web["production"].ordered_cache_behavior : rule.path_pattern] == ["/api/*", "/health"]
    error_message = "/api/* and /health go to the API."
  }

  assert {
    condition = data.aws_cloudfront_cache_policy.disabled.name == "Managed-CachingDisabled" && alltrue([
      for rule in aws_cloudfront_distribution.web["production"].ordered_cache_behavior :
      rule.target_origin_id == "api" && rule.cache_policy_id != "files-policy"
    ])
    error_message = "API answers must never be cached."
  }

  assert {
    condition = alltrue([
      for origin in aws_cloudfront_distribution.web["production"].origin :
      origin.domain_name == "api.rainydayplatform.com" &&
      origin.custom_origin_config[0].origin_protocol_policy == "https-only" &&
      origin.connection_attempts == 1 && origin.connection_timeout == 3
      if origin.origin_id == "api"
    ])
    error_message = "The API is reached over HTTPS, with one short attempt."
  }

  assert {
    condition     = length(aws_cloudfront_distribution.web["production"].custom_error_response) == 0
    error_message = "Custom error pages would replace the API's own errors."
  }
}

run "the_site_is_https_only_on_both_names" {
  command = plan

  assert {
    condition = alltrue([
      for rule in concat(
        [for item in aws_cloudfront_distribution.web["production"].default_cache_behavior : { policy = item.viewer_protocol_policy, functions = item.function_association }],
        [for item in aws_cloudfront_distribution.web["production"].ordered_cache_behavior : { policy = item.viewer_protocol_policy, functions = item.function_association }],
      ) :
      rule.policy == "redirect-to-https" && one(rule.functions).function_arn == "arn:aws:cloudfront:::function/web-router" && one(rule.functions).event_type == "viewer-request"
    ])
    error_message = "Every path redirects to HTTPS and runs the router."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.web["production"].viewer_certificate[0].minimum_protocol_version == "TLSv1.2_2021" &&
      aws_cloudfront_distribution.web["production"].viewer_certificate[0].ssl_support_method == "sni-only"
    )
    error_message = "TLS 1.2 or newer, without a dedicated address."
  }

  assert {
    condition = (
      aws_cloudfront_distribution.web["production"].aliases == toset(["rainydayplatform.com", "www.rainydayplatform.com"]) &&
      aws_acm_certificate.web["production"].domain_name == "rainydayplatform.com" &&
      aws_acm_certificate.web["production"].subject_alternative_names == toset(["www.rainydayplatform.com"]) &&
      toset(keys(aws_route53_record.web_certificate)) == toset(["rainydayplatform.com", "www.rainydayplatform.com", "staging.rainydayplatform.com"])
    )
    error_message = "The distribution and the certificate cover both names."
  }

  assert {
    condition = toset([for record in aws_route53_record.web : "${record.name} ${record.type}"]) == toset([
      "rainydayplatform.com A", "rainydayplatform.com AAAA", "www.rainydayplatform.com A", "www.rainydayplatform.com AAAA",
      "staging.rainydayplatform.com A", "staging.rainydayplatform.com AAAA",
    ])
    error_message = "Every name needs an IPv4 and an IPv6 record."
  }
}

run "files_decide_how_long_they_are_kept" {
  command = plan

  assert {
    condition = (
      aws_cloudfront_distribution.web["production"].default_cache_behavior[0].cache_policy_id == "files-policy" &&
      aws_cloudfront_cache_policy.web.min_ttl == 0 &&
      aws_cloudfront_cache_policy.web.default_ttl == 0 &&
      aws_cloudfront_cache_policy.web.max_ttl == 31536000
    )
    error_message = "The page must be checked on every visit, and assets may stay for a year."
  }
}
