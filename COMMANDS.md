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

The API starts without a database too, and then says "unavailable" there. With Docker running, this starts a local PostgreSQL, waits until it answers and brings its tables up to date. `pnpm db:stop` stops it and keeps its data:

```
pnpm db:start
```

It is at `127.0.0.1:5433`, database `rainy_day`. The API signs in as `rainy_day_api`, who can read rows and write only some of them, and the migrations and the seed as `rainy_day`. Each password is the name of its user. This fills the tables with made-up insurance companies, policies and claims, which the start page shows, with their history. It empties them first. The second line makes half a million policies, to try out slow queries:

```
pnpm db:seed
POLICIES_PER_TENANT=100000 pnpm db:seed
```

To use another local one, set both `DATABASE_URL` and `MAIN_DATABASE_URL`: the migrations and the seed refuse to run when only one of them is set. To start over with an empty database, which deletes the local data:

```
docker compose down --volumes
pnpm db:start
```

A local database whose tables are older than the migrations needs this once, because Drizzle does not know its tables.

## Sign in

On a computer there is no Cognito. The sign-in page takes any of the made-up people, all with the password `local`. In the first company: `jordan@example.com` (claims manager), `avery@example.com` (claims handler), `morgan@example.com` (adjuster) and `quinn@example.com` (organisation admin). In the second: `riley@example.com` (claims manager), `taylor@example.com` (claims handler), `casey@example.com` (adjuster) and `drew@example.com` (organisation admin). The API offers this only with `NODE_ENV` unset or `development`, and never on AWS.

On staging and production, the same eight made-up people can sign in. Each environment has its own passwords. This copies the password of one of them to the clipboard without showing it. Change `staging` and `jordan` as needed:

```
aws secretsmanager get-secret-value --region us-east-1 --query SecretString --output text --secret-id "$(aws secretsmanager list-secrets --region us-east-1 --filters Key=name,Values=rainy-day-sign-in-staging-jordan- --query 'SecretList[0].ARN' --output text)" | pbcopy
```

A preview has no sign-in.

## Change the tables

1. Change `apps/api/src/schema.ts`.
2. Write the migration, then read the new file in `apps/api/migrations`:

   ```
   pnpm db:generate
   ```

3. Run it on the local database:

   ```
   pnpm db:migrate
   ```

4. Commit both. The release runs it on staging and, after the approval, on production.

The API that runs at that moment has to work with the tables before and after. So a migration adds things, and removes something only when no released version reads it any more. A file on `main` is never changed, because the databases have run it. A new one corrects it.

When a migration fails in a release, the old API keeps running. The missing files run in one transaction, so either all of them count or none. The next release finishes what is missing. The log of the environment says why, as a PostgreSQL code:

```
aws logs tail /ecs/rainy-day-api-staging --region us-east-1 --since 15m --filter-pattern '"migration"'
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

## The environments on GitHub

`.github/environments` holds the settings of `staging` and `production`: both take only `main`, and production waits for an approval that administrators cannot skip. GitHub would make a missing environment by itself, without any protection, so create them before the workflows use them. This asks for the approval of the account that is signed in:

```
jq --argjson id "$(gh api user --jq .id)" '.reviewers[0].id = $id' .github/environments/production.json |
  gh api repos/{owner}/{repo}/environments/production --method PUT --input -
gh api repos/{owner}/{repo}/environments/staging --method PUT --input .github/environments/staging.json
gh api repos/{owner}/{repo}/environments/preview --method PUT --input .github/environments/preview.json
for name in staging production; do
  gh api repos/{owner}/{repo}/environments/$name/deployment-branch-policies --method POST -f name=main -f type=branch
done
```

Then read them back. Each environment must say `admins may skip: false`, and below it exactly `main (branch)`. Production must also show the id of the account that approves, which is the last line, and nobody else:

```
for name in staging production; do
  gh api repos/{owner}/{repo}/environments/$name \
    --jq '[.name, "admins may skip: \(.can_admins_bypass)", ([.protection_rules[].reviewers[]?.reviewer.id | "reviewer \(.)"] | join(", "))] | join("  ")'
  gh api repos/{owner}/{repo}/environments/$name/deployment-branch-policies --jq '[.branch_policies[] | "\(.name) (\(.type))"] | join(", ")'
done
gh api user --jq '"reviewer \(.id)"'
```

`preview` is for pull requests. It takes every branch, because a preview is made before the merge. Its role on AWS reaches only the previews.

If administrators may skip the rules, switch off "Allow administrators to bypass" in the repository settings under Environments.

## When GitHub Actions is down

When a change cannot wait, switch the rules for `main` off in the repository settings under Rules, and on again afterwards.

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

While everything is built, the plan shows no changes. `infra/state` also needs the file with the address, see "The address for the alerts".

## Build and destroy everything on AWS

```
pnpm aws:up
pnpm aws:down
```

Both need Docker, the GitHub program, Pulumi (`brew install pulumi`) and an AWS CLI that is signed in. Terraform shows what it will do and asks for a `yes`, twice for `aws:up`. With `--yes` at the end nothing is asked.

- `aws:up` takes the newest `main`. It builds both environments, fills both databases with made-up data, uploads the web app and checks both sites.
- `aws:down` removes the previews of pull requests first, then both environments with everything in their databases. The state, the zone of the domain, the images and the address for the alerts stay.

When one of them fails, fix the cause and run the same command again. If `aws:up` fails a second time, run `aws:down` first. While everything is destroyed, a merge starts a release that fails. That does no harm: the next `aws:up` takes the newest `main`.

Right after `aws:up`, a computer that asked for a name in between can remember for some minutes that it did not exist.

## The preview of a pull request

Opening a pull request makes its preview, and every commit updates it. The address is on the page of the pull request. Nothing is made while staging does not exist: after `aws:up`, start the job "Make the preview" again on the Actions page, or push a commit.

To test its site from a computer:

```
SITE=pr-<number> node --test tests/site.test.mjs
```

Closing the pull request removes it. A pull request that had a conflict with `main` when it closed is cleaned up once a day, or at once with `gh workflow run preview.yml --ref main`. When a removal failed, start it again on the Actions page, or:

```
node infra/scripts/cli.mjs preview-remove <number>
```

## First setup on AWS

Only for an empty AWS account.

1. The name of a bucket is unique in all of AWS, so another account needs another one in `infra/state/main.tf`, in both backends, in `infra/previews.tf` and in `infra/scripts/preview.mjs`.
2. Put the address for the alerts into `infra/state/terraform.tfvars`, see "The address for the alerts".
3. The bucket cannot hold its own state before it exists. Move `infra/state/backend.tf` out of the folder, then:

   ```
   terraform -chdir=infra/state init
   terraform -chdir=infra/state apply -var 'cost_tags=[]'
   ```

   AWS does not know the tags of the cost yet. Open Cost Explorer once in the Billing console, because only then does its API answer; its numbers come within a day. After the first `pnpm aws:up` and a day of waiting, apply `infra/state` once more without `-var`.

4. Wait 15 minutes, because versioning was just turned on. Put `backend.tf` back and move the state into the bucket:

   ```
   terraform -chdir=infra/state init -migrate-state
   terraform -chdir=infra init
   ```

5. Set the name servers where the domain is registered, and wait until `dig +short NS rainydayplatform.com` shows them:

   ```
   terraform -chdir=infra/state output name_servers
   ```

6. Create the environments on GitHub, see "The environments on GitHub". GitHub also needs the number of the AWS account to find its roles. The number gives no access, but it stays out of the public logs this way:

   ```
   aws sts get-caller-identity --query Account --output text | gh secret set AWS_ACCOUNT_ID
   ```

7. `pnpm aws:up`

## Release

Merging a pull request that changes the API or the web app starts its release. The runs are on the Actions page under "Release the API" and "Release the web app". Each one:

1. releases the newest `main` to staging,
2. tests https://staging.rainydayplatform.com,
3. waits for an approval,
4. releases exactly the tested commit to production.

To start one by hand, for example after a Terraform apply that changed the template in `infra/ecs.tf`:

```
gh workflow run release-api.yml --ref main
gh workflow run release-web.yml --ref main
```

### Approve or reject

Open the run on the Actions page and choose "Review deployments". The name of the waiting job shows the commit. Before approving:

- Look at staging. It may already have a newer version of the other app than production does. So check that the change works with the version of the other app that production runs now.
- When it needs an earlier release that still waits, approve that one first and check that it worked.

Reject a release that should not go live. An older release that waits can hold up the newer one, so reject it too when the newer one replaces it. Approving releases in the wrong order does no harm: production refuses a commit that does not contain the live one.

### When a release fails

- On staging: production is not touched. Fix it in a new pull request. The site tests name what is wrong. They also run from a computer:

  ```
  SITE=staging node --test tests/site.test.mjs
  SITE=production node --test tests/site.test.mjs
  ```

- On production: the run says which version runs. Start a new run instead of retrying the production job, which refuses to run without staging in the same attempt.
- "The template of production changed": settings were applied while the release waited. Start a new run.

ECS goes back by itself only when its own deployment fails. When only a public address gives no healthy answer, the new version stays live. After a run that took too long, ECS may still be working. So before the next release or Terraform apply, wait until ECS has finished and look at what runs. For staging, the service is `rainy-day-api-staging`:

```
aws ecs describe-services --region us-east-1 --cluster rainy-day --services rainy-day-api \
  --query 'services[0].deployments[].[status, rolloutState, taskDefinition]' --output text
```

### When GitHub is down

Staging can be released from a computer, with the newest `main` checked out. The API refuses any other commit, and points to the workflow:

```
pnpm api:release staging
pnpm web:deploy staging
```

A release to production from a computer skips the approval on GitHub. It is for emergencies, needs a yes for that exact commit, and takes only the newest `main`:

```
pnpm api:release production --without-staging
pnpm web:deploy production --without-staging
```

The web app needs an AWS CLI that can replace a file on a condition. An older one stops before it uploads anything, so keep it up to date.

Release the same commit to staging first and run the site tests. The API needs that anyway, because only a release to staging builds its image. If the image cannot be built, stop.

Never run a release, or a Terraform apply, while a release is running anywhere.

### After Terraform has replaced a bucket

Tell GitHub its new name. A new production bucket has no page yet, so its first upload comes from a computer:

```
terraform -chdir=infra output -raw web_bucket | gh variable set WEB_BUCKET --env production
terraform -chdir=infra output -raw web_bucket_staging | gh variable set WEB_BUCKET --env staging
```

## Go back to an earlier API version

Use this when the live version works badly and a fix takes too long. It is for production only: on staging, the next merge repairs things. Nothing is built: ECS starts an image that is already on AWS.

1. Look at all API and web releases that run or wait:

   ```
   for run_status in in_progress queued pending waiting requested; do
     gh run list --workflow release-api.yml --status $run_status
     gh run list --workflow release-web.yml --status $run_status
   done
   ```

   Reject every API release that waits for an approval. Cancel a waiting API release that a person started (`gh run cancel <id>`), because it would release the bad change again. Wait for one that a person started and that runs. One that a merge started and that is still building stops by itself.

2. See what runs and where you can go. This changes nothing:

   ```
   pnpm api:rollback
   ```

3. Check that the live web app works with that older API. First ask the live page for its commit:

   ```
   curl -fsS https://rainydayplatform.com/ | grep -o '<meta name="commit"[^>]*>'
   ```

   A page from before the page named its commit shows nothing. Then this suggests a commit, from the newest run whose log shows an upload to production. It leaves out uploads to staging:

   ```
   for web_run in $(gh run list --workflow release-web.yml --json databaseId,startedAt --jq 'sort_by(.startedAt) | reverse | .[].databaseId'); do
     gh run view $web_run --log | grep -v "^Staging" | grep -E "Uploaded the build of|unknown whether the page" && break
   done
   ```

   That log is only a hint. So build the commit in a folder of its own and compare it with the live page:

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

   The web releases from step 1 may go live too. Wait for one that is releasing to production and compare again. Reject a waiting one that needs the newer API. From now until ECS has finished, do not merge or release a web app change that needs the newer API. Compare again when the live web app changes.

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

### Filling a database after going back

Every change also writes an event, since the migration `0018_event_outbox`. Fill a database only with an image of an API from that migration on, as `pnpm aws:up` does with the newest `main`. A fill by an older image knows nothing of the events: nothing fails, but it leaves the old events in place and turns its own made-up history into new ones. The next fill with a newer image empties them again.

### The pause

After going back, merges still release the API to staging, but no longer to production. Their production jobs fail and say why. The web app is still released, so check every change to it against the API that runs on production before approving it.

To go on, get the fix into `main`. If it changes the template in `infra/ecs.tf`, wait until no release is running, then plan and apply it, because releases copy the template that is on AWS. Then start one release by hand and approve it:

```
gh workflow run release-api.yml --ref main
```

From then on merges release again. An old run cannot end the pause: production refuses a retry that did not go through staging again.

## What each environment costs

```
pnpm aws:environments
```

It lists production, staging and every preview with the time it was made and what it cost this month, then what is shared and the sum. AWS counts the cost a day or more late. It only reads, and asks Cost Explorer once. AWS charges each such question.

Every part that costs money carries the tag `Environment`, the parts of a preview also `PullRequest`, and AWS splits the bill by the tags that `cost_tags` in `infra/state/main.tf` lists. A key can be switched on only after AWS has seen it on a resource, which can take a day. Until `PullRequest` is in the list, all previews share one line. When AWS shows it here, add it to the list and apply `infra/state`:

```
aws ce list-cost-allocation-tags --region us-east-1 --tag-keys PullRequest --query 'CostAllocationTags[].Status'
```

## See how it is doing

The addresses of both dashboards:

```
terraform -chdir=infra output dashboards
```

To find one request, take the id from the header `X-Request-Id` of its answer. For staging and the previews, use the log `/ecs/rainy-day-api-staging`:

```
curl -sI https://rainydayplatform.com/api/hello | grep -i x-request-id
aws logs tail /ecs/rainy-day-api --region us-east-1 --since 15m --filter-pattern '"<id>"'
```

## The address for the alerts

It belongs to `infra/state`, so it outlives `pnpm aws:down`. An account that was set up before the alerts existed needs this once, before the next plan of `infra` or `pnpm aws:up`.

1. Write the address into `infra/state/terraform.tfvars`, which git ignores:

   ```
   alert_email = "somebody@example.com"
   ```

2. Look at the plan, then apply it:

   ```
   terraform -chdir=infra/state apply
   ```

3. Open the link in the mail that AWS sends. No alert comes before that.

## When an alert comes

Production sends a mail when an alarm starts, and none when it is over. Which ones are on now:

```
aws cloudwatch describe-alarms --region us-east-1 --state-value ALARM --query 'MetricAlarms[].[AlarmName, StateReason]'
```

Trouble with the database has its own section, below.

### The API fails too often

More than 7.2 of 100 requests ended in a server error within an hour. First see who answered with the errors, the load balancer (`ELB`) or the API (`Target`):

```
balancer=$(aws elbv2 describe-load-balancers --region us-east-1 --names rainy-day-api --query 'LoadBalancers[0].LoadBalancerArn' --output text)
for who in ELB Target; do
  aws cloudwatch get-metric-statistics --region us-east-1 --namespace AWS/ApplicationELB --metric-name "HTTPCode_${who}_5XX_Count" \
    --dimensions "Name=LoadBalancer,Value=${balancer#*loadbalancer/}" --statistics Sum --period 3600 \
    --start-time "$(date -u -v-3H +%Y-%m-%dT%H:%M:%SZ)" --end-time "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --query '[Label, sort_by(Datapoints, &Timestamp)[].[Timestamp, Sum]]'
done
```

- `Target`: the API answered with the error. "Newest errors" on the dashboard names the routes.
- `ELB`: the load balancer got no usable answer from a container, so the API may have no line about it. Look at the events of ECS, see "No healthy container", and at the last lines of the log.

When it began with a release, go back to the version before, see "Go back to an earlier API version".

### No healthy container

The API is down. ECS says why it cannot keep a container:

```
aws ecs describe-services --region us-east-1 --cluster rainy-day --services rainy-day-api --query 'services[0].events[:5].message'
```

### The API is slow

Compare the response time on the dashboard with the processor of the container and of the database. "Slowest routes" shows where the time goes.

### The database disk is nearly full

RDS makes a disk bigger while the database runs, and never smaller. Terraform leaves such a change to the weekly maintenance, which can be too late. So:

1. See what else waits for the maintenance, because step 2 does that at once too:

   ```
   aws rds describe-db-instances --region us-east-1 --db-instance-identifier rainy-day-production --query 'DBInstances[0].[AllocatedStorage, PendingModifiedValues]'
   ```

2. Make the disk of production bigger, here 30 GB:

   ```
   aws rds modify-db-instance --region us-east-1 --db-instance-identifier rainy-day-production --allocated-storage 30 --apply-immediately
   ```

3. Give production the same size in `infra/database.tf` and its test. Staging keeps its own.

### Try it

This sets an alarm by hand. One mail comes, and its next reading sets the alarm back:

```
aws cloudwatch set-alarm-state --region us-east-1 --alarm-name rainy-day-production-slow --state-value ALARM --state-reason "A test"
```

## When the API does not reach its database

`https://rainydayplatform.com/api/health/database` answers "unavailable". The site itself stays up. For staging, use `staging.rainydayplatform.com`, the log `/ecs/rainy-day-api-staging` and the database `rainy-day-staging`. Look for the reason in the log, which names only a code:

```
aws logs tail /ecs/rainy-day-api --region us-east-1 --since 15m --filter-pattern '"database error"'
```

- `28P01`: PostgreSQL refused the password, or the user of the API does not exist yet. The migrations make it.
- `AccessDeniedException` or `ResourceNotFoundException`: the API may not read the secret, or its version names an old one. Plan with Terraform, then release the API by hand.
- `ETIMEDOUT`, `ECONNREFUSED` or `Error`: the database does not answer.

The state of the database and of its secret:

```
aws rds describe-db-instances --region us-east-1 --db-instance-identifier rainy-day-production \
  --query 'DBInstances[0].[DBInstanceStatus, MasterUserSecret.SecretStatus, PendingModifiedValues]'
```

## Create the API's service again

Terraform never changes the version of a service that exists. When a plan has to create or replace the service, it stops and asks for a version.

For staging, no release may run meanwhile. Take the version from the newest staging job that passed: its log ends with "The API is live on staging: rainy-day-api-staging:12". Do not take the newest version on AWS, because it may have failed or never have run. Check it as in step 3, then plan and apply with the same option:

```
terraform -chdir=infra plan -var 'api_task_definitions={ staging = "rainy-day-api-staging:12" }'
```

For production, AWS deletes the history of the deployments together with the service, and with it the pause. So:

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
   terraform -chdir=infra plan -var 'api_task_definitions={ production = "rainy-day-api:12" }'
   ```

5. Leave both workflows off until `main` and the template on AWS are safe to release. Until then, check every web app change against the API that runs. Then switch them on, start one release by hand and look at both health addresses:

   ```
   gh workflow enable release-api.yml
   gh workflow enable rollback-api.yml
   gh workflow run release-api.yml --ref main
   ```
