output "role_arn" {
  description = "Role the deploy workflows assume with GitHub OIDC."
  value       = aws_iam_role.gha.arn
}

output "state_bucket_name" {
  description = "Bucket that holds stage, prod, and bootstrap Terraform state."
  value       = aws_s3_bucket.state.bucket
}
