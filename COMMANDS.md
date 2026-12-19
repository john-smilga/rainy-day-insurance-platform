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
terraform -chdir=infra plan
```

The plan shows no changes.

## First setup on AWS

Only for an empty AWS account.

Requires Terraform 1.17, Docker and an AWS CLI that is signed in.

The bucket for the state comes first. It cannot hold its own state before it exists, so move `infra/state/backend.tf` out of the folder, then:

```
terraform -chdir=infra/state init
terraform -chdir=infra/state apply
```

Wait 15 minutes, because versioning was just turned on. Put `backend.tf` back and move the state into the bucket:

```
terraform -chdir=infra/state init -migrate-state
```

The domain, the image store and the template for the API's versions come next. AWS issues certificates only for a domain it can check, and a service starts only with a version that exists:

```
terraform -chdir=infra init
terraform -chdir=infra apply -target=aws_route53_zone.main -target=aws_ecs_task_definition.api -target=aws_iam_role_policy.execution
terraform -chdir=infra output name_servers
pnpm api:release --first-setup --empty-account
```

The last command prints the version it registered, such as `rainy-day-api:1`. Set the four name servers where the domain is registered. When `dig +short NS rainydayplatform.com` shows them, create the rest with that version and upload the web app:

```
terraform -chdir=infra plan -var api_task_definition=rainy-day-api:1
terraform -chdir=infra apply -var api_task_definition=rainy-day-api:1
pnpm web:deploy
```

Then let GitHub release both. It needs the number of the AWS account to find its roles. The number gives no access, but it stays out of the public logs this way. It also needs the name of the web app's bucket, which is not a secret:

```
aws sts get-caller-identity --query Account --output text | gh secret set AWS_ACCOUNT_ID
terraform -chdir=infra output -raw web_bucket | gh variable set WEB_BUCKET
gh workflow run release-api.yml --ref main
gh workflow run release-web.yml --ref main
```

If the very first deployment fails, there is no earlier version to go back to. Wait until ECS has no deployment in progress, fix the cause and commit. If the fix changes the template in `infra/ecs.tf`, put the new template on AWS first, because the next command copies it from there:

```
terraform -chdir=infra plan -target=aws_ecs_task_definition.api
terraform -chdir=infra apply -target=aws_ecs_task_definition.api
```

Run `pnpm api:release --first-setup`, then plan and apply with the version it prints. The plan must create or replace the service with exactly that version. If it keeps the failed one, add `-replace=aws_ecs_service.api`.

## Release the API

Merging a pull request that changes the API releases it. The run is on the Actions page under "Release the API". To release the newest `main` by hand, for example after a Terraform apply that changed the template in `infra/ecs.tf`:

```
gh workflow run release-api.yml --ref main
```

When GitHub is down, `pnpm api:release` does the same from a computer with the newest `main`. Never run it, or a Terraform apply, while a release is running.

A failed run says which version runs. ECS goes back by itself only when its own deployment fails. When only a public address gives no healthy answer, the new version stays live. After a run that took too long, ECS may still be working. So before the next release or Terraform apply, wait until ECS has finished and look at what runs:

```
aws ecs describe-services --region us-east-1 --cluster rainy-day --services rainy-day-api \
  --query 'services[0].deployments[].[status, rolloutState, taskDefinition]' --output text
```

To go back to an earlier version, revert the change in a pull request. If the change was to the template in `infra/ecs.tf`, merging the revert is not enough, because releases copy the template that is on AWS. Wait until no release is running, plan and apply the reverted Terraform code from `main`, then start a release by hand with the first command in this section.

Terraform never changes the version of a service that exists. When a plan has to create or replace the service, it stops and asks for a version. Give it the last healthy one. While the service exists, the command above shows it. When the service is gone, take it from the last successful run of "Release the API", which ends with "The API is live" and names the version and the image. Do not take the newest version on AWS, because it may belong to a failed release. Check that the version is active and that its image still exists:

```
aws ecs describe-task-definition --region us-east-1 --task-definition rainy-day-api:12 \
  --query 'taskDefinition.status' --output text
aws ecr describe-images --region us-east-1 --repository-name rainy-day-api \
  --image-ids imageTag=0123456789ab --query 'imageDetails[0].imageTags' --output text
```

Then plan with it, and apply with the same option:

```
terraform -chdir=infra plan -var api_task_definition=rainy-day-api:12
```

## Release the web app

Merging a pull request that changes the web app releases it. The run is on the Actions page under "Release the web app". To release the newest `main` by hand:

```
gh workflow run release-web.yml --ref main
```

When GitHub is down, `pnpm web:deploy` does the same from a computer with the newest `main`. Never run it while GitHub is releasing the web app.

It builds the web app, uploads it and checks that the public address returns the new build. A failed run says which version visitors get. To go back to an earlier version, revert the change in a pull request.

When Terraform has replaced the bucket, tell GitHub its new name before the next release:

```
terraform -chdir=infra output -raw web_bucket | gh variable set WEB_BUCKET
```
