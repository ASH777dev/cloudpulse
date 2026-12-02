"use client";

import { useCallback, useEffect, useState } from "react";
import {
  acknowledgeAlert,
  API_BASE_URL,
  AnomalyAlert,
  DlqMessage,
  fetchAlerts,
  fetchDlq,
  fetchFleet,
  fetchRecentTelemetry,
  FleetSummary,
  sendTelemetry,
  TelemetryRecord,
  VehicleLive,
} from "@/lib/api";

const SIM_VEHICLES = [
  { id: "EV-101", lat: 12.9716, lon: 77.5946 },
  { id: "EV-102", lat: 12.9352, lon: 77.6245 },
  { id: "EV-103", lat: 12.9279, lon: 77.6271 },
  { id: "EV-104", lat: 12.9698, lon: 77.75 },
  { id: "EV-105", lat: 13.0358, lon: 77.597 },
];

function statusBadgeClass(status: string): string {
  if (status === "CRITICAL") {
    return "bg-rose-500/20 text-rose-300 border-rose-500/40";
  }
  if (status === "HIGH") {
    return "bg-amber-500/20 text-amber-300 border-amber-500/40";
  }
  return "bg-emerald-500/20 text-emerald-300 border-emerald-500/40";
}

function formatTimestamp(iso?: string | number): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function decodeDlqBody(raw?: string): string {
  if (!raw) return "No payload body";
  try {
    return JSON.stringify(JSON.parse(raw));
  } catch {
    try {
      return atob(raw);
    } catch {
      return raw;
    }
  }
}

export default function OperationsConsole() {
  const [summary, setSummary] = useState<FleetSummary | null>(null);
  const [vehicles, setVehicles] = useState<VehicleLive[]>([]);
  const [alerts, setAlerts] = useState<AnomalyAlert[]>([]);
  const [events, setEvents] = useState<TelemetryRecord[]>([]);
  const [dlqCount, setDlqCount] = useState<number>(0);
  const [dlqMessages, setDlqMessages] = useState<DlqMessage[]>([]);

  const [autoRefresh, setAutoRefresh] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [lastSync, setLastSync] = useState<string>("—");

  const [selectedVehicle, setSelectedVehicle] = useState<string>("EV-101");
  const [simBusy, setSimBusy] = useState<boolean>(false);
  const [simNotice, setSimNotice] = useState<string | null>(null);
  const [ackBusyId, setAckBusyId] = useState<number | null>(null);

  const loadSnapshot = useCallback(async (): Promise<void> => {
    try {
      const [fleetRes, alertsRes, telemetryRes, dlqRes] = await Promise.all([
        fetchFleet(),
        fetchAlerts(25),
        fetchRecentTelemetry(20),
        fetchDlq(),
      ]);

      setSummary(fleetRes.summary);
      setVehicles(fleetRes.vehicles);
      setAlerts(alertsRes.alerts);
      setEvents(telemetryRes.events);
      setDlqCount(dlqRes.count);
      setDlqMessages(dlqRes.messages);
      setError(null);
      setLastSync(formatTimestamp(Date.now()));
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to reach CloudPulse API";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const runPoll = async () => {
      if (!active) return;
      await loadSnapshot();
    };

    void runPoll();

    if (!autoRefresh) {
      return () => {
        active = false;
      };
    }

    const timer = window.setInterval(() => {
      void runPoll();
    }, 5000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [autoRefresh, loadSnapshot]);

  async function handleAcknowledge(alertId: number) {
    setAckBusyId(alertId);
    try {
      await acknowledgeAlert(alertId);
      setAlerts((prev) =>
        prev.map((a) =>
          a.id === alertId ? { ...a, acknowledged: true } : a
        )
      );
      setSummary((prev) =>
        prev
          ? { ...prev, active_alerts: Math.max(0, prev.active_alerts - 1) }
          : prev
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not acknowledge alert"
      );
    } finally {
      setAckBusyId(null);
    }
  }

  async function triggerSimulation(
    mode: "normal" | "thermal" | "overspeed" | "battery" | "poison"
  ) {
    const vehicle =
      SIM_VEHICLES.find((v) => v.id === selectedVehicle) || SIM_VEHICLES[0];

    const jitter = () => (Math.random() - 0.5) * 0.004;
    const payload = {
      vehicle_id: vehicle.id,
      latitude: Number((vehicle.lat + jitter()).toFixed(6)),
      longitude: Number((vehicle.lon + jitter()).toFixed(6)),
      speed_kmh:
        mode === "overspeed"
          ? 112.4
          : Number((35 + Math.random() * 25).toFixed(1)),
      battery_pct:
        mode === "battery"
          ? 8.2
          : Number((52 + Math.random() * 35).toFixed(1)),
      motor_temp_c:
        mode === "thermal"
          ? 104.8
          : Number((46 + Math.random() * 16).toFixed(1)),
      simulate_failure: mode === "poison",
    };

    setSimBusy(true);
    setSimNotice(null);

    try {
      const res = await sendTelemetry(payload);
      if (mode === "poison") {
        setSimNotice(
          `Accepted 202 (${res.delivery_mode}) • Poison pill queued${
            res.message_id ? ` [${res.message_id}]` : ""
          }. QStash will retry 3x (2s, 4s, 8s) and move it to the DLQ within ~20s.`
        );
      } else {
        setSimNotice(
          `Accepted 202 (${res.delivery_mode}) for ${res.vehicle_id}${
            res.message_id ? ` • QStash ID: ${res.message_id}` : ""
          }`
        );
      }
      window.setTimeout(() => {
        void loadSnapshot();
      }, 2200);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to dispatch telemetry"
      );
    } finally {
      setSimBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/70 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <div className="flex items-center gap-3">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_10px_#34d399]" />
              <h1 className="text-xl font-semibold tracking-tight">
                CloudPulse Operations Console
              </h1>
              <span className="rounded-full border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-0.5 text-xs font-medium uppercase tracking-wider text-cyan-300">
                {summary?.delivery_mode || "connecting"}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Event-driven EV telemetry • Render + Upstash QStash + Neon
              PostgreSQL • Endpoint: {API_BASE_URL}
            </p>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="text-slate-400">Last sync: {lastSync}</span>
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`rounded-md border px-3 py-1.5 font-medium transition ${
                autoRefresh
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-700 bg-slate-800 text-slate-300"
              }`}
            >
              {autoRefresh ? "Auto-Poll: 5s ON" : "Auto-Poll: PAUSED"}
            </button>
            <button
              type="button"
              onClick={() => void loadSnapshot()}
              className="rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 font-medium text-slate-200 hover:bg-slate-700"
            >
              Refresh Now
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-6 py-6">
        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
            <strong>Backend Warning:</strong> {error} (If Render free tier is
            waking from sleep, wait ~40 seconds and click Refresh Now.)
          </div>
        )}

        {/* KPI Summary Cards */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Active Fleet
            </p>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {summary ? summary.vehicle_count : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Events Processed
            </p>
            <p className="mt-2 text-2xl font-bold text-cyan-300">
              {summary ? summary.total_events : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Active Alerts
            </p>
            <p className="mt-2 text-2xl font-bold text-rose-300">
              {summary ? summary.active_alerts : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              Avg Battery
            </p>
            <p className="mt-2 text-2xl font-bold text-emerald-300">
              {summary ? `${summary.avg_battery_pct}%` : "—"}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <p className="text-xs uppercase tracking-wider text-slate-400">
              QStash DLQ
            </p>
            <p className="mt-2 text-2xl font-bold text-amber-300">
              {loading ? "—" : dlqCount}
            </p>
          </div>
        </section>

        {/* Browser Telemetry & Fault Simulator */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                Live Telemetry & Fault Injection Lab
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Publishes signed events through Render Ingestion API → Upstash
                QStash → Anomaly Worker → Neon PostgreSQL.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Target Vehicle"
                value={selectedVehicle}
                onChange={(e) => setSelectedVehicle(e.target.value)}
                className="rounded-md border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
              >
                {SIM_VEHICLES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.id}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={simBusy}
                onClick={() => void triggerSimulation("normal")}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Normal Ping
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void triggerSimulation("thermal")}
                className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
              >
                Thermal 104°C
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void triggerSimulation("overspeed")}
                className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500 disabled:opacity-50"
              >
                Overspeed 112 km/h
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void triggerSimulation("battery")}
                className="rounded-md bg-orange-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-orange-500 disabled:opacity-50"
              >
                Low Battery 8%
              </button>
              <button
                type="button"
                disabled={simBusy}
                onClick={() => void triggerSimulation("poison")}
                className="rounded-md border border-purple-400/50 bg-purple-600/30 px-3 py-1.5 text-xs font-medium text-purple-200 hover:bg-purple-600/50 disabled:opacity-50"
              >
                Fire Poison Pill (DLQ)
              </button>
            </div>
          </div>

          {simNotice && (
            <div className="mt-3 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 font-mono text-xs text-cyan-200">
              {simNotice}
            </div>
          )}
        </section>

        {/* Live Fleet Cards */}
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-300">
            Live Vehicle State (`vehicles_live`)
          </h2>
          {loading ? (
            <p className="text-sm text-slate-400">
              Loading live fleet telemetry...
            </p>
          ) : vehicles.length === 0 ? (
            <p className="text-sm text-slate-400">
              No vehicles ingested yet. Trigger a ping above to stream live
              events.
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {vehicles.map((v) => (
                <div
                  key={v.vehicle_id}
                  className="rounded-xl border border-slate-800 bg-slate-900/70 p-4"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-base font-bold text-slate-100">
                      {v.vehicle_id}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusBadgeClass(
                        v.status
                      )}`}
                    >
                      {v.status}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-slate-950/80 p-2">
                      <p className="text-[10px] uppercase text-slate-400">
                        Speed
                      </p>
                      <p className="mt-1 font-mono text-sm font-semibold">
                        {v.speed_kmh.toFixed(1)}
                      </p>
                      <p className="text-[10px] text-slate-500">km/h</p>
                    </div>
                    <div className="rounded-lg bg-slate-950/80 p-2">
                      <p className="text-[10px] uppercase text-slate-400">
                        Motor
                      </p>
                      <p
                        className={`mt-1 font-mono text-sm font-semibold ${
                          v.motor_temp_c >= 80
                            ? "text-rose-300"
                            : "text-slate-100"
                        }`}
                      >
                        {v.motor_temp_c.toFixed(1)}°C
                      </p>
                      <p className="text-[10px] text-slate-500">temp</p>
                    </div>
                    <div className="rounded-lg bg-slate-950/80 p-2">
                      <p className="text-[10px] uppercase text-slate-400">
                        Battery
                      </p>
                      <p
                        className={`mt-1 font-mono text-sm font-semibold ${
                          v.battery_pct <= 15
                            ? "text-rose-300"
                            : "text-emerald-300"
                        }`}
                      >
                        {v.battery_pct.toFixed(1)}%
                      </p>
                      <p className="text-[10px] text-slate-500">charge</p>
                    </div>
                  </div>

                  <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full ${
                        v.battery_pct <= 15
                          ? "bg-rose-500"
                          : v.battery_pct <= 35
                          ? "bg-amber-400"
                          : "bg-emerald-400"
                      }`}
                      style={{
                        width: `${Math.min(100, Math.max(0, v.battery_pct))}%`,
                      }}
                    />
                  </div>

                  {v.last_anomaly_reason && (
                    <p className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 font-mono text-xs text-rose-200">
                      {v.last_anomaly_reason}
                    </p>
                  )}

                  <div className="mt-3 flex items-center justify-between text-[11px] text-slate-400">
                    <span>
                      GPS {v.latitude.toFixed(4)}, {v.longitude.toFixed(4)}
                    </span>
                    <span>Seen {formatTimestamp(v.last_seen_at)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Alerts & QStash DLQ Split */}
        <section className="grid gap-6 lg:grid-cols-2">
          {/* Anomaly Alerts */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                Anomaly Alerts (`anomaly_alerts`)
              </h2>
              <span className="text-xs text-slate-400">
                Latest {alerts.length}
              </span>
            </div>

            <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
              {alerts.length === 0 ? (
                <p className="text-sm text-slate-400">
                  No anomaly alerts recorded.
                </p>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-slate-100">
                          {a.vehicle_id}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadgeClass(
                            a.severity
                          )}`}
                        >
                          {a.severity}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          #{a.id} • {formatTimestamp(a.created_at)}
                        </span>
                      </div>
                      <p className="font-mono text-xs text-slate-200">
                        {a.reason}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Temp {a.motor_temp_c}°C • Speed {a.speed_kmh} km/h •
                        Battery {a.battery_pct}%
                      </p>
                    </div>

                    {a.acknowledged ? (
                      <span className="shrink-0 rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-400">
                        Acked
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={ackBusyId === a.id}
                        onClick={() => void handleAcknowledge(a.id)}
                        className="shrink-0 rounded border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25 disabled:opacity-50"
                      >
                        {ackBusyId === a.id ? "Saving..." : "Acknowledge"}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* QStash Dead-Letter Queue Monitor */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                Upstash QStash Dead-Letter Queue (`/v1/dlq`)
              </h2>
              <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                {dlqCount} captured
              </span>
            </div>

            <div className="max-h-96 space-y-2.5 overflow-y-auto pr-1">
              {dlqMessages.length === 0 ? (
                <p className="text-sm text-slate-400">
                  DLQ is clean. Click &quot;Fire Poison Pill (DLQ)&quot; above
                  to observe automatic 3x exponential retries followed by DLQ
                  isolation.
                </p>
              ) : (
                dlqMessages.map((m, idx) => (
                  <div
                    key={m.dlqId || m.messageId || String(idx)}
                    className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-amber-300">
                        HTTP {m.responseStatus ?? 500} •{" "}
                        {m.messageId || m.dlqId || "DLQ Event"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {formatTimestamp(m.createdAt)}
                      </span>
                    </div>
                    {m.url && (
                      <p className="mt-1 truncate text-[11px] text-slate-400">
                        Target: {m.url}
                      </p>
                    )}
                    <pre className="mt-2 overflow-x-auto rounded bg-slate-950/90 p-2 font-mono text-[11px] text-slate-300">
                      {decodeDlqBody(m.body)}
                    </pre>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>

        {/* Recent Telemetry Events Feed */}
        <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-200">
            Recent Telemetry Stream (`telemetry_events`)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-slate-400">
                <tr>
                  <th className="py-2 pr-4">Time</th>
                  <th className="py-2 pr-4">Vehicle</th>
                  <th className="py-2 pr-4">Speed</th>
                  <th className="py-2 pr-4">Motor Temp</th>
                  <th className="py-2 pr-4">Battery</th>
                  <th className="py-2">Status / Anomaly</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono">
                {events.map((ev) => (
                  <tr key={ev.event_id} className="hover:bg-slate-800/30">
                    <td className="py-2 pr-4 text-slate-400">
                      {formatTimestamp(ev.recorded_at)}
                    </td>
                    <td className="py-2 pr-4 font-semibold text-slate-100">
                      {ev.vehicle_id}
                    </td>
                    <td className="py-2 pr-4">{ev.speed_kmh.toFixed(1)} km/h</td>
                    <td className="py-2 pr-4">{ev.motor_temp_c.toFixed(1)}°C</td>
                    <td className="py-2 pr-4">{ev.battery_pct.toFixed(1)}%</td>
                    <td className="py-2">
                      {ev.is_anomaly ? (
                        <span className="text-rose-300">
                          {ev.anomaly_reason || "ANOMALY"}
                        </span>
                      ) : (
                        <span className="text-emerald-400">OK</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </div>
  );
}