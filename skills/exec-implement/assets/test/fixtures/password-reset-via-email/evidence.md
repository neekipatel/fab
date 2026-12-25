# Evidence: Password reset via email — confirm reset links work once, expire after 24 hours, and never reveal accounts

| Field | Value |
|---|---|
| **Plan ID** | PLAN-20261113-001 |
| **Feature** | password-reset-via-email |
| **Plan Version** | 0.1 |
| **Version** | 0.1 |
| **Status** | Ready |
| **Created** | 2026-11-13T18:00:00Z |
| **Source Artifacts** | `thoughts/password-reset-via-email/plan.md`, `thoughts/password-reset-via-email/prd.md` |

---

## 1. Review Overview

### 1.1 Summary

Signed-out users can request an emailed reset link and set a new password. The reviewer decides whether the new token table migrates and rolls back safely, whether the reset service enforces single use and the 24-hour expiry, and whether the two endpoints behave the same for known and unknown addresses so they cannot be used to discover accounts.

### 1.2 Change Types

| Change Type | Signals | Source Refs |
|---|---|---|
| database | DEV-001 creates a token table with a forward and a down migration | `DEV-001` |
| service | DEV-002 owns token creation, expiry, and single-use rules | `DEV-002`, `QA-001-S01`, `QA-001-S02` |
| api | DEV-003 adds request and confirm endpoints | `DEV-003`, `FR-1` |
| security | Reset tokens are credentials and the request endpoint must not reveal which emails exist | `FR-2`, `FR-3`, `US-2` |

### 1.3 Evidence Capabilities

| Capability | Command or Path | Source |
|---|---|---|
| Migration runner | `npm run db:migrate` | `repository` |
| Service unit tests | `npx jest src/services/password-reset/password-reset.service.test.ts` | `QA-001` |
| Local API server | `npm run dev` | `repository` |

### 1.4 Classification Notes

_None_

## 2. Evidence Items

### EVID-001: Does the token table migrate and roll back cleanly?

| Field | Value |
|---|---|
| **Change Types** | `database` |
| **Source Refs** | `DEV-001` |

#### Instructions

Start the documented disposable local database, seed two synthetic users, and run `npm run db:migrate`. Record the schema before and after, then apply `db/migrations/20261113_password_reset_tokens.down.sql` and confirm the original schema and both users are unchanged.

#### Artifacts

| Path |
|---|
| `database-review-report.md` |
| `database-schema-diff.sql` |
| `database-review-kit.zip` |

#### Acceptance

- The schema diff adds only the password reset token table and its index.
- The down migration restores the original schema and leaves both synthetic users untouched.

### EVID-002: Are tokens single-use, expiring, and non-enumerating through the real endpoints?

| Field | Value |
|---|---|
| **Change Types** | `service`, `api`, `security` |
| **Source Refs** | `DEV-002`, `DEV-003`, `QA-001-S01`, `QA-001-S02`, `FR-1`, `FR-2`, `FR-3` |

#### Instructions

Run `npx jest src/services/password-reset/password-reset.service.test.ts` for the service rules, then start `npm run dev` against the disposable database and import the focused Postman collection. Request a reset for a synthetic known and unknown email, confirm with a fresh token, replay it, and confirm with a token whose clock is advanced past 24 hours.

#### Artifacts

| Path |
|---|
| `service-review-cases.json` |
| `service-review-results.json` |
| `api-review.postman_collection.json` |
| `api-review.postman_environment.json` |
| `api-review-report.html` |
| `security-auth-cases.json` |
| `security-auth-results.json` |

#### Acceptance

- Known and unknown emails receive identical status codes and bodies.
- A fresh token resets the password once; replaying it and using an expired token are both rejected.
- No artifact contains a raw token, password, or real email address.

## 3. Summary

| Field | Value |
|---|---|
| **Total Evidence Items** | 2 |
| **Primary Change Types** | `database`, `service`, `api` |
| **Security Overlay** | Yes |
| **Evidence Complete** | Yes |

**Blockers**

_None_
