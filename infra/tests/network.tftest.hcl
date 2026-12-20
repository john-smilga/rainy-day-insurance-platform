mock_provider "aws" {
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_security_group.api["production"]
    values          = { id = "sg-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.load_balancer
    values          = { id = "sg-load-balancer" }
    override_during = plan
  }
  override_resource {
    target          = aws_vpc.main
    values          = { id = "vpc-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public
    values          = { id = "subnet-public-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public_b
    values          = { id = "subnet-public-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private
    values          = { id = "subnet-private-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private_b
    values          = { id = "subnet-private-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_internet_gateway.main
    values          = { id = "igw-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_eip.nat
    values          = { id = "eipalloc-nat" }
    override_during = plan
  }
  override_resource {
    target          = aws_nat_gateway.main
    values          = { id = "nat-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.public
    values          = { id = "rtb-public" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.private
    values          = { id = "rtb-private" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "only_the_load_balancer_reaches_the_container" {
  command = plan

  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.api["production"].security_group_id == "sg-api" &&
      aws_vpc_security_group_ingress_rule.api["production"].referenced_security_group_id == "sg-load-balancer" &&
      aws_vpc_security_group_ingress_rule.api["production"].cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.api["production"].from_port == 4000 &&
      aws_vpc_security_group_ingress_rule.api["production"].to_port == 4000
    )
    error_message = "The container must accept traffic from the load balancer only."
  }

  assert {
    condition = (
      aws_vpc_security_group_egress_rule.load_balancer["production"].security_group_id == "sg-load-balancer" &&
      aws_vpc_security_group_egress_rule.load_balancer["production"].referenced_security_group_id == "sg-api" &&
      aws_vpc_security_group_egress_rule.load_balancer["production"].cidr_ipv4 == null &&
      aws_vpc_security_group_egress_rule.load_balancer["production"].from_port == 4000 &&
      aws_vpc_security_group_egress_rule.load_balancer["production"].to_port == 4000
    )
    error_message = "The load balancer must send traffic to the container only."
  }

  assert {
    condition     = toset([for rule in aws_vpc_security_group_ingress_rule.load_balancer : rule.from_port]) == toset([80, 443])
    error_message = "The load balancer is open on ports 80 and 443 only."
  }

  assert {
    condition     = aws_subnet.public["production"].availability_zone != aws_subnet.public_b["production"].availability_zone
    error_message = "The two subnets must be in different zones."
  }
}

run "the_container_has_no_public_address" {
  command = plan

  assert {
    condition = (
      aws_ecs_service.api["production"].network_configuration[0].subnets == toset(["subnet-private-a", "subnet-private-b"]) &&
      aws_ecs_service.api["production"].network_configuration[0].assign_public_ip == false &&
      aws_ecs_service.api["production"].network_configuration[0].security_groups == toset(["sg-api"])
    )
    error_message = "The container must run in the private subnets, without a public address, behind its own firewall."
  }

  assert {
    condition = (
      aws_subnet.private["production"].vpc_id == "vpc-main" &&
      aws_subnet.private["production"].cidr_block == "10.0.10.0/24" &&
      aws_subnet.private["production"].availability_zone == aws_subnet.public["production"].availability_zone &&
      aws_subnet.private["production"].map_public_ip_on_launch == false &&
      aws_subnet.private_b["production"].vpc_id == "vpc-main" &&
      aws_subnet.private_b["production"].cidr_block == "10.0.11.0/24" &&
      aws_subnet.private_b["production"].availability_zone == aws_subnet.public_b["production"].availability_zone &&
      aws_subnet.private_b["production"].map_public_ip_on_launch == false
    )
    error_message = "Each private subnet must share a zone with its public one and give out no public addresses."
  }
}

run "the_container_reaches_out_through_the_nat_gateway_only" {
  command = plan

  assert {
    condition = (
      aws_route.nat["production"].route_table_id == "rtb-private" &&
      aws_route.nat["production"].destination_cidr_block == "0.0.0.0/0" &&
      aws_route.nat["production"].nat_gateway_id == "nat-main" &&
      aws_route.nat["production"].gateway_id == null
    )
    error_message = "The private route table must send outgoing traffic to the NAT gateway."
  }

  assert {
    condition = (
      aws_route_table_association.private["production"].subnet_id == "subnet-private-a" &&
      aws_route_table_association.private["production"].route_table_id == "rtb-private" &&
      aws_route_table_association.private_b["production"].subnet_id == "subnet-private-b" &&
      aws_route_table_association.private_b["production"].route_table_id == "rtb-private"
    )
    error_message = "Both private subnets must use the private route table."
  }

  assert {
    condition = (
      aws_nat_gateway.main["production"].connectivity_type == "public" &&
      aws_nat_gateway.main["production"].subnet_id == "subnet-public-a" &&
      aws_nat_gateway.main["production"].allocation_id == "eipalloc-nat" &&
      aws_route_table_association.public["production"].subnet_id == "subnet-public-a" &&
      aws_route_table_association.public["production"].route_table_id == "rtb-public" &&
      aws_route.internet["production"].route_table_id == "rtb-public" &&
      aws_route.internet["production"].destination_cidr_block == "0.0.0.0/0" &&
      aws_route.internet["production"].gateway_id == "igw-main"
    )
    error_message = "The NAT gateway must be in a public subnet that reaches the internet."
  }

  assert {
    condition = (
      aws_vpc_security_group_egress_rule.https["production"].security_group_id == "sg-api" &&
      aws_vpc_security_group_egress_rule.https["production"].cidr_ipv4 == "0.0.0.0/0" &&
      aws_vpc_security_group_egress_rule.https["production"].ip_protocol == "tcp" &&
      aws_vpc_security_group_egress_rule.https["production"].from_port == 443 &&
      aws_vpc_security_group_egress_rule.https["production"].to_port == 443
    )
    error_message = "To the internet, the container may only open HTTPS connections."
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
