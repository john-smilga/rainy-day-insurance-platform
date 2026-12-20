# What each environment shows about itself.
mock_provider "aws" {
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_lb.api["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/production/0", arn_suffix = "app/production/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb.api["staging"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/staging/0", arn_suffix = "app/staging/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_ecr_repository.preview["staging"]
    values          = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/previews", repository_url = "registry.example/previews" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.load_balancer["production"]
    values          = { id = "sg-load-balancer" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.load_balancer["staging"]
    values          = { id = "sg-load-balancer-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["production"]
    values          = { id = "sg-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["staging"]
    values          = { id = "sg-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_listener.https["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener/app/example/0/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_listener.https["staging"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener/app/example/0/0-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_target_group.api["production"]
    values          = { arn_suffix = "targetgroup/production/0", arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/production/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_target_group.api["staging"]
    values          = { arn_suffix = "targetgroup/staging/0", arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/staging/0" }
    override_during = plan
  }
  override_resource {
    target = aws_acm_certificate.api["production"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/production"
      domain_validation_options = [{ domain_name = "example.com", resource_record_name = "_check.example.com", resource_record_type = "CNAME", resource_record_value = "example.com" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_acm_certificate_validation.api["staging"]
    values          = { certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/staging" }
    override_during = plan
  }
  override_resource {
    target = aws_acm_certificate.api["staging"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/staging"
      domain_validation_options = [{ domain_name = "staging.example.com", resource_record_name = "_check.staging.example.com", resource_record_type = "CNAME", resource_record_value = "staging.example.com" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/production-execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/staging-execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.api["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/production-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.api["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/staging-api" }
    override_during = plan
  }
  override_data {
    target = data.aws_ecr_repository.api
    values = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/example", repository_url = "registry.example.com/rainy-day-api" }
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["production"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:production" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["staging"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["production"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging" }
    override_during = plan
  }
  override_resource {
    target = aws_db_instance.main["production"]
    values = {
      address            = "production.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-production", secret_status = "active" }]
    }
    override_during = plan
  }
  override_resource {
    target = aws_db_instance.main["staging"]
    values = {
      address            = "staging.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-staging", secret_status = "active" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.web["production"]
    values          = { arn = "arn:aws:s3:::made-up-production", bucket = "made-up-production", bucket_regional_domain_name = "production.files.example.com" }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.web["staging"]
    values          = { arn = "arn:aws:s3:::made-up-staging", bucket = "made-up-staging", bucket_regional_domain_name = "staging.files.example.com" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_distribution.web["production"]
    values          = { id = "site-production", arn = "arn:aws:cloudfront::000000000000:distribution/PRODUCTION", domain_name = "production.cdn.example.com", hosted_zone_id = "ZCDN" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_distribution.web["staging"]
    values          = { id = "site-staging", arn = "arn:aws:cloudfront::000000000000:distribution/STAGING", domain_name = "staging.cdn.example.com", hosted_zone_id = "ZCDN" }
    override_during = plan
  }
  override_data {
    target = data.aws_cloudfront_response_headers_policy.security
    values = { id = "managed-headers" }
  }
  override_resource {
    target          = aws_cloudfront_response_headers_policy.files["staging"]
    values          = { id = "staging-file-headers" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_response_headers_policy.api["staging"]
    values          = { id = "staging-api-headers" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "only_failures_of_this_environment_are_counted" {
  command = plan

  assert {
    condition = alltrue([for name, filter in aws_cloudwatch_log_metric_filter.database_errors :
      filter.pattern == "{ $.event = \"database_error\" && $.environment = \"${name}\" }" &&
      filter.metric_transformation[0].namespace == "RainyDay/${name}"
    ])
    error_message = "The previews write into the log of staging, so the filter must name its environment."
  }

  assert {
    condition = (
      aws_cloudwatch_log_metric_filter.database_errors["production"].log_group_name == "/ecs/rainy-day-api" &&
      aws_cloudwatch_log_metric_filter.database_errors["staging"].log_group_name == "/ecs/rainy-day-api-staging"
    )
    error_message = "Each filter must read the log of its own environment."
  }
}

run "each_dashboard_shows_only_its_own_environment" {
  command = plan

  assert {
    condition = alltrue([for name, board in aws_cloudwatch_dashboard.main :
      [for widget in jsondecode(board.dashboard_body).widgets : widget.type] == concat([for number in range(10) : "metric"], ["log", "log"])
    ])
    error_message = "A dashboard has ten graphs and two tables."
  }

  assert {
    condition = alltrue(flatten([for name, board in aws_cloudwatch_dashboard.main : [
      for widget in jsondecode(board.dashboard_body).widgets : (
        strcontains(widget.properties.query, "SOURCE '/ecs/rainy-day-api${name == "staging" ? "-staging" : ""}' |") &&
        strcontains(widget.properties.query, "environment = '${name}'")
      ) if widget.type == "log"
    ]]))
    error_message = "A table must read its own log, and staging's must leave out the lines of previews."
  }

  assert {
    condition = alltrue(flatten([for name, board in aws_cloudwatch_dashboard.main : [
      for part in ["app/${name}/0", "targetgroup/${name}/0", "site-${name}", "RainyDay/${name}"] : strcontains(board.dashboard_body, part)
    ]]))
    error_message = "A dashboard must show the load balancer, containers, site and failures of its environment."
  }

  assert {
    condition = (
      !strcontains(aws_cloudwatch_dashboard.main["production"].dashboard_body, "staging") &&
      !strcontains(aws_cloudwatch_dashboard.main["staging"].dashboard_body, "production")
    )
    error_message = "Nothing of the other environment may appear."
  }
}
