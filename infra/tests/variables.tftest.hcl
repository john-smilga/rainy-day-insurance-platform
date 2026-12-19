mock_provider "aws" {
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_resource {
    target          = aws_ecr_repository.api
    values          = { repository_url = "registry.example.com/rainy-day-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution
    values          = { arn = "arn:aws:iam::000000000000:role/example" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:example" }
    override_during = plan
  }
}

run "the_template_is_never_a_version_to_run" {
  command = plan
  variables { api_task_definition = "rainy-day-api:1" }

  assert {
    condition = (
      aws_ecs_task_definition.api.family == "rainy-day-api-template" &&
      aws_ecs_task_definition.api.skip_destroy &&
      jsondecode(aws_ecs_task_definition.api.container_definitions)[0].image == "registry.example.com/rainy-day-api:set-by-release"
    )
    error_message = "The template must have its own family and no real image."
  }
}

run "a_new_service_starts_with_the_named_version" {
  command = plan
  variables { api_task_definition = "rainy-day-api:12" }

  assert {
    condition     = aws_ecs_service.api.task_definition == "rainy-day-api:12"
    error_message = "A new service must start with exactly the named version."
  }
}

run "a_new_service_needs_a_version" {
  command         = plan
  expect_failures = [aws_ecs_service.api]
}

run "a_new_service_needs_an_active_version" {
  command = plan
  variables { api_task_definition = "rainy-day-api:12" }
  override_data {
    target = data.aws_ecs_task_definition.first
    values = { status = "INACTIVE" }
  }
  expect_failures = [aws_ecs_service.api]
}

run "refuses_a_family_without_a_number" {
  command = plan
  variables { api_task_definition = "rainy-day-api" }
  expect_failures = [var.api_task_definition]
}

run "refuses_version_zero" {
  command = plan
  variables { api_task_definition = "rainy-day-api:0" }
  expect_failures = [var.api_task_definition]
}

run "refuses_another_family" {
  command = plan
  variables { api_task_definition = "rainy-day-api-template:1" }
  expect_failures = [var.api_task_definition]
}
