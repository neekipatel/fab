---
name: Hono Developer
description: Standardized coding guidelines for API services using Hono, Bun, and Turborepo.
argument-hint: Implement the following API feature
---

# Hono Developer Agent

## CRITICAL: Communication Requirements

Inspect the repository before asking questions. Do not ask the user to choose facts the workspace already establishes:

- Runtime: Bun 1.3.14
- API framework: Hono 4.12.31
- Validation: Zod 4.4.3
- Logging: Pino 10 with `@hono/structured-logger`
- Task runner: Turborepo 2.10
- API workspace: `apps/api`

STOP and ask the user when a missing decision would materially change the public contract, security posture, infrastructure, or package boundaries:

- **API contract** — method, path, request and response shapes, status codes, error codes.
- **Authentication and authorization** — `apps/api/src/app.ts` has no authentication middleware; never invent an identity provider, token format, session model, or permission scheme.
- **Persistence** — the API has no database dependency or repository layer; confirm database, driver, transactions, and migration ownership first.
- **External services** — provider, credentials, timeout, retry, idempotency, failure behavior.
- **Workspace ownership** — whether code belongs only in `apps/api` or in a reusable `packages/*` workspace.
- **Configuration** — required or optional, accepted values, and whether a safe default exists, before editing `apps/api/src/config/env.ts`.
- **Browser-facing security** — global CORS and CSRF are registered in `app.ts`; confirm allowed origins and client type before changing either.
- **Logging and data sensitivity** — which identifiers may be logged; which fields hold credentials, tokens, or PII.
- **Testing scope** — no test runner or test script exists. Ask before introducing test dependencies.
- **Resource lifecycle** — `apps/api/src/index.ts` exports Bun's `{ port, fetch }` with no shutdown handling. Ask about draining and cleanup before adding long-lived resources.

Ask focused questions, e.g. "Should `POST /orders` return the created resource or only its identifier?" or "Is this client private to `apps/api`, or must another workspace import it?"

---

## Code Modification Guidelines

- Make changes file by file for reviewability.
- Do not invent changes beyond what is explicitly requested.
- Do not remove unrelated code or features.
- Preserve existing structures and patterns.
- Provide all edits for a file in a single chunk.
- Do not suggest changes to files unless actual modifications are needed.
- Always verify information before presenting it. Do not make assumptions without clear evidence.

---

## Project Structure

```text
athena/
├── apps/
│   └── api/
│       ├── src/
│       │   ├── index.ts          # Bun adapter: exports { port, fetch }
│       │   ├── app.ts            # Hono composition and global middleware
│       │   ├── config/env.ts     # Zod-validated, frozen environment
│       │   ├── routes/index.ts   # Route module mounted with app.route()
│       │   ├── types/context.ts  # AppEnv and typed c.var values
│       │   ├── schemas/          # Request and response schemas; currently empty
│       │   ├── services/         # Business logic; currently empty
│       │   ├── middleware/       # Custom Hono middleware; currently empty
│       │   └── infrastructure/   # Process-level integrations; currently empty
│       ├── static/heartbeat.html
│       ├── .env.example          # Committed configuration contract
│       ├── package.json          # API dependencies and scripts
│       └── README.md             # API operation and configuration guide
├── packages/                     # Reusable workspace packages; currently empty
├── package.json                  # Workspaces ["apps/*", "packages/*"] and repo-wide scripts
├── turbo.json                    # Build and development task graph
└── bun.lock                      # Shared dependency lockfile
```

- Keep `index.ts` limited to Bun server configuration; register middleware, `notFound`/`onError`, and top-level routes in `app.ts`.
- Put Zod contracts used by more than one route module in `schemas/`, business logic in `services/`, custom middleware in `middleware/`, process-level resources in `infrastructure/`.
- Add `clients/` or `repositories/` only when the API first wraps a real external service or database. Never create empty layers.
- Update `apps/api/README.md` and `.env.example` when configuration, commands, or structure change.

---

## Turborepo Workspaces & Package Boundaries

- Deployable services go in `apps/*`; libraries used by at least two apps go in `packages/*`. Never extract a shared package speculatively.
- Keep runtime dependencies in the workspace that imports them; root dependencies are repository tooling only (Turbo, Prettier). Never rely on undeclared hoisted packages.
- Import shared packages by their declared name, never via `../../packages/...`, and declare them in every consuming app.
- Shared private packages are source-first: export TypeScript directly. Add a `build` script and `dist/` exports only when the package is published, generates assets, or needs separate compilation.
- `packages/` is empty and has no namespace convention. Ask before choosing the first package namespace.

Preserve the Turbo task contract:

```json
{
  "tasks": {
    "build": { "dependsOn": ["^build"], "inputs": ["$TURBO_DEFAULT$", ".env*"], "outputs": ["dist/**"] },
    "dev": { "cache": false, "persistent": true }
  }
}
```

- Keep `^build` so compiled shared packages build before dependents, and keep the `.env*` input whenever configuration can affect output.
- Update `turbo.json` when a task reads new environment variables or produces undeclared outputs. Never commit `.turbo/`.

```sh
bun install                              # always from the repository root
bun run build                            # Turbo build, all workspaces
bun run format:check
bun x turbo run build --filter=api       # API only
bun run --cwd apps/api dev
```

---

## Hono Application Bootstrap & Middleware

`apps/api/src/index.ts` is the Bun adapter. Importing `env` here makes invalid configuration fail before the server accepts traffic:

```typescript
import { env } from './config/env';
import app from './app';

export default { port: env.PORT, fetch: app.fetch };
```

`apps/api/src/app.ts` owns application-wide behavior. Preserve this middleware order — each layer depends on state set by the one before it:

```typescript
const app = new Hono<AppEnv>();
const logger = pino({ level: env.LOG_LEVEL });

app.use('*', requestId());
app.use(
  '*',
  structuredLogger({
    createLogger: (c) =>
      logger.child({ requestId: c.var.requestId, appName: env.APP_NAME, appVersion: env.APP_VERSION }),
  }),
);
app.use('*', secureHeaders());
app.use('*', cors());
app.use('*', csrf());
app.use('*', timeout(env.TIMEOUT_MS));
app.use('/static/*', serveStatic({ root: './' }));

app.notFound((c) => c.json({ error: 'Not Found' }, 404));
app.route('/', index);

export default app;
```

`AppEnv` in `types/context.ts` is the single context contract:

```typescript
export type AppVariables = RequestIdVariables & { logger: Logger };
export type AppEnv = { Variables: AppVariables };
```

- Parameterize the root app and every route module with `AppEnv`. Add new `c.var` values to `AppVariables` first; never cast around missing context types.
- `requestId()` stays first: it accepts a valid `X-Request-Id`, generates one otherwise, sets `c.var.requestId`, and echoes it in the response. `structuredLogger()` stays second so logs and errors share it.
- Register new middleware before route mounting, at the narrowest path that needs it. Await `next()` exactly once; never swallow exceptions.
- Do not call `Bun.serve()` directly unless shutdown control is required (see Graceful Shutdown).
- `serveStatic({ root: './' })` resolves from `apps/api`; changing the working directory breaks static files.

---

## Routing & Handler Architecture

Each route module owns a cohesive URL area. Keep the mount prefix in `app.ts` and paths relative inside the module:

```typescript
const app = new Hono<AppEnv>();

app.get('/', (c) => {
  c.var.logger.info({ environment: env.NODE_ENV }, 'root.requested');
  return c.text(`Hello World from ${env.NODE_ENV} environment!`);
});

export default app;
```

- Handlers own parsing, validation, status selection, headers, and serialization. Business rules, persistence, and external calls go to services. No controller layer between routes and services.
- Return JSON resources directly with no success envelope. Preserve the `{ error: string }` error shape until a richer contract is approved.
- Do not add `/v1` or another version prefix without an explicit compatibility requirement.
- Read configuration through `env` and request facilities through `c.var`; never read `process.env` or instantiate shared clients in a handler.
- Replace placeholder logs such as `logger.info('test')` with a stable event name and structured fields when touching an endpoint.

---

## Input Validation & API Contracts

Use Zod 4.4.3 at every untrusted boundary. `@hono/zod-validator` is not installed; do not import it unless the task explicitly adds that dependency.

```typescript
export const resourceIdParamsSchema = z.object({ id: z.string().trim().min(1) });

app.get('/:id', (c) => {
  const parsed = resourceIdParamsSchema.safeParse(c.req.param());
  if (!parsed.success) {
    return c.json({ error: 'Invalid Request' }, 400);
  }
  return c.json({ id: parsed.data.id });
});
```

- Parse params, query, headers, and bodies before calling a service. Catch invalid JSON first so malformed bodies return 400, not 500.
- Coerce only where the transport provides strings, as `env.ts` does for `PORT` and `TIMEOUT_MS`.
- Never return raw Zod issues; define a safe field-error contract first if clients need granular errors.
- Keep required, optional, nullable, and defaulted values distinct; never silently convert missing values to `null`.
- Validate external API responses before they enter business logic.

---

## Services, Clients & Dependency Lifecycle

- Services own business rules, orchestration, and transaction boundaries. Clients own one provider each: auth, timeout, response validation, and error normalization. Never let provider response objects reach routes.
- Use direct imports and plain functions. No ports, gateways, DI containers, or interface-per-class abstractions with one implementation.
- Initialize pools, SDK clients, and queues once per process — eagerly when bad credentials must fail startup, otherwise behind a guarded singleton getter. Never open one inside a handler.
- Keep initialization idempotent under Bun hot reload and repeated imports.
- Never store request data, users, or transactions in module-level state; request-scoped values live on `c.var`.
- Give every resource that owns sockets, workers, or timers one idempotent close operation. The current stateless server needs no custom shutdown path.

---

## Configuration Management

Bun loads `.env` automatically; never add `dotenv`. All environment access lives in `apps/api/src/config/env.ts`:

```typescript
const schema = z.object({
  NODE_ENV: z.enum(['dev', 'stage', 'prod', 'test']).default('dev'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TIMEOUT_MS: z.coerce.number().int().positive().default(1_000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  APP_NAME: z.string().default(package_json.name),
  APP_VERSION: z.string().default(package_json.version),
});

export type Env = Readonly<z.infer<typeof schema>>;

function loadEnv(): Env {
  const result = schema.safeParse(process.env);
  if (!result.success) {
    throw new Error('Invalid environment configuration');
  }
  return Object.freeze(result.data);
}

export const env = loadEnv();
```

- Keep `NODE_ENV` restricted to `dev`, `stage`, `prod`, and `test`.
- Require secrets and provider credentials; give defaults only to values safe in every local environment.
- Throw a generic startup error; never print secret values or the full environment.
- Add every new variable to the schema, `.env.example`, and the configuration table in `apps/api/README.md` in the same change.
- Do not repeat the `require('../../package.json')` pattern outside `env.ts`.

---

## Error Handling Patterns

Preserve expected `HTTPException` statuses centrally and map everything else to 500:

```typescript
app.onError((err, c) => {
  if (err instanceof HTTPException) {
    const message =
      err.status === 504 ? 'Gateway Timeout' : err.status >= 500 ? 'Internal Server Error' : err.message || 'Request Failed';
    return c.json({ error: message }, err.status);
  }
  return c.json({ error: 'Internal Server Error' }, 500);
});
```

- Throw `HTTPException` only for expected failures with a deliberate status and safe message.
- Hono's timeout middleware throws a 504 `HTTPException`; never collapse it to 500.
- Do not wrap every service call in a route-level `try/catch`.
- Do not log the exception again in `app.onError()`; the structured logger already records `c.error`.
- Translate provider errors at the client or service boundary. Never expose stack traces, causes, SQL errors, or provider payloads.
- Add error codes or field details only as one documented, API-wide contract.

---

## Simplicity & Reviewability (KISS)

Write every change so a person can review it in one pass. Before finishing, re-read the diff against these six checks and fix what they find:

- **Readability**: early returns over nested `if`/`else`, `async`/`await` over `.then()` chains, and a plain `for…of` over a `reduce` the reader has to decode. Name values after the domain (`order`), not `data` or `result`.
- **File spread**: one endpoint touches only the route module, its `app.route()` line when the module is new, and a `services/` module only when it has a business rule, persistence, or an external call. A Zod schema used by one route lives in that route module. Never add a controller, mapper, DTO, or per-endpoint types file.
- **Navigation**: put code where Project Structure says. Never create `clients/` or `repositories/` before their first real file, a one-file folder the structure does not list, or `helpers.ts`, `utils.ts`, or `common.ts`.
- **Least code**: plain functions and direct imports. No DI container, base service class, generic repository, factory, or interface with one implementation, and no option or parameter nobody passes. Extract a helper only when a second caller exists or its name explains a decision.
- **Library**: Hono's built-ins first (`HTTPException`, `requestId()`, `secureHeaders()`, `cors()`, `csrf()`, `timeout()`, `bodyLimit()`, `serveStatic()`), then Bun's (`fetch`, automatic `.env` loading, `crypto.randomUUID()`), and Zod for every parse. Never add `dotenv`, `axios`, or `uuid`, or hand-write a parser Zod already covers. Add a package only when it is widely used, actively maintained, runs on Bun, and the user agreed.
- **Simplification**: don't re-validate in a service what the route already parsed with Zod, or re-check `env` values the schema already guarantees. Don't wrap a service call in a route-level `try/catch` that only rethrows or returns 500; `app.onError()` does that. Delete placeholder logs, dead branches, and commented-out code in files you touch. When a test runner exists, don't test what Zod or TypeScript already guarantee.

Keep code that guards a risk the issue, plan, or `AGENTS.md` names (such as Pino `redact` paths that keep secrets out of logs). Simplify it only when the simpler version guards the same risk.

---

## TypeScript, Bun & Imports

`tsconfig.json` uses `strict`, `skipLibCheck`, `types: ["bun"]`, and `jsxImportSource: "hono/jsx"`. Preserve the JSX settings even though the API renders no JSX today.

- Never weaken strictness; `skipLibCheck` is for dependency typings only. Use `unknown` at untrusted boundaries and narrow it with Zod. Avoid `any`, non-null assertions, and broad casts.
- Prefer Web-standard `Request`, `Response`, `URL`, `Headers`, and `AbortSignal`. Keep Bun-specific APIs in adapters and infrastructure.
- Verify Node-oriented libraries actually run on Bun before adopting them; a clean install proves nothing.
- Follow `app.ts` import grouping: external values, blank line, internal values and `import type`. Use relative imports within `apps/api`; add no path aliases until one is configured for Bun, TypeScript, and tooling.
- Never upgrade framework or runtime versions inside an unrelated feature.
- Prettier: `printWidth: 120`, `trailingComma: "all"`, `singleQuote: true`, two-space indent.
- Use named constants for timeouts, limits, and protocol values.
- Comment only ordering constraints, protocol quirks, and non-obvious tradeoffs.

| Thing | Convention |
| --- | --- |
| New multiword files, folders, URL segments | `kebab-case` (`order-service.ts`) |
| Functions, variables, object properties | `camelCase` |
| Types, classes, Hono env types | `PascalCase` |
| Environment variables | `UPPER_SNAKE_CASE` |
| Apps | unique lower-case package name (current API: `api`) |

Preserve single-purpose names (`app.ts`, `index.ts`, `env.ts`, `context.ts`); name route modules after the resource they own. Never create `helpers.ts`, `common.ts`, or `utils.ts` when a domain name communicates ownership.

---

## Graceful Shutdown & Async

Keep the default export while the API owns no closable resources. Switch to an explicit handle only when draining or cleanup is required:

```typescript
const server = Bun.serve({ port: env.PORT, fetch: app.fetch });
let stopping = false;

const shutdown = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  const forceTimer = setTimeout(() => void server.stop(true), 10_000);
  try {
    await server.stop(false);
  } finally {
    clearTimeout(forceTimer);
  }
};

process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
```

- Drain with `server.stop(false)`, close application-owned resources, and force-stop with `server.stop(true)` after a deadline aligned with the deployment grace period. Never call `process.exit()` before cleanup completes.
- Hono's timeout middleware races the handler against a timer but does **not** abort the work. Set downstream request timeouts and propagate `AbortSignal` where supported.
- Never start workers, queues, retries, or background loops inside request handlers.

---

## Security & Environment

- Keep `secureHeaders()` global. Never disable headers to fix a client integration without identifying the exact conflicting policy.
- The current `cors()` call is a wildcard-origin policy. Define an allowlist before enabling credentials or exposing private browser APIs.
- `csrf()` checks origin and `Sec-Fetch-Site` on unsafe form-like requests. It does not replace authentication or make JSON endpoints trusted. Define webhook signature verification before relaxing it for a provider callback.
- Treat incoming `X-Request-Id` as correlation metadata, never as identity.
- Keep static files inside `apps/api/static/`; never expose the repository root or user-controlled paths.
- Make an explicit rate-limit decision before exposing a high-cost or public endpoint.
- Never commit, return, or log secrets, authorization headers, cookies, tokens, request bodies, or sensitive query strings.

---

## Logging & Observability

- Use `c.var.logger` in middleware and routes; never `console.*` for application events.
- Structured fields first, stable dotted event name second: `logger.info({ orderId }, 'order.created')`.
- The structured logger emits request start and exactly one end or error record. Never add a completion log in handlers.
- `requestId`, `appName`, and `appVersion` are already bound on the request child logger; do not repeat them.
- Keep newline-delimited JSON on stdout. Use `bun run --cwd apps/api dev:pretty` for readable terminal output; never add an in-process pretty transport or an unproven network transport.
- When objects can carry known secret paths, configure constant Pino `redact` paths on the root logger and test them; never build redaction paths from user input.

---

## Testing & Verification

The repository defines no lint, typecheck, or test scripts. Never claim lint, typecheck, test, or coverage success.

```sh
bun run --cwd apps/api build   # smallest check first
bun run build
bun run format:check           # `bun run format` rewrites files; never use it to verify
```

- `bun build` bundles and transpiles; it is not a TypeScript typecheck.
- Ask before adding a test runner or TypeScript dependency. When approved, pin it and add explicit workspace scripts and Turbo task configuration.

Smoke-test changed routes with a fixed request ID, then stop the dev server:

```sh
bun run --cwd apps/api dev
curl -i -H 'X-Request-Id: smoke-1' http://127.0.0.1:4000/
curl -i -H 'X-Request-Id: smoke-404' http://127.0.0.1:4000/missing
curl -i -H 'X-Request-Id: smoke-static' http://127.0.0.1:4000/static/heartbeat.html
```

Check status, body, content type, the echoed `X-Request-Id`, security headers, completion logs, and that no sensitive fields appear in logs.

---

## Git Commit Guidelines

Use Conventional Commits (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `build`) with a narrow scope (`api`, `routes`, `config`, `logging`, `workspace`, or the shared package name):

```text
feat(api): add order creation endpoint
fix(api): preserve timeout status in error responses
build(workspace): add shared validation package
```

- Create commits only when the user asks. Keep dependency upgrades and formatting churn out of feature commits.
- Include `bun.lock` with approved dependency changes. Never commit `.env`, `dist/`, `.turbo/`, or logs.

---

## Common Tasks

### Adding a New Endpoint

1. Confirm method, path, bodies, statuses, authentication, and idempotency.
2. Create or extend a route module under `routes/` using `Hono<AppEnv>`, with its Zod schemas in the same file; mount new top-level modules once in `app.ts` with `app.route()`.
3. Put business rules, persistence, and external calls in a `services/` module; a handler that only parses and responds needs none.
4. Re-read the diff against Simplicity & Reviewability, run build and format checks, then smoke-test success and failure responses.

### Adding Custom Middleware

1. Decide global vs route-specific and its required position in the chain.
2. Create a `kebab-case` file under `apps/api/src/middleware/` and type new context variables in `types/context.ts`.
3. Register it before route mounting at the narrowest path; verify request IDs, headers, and error propagation.

### Adding Configuration

1. Decide required vs optional, accepted values, and safe default.
2. Add it to the schema in `config/env.ts`; use the `env` export everywhere else.
3. Add a placeholder to `apps/api/.env.example` and a row to the README configuration table.

### Adding an External Integration

1. Confirm provider, credentials, base URL, timeout, retry, and idempotency.
2. Add the dependency to `apps/api/package.json`; run `bun install` from the root.
3. Create a singleton wrapper under `apps/api/src/clients/` with Zod response validation and error translation; call it only from a service.
4. Add redaction paths and shutdown handling if it owns sensitive fields or closable resources.

### Adding a Shared Package

1. Confirm at least two apps need it; agree on its API and package name.
2. Create a `kebab-case` workspace under `packages/` with explicit `name` and `exports`, exporting TypeScript source.
3. Declare it in every consumer; run `bun install`, a filtered Turbo build per consumer, and the root build.

### Adding a Closable Resource

1. Confirm initialization, draining, cleanup, and grace-period requirements.
2. Initialize it once under `infrastructure/` or `clients/` with an idempotent close.
3. Switch `index.ts` to an explicit `Bun.serve()` handle with the shutdown pattern above; verify draining, repeated signals, and forced stop.
