import type { ActuatorCommand, Alert, GreenhouseSettings, TelemetryRecord } from "./types.js";

export function parseTelemetry(input: unknown): TelemetryRecord {
  if (!isRecord(input)) {
    throw new Error("Telemetry payload must be a JSON object");
  }

  const record: TelemetryRecord = {
    deviceId: readString(input, "deviceId"),
    timestamp: readString(input, "timestamp"),
    temperatureC: readNumber(input, "temperatureC", -30, 80),
    humidityPct: readNumber(input, "humidityPct", 0, 100),
    soilMoisturePct: readNumber(input, "soilMoisturePct", 0, 100),
    lightLux: readNumber(input, "lightLux", 0, 120000),
    batteryPct: readNumber(input, "batteryPct", 0, 100),
    sensorSource: typeof input.sensorSource === "string" ? input.sensorSource : undefined,
    pressureHpa: typeof input.pressureHpa === "number" ? readNumber(input, "pressureHpa", 800, 1200) : null
  };

  if (Number.isNaN(Date.parse(record.timestamp))) {
    throw new Error("timestamp must be an ISO-8601 date string");
  }

  return record;
}

export function parseSettings(input: unknown): GreenhouseSettings {
  if (!isRecord(input)) {
    throw new Error("Settings payload must be a JSON object");
  }

  const settings: GreenhouseSettings = {
    deviceId: readString(input, "deviceId"),
    minTemperatureC: readNumber(input, "minTemperatureC", -10, 60),
    maxTemperatureC: readNumber(input, "maxTemperatureC", -10, 60),
    minHumidityPct: readNumber(input, "minHumidityPct", 0, 100),
    maxHumidityPct: readNumber(input, "maxHumidityPct", 0, 100),
    minSoilMoisturePct: readNumber(input, "minSoilMoisturePct", 0, 100),
    maxSoilMoisturePct: readNumber(input, "maxSoilMoisturePct", 0, 100),
    minLightLux: readNumber(input, "minLightLux", 0, 100000),
    maxLightLux: readNumber(input, "maxLightLux", 0, 120000)
  };

  if (settings.minTemperatureC >= settings.maxTemperatureC) {
    throw new Error("minTemperatureC must be lower than maxTemperatureC");
  }
  if (settings.minHumidityPct >= settings.maxHumidityPct) {
    throw new Error("minHumidityPct must be lower than maxHumidityPct");
  }
  if (settings.minSoilMoisturePct >= settings.maxSoilMoisturePct) {
    throw new Error("minSoilMoisturePct must be lower than maxSoilMoisturePct");
  }
  if (settings.minLightLux >= settings.maxLightLux) {
    throw new Error("minLightLux must be lower than maxLightLux");
  }

  return settings;
}

export function parseCommand(input: unknown): ActuatorCommand {
  if (!isRecord(input)) {
    throw new Error("Command payload must be a JSON object");
  }

  const actuator = readString(input, "actuator");
  const state = readString(input, "state");
  if (!["fan", "pump", "light"].includes(actuator)) {
    throw new Error("actuator must be fan, pump, or light");
  }
  if (!["on", "off", "auto"].includes(state)) {
    throw new Error("state must be on, off, or auto");
  }

  return {
    deviceId: readString(input, "deviceId"),
    actuator: actuator as ActuatorCommand["actuator"],
    state: state as ActuatorCommand["state"],
    requestedBy: typeof input.requestedBy === "string" ? input.requestedBy : undefined
  };
}

export function detectAlerts(record: TelemetryRecord, settings: GreenhouseSettings): Alert[] {
  const alerts: Alert[] = [];

  if (record.temperatureC > settings.maxTemperatureC) {
    alerts.push({
      code: "TEMP_HIGH",
      severity: "critical",
      message: `Temperature ${record.temperatureC.toFixed(1)}C is above ${settings.maxTemperatureC}C`
    });
  }
  if (record.temperatureC < settings.minTemperatureC) {
    alerts.push({
      code: "TEMP_LOW",
      severity: "warning",
      message: `Temperature ${record.temperatureC.toFixed(1)}C is below ${settings.minTemperatureC}C`
    });
  }
  if (record.humidityPct > settings.maxHumidityPct) {
    alerts.push({
      code: "HUMIDITY_HIGH",
      severity: "warning",
      message: `Air humidity ${record.humidityPct.toFixed(1)}% is above ${settings.maxHumidityPct}%`
    });
  }
  if (record.humidityPct < settings.minHumidityPct) {
    alerts.push({
      code: "HUMIDITY_LOW",
      severity: "warning",
      message: `Air humidity ${record.humidityPct.toFixed(1)}% is below ${settings.minHumidityPct}%`
    });
  }
  if (record.soilMoisturePct < settings.minSoilMoisturePct) {
    alerts.push({
      code: "SOIL_DRY",
      severity: "critical",
      message: `Soil moisture ${record.soilMoisturePct.toFixed(1)}% is below ${settings.minSoilMoisturePct}%`
    });
  }
  if (record.soilMoisturePct > settings.maxSoilMoisturePct) {
    alerts.push({
      code: "SOIL_WET",
      severity: "warning",
      message: `Soil moisture ${record.soilMoisturePct.toFixed(1)}% is above ${settings.maxSoilMoisturePct}%`
    });
  }
  if (record.lightLux < settings.minLightLux) {
    alerts.push({
      code: "LIGHT_LOW",
      severity: "info",
      message: `Light ${record.lightLux.toFixed(0)} lux is below ${settings.minLightLux} lux`
    });
  }
  if (record.lightLux > settings.maxLightLux) {
    alerts.push({
      code: "LIGHT_HIGH",
      severity: "warning",
      message: `Light ${record.lightLux.toFixed(0)} lux is above ${settings.maxLightLux} lux`
    });
  }
  if (record.batteryPct < 20) {
    alerts.push({
      code: "BATTERY_LOW",
      severity: "warning",
      message: `Battery ${record.batteryPct.toFixed(1)}% is low`
    });
  }

  return alerts;
}

function readString(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${key} must be a non-empty string`);
  }
  return value;
}

function readNumber(input: Record<string, unknown>, key: string, min: number, max: number) {
  const value = input[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${key} must be a number between ${min} and ${max}`);
  }
  return value;
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}
