import pytest
from fastapi.testclient import TestClient

from services.anomaly_worker import main as worker_module
from services.anomaly_worker.detector import evaluate_telemetry
from services.ingestion_api import main as ingestion_module
from services.schemas import TelemetryEvent


def test_detector_normal_telemetry() -> None:
    event = TelemetryEvent(
        vehicle_id="EV-101",
        latitude=12.97,
        longitude=77.59,
        speed_kmh=48.0,
        battery_pct=72.0,
        motor_temp_c=58.0,
    )
    res = evaluate_telemetry(event)
    assert res.is_anomaly is False
    assert res.severity == "OK"
    assert res.reason is None


def test_detector_multiple_faults_prioritizes_critical() -> None:
    event = TelemetryEvent(
        vehicle_id="EV-102",
        latitude=12.97,
        longitude=77.59,
        speed_kmh=105.0,
        battery_pct=9.5,
        motor_temp_c=99.2,
    )
    res = evaluate_telemetry(event)
    assert res.is_anomaly is True
    assert res.severity == "CRITICAL"
    assert res.reason is not None
    assert "THERMAL_CRITICAL" in res.reason
    assert "BATTERY_CRITICAL" in res.reason
    assert "OVERSPEED" in res.reason


def test_ingestion_rejects_out_of_bounds_battery() -> None:
    client = TestClient(ingestion_module.app)
    resp = client.post(
        "/v1/telemetry",
        json={
            "vehicle_id": "EV-103",
            "latitude": 12.97,
            "longitude": 77.59,
            "speed_kmh": 45.0,
            "battery_pct": 145.0,
            "motor_temp_c": 55.0,
        },
    )
    assert resp.status_code == 422


def test_ingestion_accepts_and_dispatches(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_dispatch(_: TelemetryEvent) -> tuple[str, str | None]:
        return "qstash", "msg_test_123"

    monkeypatch.setattr(ingestion_module, "_dispatch_event", fake_dispatch)
    client = TestClient(ingestion_module.app)

    resp = client.post(
        "/v1/telemetry",
        json={
            "event_id": "evt-unit-001",
            "vehicle_id": "EV-104",
            "latitude": 12.97,
            "longitude": 77.59,
            "speed_kmh": 52.0,
            "battery_pct": 66.0,
            "motor_temp_c": 61.0,
        },
    )
    assert resp.status_code == 202
    body = resp.json()
    assert body["status"] == "accepted"
    assert body["delivery_mode"] == "qstash"
    assert body["message_id"] == "msg_test_123"


def test_worker_rejects_unsigned_request_in_qstash_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("DELIVERY_MODE", "qstash")
    monkeypatch.setenv("QSTASH_CURRENT_SIGNING_KEY", "sig_current_test")
    monkeypatch.setenv("QSTASH_NEXT_SIGNING_KEY", "sig_next_test")

    client = TestClient(worker_module.app)
    resp = client.post(
        "/v1/process",
        json={
            "vehicle_id": "EV-105",
            "latitude": 12.97,
            "longitude": 77.59,
            "speed_kmh": 40.0,
            "battery_pct": 80.0,
            "motor_temp_c": 52.0,
        },
    )
    assert resp.status_code == 401


def test_worker_simulates_failure_for_dlq(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DELIVERY_MODE", "local")
    client = TestClient(worker_module.app)
    resp = client.post(
        "/v1/process",
        json={
            "vehicle_id": "EV-105",
            "latitude": 12.97,
            "longitude": 77.59,
            "speed_kmh": 40.0,
            "battery_pct": 80.0,
            "motor_temp_c": 52.0,
            "simulate_failure": True,
        },
    )
    assert resp.status_code == 500