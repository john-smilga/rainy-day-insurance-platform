# Commands

Every command runs from the repository root.

## Local development

Requires Node 22 and pnpm 12.

```
pnpm install
pnpm dev
```

- Web: http://localhost:5173
- API: http://localhost:4000/health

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

## The API in Docker

```
pnpm docker:build:api
pnpm docker:run:api
```

It uses port 4000, so stop `pnpm dev` first. Ctrl+C stops it.

## First setup on AWS

Requires Terraform 1.17, Docker and an AWS CLI that is signed in.

Create `infra/terraform.tfvars`, which git ignores. `image_tag` is what `git rev-parse --short=12 HEAD` prints:

```
image_tag = "0123456789ab"
```

The domain comes first, because AWS issues certificates only for a domain it can check:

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
```

## Release the API

Commit first, then:

```
pnpm api:push
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm api:on
```

`pnpm api:push` uploads the image, writes its tag to `infra/terraform.tfvars` and prints the tag to go back to. To roll back, put that tag in `image_tag`, then plan and apply.

## Start and stop the API

```
pnpm api:on
pnpm api:off
```

`api:on` creates the load balancer and starts the container. `api:off` stops the container and deletes the load balancer.

## Release the web app

Commit first, then:

```
pnpm web:deploy
```

It builds the web app, uploads it and checks that the public address returns the new build.
