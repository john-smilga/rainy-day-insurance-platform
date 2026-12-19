variable "api_task_definition" {
  description = "The API version a new service starts with, such as rainy-day-api:12. Not used for a service that exists."
  type        = string
  default     = "set-when-created"

  validation {
    condition     = can(regex("^(set-when-created|rainy-day-api:[1-9][0-9]*)$", var.api_task_definition))
    error_message = "api_task_definition must name one version, such as rainy-day-api:12."
  }
}
