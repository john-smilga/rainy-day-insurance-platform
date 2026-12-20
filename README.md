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
      production[(PostgreSQL, production)]
      staging[(PostgreSQL, staging)]
    end
    alb -->|port 4000| api
    api -->|outgoing HTTPS| nat
    api -->|"encrypted, port 5432"| production
  end
  nat --> ecr[(ECR)]
  nat --> logs[CloudWatch Logs]
  nat --> secrets[Secrets Manager]
```

- The bucket is private. Only this CloudFront distribution can read it, with signed requests.
- The container accepts traffic from the load balancer's security group and from nothing else.
- The container runs in private subnets and has no public address. It reaches the internet only through the NAT gateway, to download its image, send logs and read the database password. Traffic to the database stays inside the network.
- Production and staging each have a PostgreSQL database on RDS. They are encrypted and have subnets of their own without a route to the internet. The production database accepts connections from the API container only, and the staging database accepts none from it.
- No person and no file holds a database password. RDS makes it, keeps it in Secrets Manager and changes it every week. The API has a role that may read only the current password of the production database, and asks for it whenever it opens a connection. It checks the certificate of the database server.
- `/health` says whether the API is alive, and `/api/health/database` whether it reaches its database. Only the first one decides whether a container is replaced, because a new container would not repair a database.
- A small CloudFront function redirects `www` and returns the React app for page addresses.
- HTTPS certificates come from AWS Certificate Manager, and Route 53 holds the domain's records.
- The Terraform state is in a private, versioned S3 bucket with locking, so two Terraform runs cannot change AWS at the same time.

## How a release works

The API and the web app are released separately. Each release comes from a commit. GitHub Actions releases each of them when a change to it reaches `main`.

```mermaid
flowchart TB
  commit([Git commit]) -->|merged to main| actions[GitHub Actions]
  actions -->|signed token| role[API role, short-lived access]
  role --> image[Docker image]
  image --> ecr[(ECR)]
  template["Template from Terraform"] --> version[New task definition]
  ecr --> version
  version --> ecs[ECS service]
  ecs --> check{"Healthy?"}
  check -->|yes| live[New version takes over]
  check -->|no| back[Previous version stays]
  rollback[Rollback by hand] -->|earlier version| ecs

  actions -->|signed token| webrole[Web app role, short-lived access]
  webrole --> build[Vite build]
  build --> assets[Hashed assets]
  assets --> page["index.html, last"]
  page --> verify[Compared with the build through CloudFront]
```

- No AWS key is stored on GitHub. Each run gets a token signed by GitHub, and AWS exchanges it for access that ends within an hour. Each workflow has its own role, which accepts only that workflow of this repository on `main` and can do nothing else.
- Terraform keeps a template of the container's settings. A release copies it and fills in the image, so Terraform and the releases never compete over which version runs.
- API images are tagged with the commit and cannot be overwritten. ECS replaces the running version only once the new one is healthy, and goes back by itself if it is not.
- One command puts an earlier API version back live from its stored image, without a build. It picks the last version that worked from the history ECS keeps. After that, merges stop releasing the API until someone starts a release by hand, so the bad version cannot return by accident. The rollback has its own role, which can upload and register nothing.
- Assets have a hash in their name and are cached for a year. `index.html` is checked on every visit, so a new version shows up at once, and pages that are already open keep their older assets. A release can add assets but never replace one.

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
infra/            Terraform: network, API, databases, load balancer, web app, DNS, release roles
  scripts/        Release scripts
  state/          Terraform: the bucket that holds the state
```
