# Rainy Day Insurance Platform

A multi-tenant insurance platform: a React web app and an Express API, running on AWS infrastructure that is defined entirely as code.

## How a request travels

The browser uses one address for everything. CloudFront serves the web app's files and passes API requests on, so the two share an origin and need no CORS.

```mermaid
flowchart TB
  browser([Browser]) -->|HTTPS| cloudfront[CloudFront]
  cloudfront -->|pages and assets| s3[(Private S3 bucket)]
  cloudfront -->|"/api/* and /health"| alb[Application Load Balancer]
  subgraph vpc ["VPC, two availability zones"]
    subgraph public ["Public subnets"]
      alb
      nat[NAT gateway]
    end
    subgraph private ["Private subnets"]
      api[Express API on ECS Fargate]
    end
    subgraph data ["Database subnets, no internet route"]
      production[(PostgreSQL)]
    end
    alb -->|port 4000| api
    api -->|outgoing HTTPS| nat
    api -->|"encrypted, port 5432"| production
  end
  nat --> ecr[(ECR)]
  nat --> logs[CloudWatch Logs]
  nat --> secrets[Secrets Manager]
```

The drawing shows production. Staging, at `staging.rainydayplatform.com`, is a copy with its own CloudFront distribution, bucket, container, database, roles and logs. Both use the same network, load balancer and image store. The load balancer tells them apart by the name in the request.

- The bucket is private. Only this CloudFront distribution can read it, with signed requests.
- The container accepts traffic from the load balancer's security group and from nothing else.
- The container runs in private subnets and has no public address. It reaches the internet only through the NAT gateway, to download its image, send logs and read the database password. Traffic to the database stays inside the network.
- Production and staging each have a PostgreSQL database on RDS. They are encrypted and have subnets of their own without a route to the internet. Each accepts connections only from the API of its own environment.
- No person and no file holds a database password. RDS makes it, keeps it in Secrets Manager and changes it every week. Each API has a role that may read only the current password of its own database, and asks for it whenever it opens a connection. It checks the certificate of the database server.
- `/health` says whether the API is alive, and `/api/health/database` whether it reaches its database. Only the first one decides whether a container is replaced, because a new container would not repair a database.
- The staging API names its environment in every answer, so a test notices if the staging site ever reaches the wrong API. Staging asks search engines not to list it.
- A small CloudFront function redirects `www` and returns the React app for page addresses.
- HTTPS certificates come from AWS Certificate Manager, and Route 53 holds the domain's records.
- The Terraform state is in a private, versioned S3 bucket with locking, so two Terraform runs cannot change AWS at the same time.

## How a release works

The API and the web app are released separately. When a change to one of them reaches `main`, GitHub Actions releases that commit to staging, tests the staging site and waits. After an approval, exactly the tested commit goes to production.

```mermaid
flowchart TB
  commit([Git commit]) -->|merged to main| staging[Release to staging]
  staging --> tests{"Tests of the staging site pass?"}
  tests -->|no| stop[Production stays as it is]
  tests -->|yes| approval{"Approved on GitHub?"}
  approval -->|no| stop
  approval -->|yes| guard{"Contains the live commit?"}
  guard -->|no| stop
  guard -->|yes| production[Release to production]
```

The two parts of a release look the same in both environments, except that only staging builds and uploads the API image:

```mermaid
flowchart TB
  api([API]) -->|signed token| role[API role, short-lived access]
  role --> image["Docker image, built for staging"]
  image --> ecr[(ECR)]
  template["Template from Terraform"] --> version[New task definition]
  ecr --> version
  version --> ecs[ECS service]
  ecs --> check{"Healthy?"}
  check -->|yes| live[New version takes over]
  check -->|no| back[Previous version stays]
  rollback["Rollback by hand, production only"] -->|earlier version| ecs

  web([Web app]) -->|signed token| webrole[Web app role, short-lived access]
  webrole --> build["Vite build, names its commit"]
  build --> assets[Hashed assets]
  assets --> page["index.html, last"]
  page --> verify[Compared with the build through CloudFront]
```

- No AWS key is stored on GitHub. Each run gets a token signed by GitHub, and AWS exchanges it for access that ends within an hour. Each app has one role per environment. A role accepts only its own workflow of this repository, on `main`, in the job of its own environment.
- GitHub starts a production job only after the approval, and AWS gives the production roles only to such a job.
- Production starts the image that staging has tested. Its role cannot upload one.
- Older code never replaces newer code. Production refuses a commit that does not contain the live one, also when an approval comes late or an old run is started again.
- Terraform keeps a template of the container's settings. A release copies it and fills in the image, so Terraform and the releases never compete over which version runs.
- API images are tagged with the commit and cannot be overwritten. ECS replaces the running version only once the new one is healthy, and goes back by itself if it is not.
- One command puts an earlier API version back live from its stored image, without a build. It picks the last version that worked from the history ECS keeps. After that, merges stop releasing the API to production until someone starts a release by hand, so the bad version cannot return by accident. The rollback has its own role, which can upload and register nothing.
- Assets have a hash in their name and are cached for a year. `index.html` is checked on every visit, so a new version shows up at once, and pages that are already open keep their older assets. A release can add assets but never replace one, and on production it replaces the page only if it is still the one it compared.

## What a pull request goes through

`main` changes only through a pull request, and only when three checks pass on GitHub.

```mermaid
flowchart TB
  pr([Pull request]) --> code["Code: lint, types, tests, build"]
  pr --> terraform["Terraform: format, validity, tests"]
  pr --> image["API image: build, start, health"]
  code --> gate{"All passed?"}
  terraform --> gate
  image --> gate
  gate -->|yes| merge[Can be merged]
  gate -->|no| blocked[Blocked]
```

- The checks have no access to AWS. The Terraform tests run against a mocked provider.
- The API image is built and started on ARM, like the container on AWS. It first runs without a database and then has to reach a real PostgreSQL.

## Tech

- Web: React 19, Vite, Tailwind CSS v4
- API: Node 22, Express 5
- Database: PostgreSQL 18 on RDS, and in Docker for local development
- Language: TypeScript in strict mode
- Infrastructure: Terraform, CloudFront, S3, Application Load Balancer, NAT gateway, ECS on Fargate (ARM), ECR, RDS, Secrets Manager, Route 53, Certificate Manager, CloudWatch
- Linting: ESLint with typescript-eslint and the React hooks rules
- Checks and releases: GitHub Actions, signed in to AWS with OpenID Connect
- Tests: Vitest, Supertest, Node's test runner, Terraform tests with a mocked provider
- Monorepo: pnpm workspaces, Turborepo

## Layout

```
apps/
  api/            Express server
  web/            React app
packages/
  eslint-config/  Lint rules for the whole repository
infra/            Terraform: production and staging, with network, APIs, databases, load balancer, sites, DNS, release roles
  scripts/        Release scripts
  state/          Terraform: the bucket that holds the state
tests/            Checks of a running site, used on staging after each release
```
