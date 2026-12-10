# Architecture — iivent

This document describes the layered architecture, core data model, and booking state machine for **iivent**, established in Build 3.

## 1. Layered Architecture

```mermaid
flowchart TD
    Client["Client (Browser / API Consumer)"]
    Routes["HTTP & Routing Layer (src/http/)"]
    Services["Services Layer (src/services/)"]
    Rules["Domain Rules (src/domain/)"]
    Repos["Repositories & Storage (src/repositories/ / src/db/)"]

    Client --> Routes
    Routes --> Services
    Services --> Rules
    Services --> Repos
```

- **Routes (`src/http/`):** May parse HTTP requests, invoke the matching service, and format HTTP/JSON responses, and may not contain business rules or talk directly to storage.
- **Services (`src/services/`):** May orchestrate use cases by calling domain rules and repositories, and may not parse raw HTTP requests or build HTTP responses.
- **Domain Rules (`src/domain/`):** May enforce pure business invariants, state transitions, search, sorting, and error definitions, and may not depend on HTTP or database implementations.
- **Repositories (`src/repositories/`):** May read and persist domain entities in memory or SQLite, and may not contain HTTP handling or application-level authorization/business workflows.

## 2. Data Model

```mermaid
erDiagram
    USERS ||--o{ EVENTS : "organizes"
    USERS ||--o{ BOOKINGS : "places"
    EVENTS ||--|{ TICKET_TIERS : "offers"
    TICKET_TIERS ||--o{ BOOKINGS : "reserves"

    USERS {
        string id PK
        string email UK
        string name
        string role
        string createdAt
    }

    EVENTS {
        string id PK
        string organizerId FK
        string title
        string city
        string venue
        string startsAt
        string status
    }

    TICKET_TIERS {
        string id PK
        string eventId FK
        string name
        int priceCents
        int capacity
        int sold
    }

    BOOKINGS {
        string id PK
        string reference UK
        string eventId FK
        string tierId FK
        string userId FK
        int quantity
        int amountCents
        string status
        string createdAt
    }
```

## 3. Booking Life Cycle

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> paid : payment succeeds
    pending --> cancelled : cancelled or expired
    paid --> checked_in : scanned at door
    paid --> refunded : cancelled with refund
    paid --> cancelled : cancelled without refund
    checked_in --> [*]
    refunded --> [*]
    cancelled --> [*]
```

