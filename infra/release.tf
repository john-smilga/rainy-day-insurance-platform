# Lets the release workflows on GitHub sign in to AWS without a stored key.

locals {
  # GitHub's own ids stand next to the names, so a new repository with the same name is not trusted.
  github_repository = "john-smilga@42133389/rainy-day-insurance-platform@1502649035"
  github_claims     = "token.actions.githubusercontent.com"

  ecs_arn     = "arn:aws:ecs:${local.region}:${data.aws_caller_identity.current.account_id}"
  api_family  = { for name, environment in local.environments : name => "${local.ecs_arn}:task-definition/${environment.api_name}:*" }
  api_service = { for name, environment in local.environments : name => "${local.ecs_arn}:service/${aws_ecs_cluster.main.name}/${environment.api_name}" }

  # What a release and a rollback both do: read the service and choose which version it runs.
  switch_version = { for name, environment in local.environments : name => [
    {
      Sid      = "ReadService"
      Effect   = "Allow"
      Action   = "ecs:DescribeServices"
      Resource = local.api_service[name]
    },
    {
      # "IfExists" lets an update through that does not mention the setting, as a release or a rollback does.
      Sid      = "RunVersion"
      Effect   = "Allow"
      Action   = "ecs:UpdateService"
      Resource = local.api_service[name]
      Condition = {
        ArnLike                     = { "ecs:task-definition" = local.api_family[name] }
        "ForAllValues:StringEquals" = { "ecs:subnet" = [aws_subnet.private.id, aws_subnet.private_b.id] }
        Null                        = { "ecs:capacity-provider" = "true" }
        BoolIfExists                = { "ecs:auto-assign-public-ip" = "false", "ecs:enable-ecs-managed-tags" = "false" }
        StringEqualsIfExists = {
          "ecs:enable-ebs-volumes"     = "false"
          "ecs:enable-execute-command" = "false"
          "ecs:enable-service-connect" = "false"
          "ecs:enable-vpc-lattice"     = "false"
          "ecs:propagate-tags"         = "SERVICE"
        }
      }
    },
    {
      # ECS asks for this whenever a version is started, also an earlier one.
      Sid       = "HandOverRoles"
      Effect    = "Allow"
      Action    = "iam:PassRole"
      Resource  = [aws_iam_role.execution[name].arn, aws_iam_role.api[name].arn]
      Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
    },
    {
      # AWS has no narrower resource for this action on Fargate, so the cluster is a condition.
      Sid       = "ListContainers"
      Effect    = "Allow"
      Action    = "ecs:ListTasks"
      Resource  = "*"
      Condition = { ArnEquals = { "ecs:cluster" = aws_ecs_cluster.main.arn } }
    },
    {
      Sid      = "ReadContainers"
      Effect   = "Allow"
      Action   = "ecs:DescribeTasks"
      Resource = "${local.ecs_arn}:task/${aws_ecs_cluster.main.name}/*"
      # The service passes its tags to its containers.
      Condition = { StringEquals = { "aws:ResourceTag/Project" = local.project } }
    },
    {
      Sid      = "ListDeployments"
      Effect   = "Allow"
      Action   = "ecs:ListServiceDeployments"
      Resource = local.api_service[name]
    },
    {
      Sid    = "ReadDeployments"
      Effect = "Allow"
      Action = ["ecs:DescribeServiceDeployments", "ecs:DescribeServiceRevisions"]
      Resource = [
        local.api_service[name],
        "${local.ecs_arn}:service-deployment/${aws_ecs_cluster.main.name}/${environment.api_name}/*",
        "${local.ecs_arn}:service-revision/${aws_ecs_cluster.main.name}/${environment.api_name}/*",
      ]
    },
  ] }
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.github_claims}"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "release" {
  for_each = local.environments

  name                 = "${each.value.api_name}-release"
  description          = "Used by the GitHub workflow that releases the API"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "${local.github_claims}:aud"      = "sts.amazonaws.com"
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:ref:refs/heads/main"
          "${local.github_claims}:workflow" = "Release the API"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "release" {
  for_each = local.environments

  name = "release-the-api"
  role = aws_iam_role.release[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(local.switch_version[each.key], [
      {
        # AWS does not allow a narrower resource for these two actions.
        Sid       = "SignInToRegistryAndReadTaskDefinitions"
        Effect    = "Allow"
        Action    = ["ecr:GetAuthorizationToken", "ecs:DescribeTaskDefinition"]
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestedRegion" = local.region } }
      },
      {
        Sid    = "UploadImage"
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:CompleteLayerUpload",
          "ecr:DescribeImages",
          "ecr:DescribeRepositories",
          "ecr:InitiateLayerUpload",
          "ecr:PutImage",
          "ecr:UploadLayerPart",
        ]
        Resource = aws_ecr_repository.api.arn
      },
      {
        # Only with the settings and tags of the template.
        Sid      = "RegisterVersion"
        Effect   = "Allow"
        Action   = "ecs:RegisterTaskDefinition"
        Resource = local.api_family[each.key]
        Condition = {
          "ForAllValues:StringEquals" = {
            "ecs:compute-compatibility" = ["FARGATE"]
            "aws:TagKeys"               = ["Project"]
          }
          Null          = { "ecs:compute-compatibility" = "false" }
          StringEquals  = { "aws:RequestTag/Project" = local.project }
          NumericEquals = { "ecs:task-cpu" = aws_ecs_task_definition.api[each.key].cpu, "ecs:task-memory" = aws_ecs_task_definition.api[each.key].memory }
        }
      },
      {
        Sid       = "TagVersionWhileRegistering"
        Effect    = "Allow"
        Action    = "ecs:TagResource"
        Resource  = local.api_family[each.key]
        Condition = { StringEquals = { "ecs:CreateAction" = "RegisterTaskDefinition" } }
      },
    ])
  })
}

resource "aws_iam_role" "rollback" {
  name                 = "${local.api_name}-rollback"
  description          = "Used by the GitHub workflow that goes back to an earlier version of the API"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "${local.github_claims}:aud"      = "sts.amazonaws.com"
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:ref:refs/heads/main"
          "${local.github_claims}:workflow" = "Roll back the API"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "rollback" {
  name = "roll-back-the-api"
  role = aws_iam_role.rollback.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat(local.switch_version["production"], [
      {
        # AWS does not allow a narrower resource for this action.
        Sid       = "ReadTaskDefinitions"
        Effect    = "Allow"
        Action    = "ecs:DescribeTaskDefinition"
        Resource  = "*"
        Condition = { StringEquals = { "aws:RequestedRegion" = local.region } }
      },
      {
        Sid      = "ReadImages"
        Effect   = "Allow"
        Action   = ["ecr:DescribeImages", "ecr:DescribeRepositories"]
        Resource = aws_ecr_repository.api.arn
      },
    ])
  })
}

resource "aws_iam_role" "release_web" {
  for_each = local.environments

  name                 = each.value.web_release_role
  description          = "Used by the GitHub workflow that releases the web app"
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRoleWithWebIdentity"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Condition = {
        StringEquals = {
          "${local.github_claims}:aud"      = "sts.amazonaws.com"
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:ref:refs/heads/main"
          "${local.github_claims}:workflow" = "Release the web app"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "release_web" {
  for_each = local.environments

  name = "release-the-web-app"
  role = aws_iam_role.release_web[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "UploadFiles"
        Effect   = "Allow"
        Action   = "s3:PutObject"
        Resource = "${aws_s3_bucket.web[each.key].arn}/*"
      },
      {
        # Pages that are already open use the older assets, so an upload must ask S3 not to replace one.
        Sid       = "NeverReplaceAnAsset"
        Effect    = "Deny"
        Action    = "s3:PutObject"
        Resource  = "${aws_s3_bucket.web[each.key].arn}/assets/*"
        Condition = { Null = { "s3:if-none-match" = "true" } }
      },
    ]
  })
}
