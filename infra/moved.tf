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

# These belonged to the one network before each environment got its own.

moved {
  from = aws_vpc.main
  to   = aws_vpc.main["production"]
}

moved {
  from = aws_subnet.public
  to   = aws_subnet.public["production"]
}

moved {
  from = aws_subnet.public_b
  to   = aws_subnet.public_b["production"]
}

moved {
  from = aws_internet_gateway.main
  to   = aws_internet_gateway.main["production"]
}

moved {
  from = aws_route_table.public
  to   = aws_route_table.public["production"]
}

moved {
  from = aws_route.internet
  to   = aws_route.internet["production"]
}

moved {
  from = aws_route_table_association.public
  to   = aws_route_table_association.public["production"]
}

moved {
  from = aws_route_table_association.public_b
  to   = aws_route_table_association.public_b["production"]
}

moved {
  from = aws_subnet.private
  to   = aws_subnet.private["production"]
}

moved {
  from = aws_subnet.private_b
  to   = aws_subnet.private_b["production"]
}

moved {
  from = aws_eip.nat
  to   = aws_eip.nat["production"]
}

moved {
  from = aws_nat_gateway.main
  to   = aws_nat_gateway.main["production"]
}

moved {
  from = aws_route_table.private
  to   = aws_route_table.private["production"]
}

moved {
  from = aws_route.nat
  to   = aws_route.nat["production"]
}

moved {
  from = aws_route_table_association.private
  to   = aws_route_table_association.private["production"]
}

moved {
  from = aws_route_table_association.private_b
  to   = aws_route_table_association.private_b["production"]
}

moved {
  from = aws_security_group.load_balancer
  to   = aws_security_group.load_balancer["production"]
}

moved {
  from = aws_lb.api
  to   = aws_lb.api["production"]
}

moved {
  from = aws_lb_listener.https
  to   = aws_lb_listener.https["production"]
}

moved {
  from = aws_lb_listener.http
  to   = aws_lb_listener.http["production"]
}

moved {
  from = aws_route_table.database
  to   = aws_route_table.database["production"]
}

moved {
  from = aws_db_subnet_group.main
  to   = aws_db_subnet_group.main["production"]
}

moved {
  from = aws_vpc_security_group_ingress_rule.load_balancer["http"]
  to   = aws_vpc_security_group_ingress_rule.load_balancer["production http"]
}

moved {
  from = aws_vpc_security_group_ingress_rule.load_balancer["https"]
  to   = aws_vpc_security_group_ingress_rule.load_balancer["production https"]
}

moved {
  from = aws_subnet.database["a"]
  to   = aws_subnet.database["production a"]
}

moved {
  from = aws_subnet.database["b"]
  to   = aws_subnet.database["production b"]
}

moved {
  from = aws_route_table_association.database["a"]
  to   = aws_route_table_association.database["production a"]
}

moved {
  from = aws_route_table_association.database["b"]
  to   = aws_route_table_association.database["production b"]
}
