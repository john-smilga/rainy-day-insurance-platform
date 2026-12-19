variable "image_tag" {
  description = "Version of the API image to run: a short commit sha."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{7,12}$", var.image_tag))
    error_message = "image_tag must be a short commit sha of 7 to 12 hex characters."
  }
}

variable "allowed_cidr" {
  description = "The one public IPv4 address that may reach the API, written as <ip>/32."
  type        = string

  validation {
    condition     = can(regex("^[0-9]{1,3}(\\.[0-9]{1,3}){3}/32$", var.allowed_cidr)) && can(cidrnetmask(var.allowed_cidr))
    error_message = "allowed_cidr must be a single IPv4 address ending in /32."
  }
}
