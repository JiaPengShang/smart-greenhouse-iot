# Smart Greenhouse IoT Platform

![AWS CDK](https://img.shields.io/badge/AWS%20CDK-TypeScript-FF9900?logo=amazonaws&logoColor=white)
![AWS IoT Core](https://img.shields.io/badge/AWS%20IoT%20Core-MQTT-232F3E?logo=amazonaws&logoColor=white)
![React](https://img.shields.io/badge/React%2019-Vite-61DAFB?logo=react&logoColor=black)
![Python](https://img.shields.io/badge/Python-Raspberry%20Pi-3776AB?logo=python&logoColor=white)

An end-to-end, fully serverless IoT platform for monitoring and controlling a greenhouse. A Raspberry Pi with a Sense HAT streams environmental telemetry to AWS IoT Core over MQTT/TLS; Lambda functions validate the data, evaluate alert rules and persist it to DynamoDB; and a React dashboard served through CloudFront lets authenticated operators watch live conditions, tune alert thresholds and switch actuators remotely.

All cloud infrastructure is defined as code with AWS CDK and can be deployed or torn down with a single command.

![Dashboard](docs/images/dashboard.png)

## Features

- **Live telemetry**: temperature, air humidity, soil moisture, light and battery level, refreshed on the dashboard every 3 seconds with Chart.js time-series charts.
- **Rule-based alerting**: each reading is checked against per-device thresholds in the cloud and tagged with an alert code and severity (`info`, `warning`, `critical`).
- **Remote actuator control**: fan, irrigation pump and grow light can be set to `on`, `off` or `auto`. Commands travel from the dashboard to the device over MQTT, and the device publishes its new state back.
- **Configurable thresholds**: threshold changes are validated, stored, and pushed to the device immediately so on-device behaviour stays in sync.
- **On-device status display**: the Sense HAT LED matrix turns green, amber or red depending on how many alerts are active.
- **Secure access**: Cognito user pool with email verification, a JWT authorizer on every API route, and least-privilege IAM and IoT policies.
- **Data export**: download telemetry history as CSV directly from the dashboard.
- **Observability**: structured Lambda logs, a custom `SmartGreenhouse/AlertCount` CloudWatch metric, and an error log group for failed IoT rule actions.
- **Hardware-optional**: the device app falls back to a realistic physical simulation when no Sense HAT is present, so the whole system can run without a Raspberry Pi.

## Architecture

![Architecture](docs/images/architecture.png)

| Layer | Implementation |
| --- | --- |
| Device | Python app on Raspberry Pi + Sense HAT, using the AWS IoT Device SDK v2 with X.509 certificate authentication |
| Ingestion | AWS IoT Core (MQTT over TLS) with IoT topic rules routing telemetry and status messages to Lambda |
| Processing | Node.js 22 Lambda functions (TypeScript, bundled with esbuild) for validation, alert detection and metrics |
| Storage | DynamoDB: a time-series telemetry table with a 90-day TTL, plus a single-table state store for settings, status, controls and alerts |
| API | API Gateway HTTP API with a Cognito JWT authorizer and a single Lambda router |
| Frontend | React 19 + Vite single-page app, hosted on a private S3 bucket behind CloudFront (Origin Access Control, HTTPS only) |
| Monitoring | CloudWatch Logs and custom metrics |

### MQTT topics

| Topic | Direction | Purpose |
| --- | --- | --- |
| `greenhouse/{deviceId}/telemetry` | Device → Cloud | Periodic sensor readings |
| `greenhouse/{deviceId}/status` | Device → Cloud | Online/offline state, actuator states and sensor source |
| `greenhouse/{deviceId}/commands` | Cloud → Device | Actuator commands and threshold updates |

### Data model

**Telemetry table**: partition key `deviceId`, sort key `timestamp` (ISO-8601). This supports efficient time-range queries per device. Items expire automatically after 90 days.

**State table**: single-table design, using a generic `pk` and `sk`.

| `pk` | `sk` | Contents |
| --- | --- | --- |
| `SETTINGS#{deviceId}` | `CONFIG` | Alert thresholds |
| `DEVICE#{deviceId}` | `STATUS` | Last reported device status |
| `CONTROL#{deviceId}` | `fan` / `pump` / `light` | Last requested actuator state and who requested it |
| `ALERT#{deviceId}` | `LATEST` | Currently active alerts |

## Tech Stack

- **Infrastructure:** AWS CDK v2 (TypeScript)
- **Backend:** TypeScript, Node.js 22, AWS SDK v3 (DynamoDB, IoT Data Plane, CloudWatch)
- **Frontend:** React 19, Vite, Chart.js, Lucide icons, Amazon Cognito
- **Device:** Python 3.10+, AWS IoT Device SDK v2, Sense HAT
- **AWS services:** IoT Core, Lambda, DynamoDB, API Gateway, Cognito, S3, CloudFront, IAM, CloudWatch

## Repository Structure

```
.
├── backend/            # Lambda handlers: telemetry/status ingestion and the REST API
│   └── src/
│       ├── handlers.ts     # ingestTelemetry, ingestStatus, apiHandler
│       ├── validation.ts   # payload validation and alert rules
│       └── store.ts        # DynamoDB access layer
├── device/             # Raspberry Pi device app with built-in simulator
│   └── simulator.py
├── frontend/           # React operator dashboard
│   └── src/
├── infra/              # AWS CDK app
│   ├── bin/app.ts
│   └── lib/smart-greenhouse-stack.ts
└── docs/images/        # Architecture diagram and screenshots
```

## Getting Started

### Prerequisites

- Node.js 20+
- Python 3.10+
- An AWS account and the AWS CLI configured with credentials that can deploy CDK stacks
- Optional: Raspberry Pi with a Sense HAT

### Install and build

From the repository root:

```bash
npm install            # root tooling used for Lambda bundling (esbuild)
npm run install:all    # backend, infra and frontend dependencies
npm run build          # type-check and build all packages
```

### Try the device app locally

You can validate the payload format without AWS or hardware:

```bash
python3 device/simulator.py --dry-run
```

This prints one telemetry message and one status message as JSON.

## Deployment

### 1. Deploy the cloud stack

```bash
cd infra
npx cdk bootstrap   # first time per account/region only
npx cdk deploy
```

The stack outputs the values you need in the following steps:

| Output | Used by |
| --- | --- |
| `ApiBaseUrl` | Frontend |
| `CognitoUserPoolId`, `CognitoUserPoolClientId` | Frontend |
| `IotDataEndpointAddress`, `IotPolicyName` | Device |
| `FrontendBucketName`, `FrontendDistributionDomain` | Frontend hosting |

### 2. Configure and publish the dashboard

```bash
cp frontend/.env.example frontend/.env
```

```bash
VITE_AWS_REGION=us-east-1
VITE_API_BASE_URL=<ApiBaseUrl>
VITE_COGNITO_USER_POOL_ID=<CognitoUserPoolId>
VITE_COGNITO_USER_POOL_CLIENT_ID=<CognitoUserPoolClientId>
VITE_DEFAULT_DEVICE_ID=greenhouse-001
```

Run it locally with `npm run dev --prefix frontend`, or build it and upload it to the hosting bucket:

```bash
npm run build --prefix frontend
aws s3 sync frontend/dist s3://<FrontendBucketName> --delete
```

Then open `https://<FrontendDistributionDomain>` and create an operator account. The sign-up flow verifies your email address.

### 3. Connect the device

1. In AWS IoT Core, create a certificate for the `greenhouse-001` thing and attach the policy named by `IotPolicyName`.
2. Download the device certificate, private key and Amazon Root CA, and place them in `device/certs/`. This folder is git-ignored.
3. Configure and start the device app:

```bash
cd device
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env    # set AWS_IOT_ENDPOINT to IotDataEndpointAddress
python simulator.py     # add --once to publish a single reading
```

On a Raspberry Pi, create the virtual environment with `--system-site-packages` so the app can use the system-installed `sense_hat` library.

| Variable | Description | Default |
| --- | --- | --- |
| `AWS_IOT_ENDPOINT` | AWS IoT Core data endpoint | required |
| `DEVICE_ID` / `CLIENT_ID` | Device and MQTT client identifier | `greenhouse-001` |
| `CERT_PATH`, `PRIVATE_KEY_PATH`, `ROOT_CA_PATH` | Paths to the X.509 credentials | `./certs/...` |
| `PUBLISH_INTERVAL_SECONDS` | Telemetry publish interval | `10` |
| `TEMP_OFFSET_C` | Calibration offset for CPU heat affecting the Sense HAT | `0` |
| `USE_SENSE_HAT` | `auto` uses the Sense HAT when present; `false` forces simulation | `auto` |

<p align="center">
  <img src="docs/images/device.jpg" alt="Raspberry Pi with Sense HAT showing alert status" width="320">
</p>

The LED matrix gives a quick status at a glance. Green means no alerts, amber means one alert, and red means two or more.

## API Reference

Every route requires a Cognito ID token in the `Authorization` header.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/telemetry?deviceId=&limit=&start=&end=` | Telemetry history, optionally filtered by time range |
| `GET` | `/settings?deviceId=` | Current alert thresholds |
| `PUT` | `/settings` | Update thresholds (validated, then pushed to the device) |
| `GET` | `/status?deviceId=` | Active alerts, current thresholds and last telemetry time |
| `POST` | `/commands` | Send an actuator command: `{ "deviceId", "actuator": "fan" \| "pump" \| "light", "state": "on" \| "off" \| "auto" }` |

Example telemetry payload:

```json
{
  "deviceId": "greenhouse-001",
  "timestamp": "2026-05-29T04:41:13.512843+00:00",
  "temperatureC": 24.6,
  "humidityPct": 63.2,
  "soilMoisturePct": 51.8,
  "lightLux": 18450,
  "batteryPct": 87.4,
  "sensorSource": "sense-hat",
  "pressureHpa": 1012.6
}
```

## Security

- Devices authenticate to AWS IoT Core with X.509 certificates. The IoT policy restricts client IDs to `greenhouse-*` and limits each device to publishing telemetry and status and subscribing to commands.
- All HTTP API routes are protected by a Cognito JWT authorizer. Every command is recorded along with the user who requested it.
- Lambda execution roles are scoped to the tables and IoT topics they need. CloudWatch `PutMetricData` is restricted to the `SmartGreenhouse` namespace.
- DynamoDB tables and the S3 bucket are encrypted at rest. The bucket blocks all public access and is reachable only through CloudFront.
- All incoming payloads are validated, including type, range, and min/max consistency, before they are stored or forwarded.
- Credentials are never committed. `.env` files and `device/certs/` are git-ignored, and `.env.example` templates document the required settings.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `cdk deploy` cannot find `esbuild` | Root dependencies not installed | Run `npm install` in the repository root |
| No data on the dashboard | Device not running, wrong device ID or certificate issue | Start the device app, check `DEVICE_ID`, and confirm the certificate is active with the policy attached |
| Device cannot connect | Wrong endpoint or credential paths | Check `device/.env` and the files in `device/certs/` |
| API returns `401` | Missing or expired token | Sign in again and confirm the Cognito IDs in `frontend/.env` |
| CORS or network errors | Frontend points at an old API URL | Update `VITE_API_BASE_URL` from the latest stack output and rebuild |

## Cleanup

```bash
cd infra
npx cdk destroy
```

Device certificates that you created manually in AWS IoT Core are not managed by the stack. Deactivate and delete them separately.
