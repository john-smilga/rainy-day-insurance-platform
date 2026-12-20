terraform {
  required_version = "~> 1.17"

  # The bucket comes from infra/state.
  backend "s3" {
    bucket       = "rainy-day-insurance-platform-terraform-state"
    key          = "main/terraform.tfstate"
    region       = "us-east-1"
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
    # The passwords of the made-up people who can sign in.
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}

provider "aws" {
  region = local.region

  default_tags {
    tags = {
      Project = local.project
    }
  }
}

locals {
  project  = "rainy-day-insurance-platform"
  region   = "us-east-1"
  api_name = "rainy-day-api"
  api_port = 4000
  domain   = "rainydayplatform.com"
  api_host = "api.rainydayplatform.com"
  web_name = "rainy-day-insurance-platform-web"
}

data "aws_caller_identity" "current" {}
