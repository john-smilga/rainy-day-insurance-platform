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
    target          = aws_security_group.api["production"]
    values          = { id = "sg-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["staging"]
    values          = { id = "sg-api-staging" }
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
    target          = aws_vpc.main["production"]
    values          = { id = "vpc-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_vpc.main["staging"]
    values          = { id = "vpc-main-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public["production"]
    values          = { id = "subnet-public-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public["staging"]
    values          = { id = "subnet-public-a-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public_b["production"]
    values          = { id = "subnet-public-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.public_b["staging"]
    values          = { id = "subnet-public-b-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private["production"]
    values          = { id = "subnet-private-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private["staging"]
    values          = { id = "subnet-private-a-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private_b["production"]
    values          = { id = "subnet-private-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private_b["staging"]
    values          = { id = "subnet-private-b-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_internet_gateway.main["production"]
    values          = { id = "igw-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_internet_gateway.main["staging"]
    values          = { id = "igw-main-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_eip.nat["production"]
    values          = { id = "eipalloc-nat" }
    override_during = plan
  }
  override_resource {
    target          = aws_eip.nat["staging"]
    values          = { id = "eipalloc-nat-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_nat_gateway.main["production"]
    values          = { id = "nat-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_nat_gateway.main["staging"]
    values          = { id = "nat-main-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.public["production"]
    values          = { id = "rtb-public" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.public["staging"]
    values          = { id = "rtb-public-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.private["production"]
    values          = { id = "rtb-private" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.private["staging"]
    values          = { id = "rtb-private-staging" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "only_the_load_balancer_reaches_the_container" {
  command = plan

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_vpc_security_group_ingress_rule.api[name].security_group_id == "sg-api${at.end}" &&
      aws_vpc_security_group_ingress_rule.api[name].referenced_security_group_id == "sg-load-balancer${at.end}" &&
      aws_vpc_security_group_ingress_rule.api[name].cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.api[name].from_port == 4000 &&
      aws_vpc_security_group_ingress_rule.api[name].to_port == 4000
    )])
    error_message = "The container must accept traffic from the load balancer only."
  }

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_vpc_security_group_egress_rule.load_balancer[name].security_group_id == "sg-load-balancer${at.end}" &&
      aws_vpc_security_group_egress_rule.load_balancer[name].referenced_security_group_id == "sg-api${at.end}" &&
      aws_vpc_security_group_egress_rule.load_balancer[name].cidr_ipv4 == null &&
      aws_vpc_security_group_egress_rule.load_balancer[name].from_port == 4000 &&
      aws_vpc_security_group_egress_rule.load_balancer[name].to_port == 4000
    )])
    error_message = "The load balancer must send traffic to the container only."
  }

  assert {
    condition = { for name, rule in aws_vpc_security_group_ingress_rule.load_balancer : name => [rule.security_group_id, rule.from_port, rule.to_port] } == {
      "production http"  = ["sg-load-balancer", 80, 80]
      "production https" = ["sg-load-balancer", 443, 443]
      "staging http"     = ["sg-load-balancer-staging", 80, 80]
      "staging https"    = ["sg-load-balancer-staging", 443, 443]
    }
    error_message = "The load balancer is open on ports 80 and 443 only."
  }

  assert {
    condition     = alltrue([for name in ["production", "staging"] : aws_subnet.public[name].availability_zone != aws_subnet.public_b[name].availability_zone])
    error_message = "The two subnets must be in different zones."
  }
}

run "the_container_has_no_public_address" {
  command = plan

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_ecs_service.api[name].network_configuration[0].subnets == toset(["subnet-private-a${at.end}", "subnet-private-b${at.end}"]) &&
      aws_ecs_service.api[name].network_configuration[0].assign_public_ip == false &&
      aws_ecs_service.api[name].network_configuration[0].security_groups == toset(["sg-api${at.end}"])
    )])
    error_message = "The container must run in the private subnets, without a public address, behind its own firewall."
  }

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_subnet.private[name].vpc_id == "vpc-main${at.end}" &&
      aws_subnet.private[name].cidr_block == "${at.range}.10.0/24" &&
      aws_subnet.private[name].availability_zone == aws_subnet.public[name].availability_zone &&
      aws_subnet.private[name].map_public_ip_on_launch == false &&
      aws_subnet.private_b[name].vpc_id == "vpc-main${at.end}" &&
      aws_subnet.private_b[name].cidr_block == "${at.range}.11.0/24" &&
      aws_subnet.private_b[name].availability_zone == aws_subnet.public_b[name].availability_zone &&
      aws_subnet.private_b[name].map_public_ip_on_launch == false
    )])
    error_message = "Each private subnet must share a zone with its public one and give out no public addresses."
  }
}

run "the_container_reaches_out_through_the_nat_gateway_only" {
  command = plan

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_route.nat[name].route_table_id == "rtb-private${at.end}" &&
      aws_route.nat[name].destination_cidr_block == "0.0.0.0/0" &&
      aws_route.nat[name].nat_gateway_id == "nat-main${at.end}" &&
      aws_route.nat[name].gateway_id == null
    )])
    error_message = "The private route table must send outgoing traffic to the NAT gateway."
  }

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_route_table_association.private[name].subnet_id == "subnet-private-a${at.end}" &&
      aws_route_table_association.private[name].route_table_id == "rtb-private${at.end}" &&
      aws_route_table_association.private_b[name].subnet_id == "subnet-private-b${at.end}" &&
      aws_route_table_association.private_b[name].route_table_id == "rtb-private${at.end}"
    )])
    error_message = "Both private subnets must use the private route table."
  }

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_nat_gateway.main[name].connectivity_type == "public" &&
      aws_nat_gateway.main[name].subnet_id == "subnet-public-a${at.end}" &&
      aws_nat_gateway.main[name].allocation_id == "eipalloc-nat${at.end}" &&
      aws_route_table_association.public[name].subnet_id == "subnet-public-a${at.end}" &&
      aws_route_table_association.public[name].route_table_id == "rtb-public${at.end}" &&
      aws_route.internet[name].route_table_id == "rtb-public${at.end}" &&
      aws_route.internet[name].destination_cidr_block == "0.0.0.0/0" &&
      aws_route.internet[name].gateway_id == "igw-main${at.end}"
    )])
    error_message = "The NAT gateway must be in a public subnet that reaches the internet."
  }

  assert {
    condition = alltrue([for name, at in { production = { end = "", range = "10.0" }, staging = { end = "-staging", range = "10.1" } } : (
      aws_vpc_security_group_egress_rule.https[name].security_group_id == "sg-api${at.end}" &&
      aws_vpc_security_group_egress_rule.https[name].cidr_ipv4 == "0.0.0.0/0" &&
      aws_vpc_security_group_egress_rule.https[name].ip_protocol == "tcp" &&
      aws_vpc_security_group_egress_rule.https[name].from_port == 443 &&
      aws_vpc_security_group_egress_rule.https[name].to_port == 443
    )])
    error_message = "To the internet, the container may only open HTTPS connections."
  }
}

run "each_environment_has_a_network_of_its_own" {
  command = plan

  assert {
    condition     = { for name, network in aws_vpc.main : name => network.cidr_block } == { production = "10.0.0.0/16", staging = "10.1.0.0/16" }
    error_message = "The two networks must have different ranges, and production keeps its own."
  }

  assert {
    condition = (
      { for name, group in aws_security_group.api : name => group.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, group in aws_security_group.load_balancer : name => group.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, group in aws_security_group.database : name => group.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, group in aws_lb_target_group.api : name => group.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, table in aws_route_table.private : name => table.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, table in aws_route_table.public : name => table.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" } &&
      { for name, table in aws_route_table.database : name => table.vpc_id } == { production = "vpc-main", staging = "vpc-main-staging" }
    )
    error_message = "Every part must be in the network of its own environment."
  }

  assert {
    condition = (
      aws_vpc.main["production"].tags == tomap({ Name = "rainy-day" }) &&
      aws_vpc.main["staging"].tags == tomap({ Name = "rainy-day-staging" }) &&
      aws_security_group.load_balancer["production"].name == "rainy-day-api-load-balancer" &&
      aws_security_group.load_balancer["staging"].name == "rainy-day-api-staging-load-balancer"
    )
    error_message = "Production must keep its names."
  }
}
