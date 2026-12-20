# Who is told when production needs somebody.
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

run "every_alert_is_about_production_and_reaches_the_topic" {
  command = plan

  assert {
    condition = alltrue([for alarms in [
      aws_cloudwatch_metric_alarm.errors, aws_cloudwatch_metric_alarm.no_container, aws_cloudwatch_metric_alarm.slow,
      aws_cloudwatch_metric_alarm.database_errors, aws_cloudwatch_metric_alarm.database_disk,
      ] : keys(alarms) == ["production"] &&
      # The policy of the topic accepts no other names.
      startswith(alarms["production"].alarm_name, "rainy-day-production-") &&
      alarms["production"].alarm_actions == toset(["arn:aws:sns:us-east-1:000000000000:rainy-day-alerts"]) &&
      length(coalesce(alarms["production"].ok_actions, [])) == 0
    ])
    error_message = "Only production has alerts, and each sends a mail only when it starts."
  }
}

run "each_alert_reads_the_right_numbers" {
  command = plan

  assert {
    condition = {
      for query in aws_cloudwatch_metric_alarm.errors["production"].metric_query : query.id =>
      "${query.metric[0].namespace} ${query.metric[0].metric_name} ${query.metric[0].stat} ${query.metric[0].period} ${join(",", [for name, value in query.metric[0].dimensions : "${name}=${value}"])}" if length(query.metric) > 0
      } == {
      api_2xx = "AWS/ApplicationELB HTTPCode_Target_2XX_Count Sum 3600 LoadBalancer=app/production/0"
      api_3xx = "AWS/ApplicationELB HTTPCode_Target_3XX_Count Sum 3600 LoadBalancer=app/production/0"
      api_4xx = "AWS/ApplicationELB HTTPCode_Target_4XX_Count Sum 3600 LoadBalancer=app/production/0"
      api_5xx = "AWS/ApplicationELB HTTPCode_Target_5XX_Count Sum 3600 LoadBalancer=app/production/0"
      lb_4xx  = "AWS/ApplicationELB HTTPCode_ELB_4XX_Count Sum 3600 LoadBalancer=app/production/0"
      lb_5xx  = "AWS/ApplicationELB HTTPCode_ELB_5XX_Count Sum 3600 LoadBalancer=app/production/0"
    }
    error_message = "The share of failures needs every kind of answer within one hour."
  }

  assert {
    condition = (
      local.failed_answers == "(FILL(api_5xx, 0) + FILL(lb_5xx, 0))" &&
      local.all_answers == "(FILL(api_2xx, 0) + FILL(api_3xx, 0) + FILL(api_4xx, 0) + FILL(api_5xx, 0) + FILL(lb_4xx, 0) + FILL(lb_5xx, 0))"
    )
    error_message = "Both kinds of 5xx are failures, and everything together is all answers."
  }

  assert {
    condition = one([
      for query in aws_cloudwatch_metric_alarm.slow["production"].metric_query :
      "${query.metric[0].metric_name} ${query.metric[0].stat} ${query.metric[0].period} ${join(",", [for name, value in query.metric[0].dimensions : "${name}=${value}"])}" if length(query.metric) > 0
    ]) == "TargetResponseTime p95 300 LoadBalancer=app/production/0,TargetGroup=targetgroup/production/0"
    error_message = "Slow is judged by the p95 of five minutes."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.no_container["production"].metric_name == "HealthyHostCount" &&
      aws_cloudwatch_metric_alarm.no_container["production"].period == 60 &&
      aws_cloudwatch_metric_alarm.no_container["production"].dimensions == tomap({ LoadBalancer = "app/production/0", TargetGroup = "targetgroup/production/0" }) &&
      aws_cloudwatch_metric_alarm.database_errors["production"].metric_name == "DatabaseErrors" &&
      aws_cloudwatch_metric_alarm.database_errors["production"].period == 300 &&
      aws_cloudwatch_metric_alarm.database_errors["production"].statistic == "Sum" &&
      aws_cloudwatch_metric_alarm.database_disk["production"].metric_name == "FreeStorageSpace" &&
      aws_cloudwatch_metric_alarm.database_disk["production"].statistic == "Minimum" &&
      aws_cloudwatch_metric_alarm.database_disk["production"].dimensions == tomap({ DBInstanceIdentifier = "rainy-day-production" })
    )
    error_message = "The other alarms read the containers and the database of production."
  }
}

run "each_alert_has_its_limit" {
  command = plan

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.errors["production"].comparison_operator == "GreaterThanThreshold" &&
      aws_cloudwatch_metric_alarm.no_container["production"].comparison_operator == "LessThanThreshold" &&
      aws_cloudwatch_metric_alarm.slow["production"].comparison_operator == "GreaterThanThreshold" &&
      aws_cloudwatch_metric_alarm.database_errors["production"].comparison_operator == "GreaterThanOrEqualToThreshold" &&
      aws_cloudwatch_metric_alarm.database_disk["production"].comparison_operator == "LessThanThreshold"
    )
    error_message = "Too few containers and too little disk are bad, and so is too much of everything else."
  }

  assert {
    condition = (
      abs(aws_cloudwatch_metric_alarm.errors["production"].threshold - 7.2) < 0.001 &&
      [for query in aws_cloudwatch_metric_alarm.errors["production"].metric_query : query.expression if query.return_data == true] == ["IF(${local.failed_answers} >= 5, 100 * ${local.failed_answers} / ${local.all_answers}, 0)"] &&
      length([for query in aws_cloudwatch_metric_alarm.errors["production"].metric_query : query if query.return_data != true]) == 6
    )
    error_message = "The target is at risk when more than 7.2 of 100 requests fail, and at least five."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.no_container["production"].treat_missing_data == "breaching" &&
      aws_cloudwatch_metric_alarm.no_container["production"].statistic == "Maximum" &&
      aws_cloudwatch_metric_alarm.no_container["production"].evaluation_periods == 3 &&
      aws_cloudwatch_metric_alarm.no_container["production"].warm_up_configuration[0].warm_up_period_duration_in_minutes == 5
    )
    error_message = "No number about healthy containers counts as none, but not right after the build."
  }

  assert {
    condition = (
      aws_cloudwatch_metric_alarm.slow["production"].threshold == 1 &&
      aws_cloudwatch_metric_alarm.slow["production"].evaluation_periods == 3 &&
      aws_cloudwatch_metric_alarm.database_errors["production"].namespace == "RainyDay/production" &&
      aws_cloudwatch_metric_alarm.database_errors["production"].threshold == 5 &&
      aws_cloudwatch_metric_alarm.database_disk["production"].threshold == 2147483648
    )
    error_message = "Slow means over a second for 15 minutes, five database failures are too many, and the disk needs 2 GB."
  }
}
