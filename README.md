# CloudPulse — Event-Driven EV Fleet Telemetry & Anomaly Platform

[![CloudPulse CI](https://github.com/ASH777dev/cloudpulse/actions/workflows/ci.yml/badge.svg)](https://github.com/ASH777dev/cloudpulse/actions/workflows/ci.yml)
![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Microservices-009688?logo=fastapi&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-Operations%20Console-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/Neon-PostgreSQL-336791?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Non--Root%20Containers-2496ED?logo=docker&logoColor=white)

**CloudPulse** is a decoupled, event-driven IoT telemetry and anomaly detection platform built for real-time electric vehicle (EV) fleet monitoring. It separates high-throughput HTTP ingestion from stateful anomaly processing via a signed message broker with exponential backoff retries, Dead-Letter Queue (DLQ) isolation, idempotent PostgreSQL persistence, and a live Next.js operations console—running on a **₹0/month cloud architecture**.

---

## Live Production Links

| Component | Platform | Live Endpoint |
| :--- | :--- | :--- |
| **Operations Console (Frontend)** | Vercel | `https://cloudpulse-tau.vercel.app/` |
| **Ingestion & Fleet API** | Render (Docker, Singapore) | `https://cloudpulse-ingestion.onrender.com/health` |
| **Interactive OpenAPI Docs** | FastAPI Swagger UI | `https://cloudpulse-ingestion.onrender.com/docs` |
| **CI/CD Pipeline** | GitHub Actions | [3-Job CI Workflow](https://github.com/ASH777dev/cloudpulse/actions/workflows/ci.yml) |

---

## System Architecture

```mermaid
flowchart LR
    subgraph Producers["Telemetry Producers"]
        SIM["Python EV Fleet Simulator<br/>(simulator/fleet_sim.py)"]
        LAB["Browser Fault Injection Lab<br/>(Next.js Console)"]
    end

    subgraph Edge["Ingestion Microservice (Render)"]
        API["ingestion-api (FastAPI)<br/>Pydantic Validation • 202 Accepted"]
    end

    subgraph Broker["Async Event Bus (Upstash QStash)"]
        Q["QStash Queue<br/>JWT Signing • Deduplication<br/>Retries: 2s → 4s → 8s"]
        DLQ["Dead-Letter Queue (DLQ)<br/>Poison-Pill Isolation"]
    end

    subgraph Consumer["Processing Microservice (Render)"]
        WRK["anomaly-worker (FastAPI)<br/>Upstash-Signature Verification<br/>Deterministic Rule Engine"]
    end

    subgraph Storage["Neon Serverless PostgreSQL"]
        LIVE[("vehicles_live<br/>Conditional UPSERT")]
        HIST[("telemetry_events<br/>Idempotent Event Log")]
        ALERTS[("anomaly_alerts<br/>Ack Workflow")]
    end

    subgraph UI["Observability (Vercel)"]
        DASH["CloudPulse Operations Console<br/>5s Polling • Alert Ack • DLQ Viewer"]
    end

    SIM -- "POST /v1/telemetry" --> API
    LAB -- "POST /v1/telemetry" --> API
    API -- "Publish + Retry Headers" --> Q
    Q -- "Signed Push (Upstash-Signature)" --> WRK
    Q -. "Exhausted 3x Retries" .-> DLQ
    WRK -- "Single Atomic TX" --> LIVE
    WRK -- "ON CONFLICT DO NOTHING" --> HIST
    WRK -- "HIGH / CRITICAL Faults" --> ALERTS
    DASH -- "GET /v1/fleet, /v1/alerts, /v1/telemetry/recent" --> API
    DASH -- "GET /v1/dlq" --> API
    API -- "Read Pool (PgBouncer)" --> Storage
    API -- "Query DLQ API" --> DLQ
```

---

## Fault Tolerance & Poison-Pill Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Client as Simulator / Browser Lab
    participant Ingest as ingestion-api (Render)
    participant QStash as Upstash QStash
    participant Worker as anomaly-worker (Render)
    participant DB as Neon PostgreSQL
    participant DLQ as QStash DLQ

    Note over Client,Worker: Path A — Normal & Anomaly Telemetry
    Client->>Ingest: POST /v1/telemetry (validated JSON)
    Ingest->>QStash: Publish (Upstash-Retries: 3, Deduplication-Id)
    Ingest-->>Client: 202 Accepted (decoupled response)
    QStash->>Worker: POST /v1/process + Upstash-Signature JWT
    Worker->>Worker: Verify JWT signature & score thresholds
    Worker->>DB: Atomic TX (telemetry_events + vehicles_live + anomaly_alerts)
    Worker-->>QStash: 200 OK

    Note over Client,DLQ: Path B — Poison-Pill Isolation & Unsigned Protection
    Client->>Worker: Direct unsigned POST /v1/process
    Worker-->>Client: 401 Unauthorized (blocked)

    Client->>Ingest: POST /v1/telemetry (simulate_failure: true)
    Ingest->>QStash: Publish event
    Ingest-->>Client: 202 Accepted
    loop 3x Exponential Backoff (2s, 4s, 8s)
        QStash->>Worker: Signed delivery attempt
        Worker-->>QStash: 500 Internal Server Error
    end
    QStash->>DLQ: Route failed payload for inspection & replay
```

---

## Key Engineering Highlights

* **Cryptographic Webhook Verification:** `anomaly-worker` enforces `Upstash-Signature` JWT verification via `qstash.Receiver` against rotating signing keys (`QSTASH_CURRENT_SIGNING_KEY` / `QSTASH_NEXT_SIGNING_KEY`) and `WORKER_PUBLIC_URL`, rejecting forged direct calls with `401 Unauthorized`.
* **Idempotency & Out-of-Order Guard:** At-least-once broker deliveries are safely absorbed via `ON CONFLICT (event_id) DO NOTHING` on `telemetry_events` and `anomaly_alerts`. Live state updates use `WHERE vehicles_live.last_seen_at <= EXCLUDED.last_seen_at` so delayed packets never overwrite newer readings.
* **Deterministic Anomaly Engine:** Evaluates thermal (`>= 80°C` warning, `>= 95°C` critical), overspeed (`>= 90 km/h`), and battery depletion (`<= 12%`) rules inside an atomic database transaction.
* **Fast Exponential Retry & DLQ Inspection:** Configured `Upstash-Retry-Delay: pow(2, retried) * 2000` (2s, 4s, 8s) with `Upstash-Deduplication-Id` so poison-pill payloads fail cleanly into QStash's Dead-Letter Queue and surface inside `/v1/dlq` and the Operations Console.
* **Production Containers & 3-Job CI:** Non-root `python:3.12-slim` Dockerfiles (`Dockerfile.ingestion`, `Dockerfile.worker`) paired with GitHub Actions validating Ruff linting, `pytest` unit tests, Docker image builds, ESLint, and Next.js production builds on every push.

---

## API Reference (`ingestion-api`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Verifies PostgreSQL pool connectivity and active `delivery_mode` (`local` or `qstash`) |
| `POST` | `/v1/telemetry` | Validates EV telemetry payload and enqueues asynchronously (`202 Accepted`) |
| `GET` | `/v1/fleet` | Returns fleet KPI summary and live state for all vehicles (`vehicles_live`) |
| `GET` | `/v1/alerts?limit=50` | Lists recent `HIGH` and `CRITICAL` anomaly alerts |
| `POST` | `/v1/alerts/{alert_id}/ack` | Marks an active alert as acknowledged in Neon PostgreSQL |
| `GET` | `/v1/telemetry/recent?limit=40` | Returns the latest persisted telemetry events |
| `GET` | `/v1/dlq` | Fetches captured poison-pill messages from the Upstash QStash DLQ |

---

## Repository Structure

```text
cloudpulse/
├── .github/workflows/ci.yml      # 3-job CI: Python lint/test, Docker builds, Next.js build
├── Dockerfile.ingestion          # Non-root container for ingestion-api
├── Dockerfile.worker             # Non-root container for anomaly-worker
├── pyproject.toml                # pytest pythonpath and Ruff configuration
├── services/
│   ├── db.py                     # psycopg_pool configured for Neon PgBouncer
│   ├── init_db.py                # Idempotent SQL schema & index initializer
│   ├── schemas.py                # Shared Pydantic v2 event contracts
│   ├── ingestion_api/main.py     # Async publisher + fleet/alert/DLQ read API
│   └── anomaly_worker/
│       ├── detector.py           # Pure anomaly threshold engine
│       └── main.py               # QStash-verified consumer + transactional Postgres writes
├── simulator/fleet_sim.py        # CLI EV fleet stream & poison-pill fault injector
├── tests/test_cloudpulse.py      # Offline pytest suite (detector, schema, 401 guard, DLQ fault)
└── dashboard/                    # Next.js App Router + Tailwind Operations Console
```

---

## Local Development Quickstart

```bash
# 1. Configure environment
cp .env.example .env   # Add your Neon DATABASE_URL and QStash keys

# 2. Install Python dependencies and initialize database schema
python -m venv .venv
source .venv/bin/activate   # Windows: .\.venv\Scripts\Activate.ps1
pip install -r services/requirements.txt
python services/init_db.py

# 3. Run static analysis and unit tests
ruff check .
pytest -v

# 4. Run both microservices locally (DELIVERY_MODE=local)
uvicorn services.anomaly_worker.main:app --port 8001 --reload
uvicorn services.ingestion_api.main:app --port 8000 --reload

# 5. Stream simulated EV telemetry
python simulator/fleet_sim.py --count 15 --fault-rate 0.35

# 6. Run the Next.js Operations Console
cd dashboard && npm ci && npm run dev
```

---

## Author

**Moghal Ashraf Baig** — B.Tech CSE (2027) | Cloud, Backend & Distributed Systems  
GitHub: [@ASH777dev](https://github.com/ASH777dev)