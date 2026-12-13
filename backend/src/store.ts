import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand
} from "@aws-sdk/lib-dynamodb";
import type { Alert, GreenhouseSettings, TelemetryRecord } from "./types.js";

const telemetryTable = mustEnv("TELEMETRY_TABLE");
const stateTable = mustEnv("STATE_TABLE");

const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export const defaultSettings = (deviceId: string): GreenhouseSettings => ({
  deviceId,
  minTemperatureC: 16,
  maxTemperatureC: 30,
  minHumidityPct: 40,
  maxHumidityPct: 85,
  minSoilMoisturePct: 35,
  maxSoilMoisturePct: 80,
  minLightLux: 12000,
  maxLightLux: 60000
});

export async function saveTelemetry(record: TelemetryRecord, alerts: Alert[]) {
  await documentClient.send(
    new PutCommand({
      TableName: telemetryTable,
      Item: {
        ...record,
        alertCount: alerts.length,
        alertCodes: alerts.map((alert) => alert.code),
        ttl: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 90
      }
    })
  );
}

export async function listTelemetry(deviceId: string, limit: number, start?: string, end?: string) {
  const names: Record<string, string> = { "#deviceId": "deviceId" };
  const values: Record<string, unknown> = { ":deviceId": deviceId };
  let keyConditionExpression = "#deviceId = :deviceId";

  if (start && end) {
    names["#timestamp"] = "timestamp";
    keyConditionExpression += " AND #timestamp BETWEEN :start AND :end";
    values[":start"] = start;
    values[":end"] = end;
  } else if (start) {
    names["#timestamp"] = "timestamp";
    keyConditionExpression += " AND #timestamp >= :start";
    values[":start"] = start;
  }

  const result = await documentClient.send(
    new QueryCommand({
      TableName: telemetryTable,
      KeyConditionExpression: keyConditionExpression,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ScanIndexForward: false,
      Limit: Math.min(Math.max(limit, 1), 500)
    })
  );

  return (result.Items ?? []).reverse();
}

export async function getSettings(deviceId: string): Promise<GreenhouseSettings> {
  const result = await documentClient.send(
    new GetCommand({
      TableName: stateTable,
      Key: { pk: settingsKey(deviceId), sk: "CONFIG" }
    })
  );

  return {
    ...defaultSettings(deviceId),
    ...(result.Item as Partial<GreenhouseSettings> | undefined),
    deviceId
  };
}

export async function putSettings(settings: GreenhouseSettings) {
  await documentClient.send(
    new PutCommand({
      TableName: stateTable,
      Item: {
        pk: settingsKey(settings.deviceId),
        sk: "CONFIG",
        ...settings,
        updatedAt: new Date().toISOString()
      }
    })
  );
}

export async function putControlState(deviceId: string, actuator: string, state: string, requestedBy: string) {
  await documentClient.send(
    new PutCommand({
      TableName: stateTable,
      Item: {
        pk: `CONTROL#${deviceId}`,
        sk: actuator,
        deviceId,
        actuator,
        state,
        requestedBy,
        updatedAt: new Date().toISOString()
      }
    })
  );
}

export async function putAlertState(deviceId: string, alerts: Alert[], telemetry: TelemetryRecord) {
  await documentClient.send(
    new PutCommand({
      TableName: stateTable,
      Item: {
        pk: `ALERT#${deviceId}`,
        sk: "LATEST",
        deviceId,
        alerts,
        telemetryTimestamp: telemetry.timestamp,
        updatedAt: new Date().toISOString()
      }
    })
  );
}

export async function getStatus(deviceId: string) {
  const [alertResult, settings] = await Promise.all([
    documentClient.send(
      new GetCommand({
        TableName: stateTable,
        Key: { pk: `ALERT#${deviceId}`, sk: "LATEST" }
      })
    ),
    getSettings(deviceId)
  ]);

  return {
    deviceId,
    settings,
    alerts: alertResult.Item?.alerts ?? [],
    lastTelemetryAt: alertResult.Item?.telemetryTimestamp ?? null,
    updatedAt: alertResult.Item?.updatedAt ?? null
  };
}

export async function touchDeviceStatus(deviceId: string, status: Record<string, unknown>) {
  await documentClient.send(
    new UpdateCommand({
      TableName: stateTable,
      Key: { pk: `DEVICE#${deviceId}`, sk: "STATUS" },
      UpdateExpression: "SET #status = :status, updatedAt = :updatedAt",
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":status": status,
        ":updatedAt": new Date().toISOString()
      }
    })
  );
}

function settingsKey(deviceId: string) {
  return `SETTINGS#${deviceId}`;
}

function mustEnv(name: string) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}
