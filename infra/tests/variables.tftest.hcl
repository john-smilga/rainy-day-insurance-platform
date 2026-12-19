mock_provider "aws" {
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

variables {
  image_tag = "0123456789ab"
}

run "releases_the_image_with_this_sha" {
  command = plan

  assert {
    condition = (
      jsondecode(aws_ecs_task_definition.api.container_definitions)[0].image == "registry.example.com/rainy-day-api:0123456789ab" &&
      output.image_tag == "0123456789ab"
    )
    error_message = "The task and the output must name the same image."
  }
}

run "refuses_a_tag_that_is_not_a_sha" {
  command = plan
  variables { image_tag = "latest" }
  expect_failures = [var.image_tag]
}

run "refuses_an_empty_tag" {
  command = plan
  variables { image_tag = "" }
  expect_failures = [var.image_tag]
}
