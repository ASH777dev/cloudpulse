export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_BASE_URL ||
  "https://cloudpulse-ingestion.onrender.com"
).replace(/\/$/, "");

export interface FleetSummary {
  vehicle_count: number;
  total_events: number;
  active_alerts: number;
  avg_battery_pct: number;
  delivery_mode: string;
}

export interface VehicleLive {
  vehicle_id: string;
  latitude: number;
  longitude: number;
  speed_kmh: number;
  battery_pct: number;
  motor_temp_c: number;
  status: string;
  last_anomaly_reason: string | null;
  last_seen_at: string;
}

export interface FleetResponse {
  summary: FleetSummary;
  vehicles: VehicleLive[];
}

export interface AnomalyAlert {
  id: number;
  event_id: string;
  vehicle_id: string;
  severity: string;
  reason: string;
  motor_temp_c: number;
  speed_kmh: number;
  battery_pct: number;
  acknowledged: boolean;
  created_at: string;
}

export interface AlertsResponse {
  alerts: AnomalyAlert[];
}

export interface TelemetryRecord {
  event_id: string;
  vehicle_id: string;
  speed_kmh: number;
  battery_pct: number;
  motor_temp_c: number;
  is_anomaly: boolean;
  anomaly_reason: string | null;
  recorded_at: string;
}

export interface RecentTelemetryResponse {
  events: TelemetryRecord[];
}

export interface DlqMessage {
  dlqId?: string;
  messageId?: string;
  url?: string;
  responseStatus?: number;
  responseBody?: string;
  body?: string;
  createdAt?: number;
}

export interface DlqResponse {
  count: number;
  messages: DlqMessage[];
}

export interface TelemetryPayload {
  vehicle_id: string;
  latitude: number;
  longitude: number;
  speed_kmh: number;
  battery_pct: number;
  motor_temp_c: number;
  simulate_failure: boolean;
}

export interface IngestResponse {
  status: string;
  delivery_mode: string;
  event_id: string;
  vehicle_id: string;
  message_id: string | null;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    cache: "no-store",
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`HTTP ${res.status}: ${detail || res.statusText}`);
  }
  return (await res.json()) as T;
}

export function fetchFleet(): Promise<FleetResponse> {
  return apiFetch<FleetResponse>("/v1/fleet");
}

export function fetchAlerts(limit = 30): Promise<AlertsResponse> {
  return apiFetch<AlertsResponse>(`/v1/alerts?limit=${limit}`);
}

export function fetchRecentTelemetry(
  limit = 25
): Promise<RecentTelemetryResponse> {
  return apiFetch<RecentTelemetryResponse>(
    `/v1/telemetry/recent?limit=${limit}`
  );
}

export function fetchDlq(): Promise<DlqResponse> {
  return apiFetch<DlqResponse>("/v1/dlq");
}

export function acknowledgeAlert(
  alertId: number
): Promise<{ id: number; acknowledged: boolean }> {
  return apiFetch<{ id: number; acknowledged: boolean }>(
    `/v1/alerts/${alertId}/ack`,
    { method: "POST" }
  );
}

export function sendTelemetry(
  payload: TelemetryPayload
): Promise<IngestResponse> {
  return apiFetch<IngestResponse>("/v1/telemetry", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}