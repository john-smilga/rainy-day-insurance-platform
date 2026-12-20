# One PostgreSQL database for each environment. They share the network and nothing else.

locals {
  database_port = 5432

  databases = {
    # "last_copy" is the snapshot a database leaves behind when it is deleted. It does not depend on the
    # protection, which has to be switched off before a wanted deletion.
    production = { backup_days = 7, protected = true, last_copy = "rainy-day-production-final" }
    staging    = { backup_days = 1, protected = false, last_copy = null }
  }

  # Only the API that visitors use reaches a database, and only the production one.
  databases_of_the_api = toset([for name in keys(local.databases) : name if name == "production"])
}

# No route leads out of these subnets or into them, except inside the network itself.
resource "aws_subnet" "database" {
  for_each = { a = 0, b = 1 }

  vpc_id                  = aws_vpc.main.id
  cidr_block              = "10.0.${20 + each.value}.0/24"
  availability_zone       = data.aws_availability_zones.available.names[each.value]
  map_public_ip_on_launch = false

  tags = { Name = "rainy-day-database-${each.key}" }
}

resource "aws_route_table" "database" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "rainy-day-database" }
}

resource "aws_route_table_association" "database" {
  for_each = aws_subnet.database

  subnet_id      = each.value.id
  route_table_id = aws_route_table.database.id
}

# RDS wants subnets in two zones, also for a database that runs in one.
resource "aws_db_subnet_group" "main" {
  name       = "rainy-day"
  subnet_ids = [for subnet in aws_subnet.database : subnet.id]
}

resource "aws_security_group" "database" {
  for_each = local.databases

  name        = "rainy-day-database-${each.key}"
  description = "PostgreSQL, ${each.key}"
  vpc_id      = aws_vpc.main.id

  tags = { Name = "rainy-day-database-${each.key}" }
}

resource "aws_vpc_security_group_ingress_rule" "database" {
  for_each = local.databases_of_the_api

  security_group_id            = aws_security_group.database[each.key].id
  description                  = "PostgreSQL, from the API container only"
  referenced_security_group_id = aws_security_group.api.id
  ip_protocol                  = "tcp"
  from_port                    = local.database_port
  to_port                      = local.database_port
}

resource "aws_vpc_security_group_egress_rule" "database" {
  for_each = local.databases_of_the_api

  security_group_id            = aws_security_group.api.id
  description                  = "PostgreSQL, to the ${each.key} database"
  referenced_security_group_id = aws_security_group.database[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = local.database_port
  to_port                      = local.database_port
}

resource "aws_db_instance" "main" {
  for_each = local.databases

  identifier     = "rainy-day-${each.key}"
  engine         = "postgres"
  engine_version = "18"
  instance_class = "db.t4g.micro"
  db_name        = "rainy_day"
  port           = local.database_port

  # RDS makes the password, keeps it in Secrets Manager and changes it every week. It is never in the state.
  username                    = "rainy_day_admin"
  manage_master_user_password = true

  storage_type      = "gp3"
  allocated_storage = 20
  storage_encrypted = true

  multi_az               = false
  publicly_accessible    = false
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.database[each.key].id]

  # Times are in UTC: night in the United States.
  backup_retention_period    = each.value.backup_days
  backup_window              = "07:00-07:30"
  maintenance_window         = "sun:08:00-sun:09:00"
  auto_minor_version_upgrade = true
  apply_immediately          = false

  deletion_protection       = each.value.protected
  skip_final_snapshot       = each.value.last_copy == null
  final_snapshot_identifier = each.value.last_copy
  copy_tags_to_snapshot     = true
  delete_automated_backups  = true
}

# RDS makes the secrets, so the tag of the project does not reach them by itself.
resource "aws_secretsmanager_tag" "database" {
  for_each = local.databases

  secret_id = aws_db_instance.main[each.key].master_user_secret[0].secret_arn
  key       = "Project"
  value     = local.project
}
