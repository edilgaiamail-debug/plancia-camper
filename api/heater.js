// Scambio tra plancia e scheda ESP32 del riscaldatore (memoria: Upstash Redis).
const crypto = require('crypto');

const ACTIONS = ['on', 'off', 'tup', 'tdown', 'vup', 'vdown'];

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
      const saved = await redis(['GET', 'heater:state']);
      return res.status(200).json(saved ? JSON.parse(saved) : {});
    }
    if (!authorized(req)) return res.status(401).json({ error: 'Codice di accesso non valido' });
    const body = req.body || {};

    if (req.query && req.query.device) {           // la scheda invia lo stato e ritira il comando
      const state = { updated_at: Math.floor(Date.now() / 1000) };
      ['connected', 'on', 'step', 'mode', 'set', 'level', 'room', 'body', 'volt', 'error'].forEach((k) => {
        if (typeof body[k] === 'number' || typeof body[k] === 'boolean') state[k] = body[k];
      });
      if (body.save !== false) await redis(['SET', 'heater:state', JSON.stringify(state), 'EX', 86400]);
      const command = await redis(['GETDEL', 'heater:command']);
      return res.status(200).json(command ? { command } : {});
    }

    if (!ACTIONS.includes(body.action)) return res.status(400).json({ error: 'Comando non riconosciuto' });
    // Scade dopo 25 secondi: un comando vecchio non deve mai partire in ritardo.
    await redis(['SET', 'heater:command', body.action, 'EX', 25]);
    return res.status(200).json({ queued: true });
  } catch (error) {
    return res.status(502).json({ error: 'Memoria non raggiungibile' });
  }
};
