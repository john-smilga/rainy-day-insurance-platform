mock_provider "aws" {}

override_data {
  target = data.terraform_remote_state.main
  values = {
    outputs = {
      api_host                        = "api.example.com"
      zone_id                         = "ZEXAMPLE"
      certificate_arn                 = "arn:aws:acm:us-east-1:000000000000:certificate/example"
      target_group_arn                = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/example/0"
      public_subnet_ids               = ["subnet-a", "subnet-b"]
      load_balancer_security_group_id = "sg-load-balancer"
    }
  }
}

run "load_balancer" {
  command = plan

  assert {
    condition = (
      aws_lb.api.name == "rainy-day-api" &&
      aws_lb.api.subnets == toset(["subnet-a", "subnet-b"]) &&
      aws_lb.api.security_groups == toset(["sg-load-balancer"]) &&
      aws_lb.api.drop_invalid_header_fields
    )
    error_message = "The load balancer must keep its fixed name, use both subnets and its own firewall, and drop invalid headers."
  }
}

run "https_goes_to_the_api" {
  command = plan

  assert {
    condition = (
      aws_lb_listener.https.port == 443 &&
      aws_lb_listener.https.protocol == "HTTPS" &&
      aws_lb_listener.https.ssl_policy == "ELBSecurityPolicy-TLS13-1-2-2021-06" &&
      aws_lb_listener.https.certificate_arn == data.terraform_remote_state.main.outputs.certificate_arn &&
      aws_lb_listener.https.default_action[0].target_group_arn == data.terraform_remote_state.main.outputs.target_group_arn
    )
    error_message = "Port 443 must use the certificate, allow only TLS 1.2 and 1.3, and forward to the API."
  }
}

run "http_only_redirects" {
  command = plan

  assert {
    condition = (
      aws_lb_listener.http.port == 80 &&
      aws_lb_listener.http.default_action[0].type == "redirect" &&
      aws_lb_listener.http.default_action[0].redirect[0].protocol == "HTTPS"
    )
    error_message = "Port 80 must only redirect to HTTPS."
  }
}

run "the_name_points_here_while_on" {
  command = plan

  assert {
    condition = (
      aws_route53_record.api.name == "api.example.com" &&
      aws_route53_record.api.set_identifier == "on" &&
      aws_route53_record.api.weighted_routing_policy[0].weight == 100 &&
      aws_route53_record.api.alias[0].evaluate_target_health == false
    )
    error_message = "The on record must outweigh the fallback."
  }
}
