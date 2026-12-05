locals {
  name    = "${var.project_name}-${var.environment}"
  project = "furniture-catalog-mcp"
}

data "aws_caller_identity" "current" {}

data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }

  filter {
    name   = "default-for-az"
    values = ["true"]
  }
}

data "aws_ami" "amazon_linux_2023_arm" {
  most_recent = true
  owners      = ["amazon"]

  filter {
    name   = "name"
    values = ["al2023-ami-2023*-kernel-*-arm64"]
  }

  filter {
    name   = "architecture"
    values = ["arm64"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

resource "aws_security_group" "mcp" {
  name        = "${local.name}-sg"
  description = "HTTP and HTTPS for the furniture catalog MCP. SSH stays closed unless I set a CIDR."
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "HTTP"
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    description = "HTTPS"
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  dynamic "ingress" {
    for_each = var.allowed_ssh_cidr == "" ? [] : [var.allowed_ssh_cidr]
    content {
      description = "SSH from the CIDR I chose"
      from_port   = 22
      to_port     = 22
      protocol    = "tcp"
      cidr_blocks = [ingress.value]
    }
  }

  egress {
    description = "Outbound so the instance can pull packages and the catalog"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }

  tags = {
    Name        = "${local.name}-sg"
    Environment = var.environment
    Project     = local.project
  }
}

resource "aws_eip" "mcp" {
  domain = "vpc"

  tags = {
    Name        = "${local.name}-eip"
    Environment = var.environment
    Project     = local.project
  }

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_iam_role" "mcp" {
  name = "${local.name}-instance"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Principal = {
          Service = "ec2.amazonaws.com"
        }
        Action = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.mcp.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "parameters" {
  name = "furniture-catalog-parameters"
  role = aws_iam_role.mcp.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid    = "ReadSignInParameters"
        Effect = "Allow"
        Action = ["ssm:GetParameter"]
        Resource = "arn:aws:ssm:${var.aws_region}:${data.aws_caller_identity.current.account_id}:parameter/furniture-catalog-mcp/${var.environment}/*"
      },
      {
        Sid      = "DecryptSignInParameters"
        Effect   = "Allow"
        Action   = ["kms:Decrypt"]
        Resource = "*"
        Condition = {
          StringEquals = {
            "kms:ViaService" = "ssm.${var.aws_region}.amazonaws.com"
          }
        }
      }
    ]
  })
}

resource "aws_iam_instance_profile" "mcp" {
  name = "${local.name}-instance"
  role = aws_iam_role.mcp.name
}

resource "aws_instance" "mcp" {
  ami                         = data.aws_ami.amazon_linux_2023_arm.id
  instance_type               = var.instance_type
  subnet_id                   = sort(data.aws_subnets.default.ids)[0]
  vpc_security_group_ids      = [aws_security_group.mcp.id]
  iam_instance_profile        = aws_iam_instance_profile.mcp.name
  associate_public_ip_address = true
  user_data                   = file("${path.module}/user-data.sh")
  user_data_replace_on_change = false
  key_name                    = var.key_name != "" ? var.key_name : null

  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "enabled"
  }

  root_block_device {
    volume_size = 20
    volume_type = "gp3"
    encrypted   = true
  }

  tags = {
    Name             = local.name
    Environment      = var.environment
    Project          = local.project
    ExpectedPublicIp = aws_eip.mcp.public_ip
  }
}

resource "aws_eip_association" "mcp" {
  instance_id   = aws_instance.mcp.id
  allocation_id = aws_eip.mcp.id
}

resource "aws_ebs_volume" "projects" {
  availability_zone = aws_instance.mcp.availability_zone
  size              = 1
  type              = "gp3"
  encrypted         = true

  tags = {
    Name        = "${local.name}-projects"
    Environment = var.environment
    Project     = local.project
  }
}

resource "aws_volume_attachment" "projects" {
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.projects.id
  instance_id = aws_instance.mcp.id
}
