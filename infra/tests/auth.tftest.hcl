# The sign-in of each environment: who may sign in, how, and who may read the secrets.
mock_provider "aws" {
  mock_data "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" }
  }
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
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
  override_data {
    target = data.aws_ecr_repository.api
    values = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/example", repository_url = "registry.example.com/rainy-day-api" }
  }
  override_resource {
    target          = aws_ecr_repository.preview["staging"]
    values          = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/previews", repository_url = "registry.example/previews" }
    override_during = plan
  }
  override_resource {
    target          = aws_cloudwatch_log_group.api["production"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:production" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["production"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-production" }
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
    target          = aws_cloudwatch_log_group.api["staging"]
    values          = { arn = "arn:aws:logs:us-east-1:000000000000:log-group:staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging" }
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
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "nobody_can_sign_up" {
  command = plan

  assert {
    condition = alltrue([for name, pool in aws_cognito_user_pool.main : (
      one(pool.admin_create_user_config).allow_admin_create_user_only &&
      pool.user_pool_tier == "LITE" &&
      pool.username_attributes == toset(["email"]) &&
      pool.tags["Environment"] == name
    )])
    error_message = "Only Terraform may add people, who sign in with their email."
  }

  assert {
    condition     = alltrue([for pool in aws_cognito_user_pool.main : pool.deletion_protection == "INACTIVE"])
    error_message = "aws:down must be able to remove the user pools."
  }
}

run "the_api_signs_people_in_itself_without_cognitos_pages" {
  command = plan

  assert {
    condition = alltrue([for client in aws_cognito_user_pool_client.api : (
      client.generate_secret &&
      toset(client.explicit_auth_flows) == toset(["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]) &&
      !client.allowed_oauth_flows_user_pool_client &&
      toset(client.read_attributes) == toset(["email", "email_verified", "name"]) &&
      toset(client.write_attributes) == toset(["name"]) &&
      client.enable_token_revocation &&
      client.prevent_user_existence_errors == "ENABLED" &&
      client.access_token_validity == 15 &&
      client.id_token_validity == 15 &&
      one(client.token_validity_units).access_token == "minutes" &&
      one(client.token_validity_units).id_token == "minutes" &&
      client.refresh_token_validity == 30 &&
      one(client.token_validity_units).refresh_token == "days"
    )])
    error_message = "The client may only take a password and a refresh token from the API, with no OAuth, and must not tell who has an account."
  }
}

run "the_made_up_people_get_no_email_and_their_passwords_are_kept" {
  command = plan

  assert {
    condition     = keys(aws_cognito_user.made_up) == ["production avery", "production casey", "production drew", "production jordan", "production morgan", "production quinn", "production riley", "production taylor", "staging avery", "staging casey", "staging drew", "staging jordan", "staging morgan", "staging quinn", "staging riley", "staging taylor"]
    error_message = "Each environment needs its made-up people."
  }

  assert {
    condition = alltrue([for user in aws_cognito_user.made_up : (
      user.message_action == "SUPPRESS" &&
      endswith(user.username, "@example.com") &&
      user.attributes.email == user.username &&
      user.attributes.email_verified == "true"
    )])
    error_message = "The people are made up, so nobody may get an email."
  }

  assert {
    condition = alltrue([for key, secret in aws_secretsmanager_secret.sign_in_person : (
      secret.recovery_window_in_days == 0 &&
      startswith(secret.name_prefix, "rainy-day-sign-in-${replace(key, " ", "-")}-")
    )])
    error_message = "Each password is kept under a name that says whose it is, and goes at once with aws:down."
  }

  assert {
    condition     = alltrue([for secret in aws_secretsmanager_secret.sign_in_client : secret.recovery_window_in_days == 0])
    error_message = "The secret of the client goes at once with aws:down."
  }
}

run "only_ecs_of_the_same_environment_reads_the_client_secret" {
  command = plan

  assert {
    condition = { for name, policy in aws_iam_role_policy.execution : name => flatten([
      for statement in jsondecode(policy.policy).Statement : statement.Resource if contains(flatten([statement.Action]), "secretsmanager:GetSecretValue")
      ]) } == {
      production = ["arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-production"]
      staging    = ["arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-client-staging"]
    }
    error_message = "Each execution role may read the client secret of its own environment and nothing else."
  }

  assert {
    condition = alltrue(flatten([for policy in concat(values(aws_iam_role_policy.api), values(aws_iam_role_policy.migrate), values(aws_iam_role_policy.preview_execution)) : [
      for statement in jsondecode(policy.policy).Statement : !anytrue([for secret in values(aws_secretsmanager_secret.sign_in_client) : contains(flatten([statement.Resource]), secret.arn)])
    ]]))
    error_message = "No other role may read the client secret."
  }

  assert {
    condition = alltrue(flatten([for policy in values(aws_iam_role_policy.preview_execution) : [
      for statement in jsondecode(policy.policy).Statement : !anytrue([for action in flatten([statement.Action]) : startswith(action, "secretsmanager:")])
    ]]))
    error_message = "The containers of the previews must not read any secret through ECS."
  }
}

run "staging_keeps_its_sign_in_while_it_is_switched_off" {
  command = plan

  variables {
    staging_enabled      = false
    api_task_definitions = { production = "rainy-day-api:1" }
  }

  assert {
    condition = alltrue([for parts in [
      keys(aws_cognito_user_pool.main), keys(aws_cognito_user_pool_client.api),
      keys(aws_secretsmanager_secret.sign_in_client), keys(aws_secretsmanager_secret_version.sign_in_client),
    ] : parts == ["production", "staging"]])
    error_message = "The last version of the staging API names its client secret, so the sign-in of staging must stay."
  }

  assert {
    condition = (
      keys(aws_cognito_user.made_up) == ["production avery", "production casey", "production drew", "production jordan", "production morgan", "production quinn", "production riley", "production taylor", "staging avery", "staging casey", "staging drew", "staging jordan", "staging morgan", "staging quinn", "staging riley", "staging taylor"] &&
      keys(aws_secretsmanager_secret.sign_in_person) == keys(aws_cognito_user.made_up) &&
      aws_cognito_user_pool.main["staging"].tags["Environment"] == "staging"
    )
    error_message = "The made-up people of staging and their passwords must stay too."
  }

  assert {
    condition     = keys(aws_ecs_task_definition.api) == ["production"] && keys(aws_iam_role_policy.execution) == ["production"]
    error_message = "Only the parts that run follow the switch."
  }
}
