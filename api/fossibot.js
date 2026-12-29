const crypto = require('crypto');

module.exports = async function (req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const post = req.method === 'POST';
  if (post) {
    // I comandi richiedono il codice privato della plancia
    const expected = Buffer.from(process.env.PLANCIA_API_KEY || '');
    const provided = Buffer.from(String(req.headers['x-plancia-key'] || ''));
    if (!expected.length || provided.length !== expected.length ||
        !crypto.timingSafeEqual(provided, expected)) {
      return res.status(401).json({ error: 'Codice di accesso non valido' });
    }
    if (typeof (req.body && req.body.on) !== 'boolean') {
      return res.status(400).json({ error: 'on deve essere true o false' });
    }
  }
  const base = process.env.FOSSIBOT_BRIDGE_URL;
  const key = process.env.FOSSIBOT_BRIDGE_KEY;
  if (!base || !key) return res.status(503).json({ error: 'Fossibot bridge not configured' });
  try {
    const bridgeBase = base.endsWith('/') ? base.slice(0, -1) : base;
    const response = await fetch(bridgeBase + (post ? '/api/fossibot/ac' : '/api/fossibot'), {
      method: req.method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: post ? JSON.stringify({ on: req.body.on }) : undefined,
      cache: 'no-store'
    });
    const data = await response.json();
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(response.status).json(data);
  } catch (err) {
    return res.status(502).json({ error: 'Fossibot bridge unavailable' });
  }
};
