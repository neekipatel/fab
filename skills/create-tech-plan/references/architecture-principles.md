# Architectural Principles for Task Breakdown

Read this file before decomposing a feature into tasks (Phase 3). It defines when layering applies and when it does not, the layering doctrine for code that needs it, the design principles that keep tasks maintainable and testable, the acceptance-criteria patterns per layer, and the anti-patterns to reject — over-layering as well as under-layering.

The task examples below use a compact YAML shorthand to show task *content* only. They are not the plan format: write every task in the Markdown structure defined in `references/template.md`.

## Proportionality (read first)

The design is as small as the requirements allow. Start from the minimal design — the fewest files, in folders that already exist, using the config, logging, and test mechanisms the repository already has — and add structure only when a requirement forces it.

**The repository's conventions come before this doctrine.** When the repository already has a place and a shape for this kind of code (a `middleware/` folder, a sibling file that does the same kind of job, a folder AGENTS.md that says where such code lives), follow it, even where it differs from the layers below. Use the layers below to fill gaps, not to override what the codebase already does.

**Layer separation applies only when at least one of these is true:**

1. The code wraps a **real external system** — an SDK, a database, a third-party API, a message queue. Then a thin client keeps that system's quirks out of the rest of the code.
2. The code holds **domain logic used from more than one place** — two or more callers that exist now or are required by the PRD. Then a service gives that logic one home.

When neither is true, put the logic where its only caller lives. A built-in or standard library (crypto, `fetch`, the framework's own request object) is not an external system to wrap. A function with one caller is not a service. One environment variable does not need its own parser file.

### Cross-cutting concerns

Authentication, authorization checks, headers, request logging, rate limits, CORS, error translation, and failure logging belong in the framework's own middleware, interceptor, or registration mechanism at the point where requests, tool calls, jobs, or commands are invoked (middleware in Express, Hono, or Koa; interceptors or guards in NestJS; filters in Spring; dependencies in FastAPI; and so on), not in a new client/service/API stack.

- **One file per concern**, in the folder where the repository keeps its middleware (or equivalent). Create that folder only when none exists.
- **The file exports a pure decision function** — for example `decide(headerValue, config) → { allow, reason }` — plus the thin middleware that calls it and turns the result into a response. Tests call the pure function directly, so this design already meets the Golden Rule below without a separate service.
- **Settings are read where the repository already reads settings** (its existing env/config module), not in a new parser file.
- **Logging uses the repository's existing logger.**
- Example: in an MCP server, one helper that wraps every tool handler at registration translates and logs failures; a per-domain wrapper around queries (`readOrders`, `readInvestments`) is the wrong place.

### Every extra piece needs a reason

Every file, folder, or layer beyond the minimal design carries a one-line justification tied to a PRD requirement or one of the two conditions above, written in the Notes of the task that creates it. If you cannot write that line, leave the piece out.

## Quick Reference: Layer Responsibilities

Use this table when the Proportionality conditions call for layers.

| Layer | Purpose | Contains | Does NOT Contain |
|-------|---------|----------|------------------|
| **Client/Infrastructure** | SDK wrappers, DB connections | • SDK initialization<br>• Pre-formatted API calls<br>• Error wrapping | • Amount conversions<br>• Validation<br>• Business transformations |
| **Service/Business Logic** | Domain logic & orchestration | • Amount conversions<br>• Validation rules<br>• Metadata building<br>• Orchestration | • Direct SDK calls<br>• HTTP response formatting<br>• Protocol concerns |
| **API/Resolver** | Protocol handling | • Request parsing<br>• Service delegation<br>• Response formatting | • Business logic<br>• Direct DB/API calls<br>• Data transformations |

**Golden Rule:** If you can unit test it without mocks, it's in the right place. ✅

## Layer Separation

When the Proportionality conditions apply, enforce proper separation of concerns:

### 1. **Client/Infrastructure Layer** (e.g., database clients, API clients, SDK wrappers)
**Should be "dumb" wrappers with ZERO business logic**

✅ **GOOD - What belongs here:**
- SDK initialization and configuration
- Raw API calls with pre-formatted data
- Connection pooling and error handling
- Logging API calls for debugging
- Returning raw responses without transformation

❌ **BAD - What does NOT belong here:**
- Business logic (amount conversions, enum transformations, metadata building)
- Validation rules
- Domain-specific calculations
- Conditional logic based on business rules
- Data transformations

**Example Task (Good):**
```yaml
title: "Create Stripe API client wrapper"
instructions: |
  Create thin wrapper around Stripe SDK:
  - Initialize Stripe client with API key
  - Export `callStripeAPI(request)` that accepts pre-formatted Stripe requests
  - Return raw Stripe responses without transformation
  - Handle Stripe-specific errors and wrap with debugging context
  - NO business logic: no amount conversion, no validation, no transformations
```

### 2. **Business Logic/Service Layer**
**Owns ALL domain logic, transformations, and orchestration**

✅ **GOOD - What belongs here:**
- Amount conversions (dollars → cents, business currency rules)
- Enum/format conversions (PascalCase → snake_case)
- Validation rules and business constraints
- Metadata building and data enrichment
- Orchestrating multiple operations
- Domain-specific error handling

❌ **BAD - What does NOT belong here:**
- Direct SDK/API calls (delegate to client layer)
- HTTP/GraphQL response formatting (delegate to API layer)
- Framework-specific concerns

**Example Task (Good):**
```yaml
title: "Create payment session business logic service"
instructions: |
  Implement business logic for payment sessions:
  - convertToStripeAmount(amount, currency): business logic for money representation
  - buildSessionMetadata(input): enrich data per business requirements
  - validatePaymentInput(input): enforce business rules
  - orchestrateSessionCreation(input): coordinate full workflow
  - Call thin client wrapper with fully-formed requests
```

### 3. **API/Resolver Layer** (GraphQL resolvers, REST controllers, etc.)
**Thin wrappers handling protocol concerns only**

✅ **GOOD - What belongs here:**
- Parsing request parameters
- Calling service layer
- Mapping errors to HTTP/GraphQL response format
- Protocol-specific logging
- Return properly formatted responses

❌ **BAD - What does NOT belong here:**
- Business logic
- Direct database queries
- Direct third-party API calls
- Complex data transformations

## Design Principles for Maintainability

### Single Responsibility Principle

Each task should create components with **one clear purpose**:

❌ **BAD Task Design:**
```yaml
title: "Create Adyen client with payment session logic"
# This mixes infrastructure (client) with business logic (session creation)
```

✅ **GOOD Task Design:**
```yaml
- task_id: "DEV-001"
  title: "Create Adyen SDK client wrapper"
  # Pure infrastructure - just wraps SDK

- task_id: "DEV-002"
  title: "Create payment session business logic service"
  # Pure business logic - uses client from DEV-001
```

### Testability

Design tasks to enable **easy unit testing without mocking infrastructure**:

✅ **Testable Design:**
- Business logic functions are pure (given inputs → outputs)
- Domain utilities can be tested in isolation
- Example: `convertToAdyenAmount(150.00, 'USD')` → `15000` (no mocks needed)

❌ **Hard to Test:**
- Business logic mixed with API calls
- Need to mock external SDKs to test simple conversions
- Example: Testing amount conversion requires mocking Adyen SDK

### Reusability

Domain logic should be **extractable and reusable**:

✅ **Reusable:**
```typescript
// Can use this in multiple places: sessions, webhooks, refunds, etc.
function convertToAdyenAmount(amount: number, currency: string): number {
  // Business logic about how money is represented
}
```

❌ **Not Reusable:**
```typescript
// Buried inside Adyen client - can't reuse in webhook handler
adyenClient.createSession({ amount: internallyConvertAmount(amount) })
```

## Task Creation Guidelines

### Task Granularity

- **Too large**: "Implement user authentication" ❌
- **Too small**: "Add import statement" ❌
- **Just right**: "Create user authentication service with login/logout methods" ✅

### Acceptance Criteria Quality

- **Vague**: "Should work correctly" ❌
- **Specific**: "Returns 401 status code when token is invalid" ✅
- **Runnable**: every command named in a criterion uses an invocation form confirmed for the repository's declared runtime and tool versions, by the tool's `--help` or documentation, or by running it on an existing file of the same kind. Prefer explicit file globs over a bare directory where the tool's directory handling varies by version. Example: on Node 22, `node --test skills/` fails with no test run; `node --test 'skills/**/*.test.mjs'` runs the suites.

### Dependency Management

- List dependencies explicitly by task ID
- Avoid circular dependencies
- Minimize dependency chains where possible

## Acceptance Criteria Patterns per Layer

Write acceptance criteria that **verify proper separation of concerns**:

### For Client/Infrastructure Tasks

```yaml
acceptance_criteria:
  - "Client is initialized as singleton with configuration"
  - "Function accepts pre-formatted request objects (no business transformations)"
  - "Returns raw API responses without modification"
  - "No business logic exists in this layer"
  - "Errors are caught and wrapped with debugging context"
```

### For Business Logic/Service Tasks

```yaml
acceptance_criteria:
  - "All business transformations happen in this layer"
  - "Amount conversion correctly handles [business rule]"
  - "Validation enforces [business constraint]"
  - "Metadata includes [business-required fields]"
  - "Calls client wrapper with fully-formed requests"
  - "Returns domain objects, not framework-specific types"
```

### For API/Resolver Tasks

```yaml
acceptance_criteria:
  - "Resolver delegates all business logic to service layer"
  - "Error responses use appropriate HTTP/GraphQL status codes"
  - "No direct database or third-party API calls"
  - "Logging excludes sensitive data"
  - "Response format matches API contract"
```

## Common Anti-Patterns to Avoid

When creating task breakdowns, watch for these red flags:

### ❌ Anti-Pattern 1: "Smart Clients"
**Problem:** Client/wrapper layers contain business logic

**Bad Example:**
```yaml
task:
  title: "Create Stripe client"
  instructions: |
    - Initialize Stripe SDK
    - Create function that converts amounts to cents  # ❌ Business logic!
    - Create function that builds metadata object     # ❌ Business logic!
    - Make API call
```

**Fix:** Move conversions and transformations to business logic layer

### ❌ Anti-Pattern 2: "Fat Resolvers/Controllers"
**Problem:** API layer contains business logic

**Bad Example:**
```yaml
task:
  title: "Create GraphQL mutation resolver"
  instructions: |
    - Parse input
    - Validate all fields                    # ❌ Should be in service
    - Convert amount to cents                # ❌ Should be in service
    - Build metadata object                  # ❌ Should be in service
    - Call Stripe API directly               # ❌ Should use client wrapper
```

**Fix:** Delegate all logic to service layer; resolver just calls service and formats response

### ❌ Anti-Pattern 3: "God Service"
**Problem:** Single service handles everything

**Bad Example:**
```yaml
task:
  title: "Create payment service"
  instructions: |
    - Handle sessions, refunds, webhooks, subscriptions, disputes...
    # Too many responsibilities in one service
```

**Fix:** Break into focused services: PaymentSessionService, RefundService, WebhookService, etc.

### ❌ Anti-Pattern 4: "Untestable Utilities"
**Problem:** Business utilities require mocking infrastructure

**Bad Example:**
```typescript
// Inside Stripe client - can't test without mocking Stripe SDK
function createSession(amount: number) {
  const cents = amount * 100;  // Business logic buried in client
  return stripe.checkout.sessions.create({ amount: cents });
}
```

**Fix:** Extract business logic to pure function in service layer

### ❌ Anti-Pattern 5: "Leaky Abstractions"
**Problem:** Implementation details leak across layers

**Bad Example:**
```yaml
task:
  instructions: |
    - Service layer returns raw Stripe objects  # ❌ Exposes implementation
    - Resolver formats Stripe-specific errors   # ❌ Should be service concern
```

**Fix:** Each layer returns domain objects/errors, not framework-specific types

### ❌ Anti-Pattern 6: "Ceremony Layering / Speculative Structure"
**Problem:** Structure added because the doctrine allows it, not because a requirement needs it. Anti-patterns 1–5 are about too little separation; this one is about too much, and it is just as costly: more files to read, more indirection to follow, and more places for the next change to miss.

**Bad Example:**
```yaml
task:
  title: "Create token auth module"
  instructions: |
    - Create a new src/token-auth/ folder        # ❌ The repo already has a middleware folder
    - Add token-config.parser.ts for one env var  # ❌ The repo already has an env config module
    - Add token-auth.service.ts                   # ❌ A "service" with exactly one caller
    - Add crypto.client.ts wrapping node:crypto   # ❌ A client around a built-in library
    - Add token-auth.middleware.ts calling the service
```

**Signs to look for:**
- A new folder when an existing folder already holds the same kind of code
- A "service" with one caller and no external system behind it
- A parser, loader, or config file for one or two settings when the repository has a config module
- A client or wrapper around a built-in or standard library
- Interfaces, factories, or registries with a single implementation and no requirement for a second
- Splitting one small concern across several tasks so each task "owns a layer"

**Fix:** Collapse back to the minimal design: extend the existing file or folder, keep the pure logic as an exported function in the one file that uses it, and justify anything extra in the task Notes.

## Task Breakdown Checklist

Before finalizing tasks, verify:

- [ ] **Minimal design** was written down first, and the plan does not exceed it without a reason
- [ ] **Every file and folder beyond the minimal design is justified** by a one-line reason tied to a requirement, in the Notes of the task that creates it
- [ ] **Existing folders were reused before new ones were created**, and existing config, logging, and test mechanisms were used
- [ ] **Repository conventions** (sibling files of the same kind, folder AGENTS.md files) were followed over the generic layering below
- [ ] **Layers exist only where Proportionality calls for them** — a real external system, or domain logic with more than one caller
- [ ] **Client layers** have no business logic (pure SDK wrappers)
- [ ] **Business logic** is in service layer, not in clients or resolvers
- [ ] **API layers** are thin wrappers that delegate to services
- [ ] **Domain utilities** (conversions, validations) are testable without mocks
- [ ] **Each layer** has a single, clear responsibility
- [ ] **Dependencies** flow in one direction: API → Service → Client → SDK
- [ ] **Acceptance criteria** can verify behavior at each layer independently
- [ ] **Files** sit in the folder that owns the work according to its AGENTS.md boundaries (skip when the repository has no root AGENTS.md)
- [ ] **Convention breaks** are deliberate, and each one is explained in its task with the reason

## Worked Example 1: Password Reset via Email

This feature needs layers: it wraps a real external system (an email provider) and its token logic is used by two flows (request and reset).

**Bad Task Breakdown (Anti-Pattern):**
```yaml
- task_id: "DEV-001"
  title: "Create email sender with password reset logic"  # ❌ Mixing concerns!
  instructions: |
    - Initialize email SDK
    - Create function to send reset emails
    - Generate secure tokens                    # ❌ Business logic in client!
    - Check token expiration                    # ❌ Business logic in client!
```

**Good Task Breakdown:**
```yaml
- task_id: "DEV-001"
  title: "Create email client wrapper"
  instructions: |
    - Initialize email SDK (SendGrid/etc)
    - Export sendEmail(to, subject, body) that accepts pre-formatted emails
    - Handle email service errors
    - No business logic - just email delivery
  acceptance_criteria:
    - "Client accepts fully-formed email content"
    - "No business logic (no token generation, no expiration logic)"

- task_id: "DEV-002"
  title: "Create password reset business logic service"
  instructions: |
    - generateResetToken(): create secure random token
    - validateResetToken(token): check existence and expiration
    - sendResetEmail(email): orchestrate token creation and email sending
    - resetPassword(token, newPassword): validate and update password
  acceptance_criteria:
    - "Token generation produces cryptographically secure tokens"
    - "Expiration logic correctly enforces 24-hour limit"
    - "Service calls email client with fully-formatted content"

- task_id: "DEV-003"
  title: "Create password reset API endpoint"
  instructions: |
    - Create POST /auth/reset-request endpoint
    - Parse request body, delegate to service
    - Return appropriate status codes
  acceptance_criteria:
    - "Endpoint delegates all logic to service layer"
    - "No direct email sending or token generation in controller"
```

## Worked Example 2: Bearer-Token Check on One Endpoint

This feature does **not** need layers. It is shown with a Hono/Bun API, but the shape is the same in any framework with middleware.

**Requirement:** protect one HTTP endpoint with a static bearer token. The token is compared against a SHA-256 hash held in environment config, a failed check returns 401, and every allow/deny decision writes one log line.

**Repository facts found in Phase 1:** a `src/middleware/` folder already holds a similar request middleware, `src/config/env.ts` already parses and validates environment settings, and the app already has a logger.

**Bad Task Breakdown (Anti-Pattern 6):**
```yaml
- task_id: "DEV-001"
  title: "Create token config parser"           # ❌ One setting; env.ts already parses settings
  files: ["src/mcp-auth/token-config.parser.ts"] # ❌ New folder beside an existing middleware folder
- task_id: "DEV-002"
  title: "Create token auth service"            # ❌ One caller, no external system
  files: ["src/mcp-auth/token-auth.service.ts"]
- task_id: "DEV-003"
  title: "Create auth middleware that calls the service"
  files: ["src/mcp-auth/token-auth.middleware.ts"]
```

**Good Task Breakdown:**
```yaml
- task_id: "DEV-001"
  title: "Add bearer-token middleware for the endpoint"
  files:
    - modify src/config/env.ts                  # add the token hash setting to the existing schema
    - create src/middleware/bearer-token.ts     # sits beside the existing middleware
    - modify src/app.ts                         # mount the middleware on the one route
  instructions: |
    - In src/config/env.ts, read and validate the token hash setting with the existing schema
    - In src/middleware/bearer-token.ts, export a pure function
      decide(authorizationHeader, expectedHash) → { allow, reason }
      that hashes the presented token with SHA-256 and compares it in constant time
    - In the same file, export the middleware: call decide(), write one log line with the
      existing logger, return 401 on deny, call next() on allow
  acceptance_criteria:
    - "A request without a valid bearer token gets 401"
    - "A request with a valid token reaches the endpoint"
    - "Each decision writes exactly one log line and never logs the token"
  notes: "No new folder or service: one caller, no external system (Proportionality)."
```

QA stays in proportion too: one unit-test file that calls `decide()` directly for the allow, deny, missing-header, and malformed-header cases, plus a test of the middleware through the framework's in-process request helper (for example `app.request()` in Hono) for the 401 path. No server process, no end-to-end harness.
