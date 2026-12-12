# Optional AWS RDS PostgreSQL 16 fallback (disabled by default: provision_rds = false).
# Default deployments use external IPv4-compatible Supabase Postgres Session Pooler
# (:5432) via DATABASE_URL without provisioning a VPC, NAT Gateway, or RDS.

resource "aws_vpc" "rds" {
  count                = var.provision_rds ? 1 : 0
  cidr_block           = "10.20.0.0/16"
  enable_dns_hostnames = true
  enable_dns_support   = true

  tags = {
    Name = "${var.name}-vpc"
  }
}

resource "aws_internet_gateway" "rds" {
  count  = var.provision_rds ? 1 : 0
  vpc_id = aws_vpc.rds[0].id

  tags = {
    Name = "${var.name}-igw"
  }
}

resource "aws_subnet" "public" {
  count                   = var.provision_rds ? 2 : 0
  vpc_id                  = aws_vpc.rds[0].id
  cidr_block              = cidrsubnet(aws_vpc.rds[0].cidr_block, 8, count.index)
  availability_zone       = data.aws_availability_zones.available.names[count.index]
  map_public_ip_on_launch = true

  tags = {
    Name = "${var.name}-public-${count.index + 1}"
  }
}

resource "aws_subnet" "private" {
  count             = var.provision_rds ? 2 : 0
  vpc_id            = aws_vpc.rds[0].id
  cidr_block        = cidrsubnet(aws_vpc.rds[0].cidr_block, 8, count.index + 10)
  availability_zone = data.aws_availability_zones.available.names[count.index]

  tags = {
    Name = "${var.name}-private-${count.index + 1}"
  }
}

resource "aws_eip" "nat" {
  count  = var.provision_rds ? 1 : 0
  domain = "vpc"

  tags = {
    Name = "${var.name}-nat-eip"
  }
}

resource "aws_nat_gateway" "rds" {
  count         = var.provision_rds ? 1 : 0
  allocation_id = aws_eip.nat[0].id
  subnet_id     = aws_subnet.public[0].id

  tags = {
    Name = "${var.name}-nat"
  }

  depends_on = [aws_internet_gateway.rds]
}

resource "aws_route_table" "public" {
  count  = var.provision_rds ? 1 : 0
  vpc_id = aws_vpc.rds[0].id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.rds[0].id
  }

  tags = {
    Name = "${var.name}-public-rt"
  }
}

resource "aws_route_table_association" "public" {
  count          = var.provision_rds ? 2 : 0
  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public[0].id
}

resource "aws_route_table" "private" {
  count  = var.provision_rds ? 1 : 0
  vpc_id = aws_vpc.rds[0].id

  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.rds[0].id
  }

  tags = {
    Name = "${var.name}-private-rt"
  }
}

resource "aws_route_table_association" "private" {
  count          = var.provision_rds ? 2 : 0
  subnet_id      = aws_subnet.private[count.index].id
  route_table_id = aws_route_table.private[0].id
}

resource "aws_security_group" "apprunner_connector" {
  count       = var.provision_rds ? 1 : 0
  name        = "${var.name}-apprunner-connector-sg"
  description = "Security group for App Runner VPC connector"
  vpc_id      = aws_vpc.rds[0].id

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "rds" {
  count       = var.provision_rds ? 1 : 0
  name        = "${var.name}-rds-sg"
  description = "Allow PostgreSQL access only from App Runner VPC connector"
  vpc_id      = aws_vpc.rds[0].id

  ingress {
    from_port       = 5432
    to_port         = 5432
    protocol        = "tcp"
    security_groups = [aws_security_group.apprunner_connector[0].id]
  }

  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_apprunner_vpc_connector" "rds" {
  count              = var.provision_rds ? 1 : 0
  vpc_connector_name = "${var.name}-vpc-connector"
  subnets            = aws_subnet.private[*].id
  security_groups    = [aws_security_group.apprunner_connector[0].id]
}

resource "aws_db_subnet_group" "rds" {
  count      = var.provision_rds ? 1 : 0
  name       = "${var.name}-db-subnets"
  subnet_ids = aws_subnet.private[*].id
}

resource "random_password" "rds_password" {
  count   = var.provision_rds ? 1 : 0
  length  = 32
  special = false
}

resource "aws_db_instance" "postgres" {
  count                  = var.provision_rds ? 1 : 0
  identifier             = "${var.name}-db"
  engine                 = "postgres"
  engine_version         = "16"
  instance_class         = var.rds_instance_class
  allocated_storage      = var.rds_allocated_storage
  storage_encrypted      = true
  db_name                = var.rds_db_name
  username               = var.rds_username
  password               = random_password.rds_password[0].result
  db_subnet_group_name   = aws_db_subnet_group.rds[0].name
  vpc_security_group_ids = [aws_security_group.rds[0].id]
  publicly_accessible    = false
  skip_final_snapshot    = true
}
