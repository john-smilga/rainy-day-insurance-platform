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
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_data {
    target = data.aws_ecr_repository.api
    values = { repository_url = "registry.example.com/rainy-day-api" }
  }
  override_resource {
    target          = aws_iam_role.execution["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/example" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["production"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:example" }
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
    target          = aws_iam_role.api["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/api" }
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
  override_resource {
    target          = aws_secretsmanager_secret.sign_in_client["production"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.sign_in_client["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-staging" }
    override_during = plan
  }
}

run "the_template_is_never_a_version_to_run" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" } }

  assert {
    condition = (
      aws_ecs_task_definition.api["production"].family == "rainy-day-api-template" &&
      aws_ecs_task_definition.api["production"].skip_destroy &&
      jsondecode(aws_ecs_task_definition.api["production"].container_definitions)[0].image == "registry.example.com/rainy-day-api:set-by-release"
    )
    error_message = "The template must have its own family and no real image."
  }
}

run "the_api_gets_the_production_database_and_no_password" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" } }

  assert {
    condition = jsondecode(aws_ecs_task_definition.api["production"].container_definitions)[0].environment == [
      { name = "PORT", value = "4000" },
      { name = "DATABASE_HOST", value = "production.example.com" },
      { name = "DATABASE_NAME", value = "rainy_day" },
      { name = "DATABASE_USER", value = "rainy_day_api" },
      { name = "DATABASE_SECRET_ARN", value = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-production" },
      { name = "MAIN_DATABASE_USER", value = "rainy_day_admin" },
      { name = "MAIN_DATABASE_SECRET_ARN", value = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-production" },
      { name = "COGNITO_USER_POOL_ID", value = "us-east-1_MadeUp" },
      { name = "COGNITO_CLIENT_ID", value = "madeupclient" },
      { name = "DOCUMENTS_BUCKET", value = "made-up-documents-production" },
    ]
    error_message = "The container must get where the database is, only where its password is kept, its sign-in and its documents."
  }

  assert {
    condition     = aws_ecs_task_definition.api["production"].task_role_arn == "arn:aws:iam::000000000000:role/api"
    error_message = "The API must run with its own role."
  }
}

run "a_new_service_starts_with_the_named_version" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:12", staging = "rainy-day-api-staging:1" } }

  assert {
    condition     = aws_ecs_service.api["production"].task_definition == "rainy-day-api:12"
    error_message = "A new service must start with exactly the named version."
  }
}

run "a_new_service_needs_a_version" {
  command = plan
  variables { api_task_definitions = { staging = "rainy-day-api-staging:1" } }
  expect_failures = [aws_ecs_service.api["production"]]
}

run "a_new_staging_service_needs_a_version_too" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:1" } }
  expect_failures = [aws_ecs_service.api["staging"]]
}

run "a_new_service_needs_an_active_version" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:12", staging = "rainy-day-api-staging:1" } }
  override_data {
    target = data.aws_ecs_task_definition.first
    values = { status = "INACTIVE" }
  }
  expect_failures = [aws_ecs_service.api["production"], aws_ecs_service.api["staging"]]
}

run "refuses_a_family_without_a_number" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api", staging = "rainy-day-api-staging:1" } }
  expect_failures = [var.api_task_definitions]
}

run "refuses_version_zero" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:0", staging = "rainy-day-api-staging:1" } }
  expect_failures = [var.api_task_definitions]
}

run "refuses_another_family" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api-template:1", staging = "rainy-day-api-staging:1" } }
  expect_failures = [var.api_task_definitions]
}

run "refuses_a_version_of_the_other_environment" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api-staging:1", staging = "rainy-day-api-staging:1" } }
  expect_failures = [var.api_task_definitions]
}

run "refuses_a_production_version_for_staging" {
  command = plan
  variables { api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api:1" } }
  expect_failures = [var.api_task_definitions]
}
