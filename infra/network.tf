# Fargate does not run ARM containers in zone use1-az3.
data "aws_availability_zones" "available" {
  state            = "available"
  exclude_zone_ids = ["use1-az3"]

  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  # Every environment has a network of its own, and nothing connects the two. The names of production have no ending.
  networks = { for name, settings in local.environment_settings : name => {
    range  = settings.network
    ending = name == "production" ? "" : "-${name}"
  } }

  load_balancer_ports = merge([for network in keys(local.networks) : {
    "${network} http"  = { network = network, name = "HTTP", port = 80 }
    "${network} https" = { network = network, name = "HTTPS", port = 443 }
  }]...)
}

resource "aws_vpc" "main" {
  for_each = local.networks

  cidr_block           = "${each.value.range}.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "rainy-day${each.value.ending}" }
}

resource "aws_subnet" "public" {
  for_each = local.networks

  vpc_id            = aws_vpc.main[each.key].id
  cidr_block        = "${each.value.range}.0.0/24"
  availability_zone = data.aws_availability_zones.available.names[0]

  tags = { Name = "rainy-day-public${each.value.ending}" }
}

# A load balancer needs subnets in two zones.
resource "aws_subnet" "public_b" {
  for_each = local.networks

  vpc_id            = aws_vpc.main[each.key].id
  cidr_block        = "${each.value.range}.1.0/24"
  availability_zone = data.aws_availability_zones.available.names[1]

  tags = { Name = "rainy-day-public-b${each.value.ending}" }
}

resource "aws_internet_gateway" "main" {
  for_each = local.networks

  vpc_id = aws_vpc.main[each.key].id

  tags = { Name = "rainy-day${each.value.ending}" }
}

resource "aws_route_table" "public" {
  for_each = local.networks

  vpc_id = aws_vpc.main[each.key].id

  tags = { Name = "rainy-day-public${each.value.ending}" }
}

resource "aws_route" "internet" {
  for_each = local.networks

  route_table_id         = aws_route_table.public[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main[each.key].id
}

resource "aws_route_table_association" "public" {
  for_each = local.networks

  subnet_id      = aws_subnet.public[each.key].id
  route_table_id = aws_route_table.public[each.key].id
}

resource "aws_route_table_association" "public_b" {
  for_each = local.networks

  subnet_id      = aws_subnet.public_b[each.key].id
  route_table_id = aws_route_table.public[each.key].id
}

# The API container runs here. Nothing on the internet can open a connection to these subnets.
resource "aws_subnet" "private" {
  for_each = local.networks

  vpc_id                  = aws_vpc.main[each.key].id
  cidr_block              = "${each.value.range}.10.0/24"
  availability_zone       = data.aws_availability_zones.available.names[0]
  map_public_ip_on_launch = false

  tags = { Name = "rainy-day-private${each.value.ending}" }
}

resource "aws_subnet" "private_b" {
  for_each = local.networks

  vpc_id                  = aws_vpc.main[each.key].id
  cidr_block              = "${each.value.range}.11.0/24"
  availability_zone       = data.aws_availability_zones.available.names[1]
  map_public_ip_on_launch = false

  tags = { Name = "rainy-day-private-b${each.value.ending}" }
}

resource "aws_eip" "nat" {
  for_each = local.environments

  domain = "vpc"

  tags = merge({ Name = "rainy-day-nat${local.networks[each.key].ending}" }, local.environment_tags[each.key])
}

# The way out for the private subnets. It lets connections out and none in.
resource "aws_nat_gateway" "main" {
  for_each = local.environments

  connectivity_type = "public"
  allocation_id     = aws_eip.nat[each.key].id
  subnet_id         = aws_subnet.public[each.key].id

  tags = merge({ Name = "rainy-day${local.networks[each.key].ending}" }, local.environment_tags[each.key])

  depends_on = [
    aws_route.internet,
    aws_route_table_association.public,
  ]
}

resource "aws_route_table" "private" {
  for_each = local.networks

  vpc_id = aws_vpc.main[each.key].id

  tags = { Name = "rainy-day-private${each.value.ending}" }
}

resource "aws_route" "nat" {
  for_each = local.environments

  route_table_id         = aws_route_table.private[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.main[each.key].id
}

resource "aws_route_table_association" "private" {
  for_each = local.networks

  subnet_id      = aws_subnet.private[each.key].id
  route_table_id = aws_route_table.private[each.key].id
}

resource "aws_route_table_association" "private_b" {
  for_each = local.networks

  subnet_id      = aws_subnet.private_b[each.key].id
  route_table_id = aws_route_table.private[each.key].id
}

resource "aws_security_group" "api" {
  for_each = local.environments

  name        = each.value.api_name
  description = "API container"
  vpc_id      = aws_vpc.main[each.key].id

  tags = { Name = each.value.api_name }
}

resource "aws_vpc_security_group_ingress_rule" "api" {
  for_each = local.environments

  security_group_id            = aws_security_group.api[each.key].id
  description                  = "API port, from the load balancer only"
  referenced_security_group_id = aws_security_group.load_balancer[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
}

resource "aws_vpc_security_group_egress_rule" "https" {
  for_each = local.environments

  security_group_id = aws_security_group.api[each.key].id
  description       = "HTTPS, to reach AWS for the image, the logs and the database password"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

resource "aws_security_group" "load_balancer" {
  for_each = local.networks

  name        = "${local.api_name}${each.value.ending}-load-balancer"
  description = "Load balancer in front of the API"
  vpc_id      = aws_vpc.main[each.key].id

  tags = { Name = "${local.api_name}${each.value.ending}-load-balancer" }
}

resource "aws_vpc_security_group_ingress_rule" "load_balancer" {
  for_each = local.load_balancer_ports

  security_group_id = aws_security_group.load_balancer[each.value.network].id
  description       = "${each.value.name} from everyone"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = each.value.port
  to_port           = each.value.port
}

resource "aws_vpc_security_group_egress_rule" "load_balancer" {
  for_each = local.environments

  security_group_id            = aws_security_group.load_balancer[each.key].id
  description                  = "To the API container only"
  referenced_security_group_id = aws_security_group.api[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = local.api_port
  to_port                      = local.api_port
}
