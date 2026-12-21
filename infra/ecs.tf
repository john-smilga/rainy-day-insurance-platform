locals {
  api_container  = "api"
  api_log_prefix = "api"
}

resource "aws_cloudwatch_log_group" "api" {
  for_each = local.environments

  tags = local.environment_tags[each.key]

  name              = "/ecs/${each.value.api_name}"
  retention_in_days = 7
}

# Made by infra/state, so the images outlive everything here.
data "aws_ecr_repository" "api" {
  name = local.api_name
}

# Used by ECS itself to download the image, write logs and read the secret of the sign-in.
resource "aws_iam_role" "execution" {
  for_each = local.environments

  name = "${each.value.api_name}-execution"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = data.aws_caller_identity.current.account_id }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ecs:${local.region}:${data.aws_caller_identity.current.account_id}:*" }
      }
    }]
  })
}

resource "aws_iam_role_policy" "execution" {
  for_each = local.environments

  name = "pull-image-and-write-logs"
  role = aws_iam_role.execution[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # AWS does not allow a narrower resource for this action.
        Effect   = "Allow"
        Action   = "ecr:GetAuthorizationToken"
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = [
          "ecr:BatchCheckLayerAvailability",
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer",
        ]
        Resource = data.aws_ecr_repository.api.arn
      },
      {
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = "${aws_cloudwatch_log_group.api[each.key].arn}:log-stream:${local.api_log_prefix}/${local.api_container}/*"
      },
      {
        # The secret of the app client, which ECS hands to the API. Previews have a role of their own without it.
        Effect   = "Allow"
        Action   = "secretsmanager:GetSecretValue"
        Resource = aws_secretsmanager_secret.sign_in_client[each.key].arn
      },
    ]
  })
}

# Used by the API while it runs.
resource "aws_iam_role" "api" {
  for_each = local.environments

  name               = "${each.value.api_name}-task"
  assume_role_policy = aws_iam_role.execution[each.key].assume_role_policy
}

resource "aws_iam_role_policy" "api" {
  for_each = local.environments

  name = "read-the-database-password"
  role = aws_iam_role.api[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = aws_secretsmanager_secret.api_database[each.key].arn
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]
  })
}

# Used by the container that brings the tables up to date before a new version starts. Only it gets the main user.
resource "aws_iam_role" "migrate" {
  for_each = local.environments

  name               = "${each.value.api_name}-migrate"
  assume_role_policy = aws_iam_role.execution[each.key].assume_role_policy
}

resource "aws_iam_role_policy" "migrate" {
  for_each = local.environments

  name = "read-both-database-passwords"
  role = aws_iam_role.migrate[each.key].id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = [aws_db_instance.main[each.key].master_user_secret[0].secret_arn, aws_secretsmanager_secret.api_database[each.key].arn]
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]
  })
}

resource "aws_ecs_cluster" "main" {
  name = "rainy-day"
}

# The template for every version of the API. A release copies it into the family with the name of the service
# and fills in the image. The service never runs the template itself.
resource "aws_ecs_task_definition" "api" {
  for_each = local.environments

  family                   = "${each.value.api_name}-template"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = 256
  memory                   = 512
  execution_role_arn       = aws_iam_role.execution[each.key].arn
  task_role_arn            = aws_iam_role.api[each.key].arn

  # Terraform never removes a version from AWS.
  skip_destroy = true

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  # The API gets the secret of its app client from ECS, which reads it with the execution role.
  container_definitions = jsonencode([merge(local.api_containers[each.key], {
    environment = concat(local.api_containers[each.key].environment, local.api_sign_in_settings[each.key], local.api_documents_settings[each.key])
    secrets     = [{ name = "COGNITO_CLIENT_SECRET", valueFrom = aws_secretsmanager_secret.sign_in_client[each.key].arn }]
  })])
}

# The container of the API without its sign-in, which previews use as it is.
locals {
  api_containers = { for name in keys(local.environments) : name => {
    name                   = local.api_container
    image                  = "${data.aws_ecr_repository.api.repository_url}:set-by-release"
    essential              = true
    readonlyRootFilesystem = true

    # None of these is secret. The API reads its password itself and has no right to read the one of the main user.
    environment = concat([
      { name = "PORT", value = tostring(local.api_port) },
      { name = "DATABASE_HOST", value = aws_db_instance.main[name].address },
      { name = "DATABASE_NAME", value = aws_db_instance.main[name].db_name },
      { name = "DATABASE_USER", value = "rainy_day_api" },
      { name = "DATABASE_SECRET_ARN", value = aws_secretsmanager_secret.api_database[name].arn },
      { name = "MAIN_DATABASE_USER", value = aws_db_instance.main[name].username },
      { name = "MAIN_DATABASE_SECRET_ARN", value = aws_db_instance.main[name].master_user_secret[0].secret_arn },
      ], [
      # The API names a copy in its answers.
      for copy in [name] : { name = "ENVIRONMENT_NAME", value = copy } if contains(keys(local.copies), copy)
    ])
    portMappings = [{ containerPort = local.api_port, hostPort = local.api_port, protocol = "tcp" }]

    # ECS ignores the HEALTHCHECK in the Dockerfile, so the same check is repeated here.
    healthCheck = {
      command = [
        "CMD", "node", "-e",
        "fetch('http://127.0.0.1:${local.api_port}/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))",
      ]
      interval    = 10
      timeout     = 3
      retries     = 3
      startPeriod = 10
    }

    logConfiguration = {
      logDriver = "awslogs"
      options = {
        "awslogs-group"         = aws_cloudwatch_log_group.api[name].name
        "awslogs-region"        = local.region
        "awslogs-stream-prefix" = local.api_log_prefix
      }
    }
  } }

  # Where the API finds its user pool. Neither is secret.
  api_sign_in_settings = { for name in keys(local.environments) : name => [
    { name = "COGNITO_USER_POOL_ID", value = aws_cognito_user_pool.main[name].id },
    { name = "COGNITO_CLIENT_ID", value = aws_cognito_user_pool_client.api[name].id },
  ] }
}

# Looks up the version for a new service, so a wrong number stops the plan.
data "aws_ecs_task_definition" "first" {
  for_each = { for name, environment in local.environments : name => environment.first_version if environment.first_version != "set-when-created" }

  task_definition = each.value
}

resource "aws_ecs_service" "api" {
  for_each = local.environments

  name             = each.value.api_name
  cluster          = aws_ecs_cluster.main.id
  task_definition  = each.value.first_version
  launch_type      = "FARGATE"
  platform_version = "1.4.0"
  propagate_tags   = "SERVICE"
  desired_count    = 1

  # ECS passes it on to the containers.
  tags = local.environment_tags[each.key]

  # A new service counts as created only when its version runs.
  wait_for_steady_state             = true
  health_check_grace_period_seconds = 30

  network_configuration {
    subnets          = [aws_subnet.private[each.key].id, aws_subnet.private_b[each.key].id]
    security_groups  = [aws_security_group.api[each.key].id]
    assign_public_ip = false
  }

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  load_balancer {
    target_group_arn = aws_lb_target_group.api[each.key].arn
    container_name   = local.api_container
    container_port   = local.api_port
  }

  lifecycle {
    # Releases choose the version, not Terraform.
    ignore_changes = [task_definition]

    precondition {
      condition     = try(data.aws_ecs_task_definition.first[each.key].status, "ACTIVE") == "ACTIVE"
      error_message = "The version in api_task_definitions is not active on AWS."
    }

    # Holds in the plan too, so a service is never replaced without a version to start.
    postcondition {
      condition     = can(regex("(^|:task-definition/)${each.value.api_name}:[1-9][0-9]*$", self.task_definition))
      error_message = "A new service needs a version: set api_task_definitions, such as ${each.value.api_name}:12."
    }
  }

  depends_on = [
    aws_iam_role_policy.api,
    aws_iam_role_policy.api_documents,
    aws_iam_role_policy.execution,
    aws_lb_listener.https,
    aws_route.nat,
    aws_route_table_association.private,
    aws_route_table_association.private_b,
    aws_vpc_security_group_egress_rule.https,
    aws_vpc_security_group_egress_rule.database,
    aws_vpc_security_group_ingress_rule.database,
    aws_vpc_security_group_ingress_rule.api,
    aws_vpc_security_group_ingress_rule.load_balancer,
    aws_vpc_security_group_egress_rule.load_balancer,
  ]
}
