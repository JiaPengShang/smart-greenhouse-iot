import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { CloudWatchClient, PutMetricDataCommand } from "@aws-sdk/client-cloudwatch";
import { IoTDataPlaneClient, PublishCommand } from "@aws-sdk/client-iot-data-plane";
import {
  getSettings,
  getStatus,
  listTelemetry,
  putAlertState,
  putControlState,
  putSettings,
  saveTelemetry,
  touchDeviceStatus
} from "./store.js";
import { detectAlerts, parseCommand, parseSettings, parseTelemetry } from "./validation.js";

const cloudwatch = new CloudWatchClient({});
const iotData = new IoTDataPlaneClient({
  endpoint: process.env.IOT_DATA_ENDPOINT ? `https://${process.env.IOT_DATA_ENDPOINT}` : undefined
});

export async function ingestTelemetry(event: unknown) {
  const record = parseTelemetry(event);
  const settings = await getSettings(record.deviceId);
  const alerts = detectAlerts(record, settings);

  await saveTelemetry(record, alerts);
  await putAlertState(record.deviceId, alerts, record);
  await putAlertMetrics(record.deviceId, alerts.length);

  console.log(JSON.stringify({ message: "telemetry_ingested", deviceId: record.deviceId, alerts }));
  return { ok: true, alertCount: alerts.length };
}

export async function ingestStatus(event: unknown) {
  const status = typeof event === "object" && event !== null ? (event as Record<string, unknown>) : {};
  const deviceId = typeof status.deviceId === "string" ? status.deviceId : "unknown";
  await touchDeviceStatus(deviceId, status);
  return { ok: true };
}

export async function apiHandler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer
): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    const method = event.requestContext.http.method;
    const path = event.rawPath;

    if (method === "GET" && path.endsWith("/telemetry")) {
      const deviceId = readQuery(event, "deviceId", "greenhouse-001");
      const limit = Number(readQuery(event, "limit", "100"));
      const start = event.queryStringParameters?.start;
      const end = event.queryStringParameters?.end;
      return json(200, { items: await listTelemetry(deviceId, limit, start, end) });
    }

    if (method === "GET" && path.endsWith("/settings")) {
      const deviceId = readQuery(event, "deviceId", "greenhouse-001");
      return json(200, await getSettings(deviceId));
    }

    if (method === "PUT" && path.endsWith("/settings")) {
      const settings = parseSettings(readBody(event));
      await putSettings(settings);
      await publishSettings(settings);
      return json(200, settings);
    }

    if (method === "GET" && path.endsWith("/status")) {
      const deviceId = readQuery(event, "deviceId", "greenhouse-001");
      return json(200, await getStatus(deviceId));
    }

    if (method === "POST" && path.endsWith("/commands")) {
      const command = parseCommand(readBody(event));
      const requestedBy =
        command.requestedBy ??
        event.requestContext.authorizer.jwt.claims.email?.toString() ??
        event.requestContext.authorizer.jwt.claims.sub?.toString() ??
        "unknown";

      const payload = {
        ...command,
        requestedBy,
        requestedAt: new Date().toISOString()
      };

      await putControlState(command.deviceId, command.actuator, command.state, requestedBy);
      await iotData.send(
        new PublishCommand({
          topic: `greenhouse/${command.deviceId}/commands`,
          qos: 1,
          payload: Buffer.from(JSON.stringify(payload))
        })
      );

      return json(202, payload);
    }

    return json(404, { message: "Route not found" });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "Unknown error";
    const statusCode = message.includes("must be") || message.includes("Missing") ? 400 : 500;
    return json(statusCode, { message });
  }
}

async function putAlertMetrics(deviceId: string, alertCount: number) {
  await cloudwatch.send(
    new PutMetricDataCommand({
      Namespace: "SmartGreenhouse",
      MetricData: [
        {
          MetricName: "AlertCount",
          Dimensions: [{ Name: "DeviceId", Value: deviceId }],
          Unit: "Count",
          Value: alertCount
        }
      ]
    })
  );
}

async function publishSettings(settings: Awaited<ReturnType<typeof getSettings>>) {
  await iotData.send(
    new PublishCommand({
      topic: `greenhouse/${settings.deviceId}/commands`,
      qos: 1,
      payload: Buffer.from(JSON.stringify({ type: "settings", settings, requestedAt: new Date().toISOString() }))
    })
  );
}

function readBody(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  if (!event.body) {
    throw new Error("Missing JSON request body");
  }
  const body = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  return JSON.parse(body) as unknown;
}

function readQuery(event: APIGatewayProxyEventV2WithJWTAuthorizer, key: string, fallback: string) {
  const value = event.queryStringParameters?.[key];
  return value && value.trim() ? value : fallback;
}

function json(statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type",
      "access-control-allow-methods": "GET,PUT,POST,OPTIONS"
    },
    body: JSON.stringify(body)
  };
}
