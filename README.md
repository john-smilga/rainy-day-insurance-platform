# Rainy Day Insurance Platform

A multi-tenant insurance platform on AWS.

## Stack

- API: Express 5, TypeScript
- Web: React 19, Vite, Tailwind CSS v4
- Monorepo: pnpm workspaces, Turborepo
- Infrastructure: Terraform, AWS ECS on Fargate

## Layout

```
apps/
  api/   Express server
  web/   React app
infra/   Terraform files and release scripts
```

## Getting started

Requires Node 22 and pnpm 12.

```
pnpm install
pnpm dev
```

- Web: http://localhost:5173
- API: http://localhost:4000/health

## Run the API in Docker

```
pnpm docker:build:api
pnpm docker:run:api
```

The run command stays in the foreground; press Ctrl+C to stop it. It uses port 4000, so stop `pnpm dev` first.

## Run the API on AWS

Terraform creates everything in `us-east-1`. Requires Terraform 1.17, Docker and an AWS CLI that is signed in. Every command runs from the repository root.

Create `infra/terraform.tfvars`, which git ignores. `image_tag` is what `git rev-parse --short=12 HEAD` prints, and `allowed_cidr` is the one public IPv4 address that may reach the API:

```
image_tag    = "0123456789ab"
allowed_cidr = "203.0.113.10/32"
```

First time:

```
terraform -chdir=infra init
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm api:push
pnpm api:on
```

If `pnpm api:push` names another tag than the one you applied, plan and apply again before `pnpm api:on`.

The API is created turned off. `pnpm api:on` starts it, waits until it is healthy and prints its address. The address changes when the API restarts; run the command again to see the current one. `pnpm api:off` stops it.

To release a new version, commit it, then:

```
pnpm api:push
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm api:on
```

`pnpm api:push` uploads the image, writes its tag to `infra/terraform.tfvars` and prints the tag to go back to. To roll back, put that tag in `image_tag`, then plan and apply.

To remove everything, stored images and logs included:

```
pnpm api:off
terraform -chdir=infra destroy
```

Two free leftovers stay in the account: task definition versions and the standard role AWS makes for ECS.

What it creates, with rough monthly costs:

- ECS cluster and service: keep the API container running. Free.
- Fargate container, 0.25 vCPU and 0.5 GB on ARM: runs the API. About $7 when always on.
- Public IPv4 address: how the API is reached. About $4 when always on.
- ECR repository: stores the API images. Under $0.01 per image.
- CloudWatch log group: keeps the API logs for 7 days. A few cents at most.
- VPC, subnet, internet gateway, route table and security group: the network and its firewall. Free.
- IAM role: lets ECS download the image and write logs. Free.

## Checks

```
pnpm typecheck
pnpm test
pnpm build
terraform fmt -check -recursive infra
terraform -chdir=infra validate
terraform -chdir=infra test
```
