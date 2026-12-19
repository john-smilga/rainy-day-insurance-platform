# Everything here costs money while it exists. `pnpm api:on` creates it and `pnpm api:off` destroys it.
terraform {
  required_version = "~> 1.17"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region = "us-east-1"

  default_tags {
    tags = {
      Project = "rainy-day-insurance-platform"
    }
  }
}

data "terraform_remote_state" "main" {
  backend = "local"

  config = {
    path = "${path.module}/../terraform.tfstate"
  }
}

locals {
  main = data.terraform_remote_state.main.outputs
}

# The scripts look for this name, to find a load balancer that Terraform lost track of.
resource "aws_lb" "api" {
  name                       = "rainy-day-api"
  load_balancer_type         = "application"
  internal                   = false
  subnets                    = local.main.public_subnet_ids
  security_groups            = [local.main.load_balancer_security_group_id]
  drop_invalid_header_fields = true
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.api.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = local.main.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = local.main.target_group_arn
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.api.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

# Takes over from the weight 0 record in infra/dns.tf while it exists.
resource "aws_route53_record" "api" {
  zone_id        = local.main.zone_id
  name           = local.main.api_host
  type           = "A"
  set_identifier = "on"

  weighted_routing_policy {
    weight = 100
  }

  alias {
    name                   = aws_lb.api.dns_name
    zone_id                = aws_lb.api.zone_id
    evaluate_target_health = false
  }
}
