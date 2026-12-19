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
pnpm lint
pnpm typecheck
pnpm test
pnpm build
terraform fmt -check -recursive infra
terraform -chdir=infra validate
terraform -chdir=infra test
terraform -chdir=infra/state validate
terraform -chdir=infra/state test
```

The Terraform checks need no AWS sign-in. In a fresh copy without one, run `terraform -chdir=infra init -backend=false` and `terraform -chdir=infra/state init -backend=false` first.

After a change of the AWS provider's version, record it for macOS and for the Linux machines on GitHub:

```
terraform -chdir=infra providers lock -platform=darwin_arm64 -platform=linux_amd64
terraform -chdir=infra/state providers lock -platform=darwin_arm64 -platform=linux_amd64
```

GitHub runs the same checks on every pull request, and also builds and starts the API image. Before approving a run for a pull request from someone else, or merging one, read its changes to the workflow, the package scripts and the lint rules: they decide what the checks do.

## The rules for main

`.github/rulesets/main.json` holds them: changes come through a pull request whose checks pass. To create them:

```
gh api repos/{owner}/{repo}/rulesets --method POST --input .github/rulesets/main.json
```

After a change to the file, find the id and update them:

```
gh api repos/{owner}/{repo}/rulesets --jq '.[] | [.id, .name] | @tsv'
gh api repos/{owner}/{repo}/rulesets/<id> --method PUT --input .github/rulesets/main.json
```

When GitHub Actions is down and a change cannot wait, switch the rules off in the repository settings under Rules, and on again afterwards.

## The API in Docker

```
pnpm docker:build:api
pnpm docker:run:api
```

It uses port 4000, so stop `pnpm dev` first. Ctrl+C stops it.

## A new computer

Requires Terraform 1.17, Docker and an AWS CLI that is signed in to the same account. The Terraform state is in S3, so nothing has to be created again:

```
terraform -chdir=infra init
terraform -chdir=infra/state init
terraform -chdir=infra output -raw image_tag
```

Create `infra/terraform.tfvars`, which git ignores, with the tag the last command printed:

```
image_tag = "0123456789ab"
```

`terraform -chdir=infra plan` then shows no changes. Refresh this tag the same way whenever the last release was made on another computer, and leave other lines in the file alone. Outside a release or a roll back, do not apply a plan that changes the task definition.

## First setup on AWS

Only for an empty AWS account.

Requires Terraform 1.17, Docker and an AWS CLI that is signed in.

Create `infra/terraform.tfvars`, which git ignores. `image_tag` is what `git rev-parse --short=12 HEAD` prints:

```
image_tag = "0123456789ab"
```

The bucket for the state comes first. It cannot hold its own state before it exists, so move `infra/state/backend.tf` out of the folder, then:

```
terraform -chdir=infra/state init
terraform -chdir=infra/state apply
```

Wait 15 minutes, because versioning was just turned on. Put `backend.tf` back and move the state into the bucket:

```
terraform -chdir=infra/state init -migrate-state
```

The domain and the image store come next. AWS issues certificates only for a domain it can check, and the API starts only when its image exists:

```
terraform -chdir=infra init
terraform -chdir=infra apply -target=aws_route53_zone.main -target=aws_ecr_repository.api
terraform -chdir=infra output name_servers
pnpm api:push
```

Set those four name servers where the domain is registered. When `dig +short NS rainydayplatform.com` shows them, create the rest and upload the web app:

```
terraform -chdir=infra plan
terraform -chdir=infra apply
pnpm web:deploy
```

If the very first release fails, there is no earlier version to go back to: fix it, push again and apply again.

## Release the API

Commit first, then:

```
pnpm api:push
terraform -chdir=infra plan
terraform -chdir=infra apply
```

`pnpm api:push` uploads the image, writes its tag to `infra/terraform.tfvars` and prints the tag to go back to. The apply ends when the new version runs.

A healthy answer can still come from the earlier version, so check which image runs. It must end with the new tag:

```
aws ecs describe-tasks --region us-east-1 --cluster rainy-day \
  --tasks $(aws ecs list-tasks --region us-east-1 --cluster rainy-day --query 'taskArns[]' --output text) \
  --query 'tasks[].[lastStatus, healthStatus, containers[0].image]' --output text
terraform -chdir=infra plan
```

The last plan shows no changes.

When a release fails, ECS goes back to the earlier version by itself and the apply reports an error. Put the earlier tag back in `image_tag`, or push a fixed version, then plan and apply. A normal roll back works the same way.

## Release the web app

Commit first, then:

```
pnpm web:deploy
```

It builds the web app, uploads it and checks that the public address returns the new build.
