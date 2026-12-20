resource "aws_route53_zone" "main" {
  name = local.domain
}

resource "aws_route53_record" "api" {
  for_each = local.environments

  zone_id = aws_route53_zone.main.zone_id
  name    = each.value.api_host
  type    = "A"

  alias {
    name                   = aws_lb.api[local.network_of[each.key]].dns_name
    zone_id                = aws_lb.api[local.network_of[each.key]].zone_id
    evaluate_target_health = false
  }

  # The name of a copy is public only when the load balancer knows where to send it.
  depends_on = [aws_lb_listener_certificate.api]
}

resource "aws_acm_certificate" "api" {
  for_each = local.environments

  domain_name       = each.value.api_host
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

locals {
  certificate_checks = { for name, certificate in aws_acm_certificate.api : name => tolist(certificate.domain_validation_options)[0] }
}

# Proves to AWS that the domain is ours. It stays, so the certificate can be renewed.
resource "aws_route53_record" "certificate" {
  for_each = local.environments

  zone_id         = aws_route53_zone.main.zone_id
  name            = local.certificate_checks[each.key].resource_record_name
  type            = local.certificate_checks[each.key].resource_record_type
  records         = [local.certificate_checks[each.key].resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "api" {
  for_each = local.environments

  certificate_arn         = aws_acm_certificate.api[each.key].arn
  validation_record_fqdns = [aws_route53_record.certificate[each.key].fqdn]
}

# The domain sends no mail. These two tell receivers to reject anything that claims to come from it.
resource "aws_route53_record" "no_mail_senders" {
  zone_id = aws_route53_zone.main.zone_id
  name    = local.domain
  type    = "TXT"
  ttl     = 3600
  records = ["v=spf1 -all"]
}

resource "aws_route53_record" "reject_forged_mail" {
  zone_id = aws_route53_zone.main.zone_id
  name    = "_dmarc.${local.domain}"
  type    = "TXT"
  ttl     = 3600
  records = ["v=DMARC1; p=reject"]
}
