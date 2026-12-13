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
};

export type GreenhouseSettings = {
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

export type ActuatorCommand = {
  deviceId: string;
  actuator: "fan" | "pump" | "light";
  state: "on" | "off" | "auto";
  requestedBy?: string;
};

export type Alert = {
  code: string;
  severity: "info" | "warning" | "critical";
  message: string;
};
