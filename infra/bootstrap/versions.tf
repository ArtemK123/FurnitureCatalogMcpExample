terraform {
  required_version = ">= 1.10.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # The bucket this stack creates. On a brand new account, init -backend=false,
  # apply, then migrate into backend.hcl. See docs/architecture.md.
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region
}
