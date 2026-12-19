mock_provider "aws" {
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_security_group.api
    values          = { id = "sg-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.load_balancer
    values          = { id = "sg-load-balancer" }
    override_during = plan
  }
}

variables {
  image_tag = "0123456789ab"
}

run "only_the_load_balancer_reaches_the_container" {
  command = plan

  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.api.security_group_id == "sg-api" &&
      aws_vpc_security_group_ingress_rule.api.referenced_security_group_id == "sg-load-balancer" &&
      aws_vpc_security_group_ingress_rule.api.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.api.from_port == 4000 &&
      aws_vpc_security_group_ingress_rule.api.to_port == 4000
    )
    error_message = "The container must accept traffic from the load balancer only."
  }

  assert {
    condition = (
      aws_vpc_security_group_egress_rule.load_balancer.security_group_id == "sg-load-balancer" &&
      aws_vpc_security_group_egress_rule.load_balancer.referenced_security_group_id == "sg-api" &&
      aws_vpc_security_group_egress_rule.load_balancer.cidr_ipv4 == null &&
      aws_vpc_security_group_egress_rule.load_balancer.from_port == 4000 &&
      aws_vpc_security_group_egress_rule.load_balancer.to_port == 4000
    )
    error_message = "The load balancer must send traffic to the container only."
  }

  assert {
    condition     = toset([for rule in aws_vpc_security_group_ingress_rule.load_balancer : rule.from_port]) == toset([80, 443])
    error_message = "The load balancer is open on ports 80 and 443 only."
  }

  assert {
    condition     = aws_subnet.public.availability_zone != aws_subnet.public_b.availability_zone
    error_message = "The two subnets must be in different zones."
  }
}

run "the_name_has_an_answer_while_off" {
  command = plan

  assert {
    condition = (
      aws_route53_record.api_off.name == "api.rainydayplatform.com" &&
      aws_route53_record.api_off.set_identifier == "off" &&
      aws_route53_record.api_off.weighted_routing_policy[0].weight == 0 &&
      aws_route53_record.api_off.records == toset(["192.0.2.1"]) &&
      aws_route53_record.api_off.ttl == 60
    )
    error_message = "The fallback record must answer with the reserved address and weight 0."
  }
}

run "the_domain_sends_no_mail" {
  command = plan

  assert {
    condition = (
      aws_route53_record.no_mail_senders.name == "rainydayplatform.com" &&
      aws_route53_record.no_mail_senders.records == toset(["v=spf1 -all"]) &&
      aws_route53_record.reject_forged_mail.name == "_dmarc.rainydayplatform.com" &&
      aws_route53_record.reject_forged_mail.records == toset(["v=DMARC1; p=reject"])
    )
    error_message = "Receivers must be told to reject mail that claims to come from the domain."
  }
}
