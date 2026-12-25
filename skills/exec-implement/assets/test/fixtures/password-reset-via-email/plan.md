# Plan: Password reset via email — add self-service password reset with expiring email links

| Field | Value |
|---|---|
| **Plan ID** | PLAN-20261113-001 |
| **Slug** | PLAN-20261113-001-password-reset-via-email |
| **Feature** | password-reset-via-email |
| **Version** | 0.1 |
| **Status** | Ready |
| **Created** | 2026-11-13T15:04:00Z |
| **Source Artifacts** | `thoughts/password-reset-via-email/prd.md` |

---

## 1. Analysis

### 1.1 Summary

People who forget their password can ask for a reset link by email and choose a new password. Each link works once and stops working after 24 hours, so an old email cannot be used to take over an account.

### 1.2 Complexity

| Complexity | Estimated Effort |
|---|---|
| medium | M |

### 1.3 Impacted Areas

| Area | Description | Files |
|---|---|---|
| database | A new table remembers each reset request and when it expires | `db/migrations/*_password_reset_tokens.sql` |
| service | New rules create, check, and use up reset links | `src/services/password-reset/` |
| api | Two new endpoints accept reset requests and new passwords | `src/api/auth/` |

### 1.4 Dependencies

| Kind | Dependency |
|---|---|
| Internal | The existing user accounts, which hold each person's email address and password |
| External | SendGrid, the email service that delivers the reset message |

### 1.5 Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Someone could guess a reset link | high | Make every link long and random, and store only a scrambled copy of it |

### 1.6 Breaking Changes

| Has Breaking Changes | Migration Required |
|---|---|
| No | Yes |

**Details**

_None_

## 2. Implementation Tasks

### DEV-001: Add password reset token table

| Type | Priority | Effort | Agent | Depends On | Must Complete First |
|---|---|---|---|---|---|
| migration | 1 | S | hono-developer | _None_ | Yes |

#### Context

| Field | Value |
|---|---|
| **Relevant Files** | `db/migrations/20260101_users.sql` |
| **Patterns to Follow** | Timestamped SQL migrations with a paired down script |
| **Related Docs** | _None_ |

#### Instructions

1. Create the `password_reset_tokens` table with `user_id`, `token_hash`, `expires_at`, and `used_at`.
2. Add the matching down migration.

```sql
CREATE TABLE password_reset_tokens (id uuid PRIMARY KEY);
```

#### Files

| Change | Path |
|---|---|
| create | `db/migrations/20261113_password_reset_tokens.sql` |
| create | `db/migrations/20261113_password_reset_tokens.down.sql` |

#### Acceptance Criteria

- [ ] The up migration creates the table with an index on `token_hash`.
- [ ] The down migration drops the table.

#### Notes

_None_

### DEV-002: Create password reset service

| Type | Priority | Effort | Agent | Depends On | Must Complete First |
|---|---|---|---|---|---|
| service | 1 | M | auto | `DEV-001` | Yes |

#### Context

| Field | Value |
|---|---|
| **Relevant Files** | `src/services/user/user.service.ts`, `src/clients/email.client.ts` |
| **Patterns to Follow** | Services own logic and call thin clients |
| **Related Docs** | `docs/architecture.md` |

#### Instructions

1. Implement `requestReset(email)`, `validateToken(token)`, and `resetPassword(token, password)`.
2. Expire tokens after `PASSWORD_RESET_TTL_HOURS` hours.

#### Files

| Change | Path |
|---|---|
| create | `src/services/password-reset/password-reset.service.ts` |
| modify | `src/services/index.ts` |

#### Acceptance Criteria

- [ ] Tokens are 32 random bytes and only their hash is stored.
- [ ] A used or expired token is rejected.

#### Notes

Never reveal whether an email address has an account.

### DEV-003: Add password reset endpoints

| Type | Priority | Effort | Agent | Depends On | Must Complete First |
|---|---|---|---|---|---|
| api | 2 | S | auto | `DEV-002` | Yes |

#### Context

| Field | Value |
|---|---|
| **Relevant Files** | `src/api/auth/login.controller.ts` |
| **Patterns to Follow** | Thin controllers that delegate to services |
| **Related Docs** | _None_ |

#### Instructions

1. Add `POST /auth/reset-request` and `POST /auth/reset`, delegating to the service.

#### Files

| Change | Path |
|---|---|
| create | `src/api/auth/password-reset.controller.ts` |
| modify | `src/api/auth/routes.ts` |

#### Acceptance Criteria

- [ ] Both endpoints delegate all logic to the service.

#### Notes

_None_

## 3. QA Tasks

### QA-001: Password reset service tests

| Type | Priority | Agent | Depends On |
|---|---|---|---|
| unit | 1 | auto | `DEV-002` |

#### Scope

| Field | Value |
|---|---|
| **Description** | Token creation, validation, expiry, and single use |
| **Components Under Test** | `PasswordResetService` |

#### Test Location

| Field | Value |
|---|---|
| **Directories** | `src/services/password-reset/` |
| **Filename Pattern** | `*.test.ts` |

#### Files

| Change | Path |
|---|---|
| create | `src/services/password-reset/password-reset.service.test.ts` |

#### Test Scenarios

##### QA-001-S01: Valid token resets the password

| Field | Value |
|---|---|
| **Type** | happy_path |
| **Given** | A token issued 1 hour ago and never used |
| **When** | `resetPassword` is called with a new password |
| **Then** | The password changes and the token is marked used |
| **Inputs** | `{"password": "N3w-passw0rd!"}` |
| **Expected Outputs** | `{"ok": true}` |

##### QA-001-S02: Expired token is rejected

| Field | Value |
|---|---|
| **Type** | error_case |
| **Given** | A token issued 25 hours ago |
| **When** | `resetPassword` is called |
| **Then** | The call fails with a token-expired error |
| **Inputs** | _None_ |
| **Expected Outputs** | _None_ |

#### Coverage Requirements

| Field | Value |
|---|---|
| **Minimum Coverage** | 90% |
| **Critical Paths** | Token expiry, single use |

## 4. Deployment

### 4.1 Environment Variables

| Change | Name | Description | Required | Default |
|---|---|---|---|---|
| add | `PASSWORD_RESET_TTL_HOURS` | Hours before a reset link expires | No | `24` |

### 4.2 Migrations

| Field | Value |
|---|---|
| **Required** | Yes |
| **Type** | database |
| **Scripts** | `db/migrations/20261113_password_reset_tokens.sql` |
| **Rollback Scripts** | `db/migrations/20261113_password_reset_tokens.down.sql` |

**Notes**

Run before deploying the new service code.

### 4.3 Feature Flags

| Field | Value |
|---|---|
| **Required** | No |

**Flags**

_None_

## 5. Execution Order

| Phase | Name | Tasks | Parallel |
|---|---|---|---|
| 1 | Database Setup | `DEV-001` | No |
| 2 | Core Implementation | `DEV-002`, `DEV-003` | No |
| 3 | QA | `QA-001` | No |

## 6. Summary

| Field | Value |
|---|---|
| **Total Dev Tasks** | 3 |
| **Total QA Tasks** | 1 |
| **Critical Path** | `DEV-001` → `DEV-002` → `DEV-003` |
| **Estimated Total Effort** | M |
| **Ready for Implementation** | Yes |

**Blockers**

_None_
