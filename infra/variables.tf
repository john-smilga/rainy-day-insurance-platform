variable "api_task_definitions" {
  description = "The API version a new service starts with, such as { staging = \"rainy-day-api-staging:12\" }. Not used for a service that exists."
  type = object({
    production = optional(string, "set-when-created")
    staging    = optional(string, "set-when-created")
  })
  default = {}

  validation {
    condition     = can(regex("^(set-when-created|rainy-day-api:[1-9][0-9]*)$", var.api_task_definitions.production))
    error_message = "api_task_definitions.production must name one version, such as rainy-day-api:12."
  }

  validation {
    condition     = can(regex("^(set-when-created|rainy-day-api-staging:[1-9][0-9]*)$", var.api_task_definitions.staging))
    error_message = "api_task_definitions.staging must name one version, such as rainy-day-api-staging:12."
  }
}

variable "staging_enabled" {
  description = "Whether the staging copy of the API and the web app exists. Its database stays either way."
  type        = bool
  default     = true
}
