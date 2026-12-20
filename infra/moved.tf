# These resources existed before there was a list of environments. Terraform keeps them and only writes down the new name.

moved {
  from = aws_cloudwatch_log_group.api
  to   = aws_cloudwatch_log_group.api["production"]
}

moved {
  from = aws_iam_role.execution
  to   = aws_iam_role.execution["production"]
}

moved {
  from = aws_iam_role_policy.execution
  to   = aws_iam_role_policy.execution["production"]
}

moved {
  from = aws_iam_role.api
  to   = aws_iam_role.api["production"]
}

moved {
  from = aws_iam_role_policy.api
  to   = aws_iam_role_policy.api["production"]
}

moved {
  from = aws_ecs_task_definition.api
  to   = aws_ecs_task_definition.api["production"]
}

moved {
  from = aws_ecs_service.api
  to   = aws_ecs_service.api["production"]
}

moved {
  from = aws_security_group.api
  to   = aws_security_group.api["production"]
}

moved {
  from = aws_vpc_security_group_ingress_rule.api
  to   = aws_vpc_security_group_ingress_rule.api["production"]
}

moved {
  from = aws_vpc_security_group_egress_rule.https
  to   = aws_vpc_security_group_egress_rule.https["production"]
}

moved {
  from = aws_vpc_security_group_egress_rule.load_balancer
  to   = aws_vpc_security_group_egress_rule.load_balancer["production"]
}

moved {
  from = aws_lb_target_group.api
  to   = aws_lb_target_group.api["production"]
}

moved {
  from = aws_route53_record.api
  to   = aws_route53_record.api["production"]
}

moved {
  from = aws_acm_certificate.api
  to   = aws_acm_certificate.api["production"]
}

moved {
  from = aws_route53_record.certificate
  to   = aws_route53_record.certificate["production"]
}

moved {
  from = aws_acm_certificate_validation.api
  to   = aws_acm_certificate_validation.api["production"]
}

moved {
  from = aws_s3_bucket.web
  to   = aws_s3_bucket.web["production"]
}

moved {
  from = aws_s3_bucket_public_access_block.web
  to   = aws_s3_bucket_public_access_block.web["production"]
}

moved {
  from = aws_s3_bucket_policy.web
  to   = aws_s3_bucket_policy.web["production"]
}

moved {
  from = aws_acm_certificate.web
  to   = aws_acm_certificate.web["production"]
}

moved {
  from = aws_acm_certificate_validation.web
  to   = aws_acm_certificate_validation.web["production"]
}

moved {
  from = aws_cloudfront_distribution.web
  to   = aws_cloudfront_distribution.web["production"]
}

moved {
  from = aws_iam_role.release
  to   = aws_iam_role.release["production"]
}

moved {
  from = aws_iam_role_policy.release
  to   = aws_iam_role_policy.release["production"]
}

moved {
  from = aws_iam_role.release_web
  to   = aws_iam_role.release_web["production"]
}

moved {
  from = aws_iam_role_policy.release_web
  to   = aws_iam_role_policy.release_web["production"]
}
