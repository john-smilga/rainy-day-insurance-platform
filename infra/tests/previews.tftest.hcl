# What the previews of pull requests share, and what the role that makes them may do.
mock_provider "aws" {
  mock_data "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" }
  }
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_resource {
    target          = aws_s3_bucket.documents["production"]
    values          = { arn = "arn:aws:s3:::made-up-documents-production", bucket = "made-up-documents-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.documents["staging"]
    values          = { arn = "arn:aws:s3:::made-up-documents-staging", bucket = "made-up-documents-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.preview_task["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/preview-task" }
    override_during = plan
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_iam_openid_connect_provider.github
    values          = { arn = "arn:aws:iam::000000000000:oidc-provider/example" }
    override_during = plan
  }
  override_resource {
    target          = aws_ecr_repository.preview["staging"]
    values          = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/previews", repository_url = "registry.example/previews" }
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
    target          = aws_security_group.api["production"]
    values          = { id = "sg-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["staging"]
    values          = { id = "sg-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_listener.https["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener/app/example/0/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_listener.https["staging"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:listener/app/example/0/0-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_target_group.api["production"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/production/0" }
    override_during = plan
  }
  override_resource {
    target          = aws_lb_target_group.api["staging"]
    values          = { arn = "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/staging/0" }
    override_during = plan
  }
  override_resource {
    target = aws_acm_certificate.api["production"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/production"
      domain_validation_options = [{ domain_name = "example.com", resource_record_name = "_check.example.com", resource_record_type = "CNAME", resource_record_value = "example.com" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_acm_certificate_validation.api["staging"]
    values          = { certificate_arn = "arn:aws:acm:us-east-1:000000000000:certificate/staging" }
    override_during = plan
  }
  override_resource {
    target = aws_acm_certificate.api["staging"]
    values = {
      arn                       = "arn:aws:acm:us-east-1:000000000000:certificate/staging"
      domain_validation_options = [{ domain_name = "staging.example.com", resource_record_name = "_check.staging.example.com", resource_record_type = "CNAME", resource_record_value = "staging.example.com" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/production-execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/staging-execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.api["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/production-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.api["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/staging-api" }
    override_during = plan
  }
  override_data {
    target = data.aws_ecr_repository.api
    values = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/example", repository_url = "registry.example.com/rainy-day-api" }
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["production"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:production" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["staging"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["production"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging" }
    override_during = plan
  }
  override_resource {
    target = aws_db_instance.main["production"]
    values = {
      address            = "production.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-production", secret_status = "active" }]
    }
    override_during = plan
  }
  override_resource {
    target = aws_db_instance.main["staging"]
    values = {
      address            = "staging.example.com"
      master_user_secret = [{ kms_key_id = "made-up", secret_arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-staging", secret_status = "active" }]
    }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.web["production"]
    values          = { arn = "arn:aws:s3:::made-up-production", bucket = "made-up-production", bucket_regional_domain_name = "production.files.example.com" }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.web["staging"]
    values          = { arn = "arn:aws:s3:::made-up-staging", bucket = "made-up-staging", bucket_regional_domain_name = "staging.files.example.com" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_distribution.web["production"]
    values          = { arn = "arn:aws:cloudfront::000000000000:distribution/PRODUCTION", domain_name = "production.cdn.example.com", hosted_zone_id = "ZCDN" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_distribution.web["staging"]
    values          = { arn = "arn:aws:cloudfront::000000000000:distribution/STAGING", domain_name = "staging.cdn.example.com", hosted_zone_id = "ZCDN" }
    override_during = plan
  }
  override_data {
    target = data.aws_cloudfront_response_headers_policy.security
    values = { id = "managed-headers" }
  }
  override_resource {
    target          = aws_cloudfront_response_headers_policy.files["staging"]
    values          = { id = "staging-file-headers" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudfront_response_headers_policy.api["staging"]
    values          = { id = "staging-api-headers" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.preview_execution["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/preview-execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.migrate["staging"]
    values          = { arn = "arn:aws:iam::000000000000:role/staging-migrate" }
    override_during = plan
  }
  override_resource {
    target          = aws_ecs_cluster.main
    values          = { arn = "arn:aws:ecs:us-east-1:000000000000:cluster/rainy-day" }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.preview["staging"]
    values          = { arn = "arn:aws:s3:::made-up-previews", bucket = "made-up-previews", bucket_regional_domain_name = "previews.files.example.com" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private["staging"]
    values          = { id = "subnet-private-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private_b["staging"]
    values          = { id = "subnet-private-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_vpc.main["staging"]
    values          = { id = "vpc-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.sign_in_client["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-staging" }
    override_during = plan
  }
  mock_resource "aws_cognito_user_pool" {
    defaults        = { id = "us-east-1_MadeUp" }
    override_during = plan
  }
  mock_resource "aws_cognito_user_pool_client" {
    defaults        = { id = "madeupclient" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "a_preview_never_shows_staging" {
  command = plan

  assert {
    condition = (
      aws_lb_listener_rule.no_preview["staging"].priority == 50000 &&
      one(aws_lb_listener_rule.no_preview["staging"].action).fixed_response[0].status_code == "404" &&
      one(one(aws_lb_listener_rule.no_preview["staging"].condition).host_header).values == toset(["*.preview.rainydayplatform.com"])
    )
    error_message = "An address without a preview must give a 404."
  }

  assert {
    condition     = aws_cloudfront_distribution.preview["staging"].aliases == toset(["*.preview.rainydayplatform.com"])
    error_message = "The distribution must answer to every preview and to nothing else."
  }

  assert {
    condition = (
      aws_s3_bucket_public_access_block.preview["staging"].block_public_acls &&
      aws_s3_bucket_public_access_block.preview["staging"].block_public_policy &&
      aws_s3_bucket_public_access_block.preview["staging"].ignore_public_acls &&
      aws_s3_bucket_public_access_block.preview["staging"].restrict_public_buckets
    )
    error_message = "The bucket must block all public access."
  }
}

run "previews_can_be_removed_with_everything_else" {
  command = plan

  assert {
    condition     = aws_s3_bucket.preview["staging"].force_destroy && aws_ecr_repository.preview["staging"].force_delete
    error_message = "Files and images of a preview must not stop a destroy."
  }
}

run "the_role_is_only_for_the_job_of_a_preview" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role.preview["staging"].assume_role_policy).Statement[0].Condition == { StringEquals = {
      "token.actions.githubusercontent.com:aud"      = "sts.amazonaws.com"
      "token.actions.githubusercontent.com:sub"      = "repo:${local.github_repository}:environment:preview"
      "token.actions.githubusercontent.com:workflow" = "Preview"
    } }
    error_message = "Only the workflow and environment of the previews may use the role."
  }
}

run "a_preview_has_no_sign_in_and_cannot_read_its_secret" {
  command = plan

  assert {
    condition = (
      !contains(keys(jsondecode(aws_s3_object.preview_settings["staging"].content).container), "secrets") &&
      length([for variable in jsondecode(aws_s3_object.preview_settings["staging"].content).container.environment : variable
      if startswith(variable.name, "COGNITO_") || variable.name == "SITE_ORIGIN"]) == 0 &&
      length(jsondecode(aws_s3_object.preview_settings["staging"].content).container.environment) == 8
    )
    error_message = "The template of the previews must have the container of staging without its sign-in."
  }

  assert {
    condition     = jsondecode(aws_s3_object.preview_settings["staging"].content).executionRoleArn == "arn:aws:iam::000000000000:role/preview-execution"
    error_message = "The previews must start with an execution role of their own."
  }

  assert {
    condition     = jsondecode(aws_s3_object.preview_settings["staging"].content).taskRoleArn == "arn:aws:iam::000000000000:role/preview-task"
    error_message = "The previews must run with a task role of their own, never with staging's, which may use the documents."
  }

  assert {
    condition     = length([for variable in jsondecode(aws_s3_object.preview_settings["staging"].content).container.environment : variable if variable.name == "DOCUMENTS_BUCKET"]) == 0
    error_message = "The container the previews share must not name a bucket."
  }

  assert {
    condition = [for statement in jsondecode(aws_iam_role_policy.preview["staging"].policy).Statement : statement.Resource if statement.Sid == "HandOverRoles"] == [[
      "arn:aws:iam::000000000000:role/preview-execution",
      "arn:aws:iam::000000000000:role/preview-task",
      "arn:aws:iam::000000000000:role/staging-migrate",
    ]]
    error_message = "The preview role may hand over only the roles of the previews and the migration role, never staging's API role."
  }

  assert {
    condition = [for statement in jsondecode(aws_iam_role_policy.preview_execution["staging"].policy).Statement : statement.Resource] == [
      "*",
      "arn:aws:ecr:us-east-1:000000000000:repository/previews",
      "arn:aws:logs:us-east-1:000000000000:log-group:staging:log-stream:api/api/*",
    ]
    error_message = "The execution role of the previews may only pull their images and write to the log of staging."
  }

  assert {
    condition = [for statement in jsondecode(aws_iam_role_policy.execution["staging"].policy).Statement : statement.Resource if contains(flatten([statement.Action]), "ecr:BatchGetImage")] == [
      "arn:aws:ecr:us-east-1:000000000000:repository/example",
    ]
    error_message = "Staging's execution role no longer pulls the images of the previews."
  }
}

run "without_staging_there_are_no_previews" {
  command = plan

  variables {
    staging_enabled      = false
    api_task_definitions = { production = "rainy-day-api:1" }
  }

  assert {
    condition     = length(aws_cloudfront_distribution.preview) + length(aws_iam_role.preview) + length(aws_s3_object.preview_settings) + length(aws_iam_role.preview_execution) + length(aws_iam_role.preview_task) == 0
    error_message = "Previews need staging."
  }
}
