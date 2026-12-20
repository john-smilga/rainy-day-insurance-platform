# The web app's files. Only CloudFront can read them.
resource "aws_s3_bucket" "web" {
  for_each = local.environments

  tags = local.environment_tags[each.key]

  bucket_prefix = "${each.value.web_name}-"
  # Every file can be built again, so the bucket can be removed with its content.
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "web" {
  for_each = local.environments

  bucket                  = aws_s3_bucket.web[each.key].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "web" {
  for_each = local.environments

  bucket = aws_s3_bucket.web[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "ReadByThisDistributionOnly"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.web[each.key].arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.web[each.key].arn } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.web]
}

locals {
  # The environment of every name the web app answers to.
  web_hosts = merge([for name, environment in local.environments : { for host in environment.web_hosts : host => name }]...)
}

resource "aws_acm_certificate" "web" {
  for_each = local.environments

  domain_name               = each.value.host
  subject_alternative_names = [for host in each.value.web_hosts : host if host != each.value.host]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# Proves to AWS that both names are ours. The records stay, so the certificate can be renewed.
resource "aws_route53_record" "web_certificate" {
  for_each = local.web_hosts

  zone_id         = data.aws_route53_zone.main.zone_id
  name            = { for check in aws_acm_certificate.web[each.value].domain_validation_options : check.domain_name => check.resource_record_name }[each.key]
  type            = { for check in aws_acm_certificate.web[each.value].domain_validation_options : check.domain_name => check.resource_record_type }[each.key]
  records         = [{ for check in aws_acm_certificate.web[each.value].domain_validation_options : check.domain_name => check.resource_record_value }[each.key]]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "web" {
  for_each = local.environments

  certificate_arn         = aws_acm_certificate.web[each.key].arn
  validation_record_fqdns = [for host in each.value.web_hosts : aws_route53_record.web_certificate[host].fqdn]
}

resource "aws_cloudfront_origin_access_control" "web" {
  name                              = local.web_name
  description                       = "Signs CloudFront's requests to the bucket"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Each file says itself how long it may be kept. A file that says nothing is not kept.
resource "aws_cloudfront_cache_policy" "web" {
  name        = local.web_name
  min_ttl     = 0
  default_ttl = 0
  max_ttl     = 31536000

  parameters_in_cache_key_and_forwarded_to_origin {
    enable_accept_encoding_gzip   = true
    enable_accept_encoding_brotli = true

    cookies_config {
      cookie_behavior = "none"
    }
    headers_config {
      header_behavior = "none"
    }
    query_strings_config {
      query_string_behavior = "none"
    }
  }
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_except_host" {
  name = "Managed-AllViewerExceptHostHeader"
}

data "aws_cloudfront_response_headers_policy" "security" {
  name = "Managed-SecurityHeadersPolicy"
}

# The same security headers as above, and search engines are asked not to list a copy.
resource "aws_cloudfront_response_headers_policy" "files" {
  for_each = local.copies

  name = "${each.value.web_name}-files"

  security_headers_config {
    strict_transport_security {
      access_control_max_age_sec = 31536000
      override                   = false
    }
    content_type_options {
      override = true
    }
    frame_options {
      frame_option = "SAMEORIGIN"
      override     = false
    }
    referrer_policy {
      referrer_policy = "strict-origin-when-cross-origin"
      override        = false
    }
    xss_protection {
      protection = true
      mode_block = true
      override   = false
    }
  }

  custom_headers_config {
    items {
      header   = "X-Robots-Tag"
      value    = "noindex, nofollow"
      override = true
    }
  }
}

resource "aws_cloudfront_response_headers_policy" "api" {
  for_each = local.copies

  name = "${each.value.web_name}-api"

  custom_headers_config {
    items {
      header   = "X-Robots-Tag"
      value    = "noindex, nofollow"
      override = true
    }
  }
}

resource "aws_cloudfront_function" "web_router" {
  name    = "${local.web_name}-router"
  comment = "Redirects www and serves the React app for page addresses"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = file("${path.module}/web-router.js")
}

resource "aws_cloudfront_distribution" "web" {
  for_each = local.environments

  tags = local.environment_tags[each.key]

  comment         = each.value.web_name
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_100"
  aliases         = each.value.web_hosts

  origin {
    origin_id                = "files"
    domain_name              = aws_s3_bucket.web[each.key].bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  # One short attempt, so a page learns quickly when the API cannot be reached.
  origin {
    origin_id           = "api"
    domain_name         = each.value.api_host
    connection_attempts = 1
    connection_timeout  = 3

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "https-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  default_cache_behavior {
    target_origin_id           = "files"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    viewer_protocol_policy     = "redirect-to-https"
    compress                   = true
    cache_policy_id            = aws_cloudfront_cache_policy.web.id
    response_headers_policy_id = try(aws_cloudfront_response_headers_policy.files[each.key].id, data.aws_cloudfront_response_headers_policy.security.id)

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.web_router.arn
    }
  }

  dynamic "ordered_cache_behavior" {
    for_each = ["/api/*", "/health"]

    content {
      path_pattern               = ordered_cache_behavior.value
      target_origin_id           = "api"
      allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
      cached_methods             = ["GET", "HEAD"]
      viewer_protocol_policy     = "redirect-to-https"
      compress                   = true
      cache_policy_id            = data.aws_cloudfront_cache_policy.disabled.id
      origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all_except_host.id
      response_headers_policy_id = try(aws_cloudfront_response_headers_policy.api[each.key].id, null)

      function_association {
        event_type   = "viewer-request"
        function_arn = aws_cloudfront_function.web_router.arn
      }
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.web[each.key].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

resource "aws_route53_record" "web" {
  for_each = {
    for pair in setproduct(keys(local.web_hosts), ["A", "AAAA"]) : "${pair[0]} ${pair[1]}" => { name = pair[0], type = pair[1], environment = local.web_hosts[pair[0]] }
  }

  zone_id = data.aws_route53_zone.main.zone_id
  name    = each.value.name
  type    = each.value.type

  alias {
    name                   = aws_cloudfront_distribution.web[each.value.environment].domain_name
    zone_id                = aws_cloudfront_distribution.web[each.value.environment].hosted_zone_id
    evaluate_target_health = false
  }
}
