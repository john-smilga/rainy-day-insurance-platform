# The reliability target of the API, and the mails that go out when production needs somebody. Staging has none: it is
# replaced often, and the previews come and go. A mail is sent only when an alarm starts: a new alarm also reports that
# all is well, which would be a mail for each of them after every build.

locals {
  # Of 100 requests, so many are answered without a server error.
  reliability_target = 99.5
  error_budget       = 100 - local.reliability_target

  # Every answer, also the errors of a load balancer that finds no container. RequestCount leaves those out. The
  # redirects from HTTP to HTTPS are left out, because the same request comes again and is counted then.
  answer_counts = {
    api_2xx = "HTTPCode_Target_2XX_Count"
    api_3xx = "HTTPCode_Target_3XX_Count"
    api_4xx = "HTTPCode_Target_4XX_Count"
    api_5xx = "HTTPCode_Target_5XX_Count"
    lb_4xx  = "HTTPCode_ELB_4XX_Count"
    lb_5xx  = "HTTPCode_ELB_5XX_Count"
  }
  failed_answers = "(FILL(api_5xx, 0) + FILL(lb_5xx, 0))"
  all_answers    = "(FILL(api_2xx, 0) + FILL(api_3xx, 0) + FILL(api_4xx, 0) + FILL(api_5xx, 0) + FILL(lb_4xx, 0) + FILL(lb_5xx, 0))"

  alarms = { for name, environment in local.environments : name => environment if name == "production" }
}

data "aws_sns_topic" "alerts" {
  name = "rainy-day-alerts"
}

# At this speed the failures allowed for 28 days are used up in two. With little traffic a single failure is already a
# high share, so it takes five.
resource "aws_cloudwatch_metric_alarm" "errors" {
  for_each = local.alarms

  tags = local.environment_tags[each.key]

  alarm_name          = "rainy-day-${each.key}-errors"
  alarm_description   = "Too many requests end in a server error. Look at the newest errors on the dashboard, then at \"The API fails too often\" in COMMANDS.md."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 14.4 * local.error_budget
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.alerts.arn]

  metric_query {
    id          = "failed_share"
    label       = "failed, in percent"
    expression  = "IF(${local.failed_answers} >= 5, 100 * ${local.failed_answers} / ${local.all_answers}, 0)"
    return_data = true
  }

  dynamic "metric_query" {
    for_each = local.answer_counts

    content {
      id = metric_query.key

      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = metric_query.value
        stat        = "Sum"
        period      = 3600
        dimensions  = { LoadBalancer = aws_lb.api[each.key].arn_suffix }
      }
    }
  }

  depends_on = [aws_ecs_service.api]
}

resource "aws_cloudwatch_metric_alarm" "no_container" {
  for_each = local.alarms

  tags = local.environment_tags[each.key]

  alarm_name          = "rainy-day-${each.key}-no-container"
  alarm_description   = "No container of the API is healthy, so the API is down. See \"No healthy container\" in COMMANDS.md."
  namespace           = "AWS/ApplicationELB"
  metric_name         = "HealthyHostCount"
  statistic           = "Maximum"
  period              = 60
  comparison_operator = "LessThanThreshold"
  threshold           = 1
  evaluation_periods  = 3
  # Without a container there may be no number either.
  treat_missing_data = "breaching"
  alarm_actions      = [data.aws_sns_topic.alerts.arn]

  dimensions = {
    LoadBalancer = aws_lb.api[each.key].arn_suffix
    TargetGroup  = aws_lb_target_group.api[each.key].arn_suffix
  }

  # The first numbers come some minutes after the first container.
  warm_up_configuration {
    warm_up_period_duration_in_minutes = 5
  }

  depends_on = [aws_ecs_service.api]
}

resource "aws_cloudwatch_metric_alarm" "slow" {
  for_each = local.alarms

  tags = local.environment_tags[each.key]

  alarm_name          = "rainy-day-${each.key}-slow"
  alarm_description   = "At least 5 of 100 requests take longer than a second, for 15 minutes. See \"The API is slow\" in COMMANDS.md."
  comparison_operator = "GreaterThanThreshold"
  threshold           = 1
  evaluation_periods  = 3
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.alerts.arn]

  # Without the zeros, CloudWatch would judge quiet times by older numbers.
  metric_query {
    id          = "filled"
    label       = "response time, p95 in seconds"
    expression  = "FILL(p95, 0)"
    return_data = true
  }

  metric_query {
    id = "p95"

    metric {
      namespace   = "AWS/ApplicationELB"
      metric_name = "TargetResponseTime"
      stat        = "p95"
      period      = 300
      dimensions = {
        LoadBalancer = aws_lb.api[each.key].arn_suffix
        TargetGroup  = aws_lb_target_group.api[each.key].arn_suffix
      }
    }
  }

  depends_on = [aws_ecs_service.api]
}

resource "aws_cloudwatch_metric_alarm" "database_errors" {
  for_each = local.alarms

  tags = local.environment_tags[each.key]

  alarm_name          = "rainy-day-${each.key}-database-errors"
  alarm_description   = "The API has trouble with its database. See \"When the API does not reach its database\" in COMMANDS.md."
  namespace           = aws_cloudwatch_log_metric_filter.database_errors[each.key].metric_transformation[0].namespace
  metric_name         = aws_cloudwatch_log_metric_filter.database_errors[each.key].metric_transformation[0].name
  statistic           = "Sum"
  period              = 300
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = 5
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.alerts.arn]

  depends_on = [aws_ecs_service.api]
}

resource "aws_cloudwatch_metric_alarm" "database_disk" {
  for_each = local.alarms

  tags = local.environment_tags[each.key]

  alarm_name          = "rainy-day-${each.key}-database-disk"
  alarm_description   = "The disk of the database has less than 2 GB left. See \"The database disk is nearly full\" in COMMANDS.md."
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  comparison_operator = "LessThanThreshold"
  threshold           = 2 * 1024 * 1024 * 1024
  evaluation_periods  = 1
  treat_missing_data  = "notBreaching"
  alarm_actions       = [data.aws_sns_topic.alerts.arn]
  dimensions          = { DBInstanceIdentifier = aws_db_instance.main[each.key].identifier }
}
