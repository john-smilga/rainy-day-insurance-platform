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

Create `infra/terraform.tfvars`, which git ignores. `image_tag` is what `git rev-parse --short=12 HEAD` prints:

```
image_tag = "0123456789ab"
```

The domain comes first, because AWS issues the HTTPS certificate only for a domain it can check. The domain is set in `infra/versions.tf`:

```
terraform -chdir=infra init
terraform -chdir=infra/load-balancer init
terraform -chdir=infra apply -target=aws_route53_zone.main -target=aws_route53_record.api_off
terraform -chdir=infra output name_servers
```

Set those four name servers where the domain is registered. When `dig +short NS rainydayplatform.com` shows them, create the rest:

```
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm api:push
pnpm api:on
```

If `pnpm api:push` names another tag than the one you applied, plan and apply again before `pnpm api:on`.

`pnpm api:on` prints the address once the API answers: https://api.rainydayplatform.com/health

To release a new version, commit it, then:

```
pnpm api:push
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm api:on
```

`pnpm api:push` uploads the image, writes its tag to `infra/terraform.tfvars` and prints the tag to go back to. To roll back, put that tag in `image_tag`, then plan and apply.

What it creates, with rough monthly costs:

- Load balancer and its two public IPv4 addresses: takes requests over HTTPS and passes them to the container. About $24.
- Fargate container, 0.25 vCPU and 0.5 GB on ARM: runs the API. About $7.
- Public IPv4 address for the container: used to download the image and send logs. About $4.
- Route 53 hosted zone: the domain's settings. $0.50.
- ECR repository: stores the API images. Under $0.01 per image.
- CloudWatch log group: keeps the API logs for 7 days. A few cents at most.
- HTTPS certificate and target group: used by the load balancer. Free.
- ECS cluster and service: keep the API container running. Free.
- VPC, subnets, internet gateway, route table and security groups: the network and its firewalls. Free.
- IAM role: lets ECS download the image and write logs. Free.

## Checks

```
pnpm typecheck
pnpm test
pnpm build
terraform fmt -check -recursive infra
terraform -chdir=infra validate
terraform -chdir=infra test
terraform -chdir=infra/load-balancer validate
terraform -chdir=infra/load-balancer test
```
