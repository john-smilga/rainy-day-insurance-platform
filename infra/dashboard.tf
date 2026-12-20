# One page for each environment that shows whether it is well. AWS measures most of it anyway.

locals {
  dashboards = { for name, environment in local.environments : name => {
    metrics   = "RainyDay/${name}"
    log_group = aws_cloudwatch_log_group.api[name].name
    # The previews run on the load balancer and the database server of staging.
    shared  = name == "staging" ? ", with the previews" : ""
    traffic = ["LoadBalancer", aws_lb.api[name].arn_suffix, "TargetGroup", aws_lb_target_group.api[name].arn_suffix]
    service = ["ClusterName", aws_ecs_cluster.main.name, "ServiceName", environment.api_name]
    data    = ["DBInstanceIdentifier", aws_db_instance.main[name].identifier]
    site    = ["DistributionId", aws_cloudfront_distribution.web[name].id, "Region", "Global"]
  } }

  # One number each for the time that is chosen on the page. A load balancer counts its own errors only as a whole, so
  # staging's numbers include the previews.
  numbers = { for name, board in local.dashboards : name => [
    { title = "Answered without a server error, in percent (target: ${local.reliability_target})${board.shared}", label = "reliability", expression = "100 - 100 * ${local.failed_answers} / ${local.all_answers}" },
    { title = "Used of the failures the target allows, in percent${board.shared}", label = "used", expression = "100 * (100 * ${local.failed_answers} / ${local.all_answers}) / ${local.error_budget}" },
  ] }

  # Each graph: its title, how it counts, and its lines.
  graphs = { for name, board in local.dashboards : name => [
    { title = "Requests to the API", stat = "Sum", lines = [
      concat(["AWS/ApplicationELB", "RequestCount"], board.traffic, [{ label = "all" }]),
      concat(["AWS/ApplicationELB", "HTTPCode_Target_4XX_Count"], board.traffic, [{ label = "4xx" }]),
      concat(["AWS/ApplicationELB", "HTTPCode_Target_5XX_Count"], board.traffic, [{ label = "5xx" }]),
    ] },
    { title = "Response time of the API, in seconds", stat = "p50", lines = [
      for stat in ["p50", "p95", "p99"] : concat(["AWS/ApplicationELB", "TargetResponseTime"], board.traffic, [{ label = stat, stat = stat }])
    ] },
    { title = "Site: requests", stat = "Sum", lines = [
      concat(["AWS/CloudFront", "Requests"], board.site, [{ label = "all" }]),
    ] },
    { title = "Site: errors, in percent", stat = "Average", lines = [
      concat(["AWS/CloudFront", "4xxErrorRate"], board.site, [{ label = "4xx" }]),
      concat(["AWS/CloudFront", "5xxErrorRate"], board.site, [{ label = "5xx" }]),
    ] },
    { title = "Healthy containers", stat = "Minimum", lines = [
      concat(["AWS/ApplicationELB", "HealthyHostCount"], board.traffic, [{ label = "healthy" }]),
    ] },
    { title = "Container, in percent", stat = "Average", lines = [
      concat(["AWS/ECS", "CPUUtilization"], board.service, [{ label = "processor" }]),
      concat(["AWS/ECS", "MemoryUtilization"], board.service, [{ label = "memory" }]),
    ] },
    { title = "Database failures the API logged", stat = "Sum", lines = [
      [board.metrics, "DatabaseErrors", { label = "failures" }],
    ] },
    { title = "Database: processor, in percent${board.shared}", stat = "Average", lines = [
      concat(["AWS/RDS", "CPUUtilization"], board.data, [{ label = "processor" }]),
    ] },
    { title = "Database: connections${board.shared}", stat = "Maximum", lines = [
      concat(["AWS/RDS", "DatabaseConnections"], board.data, [{ label = "open" }]),
    ] },
    { title = "Database: free disk, in bytes${board.shared}", stat = "Minimum", lines = [
      concat(["AWS/RDS", "FreeStorageSpace"], board.data, [{ label = "free" }]),
    ] },
  ] }

  # The previews write into the log of staging, so every question names the environment.
  tables = { for name, board in local.dashboards : name => [
    { title = "Newest errors", query = "filter level = 'error' and environment = '${name}' | fields @timestamp, message, route, status, code, requestId | sort @timestamp desc | limit 20" },
    { title = "Slowest routes", query = "filter event = 'request' and environment = '${name}' | stats count(*) as requests, pct(durationMs, 95) as p95_ms, max(durationMs) as slowest_ms by route | sort p95_ms desc | limit 20" },
  ] }
}

resource "aws_cloudwatch_log_metric_filter" "database_errors" {
  for_each = local.dashboards

  name           = "database-errors"
  log_group_name = each.value.log_group
  pattern        = "{ $.event = \"database_error\" && $.environment = \"${each.key}\" }"

  metric_transformation {
    namespace     = each.value.metrics
    name          = "DatabaseErrors"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_dashboard" "main" {
  for_each = local.dashboards

  dashboard_name = "rainy-day-${each.key}"
  dashboard_body = jsonencode({
    widgets = concat(
      [for index, number in local.numbers[each.key] : {
        type   = "metric"
        width  = 12
        height = 4
        x      = index * 12
        y      = 0
        properties = {
          title                = number.title
          region               = local.region
          view                 = "singleValue"
          setPeriodToTimeRange = true
          stat                 = "Sum"
          metrics = concat(
            [[{ id = "result", label = number.label, expression = number.expression }]],
            [for id, metric in local.answer_counts : ["AWS/ApplicationELB", metric, "LoadBalancer", aws_lb.api[each.key].arn_suffix, { id = id, visible = false }]],
          )
        }
      }],
      [for index, graph in local.graphs[each.key] : {
        type   = "metric"
        width  = 12
        height = 6
        x      = index % 2 * 12
        y      = 4 + floor(index / 2) * 6
        properties = {
          title   = graph.title
          region  = local.region
          view    = "timeSeries"
          stat    = graph.stat
          period  = 300
          metrics = graph.lines
          yAxis   = { left = { min = 0 } }
        }
      }],
      [for index, table in local.tables[each.key] : {
        type   = "log"
        width  = 24
        height = 6
        x      = 0
        y      = 34 + index * 6
        properties = {
          title  = table.title
          region = local.region
          view   = "table"
          query  = "SOURCE '${each.value.log_group}' | ${table.query}"
        }
      }],
    )
  })
}
