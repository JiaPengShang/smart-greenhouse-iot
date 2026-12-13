#!/usr/bin/env python3
import argparse
import json
import os
import random
import signal
import sys
import time
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from dotenv import load_dotenv
except ImportError:
    def load_dotenv() -> bool:
        return False

try:
    from awscrt import mqtt
    from awsiot import mqtt_connection_builder
except ImportError:
    mqtt = None
    mqtt_connection_builder = None

try:
    from sense_hat import SenseHat
except ImportError:
    SenseHat = None


@dataclass
class Telemetry:
    deviceId: str
    timestamp: str
    temperatureC: float
    humidityPct: float
    soilMoisturePct: float
    lightLux: float
    batteryPct: float
    sensorSource: str
    pressureHpa: float | None = None


class GreenhouseSimulator:
    def __init__(self, device_id: str) -> None:
        self.device_id = device_id
        self.sense = self._connect_sense_hat()
        self.ambient_temperature = random.uniform(20.0, 24.5)
        self.ambient_humidity = random.uniform(55.0, 72.0)
        self.temperature = self.ambient_temperature
        self.humidity = self.ambient_humidity
        self.soil_moisture = random.uniform(42.0, 68.0)
        self.ambient_light = random.uniform(12000.0, 26000.0)
        self.light = self.ambient_light
        self.battery = random.uniform(75.0, 100.0)
        self.fan_cooling_c = 0.0
        self.fan_drying_pct = 0.0
        self.settings = default_settings()
        self.actuators = {"fan": "off", "pump": "off", "light": "off"}
        if self.sense:
            print("Sense HAT detected. Using hardware temperature, humidity, pressure, and colour readings when available.")
        else:
            print("Sense HAT not available. Using simulated sensor readings.")

    def apply_command(self, command: dict[str, Any]) -> dict[str, Any]:
        if command.get("type") == "settings" and isinstance(command.get("settings"), dict):
            self._update_settings(command["settings"])
            return self.status()

        actuator = command.get("actuator")
        state = command.get("state")
        if actuator in self.actuators and state in {"on", "off", "auto"}:
            self.actuators[actuator] = state
        return self.status()

    def next_reading(self) -> Telemetry:
        fan = self.actuators["fan"]
        pump = self.actuators["pump"]
        light = self.actuators["light"]
        sense_reading = self._read_sense_hat()

        self._update_fan_effect(fan)

        if sense_reading:
            temperature_target = sense_reading["temperatureC"] - self.fan_cooling_c
            humidity_target = sense_reading["humidityPct"] - self.fan_drying_pct
        else:
            self.ambient_temperature = clamp(self.ambient_temperature + random.uniform(-0.12, 0.18), 16.0, 34.0)
            self.ambient_humidity = clamp(self.ambient_humidity + random.uniform(-0.3, 0.35), 35.0, 90.0)
            temperature_target = self.ambient_temperature - self.fan_cooling_c
            humidity_target = self.ambient_humidity - self.fan_drying_pct

        if pump == "on":
            soil_target = random.uniform(64.0, 76.0)
            humidity_target += random.uniform(0.3, 0.8)
        elif pump == "off":
            soil_target = random.uniform(34.0, 48.0)
            humidity_target += random.uniform(-0.2, 0.1)
        else:
            soil_target = random.uniform(48.0, 64.0)
            humidity_target += random.uniform(-0.15, 0.25)

        self.temperature = drift_towards(self.temperature, temperature_target, 0.45, 0.12)
        self.humidity = drift_towards(self.humidity, humidity_target, 0.45, 0.25)
        self.soil_moisture = drift_towards(self.soil_moisture, soil_target, 0.22, 0.35)
        self.ambient_light = clamp(self.ambient_light + random.uniform(-250.0, 250.0), 6000.0, 36000.0)

        sensed_light = sense_reading.get("lightLux") if sense_reading else None
        natural_light = sensed_light if sensed_light is not None else self.ambient_light
        if light == "on":
            light_target = max(natural_light, random.uniform(34000.0, 42000.0))
        elif light == "off":
            light_target = clamp(natural_light * random.uniform(0.94, 1.04), 7000.0, 26000.0)
        else:
            light_target = random.uniform(23000.0, 31000.0) if natural_light < 22000 else clamp(natural_light, 22000.0, 36000.0)
        self.light = drift_towards(self.light, light_target, 0.55, 160.0)

        active_actuators = sum(1 for state in self.actuators.values() if state == "on")
        self.battery -= random.uniform(0.01, 0.04) + active_actuators * random.uniform(0.02, 0.06)

        self.temperature = clamp(self.temperature, 10.0, 38.0)
        self.humidity = clamp(self.humidity, 25.0, 92.0)
        self.soil_moisture = clamp(self.soil_moisture, 28.0, 82.0)
        self.light = clamp(self.light, 5000.0, 52000.0)
        self.battery = clamp(self.battery, 0.0, 100.0)
        self._show_led_status()

        return Telemetry(
            deviceId=self.device_id,
            timestamp=datetime.now(timezone.utc).isoformat(),
            temperatureC=round(self.temperature, 2),
            humidityPct=round(self.humidity, 2),
            soilMoisturePct=round(self.soil_moisture, 2),
            lightLux=round(self.light, 2),
            batteryPct=round(self.battery, 2),
            sensorSource="sense-hat" if sense_reading else "simulated",
            pressureHpa=round(sense_reading["pressureHpa"], 2) if sense_reading and sense_reading.get("pressureHpa") else None,
        )

    def status(self) -> dict[str, Any]:
        return {
            "deviceId": self.device_id,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "actuators": self.actuators,
            "online": True,
            "sensorSource": "sense-hat" if self.sense else "simulated",
        }

    def _connect_sense_hat(self):
        if env("USE_SENSE_HAT", "auto").lower() in {"0", "false", "no", "off"}:
            return None
        if SenseHat is None:
            return None
        try:
            sense = SenseHat()
            sense.clear()
            return sense
        except Exception as exc:
            print(f"Sense HAT initialization failed: {exc}", file=sys.stderr)
            return None

    def _read_sense_hat(self) -> dict[str, float] | None:
        if not self.sense:
            return None

        try:
            temperature = float(self.sense.get_temperature()) + float(env("TEMP_OFFSET_C", "0"))
            humidity = float(self.sense.get_humidity())
            pressure = float(self.sense.get_pressure())
            light_lux = self._read_light_lux()
            return {
                "temperatureC": temperature,
                "humidityPct": humidity,
                "pressureHpa": pressure,
                "lightLux": light_lux,
            }
        except Exception as exc:
            print(f"Sense HAT read failed, falling back to simulated values: {exc}", file=sys.stderr)
            return None

    def _read_light_lux(self) -> float | None:
        for method_name in ("get_colour", "get_color"):
            method = getattr(self.sense, method_name, None)
            if callable(method):
                colour = method()
                return colour_to_lux(colour)

        for attribute_name in ("colour", "color"):
            colour = getattr(self.sense, attribute_name, None)
            if colour is not None:
                return colour_to_lux(colour() if callable(colour) else colour)

        return None

    def _show_led_status(self) -> None:
        if not self.sense:
            return
        alert_count = count_alerts(self.temperature, self.humidity, self.soil_moisture, self.light, self.settings)
        if alert_count >= 2:
            colour = (180, 0, 0)
        elif alert_count == 1:
            colour = (180, 130, 0)
        else:
            colour = (0, 90, 35)
        try:
            self.sense.clear(colour)
        except Exception:
            pass

    def _update_settings(self, settings: dict[str, Any]) -> None:
        for key in self.settings:
            value = settings.get(key)
            if isinstance(value, (int, float)):
                self.settings[key] = float(value)
        print(f"Updated local thresholds: {self.settings}")

    def _update_fan_effect(self, fan: str) -> None:
        cooling_target = 0.0
        drying_target = 0.0
        if fan == "on":
            cooling_target = 2.4
            drying_target = 2.2
        elif fan == "auto" and self.temperature > 29:
            cooling_target = 1.3
            drying_target = 1.0

        self.fan_cooling_c = drift_towards(self.fan_cooling_c, cooling_target, 0.35, 0.03)
        self.fan_drying_pct = drift_towards(self.fan_drying_pct, drying_target, 0.35, 0.04)
        self.fan_cooling_c = clamp(self.fan_cooling_c, 0.0, 3.0)
        self.fan_drying_pct = clamp(self.fan_drying_pct, 0.0, 3.0)


def main() -> int:
    load_dotenv()
    parser = argparse.ArgumentParser(description="Smart greenhouse AWS IoT simulator")
    parser.add_argument("--dry-run", action="store_true", help="Print one telemetry payload without connecting to AWS")
    parser.add_argument("--once", action="store_true", help="Publish one telemetry payload and exit")
    args = parser.parse_args()

    device_id = env("DEVICE_ID", "greenhouse-001")
    simulator = GreenhouseSimulator(device_id)

    if args.dry_run:
        print(json.dumps(asdict(simulator.next_reading()), indent=2))
        print(json.dumps(simulator.status(), indent=2))
        return 0

    if mqtt_connection_builder is None or mqtt is None:
        print("Missing awsiotsdk. Install dependencies with: pip install -r requirements.txt", file=sys.stderr)
        return 2

    connection = build_connection()
    stop = False

    def stop_handler(_signum: int, _frame: object) -> None:
        nonlocal stop
        stop = True

    signal.signal(signal.SIGINT, stop_handler)
    signal.signal(signal.SIGTERM, stop_handler)

    print("Connecting to AWS IoT Core...")
    connection.connect().result()
    print("Connected.")

    command_topic = f"greenhouse/{device_id}/commands"
    telemetry_topic = f"greenhouse/{device_id}/telemetry"
    status_topic = f"greenhouse/{device_id}/status"

    def on_command(topic: str, payload: bytes, **_: Any) -> None:
        try:
            command = json.loads(payload.decode("utf-8"))
            status = simulator.apply_command(command)
            print(f"Received command on {topic}: {command}")
            connection.publish(
                topic=status_topic,
                payload=json.dumps(status),
                qos=mqtt.QoS.AT_LEAST_ONCE,
            )
        except Exception as exc:
            print(f"Failed to process command: {exc}", file=sys.stderr)

    subscribe_result = connection.subscribe(topic=command_topic, qos=mqtt.QoS.AT_LEAST_ONCE, callback=on_command)
    subscribe_future = subscribe_result[0] if isinstance(subscribe_result, tuple) else subscribe_result
    subscribe_future.result()
    connection.publish(topic=status_topic, payload=json.dumps(simulator.status()), qos=mqtt.QoS.AT_LEAST_ONCE)

    interval = int(env("PUBLISH_INTERVAL_SECONDS", "10"))
    while not stop:
        payload = json.dumps(asdict(simulator.next_reading()))
        connection.publish(topic=telemetry_topic, payload=payload, qos=mqtt.QoS.AT_LEAST_ONCE)
        print(f"Published {telemetry_topic}: {payload}")
        if args.once:
            break
        time.sleep(interval)

    connection.publish(
        topic=status_topic,
        payload=json.dumps({"deviceId": device_id, "timestamp": datetime.now(timezone.utc).isoformat(), "online": False}),
        qos=mqtt.QoS.AT_LEAST_ONCE,
    )
    connection.disconnect().result()
    print("Disconnected.")
    return 0


def build_connection():
    endpoint = required_env("AWS_IOT_ENDPOINT")
    cert_path = required_path("CERT_PATH")
    private_key_path = required_path("PRIVATE_KEY_PATH")
    root_ca_path = required_path("ROOT_CA_PATH")
    client_id = env("CLIENT_ID", env("DEVICE_ID", "greenhouse-001"))

    return mqtt_connection_builder.mtls_from_path(
        endpoint=endpoint,
        cert_filepath=str(cert_path),
        pri_key_filepath=str(private_key_path),
        ca_filepath=str(root_ca_path),
        client_id=client_id,
        clean_session=False,
        keep_alive_secs=30,
    )


def required_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise RuntimeError(f"Missing required environment variable {name}")
    return value


def required_path(name: str) -> Path:
    path = Path(required_env(name)).expanduser()
    if not path.exists():
        raise RuntimeError(f"{name} does not exist: {path}")
    return path


def env(name: str, fallback: str) -> str:
    return os.getenv(name, fallback)


def clamp(value: float, minimum: float, maximum: float) -> float:
    return max(minimum, min(maximum, value))


def drift_towards(current: float, target: float, strength: float, noise: float) -> float:
    return current + (target - current) * strength + random.uniform(-noise, noise)


def default_settings() -> dict[str, float]:
    return {
        "minTemperatureC": 16.0,
        "maxTemperatureC": 30.0,
        "minHumidityPct": 40.0,
        "maxHumidityPct": 85.0,
        "minSoilMoisturePct": 35.0,
        "maxSoilMoisturePct": 80.0,
        "minLightLux": 12000.0,
        "maxLightLux": 60000.0,
    }


def count_alerts(temperature: float, humidity: float, soil_moisture: float, light: float, settings: dict[str, float]) -> int:
    count = 0
    count += int(temperature < settings["minTemperatureC"] or temperature > settings["maxTemperatureC"])
    count += int(humidity < settings["minHumidityPct"] or humidity > settings["maxHumidityPct"])
    count += int(soil_moisture < settings["minSoilMoisturePct"] or soil_moisture > settings["maxSoilMoisturePct"])
    count += int(light < settings["minLightLux"] or light > settings["maxLightLux"])
    return count


def colour_to_lux(colour: Any) -> float | None:
    if isinstance(colour, dict):
        red = float(colour.get("red", colour.get("r", 0)))
        green = float(colour.get("green", colour.get("g", 0)))
        blue = float(colour.get("blue", colour.get("b", 0)))
        clear = float(colour.get("clear", colour.get("c", red + green + blue)))
    elif isinstance(colour, (tuple, list)) and len(colour) >= 3:
        red, green, blue = (float(colour[0]), float(colour[1]), float(colour[2]))
        clear = float(colour[3]) if len(colour) > 3 else red + green + blue
    else:
        return None

    brightness = max(clear, (red + green + blue) / 3)
    return clamp(brightness * 120, 500, 85000)


if __name__ == "__main__":
    raise SystemExit(main())
