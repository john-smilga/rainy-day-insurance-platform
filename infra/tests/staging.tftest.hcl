# Staging next to production. Everything has another made-up value in each, so a wrong connection shows.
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

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "each_load_balancer_leads_only_to_its_own_api" {
  command = plan

  assert {
    condition = { for name, listener in aws_lb_listener.https : name => [listener.certificate_arn, one(listener.default_action).target_group_arn] } == {
      production = ["arn:aws:acm:us-east-1:000000000000:certificate/production", "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/production/0"]
      staging    = ["arn:aws:acm:us-east-1:000000000000:certificate/staging", "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/staging/0"]
    }
    error_message = "Each load balancer must use the certificate and the API of its own environment."
  }

  assert {
    condition = { for name, service in aws_ecs_service.api : name => [
      service.name, one(service.load_balancer).target_group_arn, join(" ", one(service.network_configuration).security_groups),
      ] } == {
      production = ["rainy-day-api", "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/production/0", "sg-production"]
      staging    = ["rainy-day-api-staging", "arn:aws:elasticloadbalancing:us-east-1:000000000000:targetgroup/staging/0", "sg-staging"]
    }
    error_message = "Each service must have its own way in and its own firewall."
  }

  assert {
    condition = (
      { for name, rule in aws_vpc_security_group_egress_rule.load_balancer : name => rule.referenced_security_group_id } == { production = "sg-production", staging = "sg-staging" } &&
      { for name, rule in aws_vpc_security_group_ingress_rule.api : name => [rule.security_group_id, rule.referenced_security_group_id] } == {
        production = ["sg-production", "sg-load-balancer"]
        staging    = ["sg-staging", "sg-load-balancer-staging"]
      }
    )
    error_message = "Each load balancer must reach the container of its own environment, and nobody else may."
  }
}

run "the_staging_api_is_a_copy_that_uses_only_its_own_parts" {
  command = plan

  assert {
    condition = (
      aws_ecs_task_definition.api["staging"].family == "rainy-day-api-staging-template" &&
      aws_ecs_task_definition.api["staging"].execution_role_arn == "arn:aws:iam::000000000000:role/staging-execution" &&
      aws_ecs_task_definition.api["staging"].task_role_arn == "arn:aws:iam::000000000000:role/staging-api" &&
      aws_ecs_task_definition.api["production"].execution_role_arn == "arn:aws:iam::000000000000:role/production-execution" &&
      aws_ecs_task_definition.api["production"].task_role_arn == "arn:aws:iam::000000000000:role/production-api"
    )
    error_message = "Each template must name the roles of its own environment."
  }

  assert {
    condition = jsondecode(aws_ecs_task_definition.api["staging"].container_definitions)[0].environment == [
      { name = "PORT", value = "4000" },
      { name = "DATABASE_HOST", value = "staging.example.com" },
      { name = "DATABASE_NAME", value = "rainy_day" },
      { name = "DATABASE_USER", value = "rainy_day_api" },
      { name = "DATABASE_SECRET_ARN", value = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging" },
      { name = "MAIN_DATABASE_USER", value = "rainy_day_admin" },
      { name = "MAIN_DATABASE_SECRET_ARN", value = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-staging" },
      { name = "ENVIRONMENT_NAME", value = "staging" },
      { name = "COGNITO_USER_POOL_ID", value = "us-east-1_MadeUp" },
      { name = "COGNITO_CLIENT_ID", value = "madeupclient" },
      { name = "DOCUMENTS_BUCKET", value = "made-up-documents-staging" },
    ]
    error_message = "The staging API must get the staging database, the name of its environment, its own sign-in and its own documents."
  }

  assert {
    condition = { for name, template in aws_ecs_task_definition.api : name => jsondecode(template.container_definitions)[0].secrets } == {
      production = [{ name = "COGNITO_CLIENT_SECRET", valueFrom = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-production" }]
      staging    = [{ name = "COGNITO_CLIENT_SECRET", valueFrom = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-staging" }]
    }
    error_message = "Each API must get the secret of its own app client from ECS."
  }

  assert {
    condition = { for name, template in aws_ecs_task_definition.api : name => jsondecode(template.container_definitions)[0].logConfiguration.options["awslogs-group"] } == {
      production = "/ecs/rainy-day-api"
      staging    = "/ecs/rainy-day-api-staging"
    }
    error_message = "Each API must write to its own log."
  }

  assert {
    condition = alltrue([for name, right in aws_iam_role_policy.execution :
      [for s in jsondecode(right.policy).Statement : s.Resource if contains(flatten([s.Action]), "logs:PutLogEvents")] == ["arn:aws:logs:us-east-1:000000000000:log-group:${name}:log-stream:api/api/*"]
    ])
    error_message = "Each role may write only to the log of its own environment."
  }
}

run "the_staging_site_is_a_copy_that_search_engines_do_not_list" {
  command = plan

  assert {
    condition = (
      aws_cloudfront_distribution.web["staging"].aliases == toset(["staging.rainydayplatform.com"]) &&
      { for origin in aws_cloudfront_distribution.web["staging"].origin : origin.origin_id => origin.domain_name } == { files = "staging.files.example.com", api = "api-staging.rainydayplatform.com" } &&
      { for origin in aws_cloudfront_distribution.web["production"].origin : origin.origin_id => origin.domain_name } == { files = "production.files.example.com", api = "api.rainydayplatform.com" }
    )
    error_message = "Each site must use its own files and its own API."
  }

  assert {
    condition = { for name, bucket in aws_s3_bucket_policy.web : name => jsondecode(bucket.policy).Statement[0].Condition.StringEquals["AWS:SourceArn"] } == {
      production = "arn:aws:cloudfront::000000000000:distribution/PRODUCTION"
      staging    = "arn:aws:cloudfront::000000000000:distribution/STAGING"
    }
    error_message = "Each bucket may be read only by its own distribution."
  }

  assert {
    condition = { for name, record in aws_route53_record.web : name => one(record.alias).name } == {
      "rainydayplatform.com A"            = "production.cdn.example.com"
      "rainydayplatform.com AAAA"         = "production.cdn.example.com"
      "www.rainydayplatform.com A"        = "production.cdn.example.com"
      "www.rainydayplatform.com AAAA"     = "production.cdn.example.com"
      "staging.rainydayplatform.com A"    = "staging.cdn.example.com"
      "staging.rainydayplatform.com AAAA" = "staging.cdn.example.com"
    }
    error_message = "Each name must lead to the site of its own environment."
  }

  assert {
    condition = { for name, site in aws_cloudfront_distribution.web : name => concat(
      [one(site.default_cache_behavior).response_headers_policy_id],
      [for rule in site.ordered_cache_behavior : coalesce(rule.response_headers_policy_id, "none")],
      ) } == {
      production = ["managed-headers", "none", "none"]
      staging    = ["staging-file-headers", "staging-api-headers", "staging-api-headers"]
    }
    error_message = "Production must keep its headers, and staging must have its own."
  }

  assert {
    condition = alltrue([
      for policy in [aws_cloudfront_response_headers_policy.files["staging"], aws_cloudfront_response_headers_policy.api["staging"]] :
      [for item in one(policy.custom_headers_config).items : "${item.header}: ${item.value}"] == ["X-Robots-Tag: noindex, nofollow"]
    ])
    error_message = "Staging must ask search engines not to list it."
  }

  assert {
    condition     = output.web_bucket == "made-up-production" && output.web_bucket_staging == "made-up-staging"
    error_message = "The outputs must name the bucket of their own environment."
  }
}

run "without_staging_only_production_is_left" {
  command = plan
  variables { staging_enabled = false }

  assert {
    condition = alltrue([for names in [
      keys(aws_ecs_service.api), keys(aws_ecs_task_definition.api), keys(aws_iam_role.release), keys(aws_iam_role.release_web),
      keys(aws_iam_role.api), keys(aws_iam_role.execution), keys(aws_s3_bucket.web), keys(aws_cloudfront_distribution.web),
      keys(aws_cloudwatch_log_group.api), keys(aws_lb_target_group.api), keys(aws_acm_certificate.api), keys(aws_acm_certificate.web),
      keys(aws_route53_record.api), keys(aws_lb.api), keys(aws_nat_gateway.main), keys(aws_eip.nat), keys(aws_vpc_security_group_ingress_rule.database),
    ] : names == ["production"]])
    error_message = "Only production may be left."
  }

  assert {
    condition = (
      length(aws_cloudfront_response_headers_policy.files) == 0 &&
      length(aws_cloudfront_response_headers_policy.api) == 0 &&
      toset(keys(aws_route53_record.web)) == toset(["rainydayplatform.com A", "rainydayplatform.com AAAA", "www.rainydayplatform.com A", "www.rainydayplatform.com AAAA"]) &&
      output.web_bucket_staging == null && output.web_bucket == "made-up-production"
    )
    error_message = "Nothing that belongs only to staging may be left."
  }

  assert {
    condition     = toset(keys(aws_db_instance.main)) == toset(["production", "staging"]) && toset(keys(aws_vpc.main)) == toset(["production", "staging"])
    error_message = "Both databases must stay, each in its network."
  }
}

run "every_part_that_costs_money_names_its_environment" {
  command = plan

  assert {
    condition = alltrue(flatten([for parts in [
      aws_nat_gateway.main, aws_eip.nat, aws_lb.api, aws_lb_target_group.api, aws_db_instance.main,
      aws_secretsmanager_secret.api_database, aws_ecs_service.api, aws_cloudwatch_log_group.api,
      aws_cloudfront_distribution.web, aws_s3_bucket.web, aws_cognito_user_pool.main, aws_secretsmanager_secret.sign_in_client,
      ] : [for name, part in parts : part.tags["Environment"] == name]
    ]))
    error_message = "A part without its environment would count as shared on the bill."
  }

  assert {
    condition     = alltrue([for key, secret in aws_secretsmanager_secret.sign_in_person : secret.tags["Environment"] == split(" ", key)[0]])
    error_message = "The passwords of the made-up people are part of their environment."
  }

  assert {
    condition     = alltrue([for name, tag in aws_secretsmanager_tag.main_database : tag.key == "Environment" && tag.value == name])
    error_message = "The secret that RDS makes needs the tag as well."
  }

  assert {
    condition     = aws_nat_gateway.main["staging"].tags["Name"] == "rainy-day-staging" && aws_eip.nat["production"].tags["Name"] == "rainy-day-nat"
    error_message = "The names stay next to the new tag."
  }
}

run "the_database_of_staging_keeps_its_tag_while_staging_is_off" {
  command = plan

  variables { staging_enabled = false }

  assert {
    condition = (
      aws_db_instance.main["staging"].tags["Environment"] == "staging" &&
      aws_secretsmanager_secret.api_database["staging"].tags["Environment"] == "staging" &&
      aws_secretsmanager_tag.main_database["staging"].value == "staging"
    )
    error_message = "The database of staging costs money also while its API is switched off."
  }
}
