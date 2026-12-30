# MQTT bridge

Bridge Node.js that forwards JSON telemetry from one MQTT topic to the PLANCIA CAMPER ingestion endpoint.

## Configuration

Required:
- `MQTT_URL`: broker URL (for example `mqtts://broker.example:8883`).
- `MQTT_TOPIC`: topic to subscribe to.
- `DEVICE_INGEST_TOKEN`: device token created in the PLANCIA CAMPER app.

Optional:
- `MQTT_USERNAME`, `MQTT_PASSWORD`: broker credentials.
- `INGEST_URL`: ingestion endpoint override.
- `MQTT_MAX_QUEUE`: maximum queued messages (default 1000, maximum 10000).
- `MQTT_QUEUE_FILE`: persistent queue path (default `./mqtt-queue.json`).

## Message format

Publish JSON with a `metrics` array, containing 1–20 metric objects accepted by the ingestion endpoint. Example:

```json
{
  "metrics": [
    { "metric": "voltage", "value_numeric": 13.2, "unit": "V" },
    { "metric": "state_of_charge", "value_numeric": 87, "unit": "%" }
  ]
}
```

## Delivery and storage

- Incoming messages are written to a local JSON queue before forwarding.
- The queue is replaced atomically and restored at startup. Keep `MQTT_QUEUE_FILE` on a persistent, writable volume; container-local storage can be lost when a container is recreated.
- The queue file is created with restrictive file permissions where supported. Protect the volume and host as telemetry data is stored there.
- Failed sends are retried automatically with exponential backoff. The queue is bounded; when full, new messages are rejected and logged.
- Delivery is **at least once**, not exactly once. If the endpoint accepts a batch but the bridge stops before recording the acknowledgement locally, that batch may be sent again after restart. Consumers should tolerate duplicate readings.
- This is a generic JSON MQTT bridge, not a native Victron, Tuya/Smart Life, or FOSSiBOT adapter. Those providers need their own verified data adapters and mappings.
- No distributed rate limit or remote device control is implemented.

Install the `mqtt` npm dependency and run with a supported Node.js version that provides `fetch` and `AbortSignal.timeout`.
