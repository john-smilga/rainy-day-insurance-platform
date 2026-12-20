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
    target          = aws_subnet.public["production"]
    values          = { id = "subnet-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public["staging"]
    values          = { id = "subnet-a-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public_b["production"]
    values          = { id = "subnet-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public_b["staging"]
    values          = { id = "subnet-b-staging" }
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
    target          = aws_lb_target_group.api["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/example/0" }
    override_during = plan
  }
  override_resource {
    target = aws_acm_certificate.api["production"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/example"
      domain_validation_options = [{ domain_name = "example.com", resource_record_name = "_check.example.com", resource_record_type = "CNAME", resource_record_value = "example.com" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_lb.api["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/example/0", dns_name = "load-balancer.example.com", zone_id = "ZEXAMPLE" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb.api["staging"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/example/0-staging", dns_name = "load-balancer-staging.example.com", zone_id = "ZEXAMPLE-staging" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "load_balancer" {
  command = plan

  assert {
    condition = (
      aws_lb.api["production"].subnets == toset(["subnet-a", "subnet-b"]) &&
      aws_lb.api["production"].security_groups == toset(["sg-load-balancer"]) &&
      aws_lb.api["production"].drop_invalid_header_fields
    )
    error_message = "The load balancer must use both subnets and its own firewall, and drop invalid headers."
  }

  assert {
    condition = { for name, balancer in aws_lb.api : name => [balancer.name, join(" ", sort(balancer.subnets)), one(balancer.security_groups)] } == {
      production = ["rainy-day-api", "subnet-a subnet-b", "sg-load-balancer"]
      staging    = ["rainy-day-api-staging", "subnet-a-staging subnet-b-staging", "sg-load-balancer-staging"]
    }
    error_message = "Each environment must have a load balancer in its own network."
  }
}

run "https_goes_to_the_api" {
  command = plan

  assert {
    condition = (
      aws_lb_listener.https["production"].port == 443 &&
      aws_lb_listener.https["production"].protocol == "HTTPS" &&
      aws_lb_listener.https["production"].ssl_policy == "ELBSecurityPolicy-TLS13-1-2-2021-06" &&
      aws_lb_listener.https["production"].certificate_arn == aws_acm_certificate.api["production"].arn &&
      aws_lb_listener.https["production"].default_action[0].target_group_arn == aws_lb_target_group.api["production"].arn
    )
    error_message = "Port 443 must use the certificate, allow only TLS 1.2 and 1.3, and forward to the API."
  }
}

run "http_only_redirects" {
  command = plan

  assert {
    condition = (
      aws_lb_listener.http["production"].port == 80 &&
      aws_lb_listener.http["production"].default_action[0].type == "redirect" &&
      aws_lb_listener.http["production"].default_action[0].redirect[0].protocol == "HTTPS"
    )
    error_message = "Port 80 must only redirect to HTTPS."
  }
}

run "the_name_points_to_the_load_balancer" {
  command = plan

  assert {
    condition = (
      aws_route53_record.api["production"].name == "api.rainydayplatform.com" &&
      aws_route53_record.api["production"].alias[0].name == "load-balancer.example.com" &&
      aws_route53_record.api["production"].alias[0].zone_id == "ZEXAMPLE" &&
      aws_route53_record.api["production"].set_identifier == null &&
      length(aws_route53_record.api["production"].weighted_routing_policy) == 0
    )
    error_message = "The API's name must be one plain alias to the load balancer."
  }
}

run "the_service_runs_behind_it" {
  command = plan

  assert {
    condition = (
      aws_ecs_service.api["production"].desired_count == 1 &&
      one(aws_ecs_service.api["production"].load_balancer).target_group_arn == aws_lb_target_group.api["production"].arn &&
      one(aws_ecs_service.api["production"].load_balancer).container_name == "api" &&
      one(aws_ecs_service.api["production"].load_balancer).container_port == 4000 &&
      aws_ecs_service.api["production"].health_check_grace_period_seconds == 30
    )
    error_message = "One container must run behind the load balancer."
  }

  assert {
    condition = (
      aws_ecs_service.api["production"].wait_for_steady_state &&
      aws_ecs_service.api["production"].deployment_circuit_breaker[0].enable &&
      aws_ecs_service.api["production"].deployment_circuit_breaker[0].rollback
    )
    error_message = "A release must wait for the new version and go back when it fails."
  }
}
