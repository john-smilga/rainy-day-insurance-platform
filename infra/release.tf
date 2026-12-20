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
      # AWS has no condition for the load balancer of a service. Even if staging named production's, no visitor would
      # reach a container of staging: the two networks are not connected.
      Sid      = "RunVersion"
      Effect   = "Allow"
      Action   = "ecs:UpdateService"
      Resource = local.api_service[name]
      Condition = {
        ArnLike                     = { "ecs:task-definition" = local.api_family[name] }
        "ForAllValues:StringEquals" = { "ecs:subnet" = [aws_subnet.private[name].id, aws_subnet.private_b[name].id] }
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
      # The service passes its tags to its containers, so each role reads the containers of its own environment and
      # no others. Containers of production made before it carried the tag have none, and every other container names
      # its environment, so production also reads containers without it.
      Condition = merge(
        {
          StringEquals         = { "aws:ResourceTag/Project" = local.project }
          StringEqualsIfExists = { "aws:ResourceTag/Environment" = name }
        },
        name == "production" ? {} : { Null = { "aws:ResourceTag/Environment" = "false" } },
      )
    },
  ] }

  container_tags = { for name in keys(local.environments) : name => merge({ Project = local.project }, local.environment_tags[name]) }

  # What only production needs: which versions worked, to see whether someone went back.
  read_history = [
    {
      Sid      = "ListDeployments"
      Effect   = "Allow"
      Action   = "ecs:ListServiceDeployments"
      Resource = local.api_service["production"]
    },
    {
      Sid    = "ReadDeployments"
      Effect = "Allow"
      Action = ["ecs:DescribeServiceDeployments", "ecs:DescribeServiceRevisions"]
      Resource = [
        local.api_service["production"],
        "${local.ecs_arn}:service-deployment/${aws_ecs_cluster.main.name}/${local.api_name}/*",
        "${local.ecs_arn}:service-revision/${aws_ecs_cluster.main.name}/${local.api_name}/*",
      ]
    },
  ]

  read_images = [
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
      Resource = data.aws_ecr_repository.api.arn
    },
  ]

  upload_images = [
    {
      # AWS does not allow a narrower resource for this action.
      Sid       = "SignInToRegistry"
      Effect    = "Allow"
      Action    = "ecr:GetAuthorizationToken"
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
        "ecr:InitiateLayerUpload",
        "ecr:PutImage",
        "ecr:UploadLayerPart",
      ]
      Resource = data.aws_ecr_repository.api.arn
    },
  ]
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://${local.github_claims}"
  client_id_list = ["sts.amazonaws.com"]
}

resource "aws_iam_role" "release" {
  for_each = local.environments

  name                 = each.value.api_release_role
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
          "${local.github_claims}:aud" = "sts.amazonaws.com"
          # GitHub starts a job of an environment only after its rules are met, such as the approval for production.
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:environment:${each.key}"
          "${local.github_claims}:ref"      = "refs/heads/main"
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
    # Images are built once, for staging. Production starts the same ones and cannot upload any.
    Statement = concat(
      local.switch_version[each.key],
      local.read_images,
      [for right in local.read_history : right if each.key == "production"],
      [for right in local.upload_images : right if each.key == "staging"],
      [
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
        {
          # One container of the new version that brings the tables up to date before the service gets it.
          Sid      = "RunMigration"
          Effect   = "Allow"
          Action   = "ecs:RunTask"
          Resource = local.api_family[each.key]
          Condition = {
            ArnEquals = { "ecs:cluster" = aws_ecs_cluster.main.arn }
            Null      = { "ecs:capacity-provider" = "true" }
            # The tags by which this role may read the container afterwards. Production also takes a container without
            # its environment, as the release scripts before the tag started them.
            StringEquals                = { for key, value in local.container_tags[each.key] : "aws:RequestTag/${key}" => value if each.key != "production" || key != "Environment" }
            "ForAllValues:StringEquals" = { "aws:TagKeys" = keys(local.container_tags[each.key]) }
            StringEqualsIfExists = merge(
              { "ecs:enable-ebs-volumes" = "false", "ecs:enable-execute-command" = "false" },
              each.key == "production" ? { "aws:RequestTag/Environment" = "production" } : {},
            )
          }
        },
        {
          Sid       = "TagMigrationWhileStarting"
          Effect    = "Allow"
          Action    = "ecs:TagResource"
          Resource  = "${local.ecs_arn}:task/${aws_ecs_cluster.main.name}/*"
          Condition = { StringEquals = { "ecs:CreateAction" = "RunTask" } }
        },
        {
          Sid       = "HandOverMigrationRole"
          Effect    = "Allow"
          Action    = "iam:PassRole"
          Resource  = aws_iam_role.migrate[each.key].arn
          Condition = { StringEquals = { "iam:PassedToService" = "ecs-tasks.amazonaws.com" } }
        },
      ],
    )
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
    Version   = "2012-10-17"
    Statement = concat(local.switch_version["production"], local.read_history, local.read_images)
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
          "${local.github_claims}:aud" = "sts.amazonaws.com"
          # GitHub starts a job of an environment only after its rules are met, such as the approval for production.
          "${local.github_claims}:sub"      = "repo:${local.github_repository}:environment:${each.key}"
          "${local.github_claims}:ref"      = "refs/heads/main"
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
    Statement = concat([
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
      ], [
      # A release compares the live page with its own commit, and may replace only the page it compared.
      for right in [
        {
          Sid       = "ReadThePage"
          Effect    = "Allow"
          Action    = "s3:GetObject"
          Resource  = "${aws_s3_bucket.web[each.key].arn}/index.html"
          Condition = { Bool = { "aws:SecureTransport" = "true" } }
        },
        {
          Sid       = "ReplaceOnlyTheComparedPage"
          Effect    = "Deny"
          Action    = "s3:PutObject"
          Resource  = "${aws_s3_bucket.web[each.key].arn}/index.html"
          Condition = { Null = { "s3:if-match" = "true" } }
        },
      ] : right if each.key == "production"
    ])
  })
}
