variable "aws_region" {
  type        = string
  description = "Region for the state bucket. The EC2 stacks use the same region."
  default     = "us-east-1"
}

variable "state_bucket_name" {
  type        = string
  description = "State bucket name. Empty means furniture-catalog-mcp-tfstate-<account id>."
  default     = ""
}

variable "role_name" {
  type        = string
  description = "Role the deploy workflows assume."
  default     = "furniture-catalog-mcp-gha"
}

variable "github_owner" {
  type        = string
  description = "GitHub owner of the repository that may assume the role."
  default     = "ArtemK123"
}

variable "github_owner_id" {
  type        = string
  description = "Numeric GitHub owner id. The OIDC subject uses this, not the login alone."
  default     = "31692671"
}

variable "github_repo" {
  type        = string
  description = "GitHub repository name that may assume the role."
  default     = "FurnitureCatalogMcpExample"
}

variable "github_repo_id" {
  type        = string
  description = "Numeric GitHub repository id. The OIDC subject uses this, not the name alone."
  default     = "1483046404"
}
