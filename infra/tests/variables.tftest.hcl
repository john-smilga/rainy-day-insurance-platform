mock_provider "aws" {
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
}

variables {
  image_tag = "0123456789ab"
}

run "accepts_a_sha" {
  command = plan

  assert {
    condition     = aws_ecs_service.api.desired_count == 0
    error_message = "The service must be created turned off."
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
