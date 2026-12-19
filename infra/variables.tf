variable "image_tag" {
  description = "Version of the API image to run: a short commit sha."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{7,12}$", var.image_tag))
    error_message = "image_tag must be a short commit sha of 7 to 12 hex characters."
  }
}
