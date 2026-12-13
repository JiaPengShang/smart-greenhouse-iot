export type TelemetryRecord = {
  deviceId: string;
  timestamp: string;
  temperatureC: number;
  humidityPct: number;
  soilMoisturePct: number;
  lightLux: number;
  batteryPct: number;
  sensorSource?: string;
  pressureHpa?: number | null;
  alertCount?: number;
  alertCodes?: string[];
};

export type Settings = {
  deviceId: string;
  minTemperatureC: number;
  maxTemperatureC: number;
  minHumidityPct: number;
  maxHumidityPct: number;
  minSoilMoisturePct: number;
  maxSoilMoisturePct: number;
  minLightLux: number;
  maxLightLux: number;
};

export type Alert = {
  code: string;
  severity: "info" | "warning" | "critical";
  message: string;
};

export type Status = {
  deviceId: string;
  settings: Settings;
  alerts: Alert[];
  lastTelemetryAt: string | null;
  updatedAt: string | null;
};

export type Actuator = "fan" | "pump" | "light";
export type ActuatorState = "on" | "off" | "auto";
