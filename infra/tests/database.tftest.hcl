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
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "000000000000" }
  }
  override_resource {
    target          = aws_vpc.main["production"]
    values          = { id = "vpc-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_vpc.main["staging"]
    values          = { id = "vpc-main-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["production"]
    values          = { id = "sg-api" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["staging"]
    values          = { id = "sg-api-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.database["production"]
    values          = { id = "sg-production" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.database["staging"]
    values          = { id = "sg-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.database["production a"]
    values          = { id = "subnet-database-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.database["staging a"]
    values          = { id = "subnet-database-a-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.database["production b"]
    values          = { id = "subnet-database-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.database["staging b"]
    values          = { id = "subnet-database-b-staging" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.database["production"]
    values          = { id = "rtb-database" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.database["staging"]
    values          = { id = "rtb-database-staging" }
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
}

variables {
  api_task_definitions = { production = "rainy-day-api:1", staging = "rainy-day-api-staging:1" }
}

run "both_databases_are_private_and_encrypted" {
  command = plan

  assert {
    condition     = toset(keys(aws_db_instance.main)) == toset(["production", "staging"])
    error_message = "There must be one database for production and one for staging."
  }

  assert {
    condition = alltrue([for name, database in aws_db_instance.main : (
      database.identifier == "rainy-day-${name}" &&
      database.engine == "postgres" &&
      database.engine_version == "18" &&
      database.instance_class == "db.t4g.micro" &&
      database.storage_type == "gp3" &&
      database.allocated_storage == 20 &&
      database.multi_az == false &&
      database.storage_encrypted &&
      database.publicly_accessible == false &&
      database.db_subnet_group_name == (name == "production" ? "rainy-day" : "rainy-day-staging") &&
      database.vpc_security_group_ids == toset(["sg-${name}"])
    )])
    error_message = "Each database must be small, encrypted, private, and behind its own firewall."
  }

  assert {
    condition     = alltrue([for database in aws_db_instance.main : database.manage_master_user_password && database.password == null])
    error_message = "RDS must keep the passwords, not Terraform."
  }

  assert {
    condition     = alltrue([for name, tag in aws_secretsmanager_tag.database : tag.key == "Project" && tag.value == "rainy-day-insurance-platform" && tag.secret_id == "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-${name}"]) && length(aws_secretsmanager_tag.database) == 2
    error_message = "Both secrets must carry the tag of the project."
  }
}

run "everything_can_be_deleted_and_nothing_stays_behind" {
  command = plan

  assert {
    condition = alltrue([for database in aws_db_instance.main :
      !database.deletion_protection && database.skip_final_snapshot && database.delete_automated_backups && database.copy_tags_to_snapshot
    ])
    error_message = "A database must not stop the removal of everything, and must not leave a copy that costs money."
  }

  assert {
    condition     = { for name, database in aws_db_instance.main : name => database.backup_retention_period } == { production = 7, staging = 1 }
    error_message = "Both databases need their daily backups while they exist."
  }
}

run "each_api_reaches_the_database_of_its_own_environment_only" {
  command = plan

  assert {
    condition = { for name, rule in aws_vpc_security_group_ingress_rule.database : name => jsonencode([
      rule.security_group_id, rule.referenced_security_group_id, rule.cidr_ipv4, rule.ip_protocol, rule.from_port, rule.to_port,
      ]) } == {
      production = jsonencode(["sg-production", "sg-api", null, "tcp", 5432, 5432])
      staging    = jsonencode(["sg-staging", "sg-api-staging", null, "tcp", 5432, 5432])
    }
    error_message = "A database must accept connections only from the API of its own environment."
  }

  assert {
    condition = { for name, rule in aws_vpc_security_group_egress_rule.database : name => jsonencode([
      rule.security_group_id, rule.referenced_security_group_id, rule.cidr_ipv4, rule.ip_protocol, rule.from_port, rule.to_port,
      ]) } == {
      production = jsonencode(["sg-api", "sg-production", null, "tcp", 5432, 5432])
      staging    = jsonencode(["sg-api-staging", "sg-staging", null, "tcp", 5432, 5432])
    }
    error_message = "An API may open a connection only to the database of its own environment."
  }
}

run "the_database_subnets_are_cut_off" {
  command = plan

  assert {
    condition = { for name, subnet in aws_subnet.database : name => [
      subnet.vpc_id, subnet.cidr_block, subnet.availability_zone, subnet.map_public_ip_on_launch,
      ] } == {
      "production a" = ["vpc-main", "10.0.20.0/24", "us-east-1a", false]
      "production b" = ["vpc-main", "10.0.21.0/24", "us-east-1b", false]
      "staging a"    = ["vpc-main-staging", "10.1.20.0/24", "us-east-1a", false]
      "staging b"    = ["vpc-main-staging", "10.1.21.0/24", "us-east-1b", false]
    }
    error_message = "The databases need two subnets of their own, in two zones, without public addresses."
  }

  assert {
    condition = (
      aws_db_subnet_group.main["production"].subnet_ids == toset(["subnet-database-a", "subnet-database-b"]) &&
      aws_db_subnet_group.main["staging"].subnet_ids == toset(["subnet-database-a-staging", "subnet-database-b-staging"]) &&
      { for name, item in aws_route_table_association.database : name => [item.subnet_id, item.route_table_id] } == {
        "production a" = ["subnet-database-a", "rtb-database"]
        "production b" = ["subnet-database-b", "rtb-database"]
        "staging a"    = ["subnet-database-a-staging", "rtb-database-staging"]
        "staging b"    = ["subnet-database-b-staging", "rtb-database-staging"]
      }
    )
    error_message = "The databases must be in their own subnets, which use their own route table."
  }
}

run "only_a_migration_reads_the_password_of_the_main_user" {
  command = plan

  assert {
    condition = length(aws_iam_role_policy.api) == 2 && alltrue([for name, right in aws_iam_role_policy.api : jsondecode(right.policy).Statement == [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-${name}"
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]])
    error_message = "An API may read the current password of its own user and nothing else."
  }

  assert {
    condition = length(aws_iam_role_policy.migrate) == 2 && alltrue([for name, right in aws_iam_role_policy.migrate : jsondecode(right.policy).Statement == [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = ["arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-${name}", "arn:aws:secretsmanager:us-east-1:000000000000:secret:made-up-${name}"]
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]])
    error_message = "A migration may read the two passwords of its own database and nothing else."
  }

  assert {
    condition     = alltrue([for name, secret in aws_secretsmanager_secret.api_database : secret.recovery_window_in_days == 0 && secret.name_prefix == "rainy-day-api-database-${name}-"])
    error_message = "A secret must go at once and have a new name each time, so everything can be built again."
  }

  assert {
    condition = alltrue([for role in aws_iam_role.api : jsondecode(role.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = "000000000000" }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ecs:us-east-1:000000000000:*" }
      }
    }]])
    error_message = "Only the containers of this account may use the role."
  }
}
