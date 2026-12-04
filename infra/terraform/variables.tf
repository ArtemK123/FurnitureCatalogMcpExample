variable "aws_region" {
  type        = string
  description = "Region for this playground instance. I default to us-east-1."
  default     = "us-east-1"
}

variable "project_name" {
  type        = string
  description = "Name tag, and the prefix on the security group."
  default     = "furniture-catalog-mcp"
}

variable "instance_type" {
  type        = string
  description = "Arm instance type. t4g.small is enough for this Node process."
  default     = "t4g.small"
}

variable "allowed_ssh_cidr" {
  type        = string
  description = "CIDR allowed to open port 22. Leave it empty and SSH stays closed."
  default     = ""

  validation {
    condition     = var.allowed_ssh_cidr == "" || can(cidrhost(var.allowed_ssh_cidr, 0))
    error_message = "allowed_ssh_cidr must be empty or a CIDR block."
  }
}

variable "key_name" {
  type        = string
  description = "Optional EC2 key pair name. Unused while port 22 is closed."
  default     = ""
}
