mock_provider "aws" {
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a"] }
  }
}

variables {
  image_tag    = "0123456789ab"
  allowed_cidr = "203.0.113.10/32"
}

run "accepts_a_sha_and_one_address" {
  command = plan

  assert {
    condition     = aws_vpc_security_group_ingress_rule.api.cidr_ipv4 == "203.0.113.10/32"
    error_message = "Only the given address may reach the API."
  }

  assert {
    condition     = aws_ecs_service.api.desired_count == 0
    error_message = "The service must be created turned off."
  }
}

run "refuses_the_whole_internet" {
  command = plan
  variables { allowed_cidr = "0.0.0.0/0" }
  expect_failures = [var.allowed_cidr]
}

run "refuses_a_wider_network" {
  command = plan
  variables { allowed_cidr = "203.0.113.0/24" }
  expect_failures = [var.allowed_cidr]
}

run "refuses_ipv6" {
  command = plan
  variables { allowed_cidr = "2001:db8::1/32" }
  expect_failures = [var.allowed_cidr]
}

run "refuses_an_invalid_address" {
  command = plan
  variables { allowed_cidr = "203.0.113.999/32" }
  expect_failures = [var.allowed_cidr]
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
