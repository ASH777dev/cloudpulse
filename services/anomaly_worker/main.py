import os
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request
from pydantic import ValidationError
from qstash import Receiver

from services.anomaly_worker.detector import evaluate_telemetry
from services.db import close_pool, get_pool
from services.schemas import TelemetryEvent, WorkerResponse

ROOT_ENV = Path(__file__).resolve().parent.parent.parent / ".env"
load_dotenv(ROOT_ENV)


@asynccontextmanager
async def lifespan(_: FastAPI):
    yield
    close_pool()


app = FastAPI(title="CloudPulse Anomaly Worker", version="1.0.0", lifespan=lifespan)


def _verify_qstash_signature(request: Request, raw_body: bytes) -> None:
    if os.getenv("DELIVERY_MODE", "local").lower() != "qstash":
        return

    signature = request.headers.get("Upstash-Signature")
    current_key = os.getenv("QSTASH_CURRENT_SIGNING_KEY", "")
    next_key = os.getenv("QSTASH_NEXT_SIGNING_KEY", "")
    worker_url = os.getenv("WORKER_PUBLIC_URL", "")

    if not signature or not current_key or not next_key:
        raise HTTPException(
            status_code=401,
            detail="Missing QStash signature or signing keys.",
        )

    receiver = Receiver(
        current_signing_key=current_key,
        next_signing_key=next_key,
    )
    try:
        receiver.verify(
            body=raw_body.decode("utf-8"),
            signature=signature,
            url=worker_url or str(request.url),
        )
    except Exception as exc:
        raise HTTPException(
            status_code=401,
            detail="Invalid QStash signature.",
        ) from exc


@app.get("/health")
def health() -> dict[str, str]:
    with get_pool().connection() as conn, conn.cursor() as cur:
        cur.execute("SELECT 1;")
        cur.fetchone()
    return {
        "status": "ok",
        "service": "anomaly-worker",
        "delivery_mode": os.getenv("DELIVERY_MODE", "local"),
    }


@app.post("/v1/process", response_model=WorkerResponse)
async def process_event(request: Request) -> WorkerResponse:
    raw_body = await request.body()
    _verify_qstash_signature(request, raw_body)

    try:
        event = TelemetryEvent.model_validate_json(raw_body)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=exc.errors()) from exc

    if event.simulate_failure:
        raise HTTPException(
            status_code=500,
            detail="Simulated processing fault for retry/DLQ verification.",
        )

    result = evaluate_telemetry(event)

    with get_pool().connection() as conn, conn.transaction(), conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO telemetry_events (
                event_id, vehicle_id, latitude, longitude,
                speed_kmh, battery_pct, motor_temp_c,
                is_anomaly, anomaly_reason, recorded_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (event_id) DO NOTHING;
            """,
            (
                event.event_id,
                event.vehicle_id,
                event.latitude,
                event.longitude,
                event.speed_kmh,
                event.battery_pct,
                event.motor_temp_c,
                result.is_anomaly,
                result.reason,
                event.recorded_at,
            ),
        )

        if cur.rowcount == 0:
            return WorkerResponse(
                status="duplicate_ignored",
                event_id=event.event_id,
                vehicle_id=event.vehicle_id,
                is_anomaly=result.is_anomaly,
                severity=result.severity,
                reason=result.reason,
            )

        cur.execute(
            """
            INSERT INTO vehicles_live (
                vehicle_id, latitude, longitude, speed_kmh,
                battery_pct, motor_temp_c, status,
                last_anomaly_reason, last_seen_at
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (vehicle_id) DO UPDATE SET
                latitude = EXCLUDED.latitude,
                longitude = EXCLUDED.longitude,
                speed_kmh = EXCLUDED.speed_kmh,
                battery_pct = EXCLUDED.battery_pct,
                motor_temp_c = EXCLUDED.motor_temp_c,
                status = EXCLUDED.status,
                last_anomaly_reason = EXCLUDED.last_anomaly_reason,
                last_seen_at = EXCLUDED.last_seen_at
            WHERE vehicles_live.last_seen_at <= EXCLUDED.last_seen_at;
            """,
            (
                event.vehicle_id,
                event.latitude,
                event.longitude,
                event.speed_kmh,
                event.battery_pct,
                event.motor_temp_c,
                result.severity,
                result.reason,
                event.recorded_at,
            ),
        )

        if result.is_anomaly and result.reason:
            cur.execute(
                """
                INSERT INTO anomaly_alerts (
                    event_id, vehicle_id, severity, reason,
                    motor_temp_c, speed_kmh, battery_pct
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (event_id) DO NOTHING;
                """,
                (
                    event.event_id,
                    event.vehicle_id,
                    result.severity,
                    result.reason,
                    event.motor_temp_c,
                    event.speed_kmh,
                    event.battery_pct,
                ),
            )

    return WorkerResponse(
        status="processed",
        event_id=event.event_id,
        vehicle_id=event.vehicle_id,
        is_anomaly=result.is_anomaly,
        severity=result.severity,
        reason=result.reason,
    )       