// Mi Grimorio — Worker de notificaciones push diarias.
// Cron cada 5 minutos: lee suscripciones de Supabase (service_role),
// respeta zona horaria, horarios y preferencias de cada dispositivo,
// evita duplicados por fecha local/tipo/dispositivo y envía Web Push
// cifrado (RFC 8291 aes128gcm) firmado con VAPID (RFC 8292).
// Secrets (nunca en el repo): SUPABASE_SERVICE_KEY, VAPID_PRIVATE_KEY.
// Vars: SUPABASE_URL, VAPID_PUBLIC_KEY, VAPID_SUBJECT, APP_URL.

const TEXTOS = {
  horoscopo: {
    titulo: 'Tu cielo tiene un mensaje para ti',
    cuerpo: 'Tu horóscopo de hoy está listo. Descubre qué energías acompañan tu signo',
    url: '/?seccion=horoscopo'
  },
  carta: {
    titulo: 'Tu carta del día te espera',
    cuerpo: 'El tarot tiene un mensaje para ti. Descubre qué carta acompaña tu jornada',
    url: '/?seccion=carta'
  },
  portal: {
    titulo: 'Hoy se abre el Portal 11:11',
    cuerpo: 'Mes 1, día 1 y 2+0+2+7=11. A las 11:11 nombra tu intención en Mi Grimorio',
    url: '/?portal=1111'
  },
  // Reenvío único del Portal (2027-01-01 23:02): mismo texto, tipo distinto
  // para que el anti-duplicado (endpoint/tipo/fecha) no lo bloquee.
  'portal-reenvio': {
    titulo: 'Hoy se abre el Portal 11:11',
    cuerpo: 'Mes 1, día 1 y 2+0+2+7=11. A las 11:11 nombra tu intención en Mi Grimorio',
    url: '/?portal=1111'
  },
  prueba: {
    titulo: 'Mi Grimorio · prueba',
    cuerpo: 'Tus notificaciones están funcionando en este dispositivo',
    url: '/'
  }
};
const VENTANA_MIN = 10; // minutos de tolerancia tras la hora elegida

// ---------- utilidades base64url ----------
export function b64uADatos(s) {
  const pad = '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
export function datosAB64u(buf) {
  const b = new Uint8Array(buf);
  let s = '';
  b.forEach((c) => { s += String.fromCharCode(c); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const concat = (...partes) => {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of partes) { out.set(p, o); o += p.length; }
  return out;
};

// ---------- hora local por zona horaria ----------
export function horaLocal(ahora, tz) {
  try {
    const partes = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'America/Mexico_City',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(ahora);
    const v = {};
    for (const p of partes) v[p.type] = p.value;
    return {
      fecha: `${v.year}-${v.month}-${v.day}`,
      minutos: Number(v.hour) * 60 + Number(v.minute)
    };
  } catch {
    return horaLocal(ahora, 'America/Mexico_City');
  }
}
export function tocaEnviar(minutosLocales, horaHHMM) {
  const m = /^(\d{2}):(\d{2})$/.exec(horaHHMM || '');
  if (!m) return false;
  const objetivo = Number(m[1]) * 60 + Number(m[2]);
  const dif = minutosLocales - objetivo;
  return dif >= 0 && dif < VENTANA_MIN;
}

// ---------- VAPID (JWT ES256) ----------
async function clavePrivadaVapid(env) {
  const publica = b64uADatos(env.VAPID_PUBLIC_KEY); // 65 bytes: 0x04|X|Y
  const jwk = {
    kty: 'EC', crv: 'P-256',
    x: datosAB64u(publica.slice(1, 33)),
    y: datosAB64u(publica.slice(33, 65)),
    d: env.VAPID_PRIVATE_KEY,
    ext: true
  };
  return crypto.subtle.importKey('jwk', jwk,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
}
export async function jwtVapid(env, endpoint) {
  const enc = new TextEncoder();
  const cab = datosAB64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const aud = new URL(endpoint).origin;
  const cuerpo = datosAB64u(enc.encode(JSON.stringify({
    aud,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: env.VAPID_SUBJECT || 'mailto:notificaciones@app-grimorio.pages.dev'
  })));
  const firma = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    await clavePrivadaVapid(env),
    enc.encode(`${cab}.${cuerpo}`));
  return `${cab}.${cuerpo}.${datosAB64u(firma)}`;
}

// ---------- cifrado Web Push (RFC 8291, aes128gcm) ----------
async function hkdf(salt, ikm, info, largo) {
  const clave = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info }, clave, largo * 8);
  return new Uint8Array(bits);
}
export async function cifrarPush(payload, p256dhB64, authB64) {
  const enc = new TextEncoder();
  const uaPublica = b64uADatos(p256dhB64);
  const authSecret = b64uADatos(authB64);
  const efimero = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublica = new Uint8Array(
    await crypto.subtle.exportKey('raw', efimero.publicKey));
  const uaClave = await crypto.subtle.importKey('raw', uaPublica,
    { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secreto = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaClave }, efimero.privateKey, 256));
  const infoClave = concat(enc.encode('WebPush: info\0'), uaPublica, asPublica);
  const ikm = await hkdf(authSecret, secreto, infoClave, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const claro = concat(enc.encode(payload), new Uint8Array([2])); // delimitador final
  const claveAes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce }, claveAes, claro));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concat(salt, rs, new Uint8Array([asPublica.length]), asPublica, cifrado);
}

async function enviarPush(env, sub, tipo) {
  const t = TEXTOS[tipo];
  const payload = JSON.stringify({
    tipo, titulo: t.titulo, cuerpo: t.cuerpo,
    url: (env.APP_URL || 'https://app-grimorio.pages.dev') + t.url
  });
  const cuerpo = await cifrarPush(payload, sub.p256dh, sub.auth);
  const jwt = await jwtVapid(env, sub.endpoint);
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '43200',
      Urgency: 'normal'
    },
    body: cuerpo
  });
}

// ---------- Supabase REST (service_role) ----------
function cabeceras(env, extra = {}) {
  // Claves nuevas sb_secret_... van SOLO en apikey; como Bearer dan 403.
  // La service_role clásica (JWT) va en apikey + Authorization.
  const clave = env.SUPABASE_SERVICE_KEY || '';
  const h = { apikey: clave, 'Content-Type': 'application/json', ...extra };
  if (!clave.startsWith('sb_')) h.Authorization = `Bearer ${clave}`;
  return h;
}
async function leerSuscripciones(env) {
  const todas = [];
  for (let desde = 0; ; desde += 1000) {
    const r = await fetch(
      `${env.SUPABASE_URL}/rest/v1/grimorio_push_subs?select=*&order=created_at.asc&limit=1000&offset=${desde}`,
      { headers: cabeceras(env) });
    if (!r.ok) throw new Error(`Supabase subs ${r.status}`);
    const lote = await r.json();
    todas.push(...lote);
    if (lote.length < 1000) return todas;
  }
}
async function reclamarEnvio(env, endpoint, tipo, fecha) {
  const r = await fetch(`${env.SUPABASE_URL}/rest/v1/grimorio_push_envios`, {
    method: 'POST',
    headers: cabeceras(env, { Prefer: 'resolution=ignore-duplicates,return=representation' }),
    body: JSON.stringify({ endpoint, tipo, fecha_local: fecha })
  });
  if (!r.ok) throw new Error(`reclamo ${tipo} ${r.status} ${(await r.text().catch(() => '')).slice(0, 200)}`);
  const filas = await r.json().catch(() => []);
  return Array.isArray(filas) && filas.length > 0; // vacío = ya enviado hoy
}
async function liberarEnvio(env, endpoint, tipo, fecha) {
  const q = `endpoint=eq.${encodeURIComponent(endpoint)}&tipo=eq.${tipo}&fecha_local=eq.${fecha}`;
  await fetch(`${env.SUPABASE_URL}/rest/v1/grimorio_push_envios?${q}`,
    { method: 'DELETE', headers: cabeceras(env) }).catch(() => {});
}
async function borrarSuscripcion(env, endpoint) {
  await fetch(`${env.SUPABASE_URL}/rest/v1/grimorio_push_subs?endpoint=eq.${encodeURIComponent(endpoint)}`,
    { method: 'DELETE', headers: cabeceras(env) }).catch(() => {});
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function procesar(env, ahora = new Date()) {
  const subs = await leerSuscripciones(env);
  const resumen = { revisadas: subs.length, enviados: 0, duplicados: 0, invalidas: 0, errores: 0 };
  for (const sub of subs) {
    const local = horaLocal(ahora, sub.tz);
    const pendientes = [];
    if (sub.horoscopo && sub.signo && tocaEnviar(local.minutos, sub.hora_horoscopo)) pendientes.push('horoscopo');
    if (sub.carta && tocaEnviar(local.minutos, sub.hora_carta)) pendientes.push('carta');
    // Alerta especial única: 1 ene 2027, 9:00 en la zona de cada suscrita.
    if (local.fecha === '2027-01-01' && tocaEnviar(local.minutos, '09:00')) pendientes.push('portal');
    // Reenvío único: 1 ene 2027, ventana 23:15–23:25 en la zona de cada
    // suscrita (23:15 America/Merida y equivalentes locales). tocaEnviar
    // da 10 min de ventana: 23:15 ≤ hora local < 23:25. Tipo distinto
    // ('portal-reenvio') para no chocar con el reclamo anti-duplicado de
    // la alerta de las 9:00; mismo texto Portal.
    if (local.fecha === '2027-01-01' && tocaEnviar(local.minutos, '23:11')) pendientes.push('portal-reenvio');
    for (const tipo of pendientes) {
      let reclamado;
      try { reclamado = await reclamarEnvio(env, sub.endpoint, tipo, local.fecha); }
      catch (e) { resumen.errores++; console.error('push reclamo', tipo, String(e)); continue; }
      if (!reclamado) { resumen.duplicados++; continue; }
      let entregado = false, invalida = false;
      for (let intento = 0; intento < 3 && !entregado && !invalida; intento++) {
        if (intento) await dormir(intento * 2000);
        try {
          const r = await enviarPush(env, sub, tipo);
          if (r.status === 201 || r.status === 200 || r.status === 202) entregado = true;
          else if (r.status === 404 || r.status === 410) invalida = true;
          else { console.error('push estado', tipo, r.status, (await r.text().catch(() => '')).slice(0, 200));
            if (r.status !== 429 && r.status < 500) break; } // error no reintentable
        } catch { /* red: reintentar */ }
      }
      if (entregado) resumen.enviados++;
      else if (invalida) {
        resumen.invalidas++;
        await borrarSuscripcion(env, sub.endpoint);
        await liberarEnvio(env, sub.endpoint, tipo, local.fecha);
      } else {
        resumen.errores++;
        // Liberar el reclamo: el siguiente cron (5 min) reintenta dentro de la ventana.
        await liberarEnvio(env, sub.endpoint, tipo, local.fecha);
      }
    }
  }
  return resumen;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(procesar(env).then(
      (r) => console.log('push', JSON.stringify(r)),
      (e) => console.error('push error', String(e))));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': env.APP_URL || 'https://app-grimorio.pages.dev',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/salud') {
      return Response.json({ ok: true, servicio: 'mi-grimorio-push', cron: '*/5 * * * *',
        supabase_configurado: Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_KEY),
        vapid_configurado: Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY),
        prueba: true, portal_reenvio: true }, { headers: cors });
    }
    if (url.pathname === '/prueba' && request.method !== 'POST') {
      return Response.json({ error: 'usa_post' }, { status: 405, headers: cors });
    }
    if (url.pathname === '/prueba' && request.method === 'POST') {
      // Solo la propia usuaria (JWT de Supabase) puede pedir prueba a sus dispositivos.
      const jwt = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      if (!jwt) return Response.json({ error: 'sin_sesion' }, { status: 401, headers: cors });
      const ru = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
        headers: { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${jwt}` } });
      if (!ru.ok) return Response.json({ error: 'sesion_invalida' }, { status: 401, headers: cors });
      const usuario = await ru.json();
      const subs = (await leerSuscripciones(env)).filter((x) => x.user_id === usuario.id);
      if (!subs.length) return Response.json({ error: 'sin_suscripcion', enviados: 0 }, { status: 404, headers: cors });
      let enviados = 0; const estados = [];
      for (const sub of subs) {
        try {
          const r = await enviarPush(env, sub, 'prueba');
          estados.push(r.status);
          if ([200, 201, 202].includes(r.status)) enviados++;
          else console.error('push prueba estado', r.status, (await r.text().catch(() => '')).slice(0, 200));
          if (r.status === 404 || r.status === 410) await borrarSuscripcion(env, sub.endpoint);
        } catch (e) { estados.push(String(e).slice(0, 120)); }
      }
      return Response.json({ ok: enviados > 0, enviados, dispositivos: subs.length, estados },
        { status: enviados > 0 ? 200 : 502, headers: cors });
    }
    return new Response('Mi Grimorio · notificaciones', { status: 404, headers: cors });
  }
};
