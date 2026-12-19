# Left out the first time, until the bucket exists. See COMMANDS.md.
terraform {
  backend "s3" {
    bucket       = "rainy-day-insurance-platform-terraform-state"
    key          = "state/terraform.tfstate"
    region       = "us-east-1"
    use_lockfile = true
  }
}
