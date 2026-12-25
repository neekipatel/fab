# PRD: Password reset via email

| Field | Value |
|---|---|
| **Feature** | Password reset via email |
| **Version** | 0.2 |
| **Status** | Ready |

## 4. User Stories

### US-1: Reset a forgotten password

As a signed-out user, I want a reset link by email so I can choose a new password.

### US-2: Old links stop working

As an account owner, I want old reset links to expire so an old email cannot take over my account.

## 6. Functional Requirements

| ID | Requirement | Priority |
|---|---|---|
| FR-1 | The system shall email a single-use reset link when a known email requests a reset. | Must |
| FR-2 | The system shall reject a reset link older than 24 hours. | Must |
| FR-3 | The system shall respond identically for known and unknown email addresses. | Must |
