# Creates a made-up service first, so the later runs see one that exists.
mock_provider "aws" {
  mock_data "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" }
  }
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::000000000000:role/example" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:loadbalancer/app/example/0" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/example/0" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener/app/example/0/0" }
  }
  mock_resource "aws_acm_certificate_validation" {
    defaults = { certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/example" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = { arn = "arn:aws:iam::000000000000:oidc-provider/example" }
  }
  override_resource {
    target = aws_acm_certificate.api["production"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/example"
      domain_validation_options = [{ domain_name = "example.com", resource_record_name = "_check.example.com", resource_record_type = "CNAME", resource_record_value = "example.com" }]
    }
  }
  override_resource {
    target = aws_acm_certificate.api["staging"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/staging"
      domain_validation_options = [{ domain_name = "staging.example.com", resource_record_name = "_check.staging.example.com", resource_record_type = "CNAME", resource_record_value = "staging.example.com" }]
    }
  }
  mock_resource "aws_lb_listener_rule" {
    defaults = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener-rule/app/example/0/0/0" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target = aws_db_instance.main["production"]
    values = {
      address            = "production.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-production", secret_status = "active" }]
    }

  }
  override_resource {
    target = aws_db_instance.main["staging"]
    values = {
      address            = "staging.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-staging", secret_status = "active" }]
    }

  }
}

run "create" {
  command = apply
  variables { api_task_definitions = { production = "rainy-day-api:7", staging = "rainy-day-api-staging:3" } }
  plan_options { target = [aws_ecs_service.api] }
}

run "an_ordinary_plan_keeps_the_versions" {
  command = plan
  plan_options { target = [aws_ecs_service.api] }

  assert {
    condition     = { for name, service in aws_ecs_service.api : name => service.task_definition } == { production = "rainy-day-api:7", staging = "rainy-day-api-staging:3" }
    error_message = "Terraform must leave the running versions alone."
  }
}

run "replacing_needs_a_version" {
  command = plan
  plan_options {
    target  = [aws_ecs_service.api]
    replace = [aws_ecs_service.api["production"]]
  }
  expect_failures = [aws_ecs_service.api["production"]]
}

run "replacing_production_uses_the_named_version_and_leaves_staging" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:9" } }
  plan_options {
    target  = [aws_ecs_service.api]
    replace = [aws_ecs_service.api["production"]]
  }

  assert {
    condition     = { for name, service in aws_ecs_service.api : name => service.task_definition } == { production = "rainy-day-api:9", staging = "rainy-day-api-staging:3" }
    error_message = "Only the replaced service must start with the named version."
  }
}

run "replacing_staging_leaves_production" {
  command = plan
  variables { api_task_definitions = { staging = "rainy-day-api-staging:5" } }
  plan_options {
    target  = [aws_ecs_service.api]
    replace = [aws_ecs_service.api["staging"]]
  }

  assert {
    condition     = { for name, service in aws_ecs_service.api : name => service.task_definition } == { production = "rainy-day-api:7", staging = "rainy-day-api-staging:5" }
    error_message = "Only the replaced service must start with the named version."
  }
}
