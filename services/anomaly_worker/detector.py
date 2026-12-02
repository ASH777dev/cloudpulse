from dataclasses import dataclass

from services.schemas import TelemetryEvent


@dataclass(frozen=True)
class DetectionResult:
    is_anomaly: bool
    severity: str
    reason: str | None


def evaluate_telemetry(event: TelemetryEvent) -> DetectionResult:
    reasons: list[str] = []
    severity = "OK"

    if event.motor_temp_c >= 95.0:
        reasons.append(f"THERMAL_CRITICAL ({event.motor_temp_c:.1f}C)")
        severity = "CRITICAL"
    elif event.motor_temp_c >= 80.0:
        reasons.append(f"THERMAL_WARNING ({event.motor_temp_c:.1f}C)")
        if severity != "CRITICAL":
            severity = "HIGH"

    if event.battery_pct <= 12.0:
        reasons.append(f"BATTERY_CRITICAL ({event.battery_pct:.1f}%)")
        severity = "CRITICAL"

    if event.speed_kmh >= 90.0:
        reasons.append(f"OVERSPEED ({event.speed_kmh:.1f} km/h)")
        if severity != "CRITICAL":
            severity = "HIGH"

    if not reasons:
        return DetectionResult(is_anomaly=False, severity="OK", reason=None)

    return DetectionResult(
        is_anomaly=True,
        severity=severity,
        reason=" | ".join(reasons),
    )