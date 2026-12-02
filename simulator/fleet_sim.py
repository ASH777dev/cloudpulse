import argparse
import random
import time
from datetime import UTC, datetime
from uuid import uuid4

import httpx

FLEET = [
    {"id": "EV-101", "lat": 12.9716, "lon": 77.5946, "battery": 86.0},
    {"id": "EV-102", "lat": 12.9352, "lon": 77.6245, "battery": 74.0},
    {"id": "EV-103", "lat": 12.9279, "lon": 77.6271, "battery": 62.0},
    {"id": "EV-104", "lat": 12.9698, "lon": 77.7500, "battery": 51.0},
    {"id": "EV-105", "lat": 13.0358, "lon": 77.5970, "battery": 38.0},
]


def build_event(
    vehicle: dict[str, float | str], fault_rate: float, poison_pill: bool = False
) -> dict[str, object]:
    vehicle["lat"] = float(vehicle["lat"]) + random.uniform(-0.002, 0.002)
    vehicle["lon"] = float(vehicle["lon"]) + random.uniform(-0.002, 0.002)
    vehicle["battery"] = max(5.0, float(vehicle["battery"]) - random.uniform(0.2, 1.4))

    speed = round(random.uniform(25.0, 68.0), 1)
    temp = round(random.uniform(44.0, 68.0), 1)
    battery = round(float(vehicle["battery"]), 1)

    if random.random() < fault_rate:
        fault_type = random.choice(["thermal", "overspeed", "battery"])
        if fault_type == "thermal":
            temp = round(random.uniform(96.0, 114.0), 1)
        elif fault_type == "overspeed":
            speed = round(random.uniform(94.0, 118.0), 1)
        else:
            battery = round(random.uniform(6.0, 11.5), 1)

    return {
        "event_id": str(uuid4()),
        "vehicle_id": vehicle["id"],
        "latitude": round(float(vehicle["lat"]), 6),
        "longitude": round(float(vehicle["lon"]), 6),
        "speed_kmh": speed,
        "battery_pct": battery,
        "motor_temp_c": temp,
        "recorded_at": datetime.now(UTC).isoformat(),
        "simulate_failure": poison_pill,
    }


def run_simulator(
    target: str, count: int, interval: float, fault_rate: float, poison_pill: bool
) -> None:
    endpoint = f"{target.rstrip('/')}/v1/telemetry"
    print(f"Streaming {count} events to {endpoint} (fault_rate={fault_rate})")

    with httpx.Client(timeout=15.0) as client:
        for idx in range(count):
            vehicle = FLEET[idx % len(FLEET)]
            is_poison = poison_pill and idx == count - 1
            payload = build_event(vehicle, fault_rate, poison_pill=is_poison)
            resp = client.post(endpoint, json=payload)
            tag = "POISON-PILL" if is_poison else f"temp={payload['motor_temp_c']}C speed={payload['speed_kmh']}km/h batt={payload['battery_pct']}%"
            print(f"[{idx + 1:02d}/{count}] {vehicle['id']} -> HTTP {resp.status_code} | {tag}")
            if idx < count - 1 and interval > 0:
                time.sleep(interval)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="CloudPulse Live EV Fleet Simulator")
    parser.add_argument("--target", default="http://127.0.0.1:8000")
    parser.add_argument("--count", type=int, default=15)
    parser.add_argument("--interval", type=float, default=0.35)
    parser.add_argument("--fault-rate", type=float, default=0.30)
    parser.add_argument("--poison-pill", action="store_true")
    args = parser.parse_args()

    run_simulator(
        target=args.target,
        count=args.count,
        interval=args.interval,
        fault_rate=args.fault_rate,
        poison_pill=args.poison_pill,
    )