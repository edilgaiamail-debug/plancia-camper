// Scambio tra plancia e scheda ESP32 del riscaldatore (memoria: Upstash Redis).
const crypto = require('crypto');

const ACTIONS = ['on', 'off', 'tup', 'tdown', 'vup', 'vdown'];

// Gasolio: stima, il riscaldatore non comunica il livello del serbatoio.
const TANK_L = 5;
const litersPerHour = (level) => 0.16 + (Math.min(10, Math.max(1, level)) - 1) * (0.62 - 0.16) / 9;

// Scala il consumo dall'ultima lettura. Un buco oltre 90 secondi non viene contato.
async function burn(state) {
  const saved = await redis(['GET', 'heater:fuel']);
  if (!saved) return;                      // nessun "Pieno" ancora premuto
  const fuel = JSON.parse(saved);
  const now = state.updated_at;
  const hours = fuel.at && now - fuel.at <= 90 ? Math.max(0, now - fuel.at) / 3600 : 0;
  fuel.liters = Math.max(0, fuel.liters - hours * (fuel.rate || 0));
  fuel.rate = litersPerHour(state.level);
  fuel.at = now;
  await redis(['SET', 'heater:fuel', JSON.stringify(fuel)]);
}

async function redis(command) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
    body: JSON.stringify(command)
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || 'Errore memoria');
  return data.result;
}

function authorized(req) {
  const expected = Buffer.from(process.env.PLANCIA_API_KEY || '');
  const given = Buffer.from(String((req.headers && req.headers['x-plancia-key']) || ''));
  return expected.length > 0 && given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

module.exports = async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Metodo non consentito' });
  if (!(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL)) {
    return res.status(503).json({ error: 'Memoria non configurata' });
  }
  try {
    if (req.method === 'GET') {
      const [saved, fuelSaved] = await redis(['MGET', 'heater:state', 'heater:fuel']);
      const data = saved ? JSON.parse(saved) : {};
      if (fuelSaved) data.fuel = JSON.parse(fuelSaved).liters;
      return res.status(200).json(data);
    }
    if (!authorized(req)) return res.status(401).json({ error: 'Codice di accesso non valido' });
    const body = req.body || {};

    if (req.query && req.query.device) {           // la scheda invia lo stato e ritira il comando
      const state = { updated_at: Math.floor(Date.now() / 1000) };
      ['connected', 'on', 'step', 'mode', 'set', 'level', 'room', 'body', 'volt', 'error'].forEach((k) => {
        if (typeof body[k] === 'number' || typeof body[k] === 'boolean') state[k] = body[k];
      });
      if (body.save !== false) {
        await redis(['SET', 'heater:state', JSON.stringify(state), 'EX', 86400]);
        // Solo a riscaldatore acceso, per restare nel piano gratuito.
        if (state.on && state.level !== undefined) await burn(state);
      }
      const command = await redis(['GETDEL', 'heater:command']);
      return res.status(200).json(command ? { command } : {});
    }

    if (body.action === 'refill') {
      await redis(['SET', 'heater:fuel', JSON.stringify({ liters: TANK_L })]);
      return res.status(200).json({ fuel: TANK_L });
    }
    if (!ACTIONS.includes(body.action)) return res.status(400).json({ error: 'Comando non riconosciuto' });
    // Scade dopo 25 secondi: un comando vecchio non deve mai partire in ritardo.
    await redis(['SET', 'heater:command', body.action, 'EX', 25]);
    return res.status(200).json({ queued: true });
  } catch (error) {
    return res.status(502).json({ error: 'Memoria non raggiungibile' });
  }
};
