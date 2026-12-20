resource "aws_lb" "api" {
  for_each = local.environments

  tags = local.environment_tags[each.key]

  name                       = each.value.api_name
  load_balancer_type         = "application"
  internal                   = false
  subnets                    = [aws_subnet.public[each.key].id, aws_subnet.public_b[each.key].id]
  security_groups            = [aws_security_group.load_balancer[each.key].id]
  drop_invalid_header_fields = true

  depends_on = [aws_internet_gateway.main]
}

resource "aws_lb_listener" "https" {
  for_each = local.environments

  load_balancer_arn = aws_lb.api[each.key].arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.api[each.key].certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api[each.key].arn
  }
}

resource "aws_lb_listener" "http" {
  for_each = local.environments

  load_balancer_arn = aws_lb.api[each.key].arn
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

# Where the load balancer sends requests. ECS adds and removes the container's address itself.
resource "aws_lb_target_group" "api" {
  for_each = local.environments

  tags = local.environment_tags[each.key]

  name                 = each.value.api_name
  target_type          = "ip"
  protocol             = "HTTP"
  port                 = local.api_port
  vpc_id               = aws_vpc.main[each.key].id
  deregistration_delay = 30

  health_check {
    path                = "/health"
    matcher             = "200"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}
