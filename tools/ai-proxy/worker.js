/**
 * Intermediario del asistente de IA del visor (Cloudflare Worker).
 *
 * Guarda la clave de la API de Anthropic fuera del navegador y solo deja pasar
 * peticiones del visor, con un modelo y un tamaño de respuesta acotados.
 *
 * Variables (Settings → Variables del Worker, o `wrangler secret put`):
 *   ANTHROPIC_API_KEY  (secreto)  clave de la API de Anthropic
 *   ALLOWED_ORIGINS    orígenes permitidos, separados por comas
 *                      p. ej. https://carreteras-dph.github.io,https://visor.diphuelva.es
 *   ACCESS_CODE        (secreto, opcional) código que cada usuario pone en Ajustes del asistente
 *   MODELS             (opcional) modelos permitidos, separados por comas
 *   DAILY_LIMIT        (opcional) peticiones por IP y día (por defecto 300)
 *
 * El límite diario se lleva en memoria del Worker (aproximado). Para un límite estricto
 * añade una regla de "Rate limiting" en Cloudflare o un KV.
 */
const DEFAULT_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'];
const MAX_TOKENS = 2000;
const hits = new Map();

export default {
  async fetch(req, env) {
    const origin = req.headers.get('origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = {
      'access-control-allow-origin': okOrigin ? origin : allowed[0] || 'null',
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-visor-code',
      'access-control-max-age': '86400',
      vary: 'origin'
    };
    const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'content-type': 'application/json' } });

    if (req.method === 'OPTIONS') return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    if (req.method !== 'POST') return reply(405, { error: { message: 'Método no permitido' } });
    if (!okOrigin) return reply(403, { error: { message: 'Origen no autorizado' } });
    if (env.ACCESS_CODE && req.headers.get('x-visor-code') !== env.ACCESS_CODE)
      return reply(401, { error: { message: 'Código de acceso incorrecto. Introdúcelo en Ajustes del asistente.' } });

    // límite diario aproximado por IP
    const ip = req.headers.get('cf-connecting-ip') || 'x', day = new Date().toISOString().slice(0, 10), k = ip + '|' + day;
    const n = (hits.get(k) || 0) + 1; hits.set(k, n);
    if (n > +(env.DAILY_LIMIT || 300)) return reply(429, { error: { message: 'Límite diario de consultas alcanzado' } });

    let body;
    try { body = await req.json(); } catch { return reply(400, { error: { message: 'Petición no válida' } }); }
    const models = (env.MODELS || '').split(',').map(s => s.trim()).filter(Boolean);
    const okModels = models.length ? models : DEFAULT_MODELS;
    // solo se reenvían los campos que usa el visor
    const clean = {
      model: okModels.includes(body.model) ? body.model : okModels[0],
      max_tokens: Math.min(+body.max_tokens || 1000, MAX_TOKENS),
      system: typeof body.system === 'string' ? body.system.slice(0, 8000) : undefined,
      messages: Array.isArray(body.messages) ? body.messages : [],
      tools: Array.isArray(body.tools) ? body.tools : undefined
    };
    if (!clean.messages.length) return reply(400, { error: { message: 'Sin mensajes' } });

    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(clean)
    });
    return new Response(r.body, { status: r.status, headers: { ...cors, 'content-type': 'application/json' } });
  }
};
