import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Fan, Leaf, Lightbulb, Loader2, LogOut, RefreshCw, Sprout, Waves } from "lucide-react";
import { Line } from "react-chartjs-2";
import { getSettings, getStatus, getTelemetry, sendCommand, updateSettings } from "./api";
import { confirmAccount, createAccount, currentUser, login, logout, type DashboardUser } from "./auth";
import { config } from "./config";
import type { Actuator, ActuatorState, Settings, Status, TelemetryRecord } from "./types";

const defaultSettings: Settings = {
  deviceId: config.defaultDeviceId,
  minTemperatureC: 16,
  maxTemperatureC: 30,
  minHumidityPct: 40,
  maxHumidityPct: 85,
  minSoilMoisturePct: 35,
  maxSoilMoisturePct: 80,
  minLightLux: 12000,
  maxLightLux: 60000
};

export default function App() {
  const [user, setUser] = useState<DashboardUser | null>(null);
  const [authMode, setAuthMode] = useState<"signIn" | "signUp" | "confirm">("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [authError, setAuthError] = useState("");

  useEffect(() => {
    setUser(currentUser());
  }, []);

  async function submitAuth(event: React.FormEvent) {
    event.preventDefault();
    setAuthError("");
    try {
      if (authMode === "signUp") {
        await createAccount(email, password);
        setAuthMode("confirm");
        return;
      }
      if (authMode === "confirm") {
        await confirmAccount(email, code);
        setAuthMode("signIn");
        return;
      }
      setUser(await login(email, password));
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Authentication failed");
    }
  }

  if (!config.userPoolId || !config.userPoolClientId || !config.apiBaseUrl) {
    return <MissingConfig />;
  }

  if (!user) {
    return (
      <main className="auth-shell">
        <section className="auth-panel">
          <div className="brand-row">
            <Sprout aria-hidden="true" />
            <span>Smart Greenhouse</span>
          </div>
          <form onSubmit={submitAuth} className="auth-form">
            <h1>{authMode === "signIn" ? "Operator Login" : authMode === "signUp" ? "Create Access" : "Confirm Email"}</h1>
            <label>
              Email
              <input value={email} onChange={(event) => setEmail(event.target.value)} type="email" required />
            </label>
            {authMode !== "confirm" && (
              <label>
                Password
                <input value={password} onChange={(event) => setPassword(event.target.value)} type="password" required />
              </label>
            )}
            {authMode === "confirm" && (
              <label>
                Confirmation Code
                <input value={code} onChange={(event) => setCode(event.target.value)} required />
              </label>
            )}
            {authError && <p className="error-text">{authError}</p>}
            <button type="submit" className="primary-button">
              {authMode === "signIn" ? "Sign In" : authMode === "signUp" ? "Sign Up" : "Confirm"}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => setAuthMode(authMode === "signIn" ? "signUp" : "signIn")}
            >
              {authMode === "signIn" ? "Create an operator account" : "Back to sign in"}
            </button>
          </form>
        </section>
      </main>
    );
  }

  return <Dashboard user={user} onSignOut={() => { logout(); setUser(null); }} />;
}

function Dashboard({ user, onSignOut }: { user: DashboardUser; onSignOut: () => void }) {
  const [deviceId, setDeviceId] = useState(config.defaultDeviceId);
  const [telemetry, setTelemetry] = useState<TelemetryRecord[]>([]);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [settingsForm, setSettingsForm] = useState(settingsToForm(defaultSettings));
  const [actuatorStates, setActuatorStates] = useState<Record<Actuator, ActuatorState>>({
    fan: "off",
    pump: "off",
    light: "off"
  });
  const [status, setStatus] = useState<Status | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const settingsDirtyRef = useRef(false);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const [telemetryResult, settingsResult, statusResult] = await Promise.all([
        getTelemetry(deviceId),
        getSettings(deviceId),
        getStatus(deviceId)
      ]);
      setTelemetry(telemetryResult);
      if (!settingsDirtyRef.current) {
        setSettings(settingsResult);
        setSettingsForm(settingsToForm(settingsResult));
      }
      setStatus(statusResult);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(timer);
  }, [deviceId]);

  const latest = telemetry.at(-1);
  const charts = useMemo(() => [
    {
      title: "Temperature",
      unit: "C",
      color: "#d2472f",
      values: telemetry.map((item) => item.temperatureC)
    },
    {
      title: "Air Humidity",
      unit: "%",
      color: "#1f8a70",
      values: telemetry.map((item) => item.humidityPct)
    },
    {
      title: "Soil Moisture",
      unit: "%",
      color: "#7a5c2e",
      values: telemetry.map((item) => item.soilMoisturePct)
    },
    {
      title: "Light",
      unit: "lux",
      color: "#b8860b",
      values: telemetry.map((item) => item.lightLux)
    }
  ], [telemetry]);

  function chartData(title: string, unit: string, color: string, values: number[]) {
    const labels = telemetry.map((item) => new Date(item.timestamp).toLocaleTimeString());
    return {
      labels,
      datasets: [
        {
          label: `${title} (${unit})`,
          data: values,
          borderColor: color,
          backgroundColor: color,
          tension: 0.35
        }
      ]
    };
  }

  function chartAxisRange(values: number[]) {
    if (!values.length) {
      return { min: undefined, max: undefined };
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = Math.max(max - min, 1);
    const padding = span * 0.18;
    return {
      min: Math.max(0, Math.floor(min - padding)),
      max: Math.ceil(max + padding)
    };
  }

  async function saveSettings() {
    setSaving(true);
    setError("");
    try {
      const parsedSettings = formToSettings(settingsForm, deviceId);
      const savedSettings = await updateSettings(parsedSettings);
      settingsDirtyRef.current = false;
      setSettings(savedSettings);
      setSettingsForm(settingsToForm(savedSettings));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function command(actuator: Actuator, state: ActuatorState) {
    setError("");
    const previousState = actuatorStates[actuator];
    setActuatorStates((current) => ({ ...current, [actuator]: state }));
    try {
      await sendCommand(deviceId, actuator, state);
      await refresh();
    } catch (err) {
      setActuatorStates((current) => ({ ...current, [actuator]: previousState }));
      setError(err instanceof Error ? err.message : "Command failed");
    }
  }

  function updateDraftSettings(key: keyof SettingsForm, value: string) {
    settingsDirtyRef.current = true;
    setSettingsForm((current) => ({ ...current, [key]: value }));
  }

  function exportCsv() {
    const header = ["timestamp", "temperatureC", "humidityPct", "soilMoisturePct", "lightLux", "batteryPct", "alertCodes"];
    const rows = telemetry.map((item) =>
      [
        item.timestamp,
        item.temperatureC,
        item.humidityPct,
        item.soilMoisturePct,
        item.lightLux,
        item.batteryPct,
        (item.alertCodes ?? []).join("|")
      ].join(",")
    );
    const blob = new Blob([[header.join(","), ...rows].join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${deviceId}-telemetry.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <div className="brand-row">
            <Sprout aria-hidden="true" />
            <span>Smart Greenhouse</span>
          </div>
          <p>{user.email ?? user.username}</p>
        </div>
        <div className="topbar-actions">
          <button type="button" className="icon-button" onClick={refresh} title="Refresh">
            {loading ? <Loader2 className="spin" /> : <RefreshCw />}
          </button>
          <button type="button" className="icon-button" onClick={exportCsv} title="Export CSV">
            <Download />
          </button>
          <button type="button" className="icon-button" onClick={onSignOut} title="Sign out">
            <LogOut />
          </button>
        </div>
      </header>

      {error && <div className="error-banner">{error}</div>}

      <section className="control-strip">
        <label>
          Device
          <input value={deviceId} onChange={(event) => setDeviceId(event.target.value)} />
        </label>
        <div className="last-seen">Last telemetry: {status?.lastTelemetryAt ? new Date(status.lastTelemetryAt).toLocaleString() : "No data"}</div>
        <div className="last-seen">Source: {latest?.sensorSource ?? "unknown"}</div>
      </section>

      <section className="metric-grid">
        <Metric title="Temperature" value={latest ? `${latest.temperatureC.toFixed(1)} C` : "-"} accent="hot" />
        <Metric title="Air Humidity" value={latest ? `${latest.humidityPct.toFixed(1)}%` : "-"} accent="fresh" />
        <Metric title="Soil Moisture" value={latest ? `${latest.soilMoisturePct.toFixed(1)}%` : "-"} accent="earth" />
        <Metric title="Light" value={latest ? `${Math.round(latest.lightLux)} lux` : "-"} accent="sun" />
      </section>

      <section className="workspace">
        <div className="chart-panel">
          <h2>Live Conditions</h2>
          <div className="chart-grid">
            {charts.map((chart) => (
              <div className="mini-chart" key={chart.title}>
                <h3>{chart.title}</h3>
                <Line
                  data={chartData(chart.title, chart.unit, chart.color, chart.values)}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    plugins: { legend: { display: false } },
                    scales: {
                      x: {
                        ticks: {
                          maxTicksLimit: 6
                        }
                      },
                      y: {
                        beginAtZero: false,
                        min: chartAxisRange(chart.values).min,
                        max: chartAxisRange(chart.values).max,
                        ticks: {
                          callback: (value) => `${value}${chart.unit === "%" ? "%" : ""}`
                        }
                      }
                    }
                  }}
                />
              </div>
            ))}
          </div>
        </div>

        <aside className="side-panel">
          <h2>Alerts</h2>
          <div className="alert-list">
            {status?.alerts.length ? (
              status.alerts.map((alert) => (
                <div key={alert.code} className={`alert ${alert.severity}`}>
                  <strong>{formatAlertCode(alert.code)}</strong>
                  <span>{alert.message}</span>
                </div>
              ))
            ) : (
              <div className="empty-state">No active alerts</div>
            )}
          </div>
        </aside>
      </section>

      <section className="workspace lower">
        <div className="settings-panel">
          <h2>Thresholds</h2>
          <div className="settings-grid">
            <NumberField label="Min Temp (C)" value={settingsForm.minTemperatureC} onChange={(value) => updateDraftSettings("minTemperatureC", value)} />
            <NumberField label="Min Air Humidity (%)" value={settingsForm.minHumidityPct} onChange={(value) => updateDraftSettings("minHumidityPct", value)} />
            <NumberField label="Min Soil (%)" value={settingsForm.minSoilMoisturePct} onChange={(value) => updateDraftSettings("minSoilMoisturePct", value)} />
            <NumberField label="Min Light (lux)" value={settingsForm.minLightLux} onChange={(value) => updateDraftSettings("minLightLux", value)} />
            <NumberField label="Max Temp (C)" value={settingsForm.maxTemperatureC} onChange={(value) => updateDraftSettings("maxTemperatureC", value)} />
            <NumberField label="Max Air Humidity (%)" value={settingsForm.maxHumidityPct} onChange={(value) => updateDraftSettings("maxHumidityPct", value)} />
            <NumberField label="Max Soil (%)" value={settingsForm.maxSoilMoisturePct} onChange={(value) => updateDraftSettings("maxSoilMoisturePct", value)} />
            <NumberField label="Max Light (lux)" value={settingsForm.maxLightLux} onChange={(value) => updateDraftSettings("maxLightLux", value)} />
          </div>
          <button type="button" className="primary-button compact" onClick={saveSettings} disabled={saving}>
            {saving ? "Saving" : "Save Thresholds"}
          </button>
        </div>

        <div className="actuator-panel">
          <h2>Remote Controls</h2>
          <ActuatorControl icon={<Fan />} label="Fan" value={actuatorStates.fan} onCommand={(state) => command("fan", state)} />
          <ActuatorControl icon={<Waves />} label="Pump" value={actuatorStates.pump} onCommand={(state) => command("pump", state)} />
          <ActuatorControl icon={<Lightbulb />} label="Grow Light" value={actuatorStates.light} onCommand={(state) => command("light", state)} />
        </div>
      </section>

      <section className="table-panel">
        <h2>Telemetry History</h2>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Temp</th>
                <th>Air Humidity</th>
                <th>Soil</th>
                <th>Light</th>
                <th>Battery</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {telemetry.slice(-12).reverse().map((item) => (
                <tr key={item.timestamp}>
                  <td>{new Date(item.timestamp).toLocaleString()}</td>
                  <td>{item.temperatureC.toFixed(1)} C</td>
                  <td>{item.humidityPct.toFixed(1)}%</td>
                  <td>{item.soilMoisturePct.toFixed(1)}%</td>
                  <td>{Math.round(item.lightLux)}</td>
                  <td>{item.batteryPct.toFixed(1)}%</td>
                  <td>{item.sensorSource ?? "-"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

function Metric({ title, value, accent }: { title: string; value: string; accent: string }) {
  return (
    <article className={`metric ${accent}`}>
      <span>{title}</span>
      <strong>{value}</strong>
    </article>
  );
}

type SettingsForm = {
  minTemperatureC: string;
  maxTemperatureC: string;
  minHumidityPct: string;
  maxHumidityPct: string;
  minSoilMoisturePct: string;
  maxSoilMoisturePct: string;
  minLightLux: string;
  maxLightLux: string;
};

function settingsToForm(settings: Settings): SettingsForm {
  return {
    minTemperatureC: String(settings.minTemperatureC),
    maxTemperatureC: String(settings.maxTemperatureC),
    minHumidityPct: String(settings.minHumidityPct),
    maxHumidityPct: String(settings.maxHumidityPct),
    minSoilMoisturePct: String(settings.minSoilMoisturePct),
    maxSoilMoisturePct: String(settings.maxSoilMoisturePct),
    minLightLux: String(settings.minLightLux),
    maxLightLux: String(settings.maxLightLux)
  };
}

function formToSettings(form: SettingsForm, deviceId: string): Settings {
  return {
    deviceId,
    minTemperatureC: readFormNumber(form.minTemperatureC, "Min Temp (C)"),
    maxTemperatureC: readFormNumber(form.maxTemperatureC, "Max Temp (C)"),
    minHumidityPct: readFormNumber(form.minHumidityPct, "Min Air Humidity (%)"),
    maxHumidityPct: readFormNumber(form.maxHumidityPct, "Max Air Humidity (%)"),
    minSoilMoisturePct: readFormNumber(form.minSoilMoisturePct, "Min Soil (%)"),
    maxSoilMoisturePct: readFormNumber(form.maxSoilMoisturePct, "Max Soil (%)"),
    minLightLux: readFormNumber(form.minLightLux, "Min Light (lux)"),
    maxLightLux: readFormNumber(form.maxLightLux, "Max Light (lux)")
  };
}

function readFormNumber(value: string, label: string) {
  if (value.trim() === "") {
    throw new Error(`${label} is required`);
  }
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new Error(`${label} must be a number`);
  }
  return number;
}

function NumberField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label>
      {label}
      <input type="number" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function ActuatorControl({
  icon,
  label,
  value,
  onCommand
}: {
  icon: React.ReactNode;
  label: string;
  value: ActuatorState;
  onCommand: (state: ActuatorState) => void;
}) {
  return (
    <div className="actuator">
      <div className="actuator-name">
        {icon}
        <span>{label}</span>
      </div>
      <div className="segmented">
        {(["auto", "on", "off"] as ActuatorState[]).map((state) => (
          <button
            key={state}
            type="button"
            className={value === state ? "active" : ""}
            aria-pressed={value === state}
            onClick={() => onCommand(state)}
          >
            {state}
          </button>
        ))}
      </div>
    </div>
  );
}

function formatAlertCode(code: string) {
  const labels: Record<string, string> = {
    TEMP_HIGH: "High temperature",
    TEMP_LOW: "Low temperature",
    HUMIDITY_HIGH: "High air humidity",
    HUMIDITY_LOW: "Low air humidity",
    SOIL_DRY: "Dry soil",
    SOIL_WET: "Wet soil",
    LIGHT_LOW: "Low light",
    LIGHT_HIGH: "High light",
    BATTERY_LOW: "Low battery"
  };
  return labels[code] ?? code.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function MissingConfig() {
  return (
    <main className="auth-shell">
      <section className="auth-panel">
        <div className="brand-row">
          <Leaf aria-hidden="true" />
          <span>Smart Greenhouse</span>
        </div>
        <h1>Configuration Required</h1>
        <p className="muted">Create `frontend/.env` from `.env.example` and add the stack outputs.</p>
      </section>
    </main>
  );
}
