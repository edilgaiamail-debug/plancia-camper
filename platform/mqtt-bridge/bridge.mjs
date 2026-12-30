import mqtt from 'mqtt';

const brokerUrl = process.env.MQTT_URL;
const mqttUsername = process.env.MQTT_USERNAME;
const mqttPassword = process.env.MQTT_PASSWORD;
const topic = process.env.MQTT_TOPIC;
const ingestUrl = process.env.INGEST_URL || 'https://nqonowrqrcetfipxxtux.supabase.co/functions/v1/ingest-device-telemetry';
const deviceToken = process.env.DEVICE_INGEST_TOKEN;

if (!brokerUrl || !topic || !deviceToken) throw new Error('Impostare MQTT_URL, MQTT_TOPIC e DEVICE_INGEST_TOKEN.');
if (!/^pc1_[a-f0-9]{64}$/.test(deviceToken)) throw new Error('DEVICE_INGEST_TOKEN non ha il formato previsto.');

const client = mqtt.connect(brokerUrl, { username: mqttUsername || undefined, password: mqttPassword || undefined, reconnectPeriod: 5000, connectTimeout: 15000, clean: true });
let sending = false;
const queue = [];

async function sendNext() {
  if (sending || queue.length === 0) return;
  sending = true;
  const payload = queue.shift();
  try {
    const response = await fetch(ingestUrl, { method: 'POST', headers: { authorization: 'Bearer ' + deviceToken, 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Ingest HTTP ' + response.status + ': ' + (await response.text()).slice(0, 300));
    const result = await response.json();
    if (!result.ok) throw new Error('Endpoint non ha confermato la ricezione.');
    process.stdout.write('Ricevute ' + (result.inserted ?? payload.metrics.length) + ' letture\\n');
  } catch (error) { process.stderr.write('Invio fallito: ' + error.message + '\\n'); }
  finally { sending = false; if (queue.length) void sendNext(); }
}

client.on('connect', () => {
  process.stdout.write('MQTT connesso\\n');
  client.subscribe(topic, { qos: 1 }, error => {
    if (error) process.stderr.write('Sottoscrizione fallita: ' + error.message + '\\n');
    else process.stdout.write('In ascolto su ' + topic + '\\n');
  });
});
client.on('reconnect', () => process.stderr.write('Riconnessione MQTT…\\n'));
client.on('error', error => process.stderr.write('MQTT: ' + error.message + '\\n'));
client.on('message', (_receivedTopic, raw) => {
  try {
    const message = JSON.parse(raw.toString('utf8'));
    if (!Array.isArray(message.metrics) || message.metrics.length < 1 || message.metrics.length > 20) throw new Error('Il messaggio deve contenere da 1 a 20 elementi in metrics.');
    queue.push({ metrics: message.metrics });
    void sendNext();
  } catch (error) { process.stderr.write('Messaggio MQTT ignorato: ' + error.message + '\\n'); }
});

function shutdown() { client.end(true); process.exit(0); }
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);