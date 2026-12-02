import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from psycopg.rows import dict_row

from services.db import close_pool, get_pool
from services.schemas import IngestResponse, TelemetryEvent

ROOT_ENV = Path(__file__).resolve().parent.parent.parent / ".env"
load_dotenv(ROOT_ENV)


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    close_pool()


app = FastAPI(title="CloudPulse Ingestion API", version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


async def _dispatch_event(event: TelemetryEvent) -> tuple[str, str | None]:
    mode = os.getenv("DELIVERY_MODE", "local").lower()
    payload = event.model_dump(mode="json")

    async with httpx.AsyncClient(timeout=15.0) as client:
        if mode == "qstash":
            qstash_url = os.getenv(
                "QSTASH_URL", "https://qstash-eu-central-1.upstash.io"
            ).rstrip("/")
            qstash_token = os.getenv("QSTASH_TOKEN", "")
            worker_url = os.getenv("WORKER_PUBLIC_URL", "")
            if not qstash_token or not worker_url:
                raise HTTPException(
                    status_code=500,
                    detail="QSTASH_TOKEN and WORKER_PUBLIC_URL are required in qstash mode.",
                )

            resp = await client.post(
                f"{qstash_url}/v2/publish/{worker_url}",
                json=payload,
                headers={
                    "Authorization": f"Bearer {qstash_token}",
                    "Content-Type": "application/json",
                    "Upstash-Retries": "3",
                    "Upstash-Deduplication-Id": event.event_id,
                },
                resp = await client.post(
                 f"{qstash_url}/v2/publish/{worker_url}",
                 json=payload,
                 headers={
                     "Authorization": f"Bearer {qstash_token}",
                     "Content-Type": "application/json",
                     "Upstash-Retries": "3",
                     "Upstash-Retry-Delay": "pow(2, retried) * 2000",
                     "Upstash-Deduplication-Id": event.event_id,
                 },
             )
            )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=502,
                    detail=f"QStash publish failed ({resp.status_code}): {resp.text}",
                )
            data = resp.json()
            return "qstash", data.get("messageId")

        local_worker = os.getenv(
            "LOCAL_WORKER_URL", "http://127.0.0.1:8001/v1/process"
        )
        resp = await client.post(local_worker, json=payload)
        if resp.status_code >= 500:
            raise HTTPException(
                status_code=502,
                detail=f"Local worker fault ({resp.status_code}): {resp.text}",
            )
        if resp.status_code >= 400:
            raise HTTPException(status_code=resp.status_code, detail=resp.text)
        return "local", None


@app.get("/health")
def health() -> dict[str, str]:
    with get_pool().connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1;")
        cur.fetchone()
    return {
        "status": "ok",
        "service": "ingestion-api",
        "delivery_mode": os.getenv("DELIVERY_MODE", "local"),
    }


@app.post("/v1/telemetry", response_model=IngestResponse, status_code=202)
async def ingest_telemetry(event: TelemetryEvent) -> IngestResponse:
    mode, message_id = await _dispatch_event(event)
    return IngestResponse(
        status="accepted",
        delivery_mode=mode,
        event_id=event.event_id,
        vehicle_id=event.vehicle_id,
        message_id=message_id,
    )


@app.get("/v1/fleet")
def get_fleet_overview() -> dict[str, Any]:
    with get_pool().connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT vehicle_id, latitude, longitude, speed_kmh,
                   battery_pct, motor_temp_c, status,
                   last_anomaly_reason, last_seen_at
            FROM vehicles_live
            ORDER BY last_seen_at DESC;
            """
        )
        vehicles = cur.fetchall()

        cur.execute("SELECT COUNT(*) AS total_events FROM telemetry_events;")
        total_events = cur.fetchone()["total_events"]

        cur.execute(
            """
            SELECT COUNT(*) AS active_alerts
            FROM anomaly_alerts
            WHERE acknowledged = FALSE;
            """
        )
        active_alerts = cur.fetchone()["active_alerts"]

    avg_battery = (
        round(sum(v["battery_pct"] for v in vehicles) / len(vehicles), 1)
        if vehicles
        else 0.0
    )

    return {
        "summary": {
            "vehicle_count": len(vehicles),
            "total_events": total_events,
            "active_alerts": active_alerts,
            "avg_battery_pct": avg_battery,
            "delivery_mode": os.getenv("DELIVERY_MODE", "local"),
        },
        "vehicles": vehicles,
    }


@app.get("/v1/alerts")
def list_alerts(limit: int = Query(default=50, ge=1, le=200)) -> dict[str, Any]:
    with get_pool().connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT id, event_id, vehicle_id, severity, reason,
                   motor_temp_c, speed_kmh, battery_pct,
                   acknowledged, created_at
            FROM anomaly_alerts
            ORDER BY created_at DESC
            LIMIT %s;
            """,
            (limit,),
        )
        alerts = cur.fetchall()
    return {"alerts": alerts}


@app.post("/v1/alerts/{alert_id}/ack")
def acknowledge_alert(alert_id: int) -> dict[str, Any]:
    with get_pool().connection() as conn, conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
            UPDATE anomaly_alerts
            SET acknowledged = TRUE
            WHERE id = %s
            RETURNING id;
            """,
            (alert_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Alert not found.")
    return {"id": alert_id, "acknowledged": True}


@app.get("/v1/telemetry/recent")
def recent_telemetry(
    limit: int = Query(default=40, ge=1, le=200),
) -> dict[str, Any]:
    with get_pool().connection() as conn, conn.cursor(row_factory=dict_row) as cur:
        cur.execute(
            """
            SELECT event_id, vehicle_id, speed_kmh, battery_pct,
                   motor_temp_c, is_anomaly, anomaly_reason, recorded_at
            FROM telemetry_events
            ORDER BY recorded_at DESC
            LIMIT %s;
            """,
            (limit,),
        )
        events = cur.fetchall()
    return {"events": events}


@app.get("/v1/dlq")
async def list_dlq_messages() -> dict[str, Any]:
    qstash_url = os.getenv(
        "QSTASH_URL", "https://qstash-eu-central-1.upstash.io"
    ).rstrip("/")
    qstash_token = os.getenv("QSTASH_TOKEN", "")
    if not qstash_token:
        return {"count": 0, "messages": []}

    async with httpx.AsyncClient(timeout=10.0) as client:
        resp = await client.get(
            f"{qstash_url}/v2/dlq",
            headers={"Authorization": f"Bearer {qstash_token}"},
        )
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail=f"Unable to query QStash DLQ ({resp.status_code}).",
            )
        data = resp.json()
        messages = data.get("messages", [])
        return {"count": len(messages), "messages": messages}