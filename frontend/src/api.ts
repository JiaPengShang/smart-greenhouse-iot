import { config } from "./config";
import { getIdToken } from "./auth";
import type { Actuator, ActuatorState, Settings, Status, TelemetryRecord } from "./types";

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  if (!config.apiBaseUrl) {
    throw new Error("Missing VITE_API_BASE_URL");
  }

  const token = getIdToken();
  if (!token) {
    throw new Error("Missing Cognito ID token");
  }

  const response = await fetch(`${config.apiBaseUrl}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      ...(options.headers ?? {})
    }
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(body || `Request failed with ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function getTelemetry(deviceId: string, limit = 80) {
  const result = await request<{ items: TelemetryRecord[] }>(
    `/telemetry?deviceId=${encodeURIComponent(deviceId)}&limit=${limit}`
  );
  return result.items;
}

export async function getSettings(deviceId: string) {
  return request<Settings>(`/settings?deviceId=${encodeURIComponent(deviceId)}`);
}

export async function updateSettings(settings: Settings) {
  return request<Settings>("/settings", {
    method: "PUT",
    body: JSON.stringify(settings)
  });
}

export async function getStatus(deviceId: string) {
  return request<Status>(`/status?deviceId=${encodeURIComponent(deviceId)}`);
}

export async function sendCommand(deviceId: string, actuator: Actuator, state: ActuatorState) {
  return request("/commands", {
    method: "POST",
    body: JSON.stringify({ deviceId, actuator, state })
  });
}
