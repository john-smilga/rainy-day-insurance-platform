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
    target          = aws_vpc.main
    values          = { id = "vpc-main" }
    override_during = plan
  }
  override_resource {
    target          = aws_security_group.api["production"]
    values          = { id = "sg-api" }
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
    target          = aws_subnet.database["a"]
    values          = { id = "subnet-database-a" }
    override_during = plan
  }
  override_resource {
    target          = aws_subnet.database["b"]
    values          = { id = "subnet-database-b" }
    override_during = plan
  }
  override_resource {
    target          = aws_route_table.database
    values          = { id = "rtb-database" }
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
  api_task_definition = "rainy-day-api:1"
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
      database.db_subnet_group_name == aws_db_subnet_group.main.name &&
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

run "production_is_protected_and_nothing_hidden_stays_behind" {
  command = plan

  assert {
    condition = { for name, database in aws_db_instance.main : name => jsonencode([
      database.deletion_protection, database.skip_final_snapshot, database.final_snapshot_identifier, database.backup_retention_period,
      ]) } == {
      production = jsonencode([true, false, "rainy-day-production-final", 7])
      staging    = jsonencode([false, true, null, 1])
    }
    error_message = "Production must be protected and leave a last copy. Staging may go."
  }

  assert {
    condition     = alltrue([for database in aws_db_instance.main : database.copy_tags_to_snapshot && database.delete_automated_backups && database.apply_immediately == false])
    error_message = "Snapshots must carry the tag, automated backups must go with the database, and changes must wait for the night."
  }
}

run "only_the_api_reaches_production_and_nothing_reaches_staging" {
  command = plan

  assert {
    condition = { for name, rule in aws_vpc_security_group_ingress_rule.database : name => jsonencode([
      rule.security_group_id, rule.referenced_security_group_id, rule.cidr_ipv4, rule.ip_protocol, rule.from_port, rule.to_port,
    ]) } == { production = jsonencode(["sg-production", "sg-api", null, "tcp", 5432, 5432]) }
    error_message = "Only the API may open a connection, and only to production."
  }

  assert {
    condition = { for name, rule in aws_vpc_security_group_egress_rule.database : name => jsonencode([
      rule.security_group_id, rule.referenced_security_group_id, rule.cidr_ipv4, rule.ip_protocol, rule.from_port, rule.to_port,
    ]) } == { production = jsonencode(["sg-api", "sg-production", null, "tcp", 5432, 5432]) }
    error_message = "The API may open a connection to the production database only."
  }
}

run "the_database_subnets_are_cut_off" {
  command = plan

  assert {
    condition = { for name, subnet in aws_subnet.database : name => [
      subnet.vpc_id, subnet.cidr_block, subnet.availability_zone, subnet.map_public_ip_on_launch,
      ] } == {
      a = ["vpc-main", "10.0.20.0/24", "us-east-1a", false]
      b = ["vpc-main", "10.0.21.0/24", "us-east-1b", false]
    }
    error_message = "The databases need two subnets of their own, in two zones, without public addresses."
  }

  assert {
    condition = (
      aws_db_subnet_group.main.subnet_ids == toset(["subnet-database-a", "subnet-database-b"]) &&
      { for name, item in aws_route_table_association.database : name => [item.subnet_id, item.route_table_id] } == {
        a = ["subnet-database-a", "rtb-database"]
        b = ["subnet-database-b", "rtb-database"]
      }
    )
    error_message = "The databases must be in their own subnets, which use their own route table."
  }
}

run "the_api_may_read_one_password_only" {
  command = plan

  assert {
    condition = jsondecode(aws_iam_role_policy.api["production"].policy).Statement == [{
      Effect    = "Allow"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = "arn:aws:secretsmanager:us-east-1:000000000000:secret:rds!db-production"
      Condition = { StringEquals = { "secretsmanager:VersionStage" = "AWSCURRENT" } }
    }]
    error_message = "The API may read the current password of the production database and nothing else."
  }

  assert {
    condition = jsondecode(aws_iam_role.api["production"].assume_role_policy).Statement == [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Condition = {
        StringEquals = { "aws:SourceAccount" = "000000000000" }
        ArnLike      = { "aws:SourceArn" = "arn:aws:ecs:us-east-1:000000000000:*" }
      }
    }]
    error_message = "Only the containers of this account may use the role."
  }
}
