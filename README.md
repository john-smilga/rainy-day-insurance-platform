# Rainy Day Insurance Platform

A multi-tenant insurance platform on AWS.

## Stack

- API: Express 5, TypeScript
- Web: React 19, Vite, Tailwind CSS v4
- Monorepo: pnpm workspaces, Turborepo

## Layout

```
apps/
  api/   Express server
  web/   React app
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

## Checks

```
pnpm typecheck
pnpm test
pnpm build
```
