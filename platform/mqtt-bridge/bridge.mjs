import mqtt from 'mqtt';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const brokerUrl = process.env.MQTT_URL;
const mqttUsername = process.env.MQTT_USERNAME;
const mqttPassword = process.env.MQTT_PASSWORD;
const topic = process.env.MQTT_TOPIC;
const ingestUrl = process.env.INGEST_URL || 'https://nqonowrqrcetfipxxtux.supabase.co/functions/v1/ingest-device-telemetry';
const deviceToken = process.env.DEVICE_INGEST_TOKEN;
const maxQueue = Number(process.env.MQTT_MAX_QUEUE || 1000);
const queueFile = resolve(process.env.MQTT_QUEUE_FILE || './mqtt-queue.json');

if (!brokerUrl || !topic || !deviceToken) throw new Error('Impostare MQTT_URL, MQTT_TOPIC e DEVICE_INGEST_TOKEN.');
if (!/^pc1_[a-f0-9]{64}$/.test(deviceToken)) throw new Error('DEVICE_INGEST_TOKEN non ha il formato previsto.');
if (!Number.isInteger(maxQueue) || maxQueue < 1 || maxQueue > 10000) throw new Error('MQTT_MAX_QUEUE deve essere un intero tra 1 e 10000.');

const queue = [];
let queueWrite = Promise.resolve();

async function persistQueue() {
  const snapshot = JSON.stringify({ version: 1, saved_at: new Date().toISOString(), messages: queue });
  const tempFile = queueFile + '.tmp';
  queueWrite = queueWrite.catch(() => {}).then(async () => {
    await mkdir(dirname(queueFile), { recursive: true });
    await writeFile(tempFile, snapshot, { encoding: 'utf8', mode: 0o600 });
    await rename(tempFile, queueFile);
  });
  return queueWrite;
}

try {
  const saved = JSON.parse(await readFile(queueFile, 'utf8'));
  if (saved?.version !== 1 || !Array.isArray(saved.messages) || saved.messages.length > maxQueue ||
      saved.messages.some(item => !Array.isArray(item?.metrics) || item.metrics.length < 1 || item.metrics.length > 20)) {
    throw new Error('Formato o dimensione della coda persistente non valido; file conservato per ispezione.');
  }
  queue.push(...saved.messages);
  process.stdout.write('Ripristinati ' + queue.length + ' messaggi dalla coda persistente.\n');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  await persistQueue();
}

let sending = false;
let stopped = false;
let retryTimer = null;
let retryDelayMs = 5000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function schedulePersistenceRetry() {
  if (stopped || retryTimer || queue.length === 0) return;
  retryTimer = setTimeout(async () => {
    retryTimer = null;
    try {
      await persistQueue();
      retryDelayMs = 5000;
      await sendNext();
    } catch (error) {
      process.stderr.write('Nuovo tentativo di salvataggio coda fallito: ' + error.message + '\n');
      retryDelayMs = Math.min(300000, retryDelayMs * 2);
      schedulePersistenceRetry();
    }
  }, retryDelayMs);
  retryDelayMs = Math.min(300000, retryDelayMs * 2);
}

function scheduleRetry() {
  if (stopped || retryTimer || queue.length === 0) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void sendNext();
  }, retryDelayMs);
  retryDelayMs = Math.min(300000, retryDelayMs * 2);
}

const client = mqtt.connect(brokerUrl, {
  username: mqttUsername || undefined,
  password: mqttPassword || undefined,
  reconnectPeriod: 5000,
  connectTimeout: 15000,
  clean: true,
  queueQoSZero: false,
});

async function sendNext() {
  if (sending || stopped || queue.length === 0) return;
  sending = true;
  try {
    while (queue.length && !stopped) {
      const payload = queue[0];
      let delivered = false;
      for (let attempt = 1; attempt <= 5 && !stopped; attempt++) {
        try {
          const response = await fetch(ingestUrl, {
            method: 'POST',
            headers: { authorization: 'Bearer ' + deviceToken, 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) throw new Error('HTTP ' + response.status + ': ' + (await response.text()).slice(0, 250));
          const result = await response.json();
          if (!result.ok) throw new Error('Endpoint non ha confermato la ricezione.');
          queue.shift();
          await persistQueue();
          process.stdout.write('Ricevute ' + (result.inserted ?? payload.metrics.length) + ' letture; in coda: ' + queue.length + '\n');
          delivered = true;
          break;
        } catch (error) {
          process.stderr.write('Tentativo ' + attempt + '/5 fallito: ' + error.message + '\n');
          if (attempt < 5) await sleep(Math.min(30000, 1000 * 2 ** (attempt - 1)));
        }
      }
      if (!delivered) {
        process.stderr.write('Invio temporaneamente sospeso: il primo messaggio resta in coda; nuovo tentativo automatico tra ' + Math.round(retryDelayMs / 1000) + ' s.\n');
        scheduleRetry();
        break;
      }
      retryDelayMs = 5000;
    }
  } finally {
    sending = false;
    // A message may arrive while a failed send is unwinding and cancel its timer.
    // Re-arm the retry here so queued messages cannot stall silently.
    if (queue.length && !retryTimer && !stopped) scheduleRetry();
  }
}

client.on('connect', () => {
  process.stdout.write('MQTT connesso\n');
  client.subscribe(topic, { qos: 1 }, error => {
    if (error) process.stderr.write('Sottoscrizione fallita: ' + error.message + '\n');
    else process.stdout.write('In ascolto su ' + topic + '\n');
  });
});
client.on('reconnect', () => process.stderr.write('Riconnessione MQTT…\n'));
client.on('error', error => process.stderr.write('MQTT: ' + error.message + '\n'));

client.on('message', (_receivedTopic, raw) => {
  try {
    const message = JSON.parse(raw.toString('utf8'));
    if (!Array.isArray(message.metrics) || message.metrics.length < 1 || message.metrics.length > 20) throw new Error('Il messaggio deve contenere da 1 a 20 elementi in metrics.');
    if (queue.length >= maxQueue) throw new Error('Coda piena: messaggio scartato per proteggere la memoria.');
    queue.push({ metrics: message.metrics });
    void persistQueue().then(() => sendNext()).catch(error => {
      process.stderr.write('Salvataggio coda fallito: ' + error.message + '\n');
      schedulePersistenceRetry();
    });
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  } catch (error) {
    process.stderr.write('Messaggio MQTT ignorato: ' + error.message + '\n');
  }
});

async function shutdown() {
  stopped = true;
  if (retryTimer) clearTimeout(retryTimer);
  try { await queueWrite; } catch (error) {
    process.stderr.write('Coda non salvata correttamente: ' + error.message + '\\n');
  }
  client.end(true);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);