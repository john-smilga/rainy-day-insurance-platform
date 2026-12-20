mock_provider "aws" {
  mock_data "aws_ecs_task_definition" {
    defaults = { status = "ACTIVE" }
  }
  override_data {
    target = data.aws_availability_zones.available
    values = { names = ["us-east-1a", "us-east-1b"] }
  }
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000" }
  }
  override_resource {
    target          = aws_iam_openid_connect_provider.github
    values          = { arn = "arn:aws:iam::000000000000:oidc-provider/example" }
    override_during = plan
  }
  override_resource {
    target          = aws_iam_role.execution["production"]
    values          = { arn = "arn:aws:iam::000000000000:role/execution" }
    override_during = plan
  }
  override_resource {
    target          = aws_ecr_repository.api
    values          = { arn = "arn:aws:ecr:us-east-1:000000000000:repository/rainy-day-api", repository_url = "registry.example.com/rainy-day-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_ecs_cluster.main
    values          = { arn = "arn:aws:ecs:us-east-1:000000000000:cluster/rainy-day" }
    override_during = plan
  }
  override_resource {
    target          = aws_s3_bucket.web["production"]
    values          = { arn = "arn:aws:s3:::made-up-bucket" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private
    values          = { id = "subnet-private-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.private_b
    values          = { id = "subnet-private-b" }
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
}

variables {
  api_task_definition = "rainy-day-api:1"
}

run "only_the_release_workflow_on_main_gets_in" {
  command = plan

  assert {
    condition = (
      aws_iam_openid_connect_provider.github.url == "https://token.actions.githubusercontent.com" &&
      aws_iam_openid_connect_provider.github.client_id_list == toset(["sts.amazonaws.com"])
    )
    error_message = "AWS must accept sign-ins from GitHub Actions that are meant for AWS."
  }

  assert {
    condition = jsondecode(aws_iam_role.release["production"].assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = "arn:aws:iam::000000000000:oidc-provider/example" }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud"      = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub"      = "repo:john-smilga@42133389/rainy-day-insurance-platform@1502649035:ref:refs/heads/main"
          "token.actions.githubusercontent.com:workflow" = "Release the API"
        }
      }
    }]
    error_message = "Only the release workflow of this repository, on main, may use the role."
  }

  assert {
    condition     = aws_iam_role.release["production"].max_session_duration == 3600
    error_message = "The access must end after an hour."
  }
}

run "the_release_role_can_only_release_the_api" {
  command = plan

  assert {
    condition = { for s in jsondecode(aws_iam_role_policy.release["production"].policy).Statement : s.Sid => [s.Effect, s.Action, s.Resource] } == {
      SignInToRegistryAndReadTaskDefinitions = ["Allow", ["ecr:GetAuthorizationToken", "ecs:DescribeTaskDefinition"], "*"]
      UploadImage = ["Allow", [
        "ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:CompleteLayerUpload", "ecr:DescribeImages",
        "ecr:DescribeRepositories", "ecr:InitiateLayerUpload", "ecr:PutImage", "ecr:UploadLayerPart",
      ], "arn:aws:ecr:us-east-1:000000000000:repository/rainy-day-api"]
      RegisterVersion            = ["Allow", "ecs:RegisterTaskDefinition", "arn:aws:ecs:us-east-1:000000000000:task-definition/rainy-day-api:*"]
      TagVersionWhileRegistering = ["Allow", "ecs:TagResource", "arn:aws:ecs:us-east-1:000000000000:task-definition/rainy-day-api:*"]
      HandOverRoles              = ["Allow", "iam:PassRole", ["arn:aws:iam::000000000000:role/execution", "arn:aws:iam::000000000000:role/api"]]
      ReadService                = ["Allow", "ecs:DescribeServices", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      RunVersion                 = ["Allow", "ecs:UpdateService", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      ListContainers             = ["Allow", "ecs:ListTasks", "*"]
      ReadContainers             = ["Allow", "ecs:DescribeTasks", "arn:aws:ecs:us-east-1:000000000000:task/rainy-day/*"]
      ListDeployments            = ["Allow", "ecs:ListServiceDeployments", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      ReadDeployments = ["Allow", ["ecs:DescribeServiceDeployments", "ecs:DescribeServiceRevisions"], [
        "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api",
        "arn:aws:ecs:us-east-1:000000000000:service-deployment/rainy-day/rainy-day-api/*",
        "arn:aws:ecs:us-east-1:000000000000:service-revision/rainy-day/rainy-day-api/*",
      ]]
    }
    error_message = "The role may do exactly what a release needs."
  }

  assert {
    condition = { for s in jsondecode(aws_iam_role_policy.release["production"].policy).Statement : s.Sid => jsonencode(try(s.Condition, null)) } == {
      SignInToRegistryAndReadTaskDefinitions = jsonencode({ StringEquals = { "aws:RequestedRegion" = "us-east-1" } })
      UploadImage                            = "null"
      RegisterVersion = jsonencode({
        "ForAllValues:StringEquals" = { "ecs:compute-compatibility" = ["FARGATE"], "aws:TagKeys" = ["Project"] }
        Null                        = { "ecs:compute-compatibility" = "false" }
        StringEquals                = { "aws:RequestTag/Project" = "rainy-day-insurance-platform" }
        NumericEquals               = { "ecs:task-cpu" = "256", "ecs:task-memory" = "512" }
      })
      TagVersionWhileRegistering = jsonencode({ StringEquals = { "ecs:CreateAction" = "RegisterTaskDefinition" } })
      HandOverRoles              = jsonencode({ StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } })
      ReadService                = "null"
      RunVersion = jsonencode({
        ArnLike                     = { "ecs:task-definition" = "arn:aws:ecs:us-east-1:000000000000:task-definition/rainy-day-api:*" }
        "ForAllValues:StringEquals" = { "ecs:subnet" = ["subnet-private-a", "subnet-private-b"] }
        Null                        = { "ecs:capacity-provider" = "true" }
        BoolIfExists                = { "ecs:auto-assign-public-ip" = "false", "ecs:enable-ecs-managed-tags" = "false" }
        StringEqualsIfExists = {
          "ecs:enable-ebs-volumes"     = "false"
          "ecs:enable-execute-command" = "false"
          "ecs:enable-service-connect" = "false"
          "ecs:enable-vpc-lattice"     = "false"
          "ecs:propagate-tags"         = "SERVICE"
        }
      })
      ListContainers  = jsonencode({ ArnEquals = { "ecs:cluster" = "arn:aws:ecs:us-east-1:000000000000:cluster/rainy-day" } })
      ReadContainers  = jsonencode({ StringEquals = { "aws:ResourceTag/Project" = "rainy-day-insurance-platform" } })
      ListDeployments = "null"
      ReadDeployments = "null"
    }
    error_message = "Each right must keep its limits."
  }
}

run "only_the_web_workflow_on_main_uploads_the_web_app" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role.release_web["production"].assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = "arn:aws:iam::000000000000:oidc-provider/example" }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud"      = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub"      = "repo:john-smilga@42133389/rainy-day-insurance-platform@1502649035:ref:refs/heads/main"
          "token.actions.githubusercontent.com:workflow" = "Release the web app"
        }
      }
    }]
    error_message = "Only the web app's workflow of this repository, on main, may use the role."
  }

  assert {
    condition     = aws_iam_role.release_web["production"].max_session_duration == 3600
    error_message = "The access must end after an hour."
  }

  assert {
    condition = jsonencode(jsondecode(aws_iam_role_policy.release_web["production"].policy).Statement) == jsonencode([
      { Sid = "UploadFiles", Effect = "Allow", Action = "s3:PutObject", Resource = "arn:aws:s3:::made-up-bucket/*" },
      {
        Sid       = "NeverReplaceAnAsset"
        Effect    = "Deny"
        Action    = "s3:PutObject"
        Resource  = "arn:aws:s3:::made-up-bucket/assets/*"
        Condition = { Null = { "s3:if-none-match" = "true" } }
      },
    ])
    error_message = "The role may only write files to the web app's bucket, and never replace an asset."
  }
}

run "only_the_rollback_workflow_on_main_goes_back" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role.rollback.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = "arn:aws:iam::000000000000:oidc-provider/example" }
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud"      = "sts.amazonaws.com"
          "token.actions.githubusercontent.com:sub"      = "repo:john-smilga@42133389/rainy-day-insurance-platform@1502649035:ref:refs/heads/main"
          "token.actions.githubusercontent.com:workflow" = "Roll back the API"
        }
      }
    }]
    error_message = "Only the rollback workflow of this repository, on main, may use the role."
  }

  assert {
    condition     = aws_iam_role.rollback.max_session_duration == 3600
    error_message = "The access must end after an hour."
  }

  assert {
    condition = { for s in jsondecode(aws_iam_role_policy.rollback.policy).Statement : s.Sid => [s.Effect, s.Action, s.Resource] } == {
      ReadTaskDefinitions = ["Allow", "ecs:DescribeTaskDefinition", "*"]
      ReadImages          = ["Allow", ["ecr:DescribeImages", "ecr:DescribeRepositories"], "arn:aws:ecr:us-east-1:000000000000:repository/rainy-day-api"]
      ReadService         = ["Allow", "ecs:DescribeServices", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      RunVersion          = ["Allow", "ecs:UpdateService", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      HandOverRoles       = ["Allow", "iam:PassRole", ["arn:aws:iam::000000000000:role/execution", "arn:aws:iam::000000000000:role/api"]]
      ListContainers      = ["Allow", "ecs:ListTasks", "*"]
      ReadContainers      = ["Allow", "ecs:DescribeTasks", "arn:aws:ecs:us-east-1:000000000000:task/rainy-day/*"]
      ListDeployments     = ["Allow", "ecs:ListServiceDeployments", "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api"]
      ReadDeployments = ["Allow", ["ecs:DescribeServiceDeployments", "ecs:DescribeServiceRevisions"], [
        "arn:aws:ecs:us-east-1:000000000000:service/rainy-day/rainy-day-api",
        "arn:aws:ecs:us-east-1:000000000000:service-deployment/rainy-day/rainy-day-api/*",
        "arn:aws:ecs:us-east-1:000000000000:service-revision/rainy-day/rainy-day-api/*",
      ]]
    }
    error_message = "The role may read, and change which version runs. It uploads and registers nothing."
  }

  assert {
    condition = { for s in jsondecode(aws_iam_role_policy.rollback.policy).Statement : s.Sid => jsonencode(try(s.Condition, null)) } == {
      ReadTaskDefinitions = jsonencode({ StringEquals = { "aws:RequestedRegion" = "us-east-1" } })
      ReadImages          = "null"
      ReadService         = "null"
      RunVersion = jsonencode({
        ArnLike                     = { "ecs:task-definition" = "arn:aws:ecs:us-east-1:000000000000:task-definition/rainy-day-api:*" }
        "ForAllValues:StringEquals" = { "ecs:subnet" = ["subnet-private-a", "subnet-private-b"] }
        Null                        = { "ecs:capacity-provider" = "true" }
        BoolIfExists                = { "ecs:auto-assign-public-ip" = "false", "ecs:enable-ecs-managed-tags" = "false" }
        StringEqualsIfExists = {
          "ecs:enable-ebs-volumes"     = "false"
          "ecs:enable-execute-command" = "false"
          "ecs:enable-service-connect" = "false"
          "ecs:enable-vpc-lattice"     = "false"
          "ecs:propagate-tags"         = "SERVICE"
        }
      })
      HandOverRoles   = jsonencode({ StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } })
      ListContainers  = jsonencode({ ArnEquals = { "ecs:cluster" = "arn:aws:ecs:us-east-1:000000000000:cluster/rainy-day" } })
      ReadContainers  = jsonencode({ StringEquals = { "aws:ResourceTag/Project" = "rainy-day-insurance-platform" } })
      ListDeployments = "null"
      ReadDeployments = "null"
    }
    error_message = "Each right must keep its limits."
  }

  assert {
    condition     = aws_ecs_service.api["production"].propagate_tags == "SERVICE"
    error_message = "Both roles read only containers with the project tag, so the service must pass it on."
  }
}
