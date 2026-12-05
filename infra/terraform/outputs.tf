output "public_ip" {
  description = "Public IPv4 of the playground instance."
  value       = aws_instance.mcp.public_ip
}

output "public_dns" {
  description = "Public DNS name Amazon assigns. The HTTPS name is https_origin."
  value       = aws_instance.mcp.public_dns
}

output "https_origin" {
  description = "HTTPS origin. Caddy serves this sslip.io name and redirects HTTP to HTTPS."
  value       = "https://${replace(aws_instance.mcp.public_ip, ".", "-")}.sslip.io"
}

output "mcp_url" {
  description = "Public MCP endpoint."
  value       = "https://${replace(aws_instance.mcp.public_ip, ".", "-")}.sslip.io/mcp"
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
