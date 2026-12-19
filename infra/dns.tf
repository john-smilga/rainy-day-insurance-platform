resource "aws_route53_zone" "main" {
  name = local.domain
}

# What the API's name returns while the load balancer is off: a reserved address that never answers.
# The record in infra/load-balancer has a higher weight and takes over while it exists.
# Without this one, resolvers would remember for up to 15 minutes that the name does not exist.
resource "aws_route53_record" "api_off" {
  zone_id        = aws_route53_zone.main.zone_id
  name           = local.api_host
  type           = "A"
  ttl            = 60
  records        = ["192.0.2.1"]
  set_identifier = "off"

  weighted_routing_policy {
    weight = 0
  }
}

resource "aws_acm_certificate" "api" {
  domain_name       = local.api_host
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

locals {
  certificate_check = tolist(aws_acm_certificate.api.domain_validation_options)[0]
}

# Proves to AWS that the domain is ours. It stays, so the certificate can be renewed.
resource "aws_route53_record" "certificate" {
  zone_id         = aws_route53_zone.main.zone_id
  name            = local.certificate_check.resource_record_name
  type            = local.certificate_check.resource_record_type
  records         = [local.certificate_check.resource_record_value]
  ttl             = 300
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "api" {
  certificate_arn         = aws_acm_certificate.api.arn
  validation_record_fqdns = [aws_route53_record.certificate.fqdn]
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
