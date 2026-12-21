# The buckets of the documents on claims, and who may use them.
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
    target          = aws_iam_role.api["staging"]
    values          = { id = "rainy-day-api-staging-task", arn = "arn:aws:iam::000000000000:role/rainy-day-api-staging-task" }
    override_during = plan
  }
  override_resource {
    target          = aws_secretsmanager_secret.api_database["staging"]
    values          = { arn = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging" }
    override_during = plan
  }
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "each_database_has_a_private_encrypted_bucket" {
  command = plan

  assert {
    condition     = toset(keys(aws_s3_bucket.documents)) == toset(["production", "staging"])
    error_message = "Each database needs its bucket."
  }

  assert {
    condition = alltrue([for name, bucket in aws_s3_bucket.documents :
      bucket.bucket_prefix == "rainy-day-documents-${name}-" && bucket.force_destroy && bucket.tags["Environment"] == name
    ])
    error_message = "Each bucket must name its environment and be removable with its made-up files."
  }

  assert {
    condition = alltrue([for block in aws_s3_bucket_public_access_block.documents :
      block.block_public_acls && block.block_public_policy && block.ignore_public_acls && block.restrict_public_buckets
    ])
    error_message = "The buckets must block all public access."
  }

  assert {
    condition     = alltrue([for owner in aws_s3_bucket_ownership_controls.documents : one(owner.rule).object_ownership == "BucketOwnerEnforced"])
    error_message = "The buckets must own every file, without access lists."
  }

  assert {
    condition = alltrue([for encryption in aws_s3_bucket_server_side_encryption_configuration.documents :
      one(one(encryption.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    ])
    error_message = "The files must be encrypted at rest."
  }
}

run "the_api_keeps_files_only_under_organisations_of_its_own_bucket" {
  command = plan

  assert {
    condition = { for name, right in aws_iam_role_policy.api_documents : name => jsondecode(right.policy).Statement } == {
      production = [{ Effect = "Allow", Action = ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"], Resource = "arn:aws:s3:::made-up-documents-production/organisations/*" }]
      staging    = [{ Effect = "Allow", Action = ["s3:DeleteObject", "s3:GetObject", "s3:PutObject"], Resource = "arn:aws:s3:::made-up-documents-staging/organisations/*" }]
    }
    error_message = "Each API may only put, get and delete files under organisations/ of its own bucket."
  }

  assert {
    condition     = aws_iam_role_policy.api_documents["staging"].role == "rainy-day-api-staging-task"
    error_message = "The right belongs to the role of the API."
  }
}

run "previews_have_no_documents" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role_policy.preview_task["staging"].policy).Statement == [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-staging"
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]
    error_message = "The task role of the previews may only read the password of staging's database user."
  }
}

run "the_buckets_stay_with_the_databases_while_staging_is_off" {
  command = plan

  variables {
    staging_enabled      = false
    api_task_definitions = { production = "rainy-day-api:1" }
  }

  assert {
    condition     = toset(keys(aws_s3_bucket.documents)) == toset(["production", "staging"]) && toset(keys(aws_iam_role_policy.api_documents)) == toset(["production"])
    error_message = "Staging's files stay as long as its database; only a running API gets the right to them."
  }
}
