output "repository_url" {
  description = "Where the API image is pushed."
  value       = aws_ecr_repository.api.repository_url
}

output "task_definition_arn" {
  description = "The version of the API that Terraform released."
  value       = aws_ecs_task_definition.api.arn
}
