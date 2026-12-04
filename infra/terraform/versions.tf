terraform {
  required_version = ">= 1.5.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }

  # Key, bucket, and region come from backend-stage.hcl or backend-prod.hcl.
  backend "s3" {}
}

provider "aws" {
  region = var.aws_region
}
