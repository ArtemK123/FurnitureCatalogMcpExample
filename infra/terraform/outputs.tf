output "public_ip" {
  description = "Public IPv4 of the playground instance."
  value       = aws_instance.mcp.public_ip
}

output "public_dns" {
  description = "Public DNS name. I use this when I set PUBLIC_BASE_URL."
  value       = aws_instance.mcp.public_dns
}

output "instance_id" {
  description = "EC2 instance id."
  value       = aws_instance.mcp.id
}

output "environment" {
  description = "stage or prod."
  value       = var.environment
}

output "name" {
  description = "Name tag on the instance."
  value       = local.name
}
