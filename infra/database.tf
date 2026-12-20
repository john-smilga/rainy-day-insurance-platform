# One PostgreSQL database for each environment, each in its own network.

locals {
  database_port = 5432

  databases = {
    production = { backup_days = 7 }
    staging    = { backup_days = 1 }
  }

  database_subnets = merge([for network in keys(local.networks) : {
    "${network} a" = { network = network, letter = "a", zone = 0 }
    "${network} b" = { network = network, letter = "b", zone = 1 }
  }]...)
}

# No route leads out of these subnets or into them, except inside the network itself.
resource "aws_subnet" "database" {
  for_each = local.database_subnets

  vpc_id                  = aws_vpc.main[each.value.network].id
  cidr_block              = "${local.networks[each.value.network].range}.${20 + each.value.zone}.0/24"
  availability_zone       = data.aws_availability_zones.available.names[each.value.zone]
  map_public_ip_on_launch = false

  tags = { Name = "rainy-day-database-${each.value.letter}${local.networks[each.value.network].ending}" }
}

resource "aws_route_table" "database" {
  for_each = local.networks

  vpc_id = aws_vpc.main[each.key].id

  tags = { Name = "rainy-day-database${each.value.ending}" }
}

resource "aws_route_table_association" "database" {
  for_each = aws_subnet.database

  subnet_id      = each.value.id
  route_table_id = aws_route_table.database[local.database_subnets[each.key].network].id
}

# RDS wants subnets in two zones, also for a database that runs in one.
resource "aws_db_subnet_group" "main" {
  for_each = local.networks

  name       = "rainy-day${each.value.ending}"
  subnet_ids = [for letter in ["a", "b"] : aws_subnet.database["${each.key} ${letter}"].id]
}

resource "aws_security_group" "database" {
  for_each = local.databases

  name        = "rainy-day-database-${each.key}"
  description = "PostgreSQL, ${each.key}"
  vpc_id      = aws_vpc.main[each.key].id

  tags = { Name = "rainy-day-database-${each.key}" }
}

# An API reaches the database of its own environment and no other.
resource "aws_vpc_security_group_ingress_rule" "database" {
  for_each = local.environments

  security_group_id            = aws_security_group.database[each.key].id
  description                  = "PostgreSQL, from the API container only"
  referenced_security_group_id = aws_security_group.api[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = local.database_port
  to_port                      = local.database_port
}

resource "aws_vpc_security_group_egress_rule" "database" {
  for_each = local.environments

  security_group_id            = aws_security_group.api[each.key].id
  description                  = "PostgreSQL, to the ${each.key} database"
  referenced_security_group_id = aws_security_group.database[each.key].id
  ip_protocol                  = "tcp"
  from_port                    = local.database_port
  to_port                      = local.database_port
}

resource "aws_db_instance" "main" {
  for_each = local.databases

  tags = local.environment_tags[each.key]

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
  db_subnet_group_name   = aws_db_subnet_group.main[each.key].name
  vpc_security_group_ids = [aws_security_group.database[each.key].id]

  # Times are in UTC: night in the United States.
  backup_retention_period    = each.value.backup_days
  backup_window              = "07:00-07:30"
  maintenance_window         = "sun:08:00-sun:09:00"
  auto_minor_version_upgrade = true
  apply_immediately          = false

  # All data is made up and can be filled in again, so "pnpm aws:down" may delete the databases with their backups.
  deletion_protection      = false
  skip_final_snapshot      = true
  copy_tags_to_snapshot    = true
  delete_automated_backups = true
}

# RDS makes the secrets, so the tag of the project does not reach them by itself.
resource "aws_secretsmanager_tag" "database" {
  for_each = local.databases

  secret_id = aws_db_instance.main[each.key].master_user_secret[0].secret_arn
  key       = "Project"
  value     = local.project
}

# The password of the user the API signs in with. Only made here: the state never holds it, and the first migration
# makes the user with what the secret holds.
ephemeral "aws_secretsmanager_random_password" "api_database" {
  for_each = local.databases

  password_length     = 40
  exclude_punctuation = true
}

# RDS makes the secret of the main user itself. Its own tags stay, this one is added.
resource "aws_secretsmanager_tag" "main_database" {
  for_each = local.databases

  secret_id = aws_db_instance.main[each.key].master_user_secret[0].secret_arn
  key       = "Environment"
  value     = local.environment_tags[each.key].Environment
}

resource "aws_secretsmanager_secret" "api_database" {
  for_each = local.databases

  tags = local.environment_tags[each.key]

  # AWS keeps the name of a deleted secret for a while, so each build gets a new one.
  name_prefix             = "rainy-day-api-database-${each.key}-"
  description             = "The user of the API in the ${each.key} database"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_version" "api_database" {
  for_each = local.databases

  secret_id                = aws_secretsmanager_secret.api_database[each.key].id
  secret_string_wo         = jsonencode({ password = ephemeral.aws_secretsmanager_random_password.api_database[each.key].random_password })
  secret_string_wo_version = 1
}
