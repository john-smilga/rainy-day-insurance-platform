# The sign-in of each environment: a user pool and one app client for the API. People sign in on the site's own page,
# which sends the email and password to the API, and the API asks Cognito. Cognito's own pages are never used. Nobody
# can sign up; each environment has a few made-up people whose passwords are kept in Secrets Manager.

locals {
  # Like the databases, the sign-in stays while staging is switched off: its last version of the API names the client
  # secret, so staging can be started again with it.
  sign_in_environments = local.environment_settings

  # The same people the API accepts on a computer, written down once.
  made_up_people = { for person in jsondecode(file("${path.module}/../apps/api/src/auth/made-up-people.json")) : person.key => { name = person.name, email = person.email } }

  # Each person in each environment, such as "staging jordan".
  sign_in_people = {
    for pair in setproduct(keys(local.sign_in_environments), keys(local.made_up_people)) :
    "${pair[0]} ${pair[1]}" => merge(local.made_up_people[pair[1]], { environment = pair[0], key = pair[1] })
  }

  # As long as the API keeps the refresh cookie, in apps/api/src/auth/cookies.ts.
  refresh_token_days = 30
}

resource "aws_cognito_user_pool" "main" {
  for_each = local.sign_in_environments

  tags = local.environment_tags[each.key]

  name           = "rainy-day-${each.key}"
  user_pool_tier = "LITE"
  # aws:down removes the pool with its made-up people, and aws:up makes it again.
  deletion_protection = "INACTIVE"
  username_attributes = ["email"]

  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = true
    temporary_password_validity_days = 1
  }

  # No emails: a lost password is set again by Terraform.
  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }
}

resource "aws_cognito_user_pool_client" "api" {
  for_each = local.sign_in_environments

  name            = "rainy-day-api"
  user_pool_id    = aws_cognito_user_pool.main[each.key].id
  generate_secret = true

  # The API sends the email and password itself, and refreshes. No OAuth, so no hosted pages and no return addresses.
  allowed_oauth_flows_user_pool_client = false
  explicit_auth_flows                  = ["ALLOW_USER_PASSWORD_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"]

  # The tokens may read the name and email, and change only the name: never the address people sign in with.
  read_attributes  = ["email", "email_verified", "name"]
  write_attributes = ["name"]

  enable_token_revocation       = true
  prevent_user_existence_errors = "ENABLED"

  # Short, because the API checks tokens with the keys alone: a copied access token works until it runs out.
  access_token_validity  = 15
  id_token_validity      = 15
  refresh_token_validity = local.refresh_token_days

  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }
}

# Only the execution role of the environment may read it, and ECS hands it to the API as a setting.
resource "aws_secretsmanager_secret" "sign_in_client" {
  for_each = local.sign_in_environments

  tags = local.environment_tags[each.key]

  # AWS keeps the name of a deleted secret for a while, so each build gets a new one.
  name_prefix             = "rainy-day-sign-in-client-${each.key}-"
  description             = "The secret of the API's app client in the ${each.key} user pool"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "sign_in_client" {
  for_each = local.sign_in_environments

  secret_id     = aws_secretsmanager_secret.sign_in_client[each.key].id
  secret_string = aws_cognito_user_pool_client.api[each.key].client_secret
}

# Made once and kept, so a person can copy it from Secrets Manager. It is also in the state, which is private.
resource "random_password" "sign_in_person" {
  for_each = local.sign_in_people

  length           = 24
  min_lower        = 1
  min_upper        = 1
  min_numeric      = 1
  min_special      = 1
  override_special = "!#%*-_=+"
}

resource "aws_cognito_user" "made_up" {
  for_each = local.sign_in_people

  user_pool_id = aws_cognito_user_pool.main[each.value.environment].id
  username     = each.value.email
  # A permanent password, and no email about it.
  password       = random_password.sign_in_person[each.key].result
  message_action = "SUPPRESS"

  attributes = {
    email          = each.value.email
    email_verified = "true"
    name           = each.value.name
  }
}

resource "aws_secretsmanager_secret" "sign_in_person" {
  for_each = local.sign_in_people

  tags = local.environment_tags[each.value.environment]

  name_prefix             = "rainy-day-sign-in-${each.value.environment}-${each.value.key}-"
  description             = "The password of the made-up person ${each.value.email} in ${each.value.environment}"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "sign_in_person" {
  for_each = local.sign_in_people

  secret_id     = aws_secretsmanager_secret.sign_in_person[each.key].id
  secret_string = random_password.sign_in_person[each.key].result
}
