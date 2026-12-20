mock_provider "aws" {
  override_resource {
    target          = aws_s3_bucket.state
    values          = { arn = "arn:aws:s3:::made-up-bucket" }
    override_during = plan
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000" }
  }
  override_resource {
    target          = aws_sns_topic.alerts
    values          = { arn = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" }
    override_during = plan
  }
}

variables {
  alert_email = "somebody@example.com"
}

run "the_state_is_private" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket_public_access_block.state.block_public_acls &&
      aws_s3_bucket_public_access_block.state.block_public_policy &&
      aws_s3_bucket_public_access_block.state.ignore_public_acls &&
      aws_s3_bucket_public_access_block.state.restrict_public_buckets
    )
    error_message = "The bucket must block all public access."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.state.policy).Statement == [{
      Sid       = "HttpsOnly"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = ["arn:aws:s3:::made-up-bucket", "arn:aws:s3:::made-up-bucket/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
    error_message = "The bucket and its files must refuse requests without HTTPS."
  }

  assert {
    condition     = one(one(aws_s3_bucket_server_side_encryption_configuration.state.rule).apply_server_side_encryption_by_default).sse_algorithm == "AES256"
    error_message = "The state must be encrypted."
  }
}

run "old_states_can_be_restored" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket.state.force_destroy == false &&
      aws_s3_bucket_versioning.state.versioning_configuration[0].status == "Enabled"
    )
    error_message = "The bucket must keep versions and refuse to be deleted with its content."
  }

  assert {
    condition = (
      aws_s3_bucket_lifecycle_configuration.state.rule[0].noncurrent_version_expiration[0].noncurrent_days == 90 &&
      aws_s3_bucket_lifecycle_configuration.state.rule[0].noncurrent_version_expiration[0].newer_noncurrent_versions == 10
    )
    error_message = "Old versions stay for 90 days, and the newest 10 stay longer."
  }
}

run "the_domain_and_the_images_stay" {
  command = plan

  assert {
    condition     = aws_route53_zone.main.name == "rainydayplatform.com"
    error_message = "The zone must outlive the platform, or its name servers change."
  }

  assert {
    condition     = aws_ecr_repository.api.name == "rainy-day-api" && aws_ecr_repository.api.image_tag_mutability == "IMMUTABLE"
    error_message = "The images must outlive the platform, and none may be replaced."
  }
}

run "nobody_can_send_mail_in_the_name_of_the_domain" {
  command = plan

  assert {
    condition     = aws_route53_record.no_mail_senders.records == toset(["v=spf1 -all"]) && aws_route53_record.reject_forged_mail.records == toset(["v=DMARC1; p=reject"])
    error_message = "Receivers must be told to reject every mail of the domain, also while the platform is destroyed."
  }
}

run "only_alarms_of_this_account_send_alerts" {
  command = plan

  assert {
    condition = jsondecode(aws_sns_topic_policy.alerts.policy).Statement == [{
      Sid       = "AlarmsOfThisAccount"
      Effect    = "Allow"
      Principal = { Service = "cloudwatch.amazonaws.com" }
      Action    = "sns:Publish"
      Resource  = "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts"
      Condition = {
        StringEquals = { "aws:SourceAccount" = "000000000000" }
        ArnLike      = { "aws:SourceArn" = "arn:aws:cloudwatch:us-east-1:000000000000:alarm:rainy-day-production-*" }
      }
    }]
    error_message = "The topic must accept only the alarms of production."
  }

  assert {
    condition = (
      aws_sns_topic_subscription.alerts.protocol == "email" &&
      aws_sns_topic_subscription.alerts.filter_policy == null &&
      aws_sns_topic_subscription.alerts.topic_arn == "arn:aws:sns:us-east-1:000000000000:rainy-day-alerts" &&
      nonsensitive(aws_sns_topic_subscription.alerts.endpoint) == "somebody@example.com"
    )
    error_message = "Every alert must reach the address, so nothing is filtered."
  }
}

run "an_address_is_needed" {
  command = plan

  variables {
    alert_email = "nobody"
  }

  expect_failures = [var.alert_email]
}
