# What the previews of pull requests share. Each preview itself is made by Pulumi, in infra/preview, next to staging:
# in its network, behind its load balancer and on its database server.

locals {
  preview_domain = "preview.${local.domain}"
  preview_family = "rainy-day-api-preview"
  preview_tags   = { Project = local.project, Environment = "preview" }
  # The bucket with the states, from infra/state.
  state_bucket     = "rainy-day-insurance-platform-terraform-state"
  state_bucket_arn = "arn:aws:s3:::${local.state_bucket}"

  load_balancing_arn = "arn:aws:elasticloadbalancing:${local.region}:${data.aws_caller_identity.current.account_id}"

  # Without staging there are no previews.
  preview_hosts = { for name, environment in local.environments : name => environment if name == "staging" }
}

# One certificate for every preview, used by CloudFront and by the load balancer.
resource "aws_acm_certificate" "preview" {
  for_each = local.preview_hosts

  domain_name       = "*.${local.preview_domain}"
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "preview_certificate" {
  for_each = local.preview_hosts

  zone_id         = data.aws_route53_zone.main.zone_id
  name            = tolist(aws_acm_certificate.preview[each.key].domain_validation_options)[0].resource_record_name
  type            = tolist(aws_acm_certificate.preview[each.key].domain_validation_options)[0].resource_record_type
  records         = [tolist(aws_acm_certificate.preview[each.key].domain_validation_options)[0].resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "preview" {
  for_each = local.preview_hosts

  certificate_arn         = aws_acm_certificate.preview[each.key].arn
  validation_record_fqdns = [aws_route53_record.preview_certificate[each.key].fqdn]
}

resource "aws_lb_listener_certificate" "preview" {
  for_each = local.preview_hosts

  listener_arn    = aws_lb_listener.https[each.key].arn
  certificate_arn = aws_acm_certificate_validation.preview[each.key].certificate_arn
}

# The rule of a preview has the number of its pull request, so it comes before this one. Without a preview the answer
# is a 404 and never staging.
resource "aws_lb_listener_rule" "no_preview" {
  for_each = local.preview_hosts

  listener_arn = aws_lb_listener.https[each.key].arn
  priority     = 50000

  condition {
    host_header {
      values = ["*.${local.preview_domain}"]
    }
  }

  action {
    type = "fixed-response"

    fixed_response {
      content_type = "text/plain"
      message_body = "There is no such preview."
      status_code  = "404"
    }
  }
}

# The files of all previews, each in a folder with its name.
resource "aws_s3_bucket" "preview" {
  for_each = local.preview_hosts

  bucket_prefix = "rainy-day-web-preview-"
  # Every file can be built again, so the bucket can be removed with its content.
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "preview" {
  for_each = local.preview_hosts

  bucket                  = aws_s3_bucket.preview[each.key].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "preview" {
  for_each = local.preview_hosts

  bucket = aws_s3_bucket.preview[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "ReadByThisDistributionOnly"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.preview[each.key].arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.preview[each.key].arn } }
    }]
  })

  depends_on = [aws_s3_bucket_public_access_block.preview]
}

# Passes the address the visitor asked for on to the load balancer, which finds the preview by it.
data "aws_cloudfront_origin_request_policy" "all" {
  name = "Managed-AllViewer"
}

# One for all previews, so a new one does not have to wait for CloudFront.
resource "aws_cloudfront_distribution" "preview" {
  for_each = local.preview_hosts

  comment         = "rainy-day-web-preview"
  enabled         = true
  is_ipv6_enabled = true
  http_version    = "http2and3"
  price_class     = "PriceClass_100"
  aliases         = ["*.${local.preview_domain}"]

  origin {
    origin_id                = "files"
    domain_name              = aws_s3_bucket.preview[each.key].bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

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
    response_headers_policy_id = aws_cloudfront_response_headers_policy.files[each.key].id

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
      origin_request_policy_id   = data.aws_cloudfront_origin_request_policy.all.id
      response_headers_policy_id = aws_cloudfront_response_headers_policy.api[each.key].id
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    acm_certificate_arn      = aws_acm_certificate_validation.preview[each.key].certificate_arn
    ssl_support_method       = "sni-only"
    minimum_protocol_version = "TLSv1.2_2021"
  }
}

resource "aws_route53_record" "preview" {
  for_each = { for pair in setproduct(keys(local.preview_hosts), ["A", "AAAA"]) : pair[1] => pair[0] }

  zone_id = data.aws_route53_zone.main.zone_id
  name    = "*.${local.preview_domain}"
  type    = each.key

  alias {
    name                   = aws_cloudfront_distribution.preview[each.value].domain_name
    zone_id                = aws_cloudfront_distribution.preview[each.value].hosted_zone_id
    evaluate_target_health = false
  }
}

# Apart from the store of the releases, so a preview can never supply an image that production starts.
resource "aws_ecr_repository" "preview" {
  for_each = local.preview_hosts

  name                 = local.preview_family
  image_tag_mutability = "IMMUTABLE"
  force_delete         = true

  image_scanning_configuration {
    scan_on_push = true
  }
}

# Used by ECS to start the containers of the previews: images from their own store, logs next to staging's. It cannot
# read the secret of the sign-in, which only the execution role of staging may.
resource "aws_iam_role" "preview_execution" {
  for_each = local.preview_hosts

  name               = "${local.preview_family}-execution"
  assume_role_policy = aws_iam_role.execution[each.key].assume_role_policy
}

resource "aws_iam_role_policy" "preview_execution" {
  for_each = local.preview_hosts

  name = "pull-image-and-write-logs"
  role = aws_iam_role.preview_execution[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # AWS does not allow a narrower resource for this action.
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = aws_ecr_repository.preview[each.key].arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api[each.key].arn}:log-stream:${local.api_log_prefix}/${local.api_container}/*"
      },
    ]
  })
}

# Used by the API of a preview while it runs, and by the containers that fill its database. It reads the password of
# staging's database user, as the previews always did, and nothing else: no documents, which previews do not have.
resource "aws_iam_role" "preview_task" {
  for_each = local.preview_hosts

  name               = "${local.preview_family}-task"
  assume_role_policy = aws_iam_role.execution[each.key].assume_role_policy
}

resource "aws_iam_role_policy" "preview_task" {
  for_each = local.preview_hosts

  name = "read-the-database-password"
  role = aws_iam_role.preview_task[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = aws_secretsmanager_secret.api_database[each.key].arn
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]
  })
}

# What Pulumi has to know about staging. It holds no secret, only where the secrets are. With it, nothing that makes
# a preview has to read the Terraform state.
resource "aws_s3_object" "preview_settings" {
  for_each = local.preview_hosts

  bucket       = local.state_bucket
  key          = "previews/settings.json"
  content_type = "application/json"

  content = jsonencode({
    bucket  = aws_s3_bucket.preview[each.key].bucket
    cluster = aws_ecs_cluster.main.arn
    # The container of staging without its sign-in: previews have none, and cannot read the secret of staging's.
    container        = local.api_containers[each.key]
    cpu              = aws_ecs_task_definition.api[each.key].cpu
    executionRoleArn = aws_iam_role.preview_execution[each.key].arn
    family           = local.preview_family
    imageStore       = aws_ecr_repository.preview[each.key].repository_url
    listenerArn      = aws_lb_listener.https[each.key].arn
    memory           = aws_ecs_task_definition.api[each.key].memory
    migrateRoleArn   = aws_iam_role.migrate[each.key].arn
    securityGroupId  = aws_security_group.api[each.key].id
    subnetIds        = [aws_subnet.private[each.key].id, aws_subnet.private_b[each.key].id]
    taskRoleArn      = aws_iam_role.preview_task[each.key].arn
    vpcId            = aws_vpc.main[each.key].id
  })
}

resource "aws_iam_role" "preview" {
  for_each = local.preview_hosts

  name                 = "rainy-day-preview"
  description          = "Used by the GitHub workflow that makes and removes the previews of pull requests"
  max_session_duration = 3600

  # GitHub gives a pull request from a fork no access.
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "${local.github_claims}:aud"      = "sts.amazonaws.com"
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:environment:preview"
          "${local.github_claims}:workflow" = "Preview"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "preview" {
  for_each = local.preview_hosts

  name = "make-and-remove-previews"
  role = aws_iam_role.preview[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # AWS does not allow a narrower resource for these.
        Sid    = "ReadWhatHasNoNarrowerRight"
        Effect = "Allow"
        Action = [
          "ecr:GetAuthorizationToken",
          "ecs:DescribeTaskDefinition",
          "elasticloadbalancing:DescribeListeners",
          "elasticloadbalancing:DescribeLoadBalancers",
          "elasticloadbalancing:DescribeRules",
          "elasticloadbalancing:DescribeTags",
          "elasticloadbalancing:DescribeTargetGroupAttributes",
          "elasticloadbalancing:DescribeTargetGroups",
          "elasticloadbalancing:DescribeTargetHealth",
        ]
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestedRegion" = local.region } }
      },
      {
        Sid    = "ChangeImages"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchDeleteImage",
          "ecr:BatchGetImage",
          "ecr:CompleteLayerUpload",
          "ecr:DescribeImages",
          "ecr:DescribeRepositories",
          "ecr:InitiateLayerUpload",
          "ecr:ListImages",
          "ecr:PutImage",
          "ecr:UploadLayerPart",
        ]
        Resource = aws_ecr_repository.preview[each.key].arn
      },
      {
        Sid       = "RegisterVersion"
        Effect    = "Allow"
        Action    = "ecs:RegisterTaskDefinition"
        Resource  = "${local.ecs_arn}:task-definition/${local.preview_family}:*"
        Condition = { StringEquals = { for key, value in local.preview_tags : "aws:RequestTag/${key}" => value } }
      },
      {
        Sid    = "MakeService"
        Effect = "Allow"
        Action = "ecs:CreateService"
        Condition = {
          ArnLike      = { "ecs:task-definition" = "${local.ecs_arn}:task-definition/${local.preview_family}:*" }
          StringEquals = { for key, value in local.preview_tags : "aws:RequestTag/${key}" => value }
          BoolIfExists = { "ecs:auto-assign-public-ip" = "false" }
        }
        Resource = "${local.ecs_arn}:service/${aws_ecs_cluster.main.name}/rainy-day-api-pr-*"
      },
      {
        # "IfExists" lets an update through that only changes the number of containers.
        Sid    = "ChangeService"
        Effect = "Allow"
        Action = "ecs:UpdateService"
        Condition = {
          ArnLikeIfExists = { "ecs:task-definition" = "${local.ecs_arn}:task-definition/${local.preview_family}:*" }
          BoolIfExists    = { "ecs:auto-assign-public-ip" = "false" }
        }
        Resource = "${local.ecs_arn}:service/${aws_ecs_cluster.main.name}/rainy-day-api-pr-*"
      },
      {
        # Pulumi reads the deployments while it waits for a service.
        Sid    = "ReadAndRemoveService"
        Effect = "Allow"
        Action = ["ecs:DeleteService", "ecs:DescribeServiceDeployments", "ecs:DescribeServices", "ecs:ListServiceDeployments"]
        Resource = [
          "${local.ecs_arn}:service/${aws_ecs_cluster.main.name}/rainy-day-api-pr-*",
          "${local.ecs_arn}:service-deployment/${aws_ecs_cluster.main.name}/rainy-day-api-pr-*/*",
        ]
      },
      {
        # The containers that make, fill and drop the database of a preview.
        Sid    = "RunCommand"
        Effect = "Allow"
        Action = "ecs:RunTask"
        Condition = {
          ArnEquals            = { "ecs:cluster" = aws_ecs_cluster.main.arn }
          StringEquals         = { for key, value in local.preview_tags : "aws:RequestTag/${key}" => value }
          StringEqualsIfExists = { "ecs:enable-execute-command" = "false" }
        }
        Resource = "${local.ecs_arn}:task-definition/${local.preview_family}:*"
      },
      {
        Sid       = "ReadContainers"
        Effect    = "Allow"
        Action    = "ecs:DescribeTasks"
        Resource  = "${local.ecs_arn}:task/${aws_ecs_cluster.main.name}/*"
        Condition = { StringEquals = { for key, value in local.preview_tags : "aws:ResourceTag/${key}" => value } }
      },
      {
        Sid    = "TagWhileMaking"
        Effect = "Allow"
        Action = "ecs:TagResource"
        Resource = [
          "${local.ecs_arn}:service/${aws_ecs_cluster.main.name}/rainy-day-api-pr-*",
          "${local.ecs_arn}:task-definition/${local.preview_family}:*",
          "${local.ecs_arn}:task/${aws_ecs_cluster.main.name}/*",
        ]
        Condition = { StringEquals = { "ecs:CreateAction" = ["CreateService", "RegisterTaskDefinition", "RunTask"] } }
      },
      {
        Sid       = "HandOverRoles"
        Effect    = "Allow"
        Action    = "iam:PassRole"
        Resource  = [aws_iam_role.preview_execution[each.key].arn, aws_iam_role.preview_task[each.key].arn, aws_iam_role.migrate[each.key].arn]
        Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
      },
      {
        Sid    = "ChangeTargetGroup"
        Effect = "Allow"
        Action = [
          "elasticloadbalancing:CreateTargetGroup",
          "elasticloadbalancing:DeleteTargetGroup",
          "elasticloadbalancing:ModifyTargetGroup",
          "elasticloadbalancing:ModifyTargetGroupAttributes",
        ]
        Resource = "${local.load_balancing_arn}:targetgroup/rainy-day-pr-*/*"
      },
      {
        Sid       = "MakeRule"
        Effect    = "Allow"
        Action    = "elasticloadbalancing:CreateRule"
        Resource  = aws_lb_listener.https[each.key].arn
        Condition = { StringEquals = { for key, value in local.preview_tags : "aws:RequestTag/${key}" => value } }
      },
      {
        # The rule for an address without a preview has no such tag, so it stays.
        Sid       = "ChangeRule"
        Effect    = "Allow"
        Action    = ["elasticloadbalancing:DeleteRule", "elasticloadbalancing:ModifyRule"]
        Resource  = "${local.load_balancing_arn}:listener-rule/app/${each.value.api_name}/*"
        Condition = { StringEquals = { for key, value in local.preview_tags : "aws:ResourceTag/${key}" => value } }
      },
      {
        Sid    = "TagWhileMakingRoute"
        Effect = "Allow"
        Action = "elasticloadbalancing:AddTags"
        Resource = [
          "${local.load_balancing_arn}:targetgroup/rainy-day-pr-*/*",
          "${local.load_balancing_arn}:listener-rule/app/${each.value.api_name}/*",
        ]
        Condition = { StringEquals = { "elasticloadbalancing:CreateAction" = ["CreateRule", "CreateTargetGroup"] } }
      },
      {
        Sid      = "ChangeFiles"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"]
        Resource = "${aws_s3_bucket.preview[each.key].arn}/pr-*"
      },
      {
        Sid      = "ListFiles"
        Effect   = "Allow"
        Action   = "s3:ListBucket"
        Resource = aws_s3_bucket.preview[each.key].arn
      },
      {
        Sid      = "ReadSettings"
        Effect   = "Allow"
        Action   = "s3:GetObject"
        Resource = "${local.state_bucket_arn}/previews/settings.json"
      },
      {
        # Pulumi deletes its lock after every run.
        Sid      = "KeepPulumiState"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"]
        Resource = "${local.state_bucket_arn}/pulumi/*"
      },
      {
        Sid       = "ListPulumiState"
        Effect    = "Allow"
        Action    = "s3:ListBucket"
        Resource  = local.state_bucket_arn
        Condition = { StringLike = { "s3:prefix" = "pulumi/*" } }
      },
    ]
  })
}
