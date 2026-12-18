# Rainy Day Insurance Platform

A multi-tenant insurance platform, and the infrastructure that builds, deploys and runs it on AWS.

Status: early. Right now this is an empty Express API and an empty React app in one monorepo. Nothing is deployed yet.

## Layout

```
apps/
  api/   Express server (TypeScript)
  web/   React app (Vite, TypeScript)
```

## Run it locally

Needs Node 22 and pnpm 12.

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
```
