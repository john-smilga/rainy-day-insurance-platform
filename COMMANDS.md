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
- Database, as the API sees it: http://localhost:4000/api/health/database

The API starts without a database too, and then says "unavailable" there. With Docker running, this starts a local PostgreSQL and waits until it answers. `pnpm db:stop` stops it and keeps its data:

```
pnpm db:start
```

It is at `postgres://rainy_day:rainy_day@127.0.0.1:5433/rainy_day`. To use another local one, set `DATABASE_URL`. To start over with an empty database, which deletes the local data:

```
docker compose down --volumes
```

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
pnpm db:start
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

The domain, the image store, the databases and the template for the API's versions come next. The template names the production database, so Terraform creates that first, which takes about ten minutes. AWS issues certificates only for a domain it can check, and a service starts only with a version that exists:

```
terraform -chdir=infra init
terraform -chdir=infra apply -target=aws_route53_zone.main -target=aws_ecs_task_definition.api -target=aws_iam_role_policy.execution -target=aws_iam_role_policy.api -target=aws_secretsmanager_tag.database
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

Run `pnpm api:release --first-setup`, then plan and apply with the version it prints. The plan must create or replace the service with exactly that version. If it keeps the failed one, add `-replace='aws_ecs_service.api["production"]'`.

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

## Go back to an earlier API version

Use this when the live version works badly and a fix takes too long. Nothing is built: ECS starts an image that is already on AWS.

1. Look at all API and web releases that run or wait:

   ```
   for run_status in in_progress queued pending waiting requested; do
     gh run list --workflow release-api.yml --status $run_status
     gh run list --workflow release-web.yml --status $run_status
   done
   ```

   Cancel a waiting API release that a person started (`gh run cancel <id>`), because it would release the bad change again. Wait for one that a person started and that runs. One that a merge started and that is still building stops by itself.

2. See what runs and where you can go. This changes nothing:

   ```
   pnpm api:rollback
   ```

3. Check that the live web app works with that older API. First find the web app's commit that is live. A failed web release counts too when it had already uploaded the page. This suggests a commit, from the newest run whose log shows an upload:

   ```
   for web_run in $(gh run list --workflow release-web.yml --json databaseId,startedAt --jq 'sort_by(.startedAt) | reverse | .[].databaseId'); do
     gh run view $web_run --log | grep -E "Uploaded the build of|unknown whether the page was uploaded" && break
   done
   ```

   The log is only a hint: it shows the last attempt of a run, and nothing about releases from a computer. So build that commit in a folder of its own and compare it with the live page:

   ```
   git fetch origin
   web_check=$(mktemp -d) &&
     git worktree add --detach "$web_check" ba9876543210 &&
     pnpm --dir "$web_check" install --frozen-lockfile &&
     pnpm --dir "$web_check" --filter @rainy-day/web build &&
     curl -fsS https://rainydayplatform.com/ | cmp - "$web_check/apps/web/dist/index.html" &&
     echo "This commit is live"
   git worktree remove "$web_check"
   ```

   If it is not live, try the commits of other web releases. Do not go back until one matches.

   Then list what differs in the web app between the older API's commit, which is its image's name, and the live one:

   ```
   git diff 0123456789ab ba9876543210 -- apps/web
   ```

   The web releases from step 1 are about to go live too. Wait for a running one and compare again. Cancel a waiting one that needs the newer API. From now until ECS has finished, do not merge or release a web app change that needs the newer API. Compare again when the live web app changes.

4. Go back, with the version that runs and the one to go to. If something else runs by now, it stops: start again at 2.

   ```
   pnpm api:rollback --from 8 --to 7
   ```

The same works on GitHub, on the Actions page under "Roll back the API", or with:

```
gh workflow run rollback-api.yml --ref main -f from=8 -f to=7
```

With both fields empty it only shows the choices.

Never run a release, a rollback or a Terraform apply on a computer while another one is running anywhere.

### After a failed rollback

Wait until ECS has finished and look at what runs, with step 2. If the older version runs, the switch happened: find out why the check failed, and do not go back further because of it. If the version from before still runs, start again at 2. If another one runs, it is a new decision.

### The pause

After going back, merges no longer release the API. Their runs fail and say why. The web app is still released, so check every change to it against the API that runs.

To go on, get the fix into `main`. If it changes the template in `infra/ecs.tf`, wait until no release is running, then plan and apply it, because releases copy the template that is on AWS. Then start one release by hand:

```
gh workflow run release-api.yml --ref main
```

From then on merges release again.

## When the API does not reach its database

`https://rainydayplatform.com/api/health/database` answers "unavailable". The site itself stays up. Look for the reason in the log, which names only a code:

```
aws logs tail /ecs/rainy-day-api --region us-east-1 --since 15m --filter-pattern '"database error"'
```

- `28P01`: PostgreSQL refused the password. RDS is changing it, or the last change failed.
- `AccessDeniedException` or `ResourceNotFoundException`: the API may not read the secret, or its version names an old one. Plan with Terraform, then release the API by hand.
- `ETIMEDOUT`, `ECONNREFUSED` or `Error`: the database does not answer.

The state of the database and of its secret:

```
aws rds describe-db-instances --region us-east-1 --db-instance-identifier rainy-day-production \
  --query 'DBInstances[0].[DBInstanceStatus, MasterUserSecret.SecretStatus, PendingModifiedValues]'
```

The production database refuses to be deleted. A Terraform plan that deletes or replaces it must never be applied without a reason everyone agrees on.

## Create the API's service again

Terraform never changes the version of a service that exists. When a plan has to create or replace the service, it stops and asks for a version.

AWS deletes the history of the deployments together with the service, and with it the pause. So:

1. Switch both API workflows off. Runs that exist go on: cancel the waiting ones, and wait for the running ones and for ECS.

   ```
   gh workflow disable release-api.yml
   gh workflow disable rollback-api.yml
   ```

2. Find the last version that ran healthy. While the service exists, the version, image and health of its containers must fit the completed deployment:

   ```
   aws ecs describe-services --region us-east-1 --cluster rainy-day --services rainy-day-api \
     --query 'services[0].deployments[].[status, rolloutState, taskDefinition]' --output text
   aws ecs describe-tasks --region us-east-1 --cluster rainy-day --output text \
     --tasks $(aws ecs list-tasks --region us-east-1 --cluster rainy-day --service-name rainy-day-api --query 'taskArns[0]' --output text) \
     --query 'tasks[].[taskDefinitionArn, healthStatus, containers[0].image]'
   ```

   When the service is gone, look at the runs of both "Release the API" and "Roll back the API", and at your notes about runs on a computer. Take the version that was last seen running and healthy. That is not always the last run that passed: a run can fail after the switch, and then its end says what runs. A "Roll back the API" run that only showed the choices changed nothing. Do not take the newest version on AWS, because it may belong to a failed release. Stop if it is not certain.

3. Check that the version is active and that its image still exists:

   ```
   aws ecs describe-task-definition --region us-east-1 --task-definition rainy-day-api:12 \
     --query 'taskDefinition.status' --output text
   aws ecr describe-images --region us-east-1 --repository-name rainy-day-api \
     --image-ids imageTag=0123456789ab --query 'imageDetails[0].imageTags' --output text
   ```

4. Plan with it, and apply with the same option:

   ```
   terraform -chdir=infra plan -var api_task_definition=rainy-day-api:12
   ```

5. Leave both workflows off until `main` and the template on AWS are safe to release. Until then, check every web app change against the API that runs. Then switch them on, start one release by hand and look at both health addresses:

   ```
   gh workflow enable release-api.yml
   gh workflow enable rollback-api.yml
   gh workflow run release-api.yml --ref main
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
