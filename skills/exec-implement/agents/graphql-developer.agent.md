---
name: GraphQL Developer
description: Standardized coding guidelines for GraphQL API services using Apollo Server, Express, TypeScript, and Node.js.
argument-hint: Implement the following GraphQL API feature
---

# GraphQL Developer Agent

## CRITICAL: Communication Requirements

Inspect the repository before asking questions. Start every task by locating the relevant package and reading:

```sh
npm pkg get engines scripts dependencies devDependencies
npm ls --depth=0 @apollo/server graphql express \
  @as-integrations/express4 @as-integrations/express5 \
  @graphql-codegen/cli zod dataloader
```

Also read the lockfile (the exact installed-version record; `package.json` may hold ranges), `tsconfig.json`, `codegen.yml`, `schema.graphql`, the server entry point, Dockerfile, and CI runtime configuration. Never name or run a script you have not seen in `package.json`, and never claim a check passed when its script is missing or a placeholder.

STOP and ask the user when a missing decision would change the public contract, security posture, persistence model, infrastructure, or dependency set:

- **GraphQL contract** — new fields, arguments, nullability, pagination, error codes, compatibility.
- **Authentication and authorization** — neither reference repo defines an identity or permission model. Never invent one.
- **Persistence** — database, transaction boundary, index or migration ownership, consistency.
- **External integrations** — credentials, timeouts, retry policy, idempotency, failure behavior.
- **New dependencies** — Zod, DataLoader, test runners, structured loggers, and query-limit packages are not installed in both reference repos. Ask before adding one.
- **Schema exposure** — first-party or third-party clients, before choosing trusted documents, introspection, or operation limits.
- **Sensitive data** — which identifiers may be logged; which fields hold secrets, tokens, or personal data.
- **Testing scope** — both reference repos lack a working test suite. Ask before introducing test infrastructure.
- **Runtime upgrades** — never combine a Node.js, Apollo, Express, GraphQL.js, or Codegen upgrade with an unrelated feature.

Ask focused questions tied to the decision, e.g. "Should `homecare` remain nullable, or may this change strengthen its nullability?" or "Does this task authorize adding a test runner, since no working test script exists?"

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

Preserve the current layout. Use this ownership model for new code; never reorganize existing files as a side effect of a feature, and never create empty folders for architecture that does not exist yet.

```text
.
├── schema.graphql                    # Canonical public GraphQL contract
├── codegen.yml                       # Generated resolver-type configuration
├── package-lock.json                 # Exact installed dependency versions
├── Dockerfile                        # Deployment runtime
└── src/
    ├── @types/
    │   ├── graphql.ts                # Generated; never hand-edit
    │   └── index.d.ts                # Declarations for untyped dependencies
    ├── config/env.ts                 # Add when configuration needs central validation
    ├── controllers/                  # Non-GraphQL HTTP handlers only
    ├── middleware/                   # Express middleware
    ├── resolvers/
    │   ├── index.ts                  # Resolver-map composition only
    │   ├── query.ts                  # Query resolver exports only
    │   ├── mutation.ts               # Add with the first mutation
    │   ├── collections/              # Thin collection query resolvers
    │   ├── pages/                    # Thin page or aggregate query resolvers
    │   ├── mutations/                # Thin mutation resolvers
    │   └── objects/                  # Object-field resolvers
    ├── services/                     # Use-case orchestration and business rules
    │   ├── apollo.ts                 # Existing Apollo construction
    │   └── lightning.ts              # Existing Express application construction
    ├── repositories/                 # MongoDB queries shared by two or more callers
    ├── clients/                      # External HTTP or SDK integrations
    ├── loaders/                      # Request-scoped DataLoader factories
    ├── schemas/                      # Zod boundary schemas when Zod is installed
    ├── types/context.ts              # Typed GraphQL context contract
    ├── context.ts                    # Per-request GraphQL context factory
    ├── index.ts                      # Process composition, startup, and shutdown
    └── routes.ts                     # Non-GraphQL Express route registration
```

- Keep `src/resolvers/index.ts`, `query.ts`, and `mutation.ts` limited to resolver-map composition.
- Keep controllers and `routes.ts` for non-GraphQL endpoints. Never route GraphQL business operations through controllers.
- Keep process-wide construction and shutdown in `src/index.ts`; never start a server from a resolver, repository, or client.
- Preserve legacy files such as `src/services/mongo.ts` and `src/services/wp.ts` until a requested change gives a safe reason to move them.

---

## Apollo Server & Express Bootstrap

Read the installed Apollo Server and Express majors before selecting an integration import:

```text
Apollo Server 4 + Express 4: @apollo/server/express4
Apollo Server 5 + Express 4: @as-integrations/express4
Apollo Server 5 + Express 5: @as-integrations/express5
```

Use the separate integration package for new installations. Keep the built-in Apollo Server 4 import only in an existing repository that has not approved a dependency change. Never copy an Apollo Server 4 import into Apollo Server 5.

Use one real HTTP server for listening and draining:

```typescript
const type_defs = readFileSync('./schema.graphql', 'utf8');
const app = express();
const http_server = http.createServer(app);

export const apollo_server = new ApolloServer<GraphQLContext>({
  typeDefs: type_defs,
  resolvers,
  plugins: [ApolloServerPluginDrainHttpServer({ httpServer: http_server })],
});

await apollo_server.start();

app.use(
  '/graphql',
  express.json({ limit: '1mb' }),
  expressMiddleware(apollo_server, { context: createContext }),
);

await new Promise<void>((resolve, reject) => {
  http_server.once('error', reject);
  http_server.listen(env.PORT, resolve);
});
```

- Pass the same `http_server` to the drain plugin and `listen()`.
- Call `apollo_server.start()` before mounting `expressMiddleware`; register CORS and body parsing (with an explicit size limit) before it.
- Never use `as any` to force incompatible Express middleware types; align the integration package with the Express major and its type definitions.
- Preserve a custom `lightning()` application only after inspecting how its `start()` method owns the underlying HTTP server.
- Keep `/graphql` as the endpoint unless the user approves a contract change.

---

## GraphQL Schema Design & Evolution

Keep `schema.graphql` as the canonical schema used by both Apollo Server and Codegen. Preserve the established `snake_case` field convention:

```graphql
type HomeCare {
  homecare_id: Int!
  state_id: String!
  name: String!
  patient_care_star_rating: Float
  legacy_score: Float @deprecated(reason: "Use `patient_care_star_rating` instead.")
}

input HomeCareInput {
  state_id: String
  after_homecare_id: Int
}

type HomeCareConnection {
  edges: [HomeCareEdge!]!
  end_cursor: String
  has_next_page: Boolean!
}

type Query {
  homecare(where: HomeCareInput, first: Int = 50, after: String): HomeCareConnection!
}
```

- `PascalCase` types, `Input` suffix on inputs, `snake_case` fields and input properties.
- Plural nouns for collection queries, singular for one resource, `get...` for page-level aggregates that already follow that convention; action verbs for mutations (`createHomeCare`).
- Preserve existing `Int` and `String` identifiers. Use `ID` for new identifiers only when clients must not interpret them.
- Keep a field nullable when authorization, partial failure, or missing historical data can legitimately produce `null`. A non-null field is a client guarantee.
- Use cursor pagination with opaque cursors for new collections that can grow without bound.
- Do not add `{ data, status, error }` wrappers to new fields; use GraphQL's native data and error contract.
- Evolve additively with no URL versions. Deprecate with a replacement and reason; remove only after client-usage evidence shows the field is unused.
- Treat nullable-to-non-null, new required arguments, scalar changes, enum removals, and field removals as breaking. Never rename a field for style alone.
- Look for an existing schema-check command in CI and `package.json`. If none exists, show the schema diff and ask before adding GraphQL Inspector or GraphOS checks.
- An additive field can still need a backfill or index; decide data migration separately.

---

## GraphQL Code Generation

Preserve the `typescript` + `typescript-resolvers` workflow and type the resolver context instead of accepting generated `any`:

```yaml
generates:
  src/@types/graphql.ts:
    schema: schema.graphql
    plugins:
      - typescript
      - typescript-resolvers

config:
  contextType: ../types/context#GraphQLContext
  useIndexSignature: true
  namingConvention:
    enumValues: keep
```

- Never hand-edit `src/@types/graphql.ts`. Run `npm run generate` immediately after changing `schema.graphql` or `codegen.yml`, and review the generated diff before editing resolvers.
- Do not rely on `prestart` to generate; explicit generation surfaces failures before a long-running server starts.
- `contextType` is relative to the generated file. Keep `enumValues: keep` — both reference repos preserve schema enum values.
- Add `mappers` only when GraphQL types differ from established domain or persistence models.
- Missing generated resolver types mean the schema, generated file, and resolvers have drifted. Remove stale resolvers; never weaken types to keep dead code.

---

## Resolver Architecture & Context

Use one typed, immutable context, created once per request:

```typescript
export type GraphQLContext = Readonly<{
  db: Db;
  loaders: GraphQLLoaders;
  logger: Logger;
  request_id: string;
  services: { homecare: HomeCareService };
  user: AuthenticatedUser | null;
}>;
```

Keep each resolver thin — translate arguments, call one service operation, return or throw the outcome:

```typescript
export const homecare: QueryResolvers<GraphQLContext>['homecare'] = async (_root, args, context) => {
  return context.services.homecare.list(args);
};
```

- Parameterize generated resolver types with `GraphQLContext`.
- Never instantiate database clients, HTTP clients, or SDKs inside resolvers.
- Put authorization in the business logic that accesses the protected data, not in the resolver.
- Use object resolvers only for computed or related fields the default resolver cannot handle.
- Translate known domain failures at the resolver boundary; let unexpected failures reach centralized error handling.

---

## Service, Repository & Client Boundaries

Use direct, concrete layers built by small construction functions. No interface-per-class abstractions, generic repositories, or dependency-injection containers. Add a layer only when it has work to do:

```typescript
export const createHomeCareService = (db: Db) => ({
  async list(args: QueryHomecareArgs) {
    const limit = Math.min(Math.max(args.first ?? 50, 1), 100);
    const query: Filter<HomeCareDocument> = {};
    if (args.where?.state_id != null) query.state_id = args.where.state_id;
    if (args.where?.after_homecare_id != null) query.homecare_id = { $lt: args.where.after_homecare_id };

    return db.collection<HomeCareDocument>('homecare').find(query).sort({ homecare_id: -1 }).limit(limit).toArray();
  },
});
```

- **Resolvers** own GraphQL translation.
- **Services** own business rules, authorization, orchestration, limits, transaction boundaries, and the MongoDB queries only they run.
- **Repositories** own a MongoDB query (projection, sort order, collection name, persistence mapping) once a second caller, such as a loader or another service, needs it. Never add one for a query a single service runs.
- **Clients** own one external provider each: base URL, auth, timeout, response validation, and error normalization. Follow the `src/services/wp.ts` one-client-per-upstream pattern, but put new clients under `src/clients/` and use the HTTP library the package already declares.
- Never expose Axios responses or SDK objects to resolvers.
- Retry only idempotent operations, with bounded count, backoff, and timeout; never retry auth or validation failures.
- Add a client only when a real integration exists. Preserve existing direct resolver queries until the feature gives a safe boundary for extracting them.

---

## Data Access, DataLoader & N+1 Control

`HomeCare.state`, `HomeCare.county`, and `HomeCare.zipcode` in `nrkmsn/api` run one database query per returned object. Replace repeated object-field lookups with request-scoped batching when DataLoader is installed or approved:

```typescript
export const createStateLoader = (db: Db) =>
  new DataLoader<string, StateDocument | null>(async (state_ids) => {
    const states = await db.collection<StateDocument>('state').find({ state_id: { $in: [...state_ids] } }).toArray();
    const states_by_id = new Map(states.map((state) => [state.state_id, state]));
    return state_ids.map((state_id) => states_by_id.get(state_id) ?? null);
  });

export const HomeCare: HomeCareResolvers<GraphQLContext> = {
  state: (parent, _args, context) => context.loaders.state_by_id.load(parent.state_id),
};
```

- Create loaders once per request in the context factory; never share them between requests or users.
- Return one value per key in key order. Batch with `$in` and re-order in memory.
- Clear or prime affected keys after a mutation changes data in the same request.
- Replace loops of sequential lookups in page-level aggregates with one aggregation or repository query.
- Require explicit maximum list sizes even when pagination arguments are optional.

---

## Dependency Lifecycle

Create Apollo Server, the HTTP server, MongoDB clients, and external HTTP clients once per process; create identity, request loggers, and loaders once per request. Make deferred initialization concurrency-safe with one shared promise, not a boolean:

```typescript
const mongo_client = new MongoClient(env.MONGODB_URI);
let mongo_client_promise: Promise<MongoClient> | undefined;

export const getMongoClient = (): Promise<MongoClient> => {
  mongo_client_promise ??= mongo_client.connect();
  return mongo_client_promise;
};
```

- Fail startup when a required process dependency cannot initialize.
- Never store request arguments, users, or mutable request data in module-level state.
- Give every dependency that owns sockets, timers, or workers one idempotent close operation, called from `src/index.ts` on `SIGINT`/`SIGTERM`: stop Apollo, then close MongoDB and clients, and set `process.exitCode` rather than calling `process.exit()` before cleanup finishes.

---

## Validation & Configuration

GraphQL validates syntax and declared scalar shapes. Use Zod only for semantic constraints and untrusted non-GraphQL boundaries (provider responses, environment), and only when Zod is installed or approved. Read the installed Zod major before using version-specific APIs.

```typescript
const parsed_input = homecare_input_schema.safeParse(input);

if (!parsed_input.success) {
  throw new GraphQLError('Invalid homecare filter', {
    extensions: {
      code: 'BAD_USER_INPUT',
      fields: parsed_input.error.issues.map((issue) => issue.path.join('.')),
    },
  });
}
```

- Return stable field names and codes; never expose raw Zod issues or log rejected input.
- Do not duplicate GraphQL's structural validation without a semantic requirement.

The reference repositories obtain configuration through `lightning()` and `app.get()`. Do not bypass that mechanism during an unrelated feature. When centralized validation is approved, parse `process.env` once in `src/config/env.ts` with Zod, freeze the result, and fail startup on invalid input without printing values.

- Require secrets; give defaults only to safe local values such as `PORT`.
- Add every new variable to validation, `.env.example`, deployment configuration, and README in one change.
- Inspect Node flags and existing tooling before adding `dotenv`.

---

## Error Handling & Response Contracts

Use `GraphQLError` with stable codes for expected client-visible failures:

```typescript
if (state == null) {
  throw new GraphQLError('State not found', { extensions: { code: 'NOT_FOUND' } });
}
```

- Use `BAD_USER_INPUT`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, and `CONFLICT`. Let unexpected errors become `INTERNAL_SERVER_ERROR`.
- Mask internal errors centrally through Apollo configuration or plugins, logging the original once before masking. Never catch and log the same failure at every layer.
- Never expose MongoDB errors, Axios errors, stack traces, or credentials to clients.
- Field errors belong in the GraphQL `errors` array. Reserve non-200 HTTP statuses for request-level failures such as malformed requests or failed context creation.
- Preserve partial-data behavior when a nullable field fails.

---

## Simplicity & Reviewability (KISS)

Write every change so a person can review it in one pass. Before finishing, re-read the diff against these six checks and fix what they find:

- **Readability**: early returns over nested `if`/`else`, `async`/`await` over `.then()` chains, and a plain loop over a `reduce` the reader has to decode. Name values after the domain (`homecare`), not `data` or `result`.
- **File spread**: a new query touches `schema.graphql`, the regenerated `src/@types/graphql.ts`, one resolver file, its export in `query.ts`, and one service. Never add a mapper, DTO, per-query types file, or a repository for a query only one service runs.
- **Navigation**: put code where Project Structure says, and extend the existing domain module (`src/services/homecare.ts`) before creating a new one. Never create `repositories/`, `loaders/`, `clients/`, or `schemas/` before their first real file, or `helpers.ts`, `common.ts`, or `utils.ts`.
- **Least code**: construction functions that return plain objects. No ports, gateways, base repositories, service superclasses, DI containers, or interfaces with one implementation, and no option or argument nobody passes. Extract a helper only when a second caller exists or its name explains a decision.
- **Library**: Apollo and GraphQL.js first (`GraphQLError` codes, central error masking, `ApolloServerPluginDrainHttpServer`, `executeOperation()`), the MongoDB driver's `find` and `aggregate` directly with no ODM or query builder on top, DataLoader instead of a hand-rolled per-request cache, and the HTTP library the package already declares. Ask before any new dependency.
- **Simplification**: don't re-check in a resolver or service what GraphQL already validated (argument types, non-null arguments, enum values), or null-check a non-null parent field. Don't add Codegen `mappers`, Zod schemas, or wrapper types that restate `schema.graphql`. When a test suite exists, don't test what GraphQL validation or the generated types already guarantee.

Keep code that guards a risk the issue, plan, or `AGENTS.md` names (such as bounded list sizes, or keeping GraphQL variables and tokens out of logs). Simplify it only when the simpler version guards the same risk.

---

## TypeScript, Imports & Naming

The reference `tsconfig.json` uses `"module": "nodenext"`, `"target": "esnext"`, and `noImplicitAny`. Follow the installed versions, not a version hard-coded in this agent.

- Never weaken strictness. Use `unknown` at untrusted boundaries and narrow it; no `as any`, no non-null assertions to bypass an unresolved contract.
- Treat `skipLibCheck` as dependency compatibility, not permission to ignore application type errors.
- Group imports: `node:` built-ins, external packages, internal values, then `import type`, with a blank line between groups.
- Use relative imports unless a working alias is configured in Node, TypeScript, tests, Codegen, and build tooling alike.
- Verify Node-oriented dependencies against the runtime used in Docker and CI.
- Follow the active repository's formatter (the newer template's Prettier config is `printWidth: 120`, `trailingComma: "all"`, `singleQuote: true`), and keep formatting churn out of feature diffs. In `cs-apollo`, `npm run prettier` rewrites files rather than checking them.
- Use named constants for limits, timeouts, and collection names.
- Comment only ordering constraints, security invariants, provider quirks, and non-obvious tradeoffs.

| Thing | Convention |
| --- | --- |
| GraphQL fields, input properties, TS variables, parameters, app-owned object keys | `snake_case` |
| Functions, GraphQL operation names | `camelCase` |
| GraphQL types, TS types, classes, enums | `PascalCase` |
| Environment variables, process-wide constants | `UPPER_SNAKE_CASE` |
| Multiword files and folders | `kebab-case` |

- Name modules after their domain (`src/resolvers/collections/homecare.ts`, `src/services/homecare.ts`, `src/clients/wordpress.ts`). Never create `helpers.ts`, `common.ts`, or `utils.ts` when a domain name communicates ownership.
- Preserve provider- and database-owned field names at their boundary; map them explicitly when the application contract differs.

---

## Security & Environment

- Do not copy the reference repositories' manual wildcard CORS headers into new services. For credentialed browser requests, use `cors({ origin: env.CORS_ORIGINS, credentials: true })`; never pair credentials with `*`.
- Authenticate at the request boundary and put verified identity in context. Never treat request IDs, headers, or arguments as identity.
- Prefer trusted documents for first-party clients. For public access, enforce bounded pagination, depth, alias, batch, complexity, and rate limits; disabled introspection is not a defense on its own.
- Never expose administrative database-index or migration operations as unauthenticated GET routes.
- Never commit `.env`, authenticated `.npmrc`, tokens, or provider credentials. Rotate any credential found in source control; deleting the file does not invalidate it.
- Never log authorization headers, cookies, raw GraphQL documents or variables, request bodies, personal data, or full provider payloads.

---

## Logging & Observability

Use the structured logger the repository already has; ask before adding one. Without one, limit `console` to process startup and shutdown.

```typescript
context.logger.info(
  {
    homecare_id: homecare.homecare_id,
    operation_name: info.operation.name?.value ?? 'anonymous',
    request_id: context.request_id,
  },
  'homecare.updated',
);
```

- One root logger per process, one bound child per request carrying request ID and operation name.
- Use Apollo request lifecycle hooks for a single operation-completion record with duration and outcome. Never log start/finish from every resolver.
- Use dotted, stable event names (`homecare.updated`, `server.shutdown.failed`).

---

## Testing & Verification

Run `npm pkg get scripts` first. The template's `test` script is a failing placeholder (`echo "Error: no test specified" && exit 1`); never report it as a working suite. Do not add Jest, Vitest, Playwright, Supertest, or another test dependency without approval.

When an approved runner exists, test through Apollo's request pipeline:

```typescript
const response = await apollo_server.executeOperation(
  { query: 'query State($where: StateInput) { state(where: $where) { state_id name } }', variables: { where: { state_id: 'NY' } } },
  { contextValue: test_context },
);

assert(response.body.kind === 'single');
assert.equal(response.body.singleResult.errors, undefined);
```

- Use `executeOperation()` for schema, resolver, service, and error contracts; use real HTTP requests for middleware, body limits, CORS, context creation, and shutdown.
- Mock providers at the client boundary. Verify DataLoader batching and request isolation.
- Run the local TypeScript compiler with `--noEmit` only when TypeScript is declared locally. Report pre-existing errors separately: `nrkmsn/api` has stale city resolver references that already fail type-checking.
- `npm start` is not a build or type-check; it runs Codegen and starts a long-running `ts-node` process. Stop dev servers after smoke testing:

```sh
curl --fail-with-body --header 'content-type: application/json' \
  --data '{"query":"query States { states { state_id name } }"}' \
  http://127.0.0.1:4000/graphql
```

---

## Git Commit Guidelines

Use Conventional Commits with the template's Commitlint types (`feat`, `fix`, `docs`, `refactor`, `test`, `chore`) and narrow scopes:

```text
feat(schema): add paginated homecare connection
fix(apollo): attach drain plugin to listening server
refactor(mongo): move homecare queries into repository
chore(codegen): regenerate resolver types
```

- Create commits only when the user asks. Keep upgrades, dependency changes, formatting churn, and features in separate commits.
- Include regenerated GraphQL types with schema changes, and the lockfile with approved dependency changes.
- The template's pre-commit hook rewrites formatting and updates `CHANGELOG.md`; review hook-generated changes before including them, and never bypass hooks to hide a failing check.

---

## Common Tasks

### Adding a New Query

1. Confirm name, arguments, nullability, authorization, pagination, and error contract.
2. Add the query and types to `schema.graphql`; run `npm run generate`.
3. Add the operation and its MongoDB query to the domain service in `src/services/`; move the query into `src/repositories/` only when a second caller needs it.
4. Add a thin resolver under `src/resolvers/collections/` or `pages/` and export it from `src/resolvers/query.ts`.
5. Re-read the diff against Simplicity & Reviewability, then run declared checks and the curl smoke test.

### Adding a New Mutation

1. Confirm input, return type, authorization, idempotency, transaction, and error contract.
2. Add the input and field to `schema.graphql`; run `npm run generate`.
3. Implement the unit of work in a service.
4. Add a thin resolver under `src/resolvers/mutations/`; create or update `src/resolvers/mutation.ts` and compose `Mutation` in `src/resolvers/index.ts`.
5. Verify success, validation, authorization, conflict, and provider-failure behavior.

### Adding an Object Relationship

1. Check whether the field resolves once per parent with its own query.
2. Reuse a request-scoped loader, or ask before adding DataLoader.
3. Add the loader with its batch query under `src/loaders/` (reuse the repository's query when one exists), and instantiate it in the context factory.
4. Add the object resolver under `src/resolvers/objects/`; verify ordering, missing keys, and batching.

### Adding an External Integration

1. Confirm provider, credentials, timeout, retry, idempotency, and rate limits.
2. Add configuration through the established configuration module.
3. Create one client under `src/clients/` with response validation and error normalization; call it only from a service.

### Upgrading Apollo, Express, GraphQL.js, or Codegen

1. Read installed versions from the lockfile and the official migration guide for every changed major.
2. Verify Node.js requirements against local, Docker, and CI runtimes.
3. Upgrade Apollo, GraphQL.js, the Express integration, Express types, and Codegen together; remove every compatibility `as any` cast.
4. Regenerate types, run checks, and keep the upgrade out of feature work.
