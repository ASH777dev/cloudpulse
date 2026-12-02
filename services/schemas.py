from datetime import UTC, datetime
from uuid import uuid4

from pydantic import BaseModel, Field


class TelemetryEvent(BaseModel):
    event_id: str = Field(default_factory=lambda: str(uuid4()))
    vehicle_id: str = Field(min_length=2, max_length=32)
    latitude: float = Field(ge=-90.0, le=90.0)
    longitude: float = Field(ge=-180.0, le=180.0)
    speed_kmh: float = Field(ge=0.0, le=220.0)
    battery_pct: float = Field(ge=0.0, le=100.0)
    motor_temp_c: float = Field(ge=-20.0, le=200.0)
    recorded_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC)
    )
    simulate_failure: bool = False


class IngestResponse(BaseModel):
    status: str
    delivery_mode: str
    event_id: str
    vehicle_id: str
    message_id: str | None = None


class WorkerResponse(BaseModel):
    status: str
    event_id: str
    vehicle_id: str
    is_anomaly: bool
    severity: str
    reason: str | None = None