// Cloudflare Worker: sirve el sitio estático (vía ASSETS) y maneja las rutas /api/*. Los pedidos, las reseñas,
// el cupón, el panel de pedidos y las promos viven en Supabase (ya no hay Google Apps Script ni Telegram).

export default {
  async fetch(request, env, ctx) {
    return conCabecerasDeSeguridad(await enrutar(request, env, ctx));
  },

  // Tareas programadas (solo con Supabase): el recordatorio de pedidos pendientes (lunes y viernes) y, cada hora,
  // el envío a GA4 de las ventas confirmadas que no se hayan mandado (red de seguridad).
  async scheduled(event, env, ctx) {
    if (!usaSupabase(env)) return;
    if (event.cron === LUNES_CRON) {
      const t = new Date(event.scheduledTime);
      if (t.getUTCDay() === 1 && t.getUTCMinutes() === 0) ctx.waitUntil(enviarRecordatorioPedidos(env, false));   // 8:00 y su reintento de las 9:00
      ctx.waitUntil(enviarCorreoLunes(env, fechaCaracas(event.scheduledTime)));
    } else if (RECORDATORIO_CRONS.indexOf(event.cron) !== -1) ctx.waitUntil(enviarRecordatorioPedidos(env, false));
    else {
      ctx.waitUntil(sincronizarVentasGa4(env));
      ctx.waitUntil(sincronizarMarketing(env, false));
      ctx.waitUntil(relacionarPedidos(env));
      if (REPOSICION_HORAS.indexOf(new Date(event.scheduledTime).getUTCHours()) !== -1) ctx.waitUntil(enviarReposicionAutomatica(env, fechaCaracas(event.scheduledTime)));
    }
  }
};


/* ---------- Cabeceras de seguridad (todas las respuestas) ----------
   HSTS (el navegador solo usa https, 180 días, sin subdominios), nosniff, nadie puede meter el sitio en un marco (clickjacking), referrer recortado entre sitios y
   sin permisos de cámara, micrófono, ubicación ni pagos. La política de contenido (CSP) va en modo "solo reportar" en las páginas HTML: no bloquea nada, solo
   deja en la consola del navegador lo que bloquearía. Se pasa a CSP real cuando no haya reportes en las páginas ni en el panel.
   shortcut: scripts y estilos en línea siguen permitidos ('unsafe-inline') porque las páginas los usan; endurecer con hashes o nonces si se mueven a archivos. */
const CABECERAS_SEGURIDAD = {
  'Strict-Transport-Security': 'max-age=15552000',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
};
const CSP_SITIO = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://www.googletagmanager.com https://*.google-analytics.com",
  "font-src 'self'",
  "connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://www.googletagmanager.com https://ve.dolarapi.com https://cloudflareinsights.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

function conCabecerasDeSeguridad(response) {
  const res = new Response(response.body, response); // copia con cabeceras editables (Response.redirect las trae bloqueadas)
  Object.keys(CABECERAS_SEGURIDAD).forEach(function (k) { res.headers.set(k, CABECERAS_SEGURIDAD[k]); });
  if ((res.headers.get('Content-Type') || '').indexOf('text/html') === 0) res.headers.set('Content-Security-Policy-Report-Only', CSP_SITIO);
  return res;
}

async function enrutar(request, env, ctx) {
  const url = new URL(request.url);

  if (url.pathname === '/api/submit-order') {
    const blocked = await guardPublicApi(request, env.ORDER_LIMITER, 'submit-order');
    return blocked || handleSubmitOrder(request, env, ctx);
  }
  if (url.pathname === '/api/submit-review') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'submit-review');
    return blocked || handleSubmitReview(request, env);
  }
  if (url.pathname === '/api/get-reviews') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'get-reviews');
    return blocked || handleGetReviews(request, env);
  }
  if (url.pathname === '/api/descuento') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'descuento');
    return blocked || handleDescuento(request, env);
  }
  if (url.pathname === '/api/reponer') {
    return handleReponer(request, env, url);
  }
  if (url.pathname === '/api/suscripcion/vista') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'suscripcion-vista');
    return blocked || handleSuscripcionVista(request, env);
  }
  if (url.pathname === '/api/suscripcion/baja') {
    return handleSuscripcionBaja(request, env, url);
  }
  if (url.pathname === '/api/newsletter' || url.pathname === '/api/suscribir') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'newsletter');
    return blocked || handleNewsletter(request, env, ctx);
  }
  if (url.pathname === '/api/promos') {
    return handlePromos(request, env);
  }
  if (url.pathname.indexOf('/api/panel/') === 0) {
    return handlePanel(request, env, url, ctx);
  }
  if (url.pathname.indexOf('/api/marketing/') === 0) {
    return handleMarketing(request, env, url);
  }
  // La página de kits se llamaba navidad.html (hasta 2026-12-28): los enlaces ya compartidos siguen funcionando.
  if (url.pathname === '/navidad.html' || url.pathname === '/navidad') {
    return Response.redirect(new URL('/kits.html' + url.search, url).toString(), 301);
  }
  // El gel de Café tenía ficha propia (hasta 2026-12-29): ahora es un sabor más de la ficha de geles Going.
  if (url.pathname === '/producto-going-gel-cafe.html') {
    const destino = new URL('/producto.html' + url.search, url);
    destino.searchParams.set('flavor', 'Café');
    return Response.redirect(destino.toString(), 301);
  }
  if (url.pathname === '/marketing' || url.pathname === '/marketing/') {
    return Response.redirect(new URL('/marketing.html', url).toString(), 302);
  }
  if (url.pathname === '/marketing.html' || url.pathname.indexOf('/marketing/') === 0) {
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    return new Response(asset.body, { status: asset.status, headers: headers });
  }
  if (url.pathname === '/panel' || url.pathname === '/panel/') {
    return Response.redirect(new URL('/panel.html', url).toString(), 302);
  }
  if (url.pathname === '/panel.html' || url.pathname.indexOf('/panel/') === 0) {
    // El panel no se indexa (el contenido de los pedidos igual solo sale por /api/panel, con código).
    const asset = await env.ASSETS.fetch(request);
    const headers = new Headers(asset.headers);
    headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
    return new Response(asset.body, { status: asset.status, headers: headers });
  }
  if (url.pathname === '/api/calculadora') {
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'calculadora');
    return blocked || handleCalculadora(request, env);
  }

  // La raíz del dominio ("/") no se resuelve sola a index.html porque
  // html_handling está en "none" (para que los links internos con .html
  // explícito no sufran redirecciones). La resolvemos a mano acá.
  if (url.pathname === '/') {
    const indexUrl = new URL(request.url);
    indexUrl.pathname = '/index.html';
    return marcarSitioPrueba(await env.ASSETS.fetch(new Request(indexUrl, request)), env);
  }

  // Todo lo demás: archivos estáticos del sitio (HTML, CSS, JS, imágenes).
  return marcarSitioPrueba(await env.ASSETS.fetch(request), env);
}

/* ---------- Sitio de prueba (prueba.apexnutricionve.com) ----------
   Solo si el Worker tiene SITIO_PRUEBA (wrangler.prueba.jsonc): cada página
   muestra una franja de aviso y el botón "Comprar" del carrito queda
   desactivado, para que nadie mande un pedido real por WhatsApp desde la
   prueba. En el sitio real (sin SITIO_PRUEBA) las páginas salen intactas. */
const PRUEBA_FRANJA =
  '<div role="note" style="background:#FBF3DD;color:#14120F;border-bottom:1px solid #E4DFD5;padding:10px 16px;font:600 13px/1.4 Inter,sans-serif;text-align:center">' +
  'Sitio de prueba: no hagas pedidos aquí. Para comprar, entra a <a href="https://apexnutricionve.com" style="color:#14120F;text-decoration:underline">apexnutricionve.com</a>.</div>';

async function marcarSitioPrueba(response, env) {
  if (!env.SITIO_PRUEBA) return response;
  const type = response.headers.get('Content-Type') || '';
  if (!type.includes('text/html') || response.status !== 200) return response;
  const html = (await response.text())
    .replace('<body>', '<body>' + PRUEBA_FRANJA)
    .replace('id="checkout-whatsapp">Comprar</button>', 'id="checkout-whatsapp" disabled>Pedidos desactivados (prueba)</button>');
  const headers = new Headers(response.headers);
  headers.delete('Content-Length');
  headers.set('X-Robots-Tag', 'noindex');
  return new Response(html, { status: response.status, headers: headers });
}

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

/* ---------- /api/calculadora ----------
   Guarda las respuestas de la calculadora (calculadora.html) en la base D1
   "CALC_DB", solo si el usuario marcó la casilla de consentimiento. No se
   guarda nombre, correo ni teléfono: solo un identificador anónimo de la
   visita y, si APEX se lo dio, un código de atleta (ej. ATL-03).
   Si el Worker no tiene la base, responde 503 y la
   calculadora sigue funcionando igual. La tabla se crea sola la primera vez. */
const CALC_TIPOS = ['plan', 'kit', 'pack'];
const CALC_MAX_BYTES = 16000;
let calcTableReady = false;

async function handleCalculadora(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!env.CALC_DB) return json({ ok: false, error: 'Storage not configured' }, 503);

  const text = await request.text();
  if (text.length > CALC_MAX_BYTES) return json({ ok: false, error: 'Payload too large' }, 413);
  let p;
  try { p = JSON.parse(text); } catch (err) { return json({ ok: false, error: 'Bad JSON' }, 400); }

  const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
  if (!p || p.consent !== true) return json({ ok: false, error: 'Consent required' }, 400);
  if (typeof p.sesion !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(p.sesion)) return json({ ok: false, error: 'Invalid sesion' }, 400);
  if (CALC_TIPOS.indexOf(p.tipo) === -1) return json({ ok: false, error: 'Invalid tipo' }, 400);
  if (!isObj(p.respuestas) || !isObj(p.resultado)) return json({ ok: false, error: 'Invalid payload' }, 400);
  const codigo = typeof p.codigo === 'string' && /^[A-Za-z0-9-]{1,20}$/.test(p.codigo) ? p.codigo.toUpperCase() : null;
  const version = typeof p.version === 'string' ? p.version.slice(0, 40) : null;

  try {
    if (!calcTableReady) {
      await env.CALC_DB.prepare(
        'CREATE TABLE IF NOT EXISTS calculadora_respuestas (' +
        'n INTEGER PRIMARY KEY AUTOINCREMENT, creado TEXT NOT NULL, sesion TEXT NOT NULL, tipo TEXT NOT NULL, ' +
        'codigo_atleta TEXT, version TEXT, respuestas TEXT NOT NULL, resultado TEXT NOT NULL)'
      ).run();
      calcTableReady = true;
    }
    await env.CALC_DB.prepare(
      'INSERT INTO calculadora_respuestas (creado, sesion, tipo, codigo_atleta, version, respuestas, resultado) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(new Date().toISOString(), p.sesion, p.tipo, codigo, version, JSON.stringify(p.respuestas), JSON.stringify(p.resultado)).run();
  } catch (err) {
    console.error('[calculadora] No se pudo guardar: ' + err);
    return json({ ok: false, error: 'Storage error' }, 500);
  }
  return json({ ok: true });
}

/* ---------- Protección contra pedidos falsos / abuso ----------
   Cada pedido escribe en la base de datos, así que /api/* público necesita freno.
   Capas: (1) el envío tiene que venir de nuestro propio sitio, (2) límite
   por IP con el rate limiter de Cloudflare, (3) el pedido se valida con
   topes razonables antes de reenviarlo. Un cliente real nunca queda sin
   poder comprar: el checkout manda el pedido en segundo plano (sendBeacon)
   y abre WhatsApp aparte, así que aunque este filtro rechace algo, el
   mensaje de WhatsApp le llega igual al negocio. */

const MAX_BODY_CHARS = 32000;
const MAX_ORDER_ITEMS = 40;
const MAX_ITEM_QUANTITY = 99;

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'unknown';
}

// Un navegador siempre manda Origin en un POST. Si viene y no es nuestro
// propio host (prod, www, workers.dev o localhost), alguien está llamando
// la API desde otra página. Sin Origin (curl, apps) no se bloquea acá: eso
// lo frena el límite por IP y la validación.
function isForeignOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch (err) {
    return true;
  }
}

// Devuelve una Response si hay que cortar la petición, o null si pasa.
// Si el limitador no está configurado (pruebas locales) o falla, deja pasar:
// es peor perder un pedido real que dejar pasar uno falso.
async function guardPublicApi(request, limiter, route) {
  if (request.method !== 'POST') return null; // los handlers ya devuelven 405
  if (isForeignOrigin(request)) {
    console.error('[' + route + '] Origin ajeno rechazado: ' + request.headers.get('Origin'));
    return json({ ok: false, error: 'Forbidden' }, 403);
  }
  if (!limiter) return null;
  try {
    const result = await limiter.limit({ key: route + ':' + clientIp(request) });
    if (!result.success) {
      console.error('[' + route + '] Límite de peticiones excedido para ' + clientIp(request));
      const res = json({ ok: false, error: 'Too many requests' }, 429);
      res.headers.set('Retry-After', '60');
      return res;
    }
  } catch (err) {
    console.error('[' + route + '] El limitador falló, se deja pasar: ' + String(err));
  }
  return null;
}

async function readJsonBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY_CHARS) return { tooLarge: true };
  return { payload: JSON.parse(raw) };
}

function isText(value, min, max) {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max;
}

function isOptionalText(value, max) {
  return value === undefined || value === null || (typeof value === 'string' && value.length <= max);
}

function isNumberBetween(value, min, max) {
  return typeof value === 'number' && isFinite(value) && value >= min && value <= max;
}

// Piso de precio por unidad y marca: ~45% del precio más bajo del catálogo (tope de descuento: 50% de Cyber Monday).
// shortcut: la marca la manda el cliente y no hay catálogo en el servidor, así que solo corta precios absurdos ($0.01);
// subir a un catálogo por producto si aparece abuso. Revisar si baja el precio base de alguna marca.
const PRECIO_MINIMO = { GOING: 0.6, SALTSTICK: 1.5, PROBAR: 1.9, SKRATCH: 1.5, HONEYSTINGER: 1.0 };
const PRECIO_MINIMO_GENERAL = 0.5;

// Devuelve el motivo del rechazo, o null si el pedido es plausible. Los
// topes son holgados (direcciones largas, pedidos de 24 unidades ya
// ocurrieron): el objetivo es cortar basura y pedidos absurdos, no
// ajustar al centavo.
function validateOrder(order) {
  if (!order || typeof order !== 'object') return 'payload no es un objeto';
  if (!isText(order.customerName, 2, 100)) return 'customerName inválido';
  const phoneDigits = typeof order.phone === 'string' ? order.phone.replace(/\D/g, '') : '';
  if (phoneDigits.length < 7 || phoneDigits.length > 15 || order.phone.length > 30) return 'phone inválido';
  if (!isText(order.location, 1, 1500)) return 'location inválido';
  if (!isOptionalText(order.deliveryType, 30)) return 'deliveryType inválido';
  if (!isOptionalText(order.state, 60)) return 'state inválido';
  if (!isOptionalText(order.ci, 30)) return 'ci inválido';
  if (!isOptionalText(order.mrwAddress, 1500)) return 'mrwAddress inválido';
  if (!isOptionalText(order.gaClientId, 60)) return 'gaClientId inválido';
  if (!isOptionalText(order.gaSessionId, 30)) return 'gaSessionId inválido';
  if (order.total !== undefined && !isNumberBetween(order.total, 0, 10000)) return 'total inválido';

  if (!Array.isArray(order.items) || order.items.length === 0 || order.items.length > MAX_ORDER_ITEMS) {
    return 'items inválidos';
  }
  for (const item of order.items) {
    if (!item || typeof item !== 'object') return 'item inválido';
    if (!isText(item.product, 1, 400)) return 'item.product inválido';
    if (!isOptionalText(item.brand, 60)) return 'item.brand inválido';
    if (!isNumberBetween(item.unitPrice, 0, 1000)) return 'item.unitPrice inválido';
    if (item.unitPrice < (PRECIO_MINIMO[String(item.brand || '').toUpperCase()] || PRECIO_MINIMO_GENERAL)) return 'item.unitPrice por debajo del mínimo';
    if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > MAX_ITEM_QUANTITY) {
      return 'item.quantity inválido';
    }
  }
  // total = suma de líneas + envío: nunca menor que las líneas (el cliente no puede declarar un total más bajo).
  const suma = order.items.reduce(function (s, i) { return s + i.unitPrice * i.quantity; }, 0);
  if (order.total !== undefined && order.total < suma - 0.05) return 'total menor que la suma de los items';
  return null;
}

/* ---------- /api/submit-order ---------- */
async function handleSubmitOrder(request, env, ctx) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

  if (!usaSupabase(env)) {
    console.error('[submit-order] Supabase no está configurado (PEDIDOS_BACKEND, SUPABASE_URL, SUPABASE_KEY, SUPABASE_RPC_TOKEN)');
    return json({ ok: false, error: 'Server misconfiguration: database not configured' }, 500);
  }

  let payload;
  try {
    const body = await readJsonBody(request);
    if (body.tooLarge) return json({ ok: false, error: 'Payload too large' }, 413);
    payload = body.payload;
  } catch (err) {
    return json({ ok: false, error: 'Invalid order payload (bad JSON)' }, 400);
  }

  const invalid = validateOrder(payload);
  if (invalid) {
    console.error('[submit-order] Pedido rechazado: ' + invalid);
    return json({ ok: false, error: 'Invalid order payload' }, 400);
  }

  return crearPedidoSupabase(env, payload, ctx);
}

/* ---------- /api/submit-review ---------- */
async function handleSubmitReview(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

  if (!usaSupabase(env)) {
    console.error('[submit-review] Supabase no está configurado (PEDIDOS_BACKEND, SUPABASE_URL, SUPABASE_KEY, SUPABASE_RPC_TOKEN)');
    return json({ ok: false, error: 'Server misconfiguration: database not configured' }, 500);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (err) {
    return json({ ok: false, error: 'Invalid review payload (bad JSON)' }, 400);
  }

  const rating = Number(payload && payload.rating);
  const name = payload && typeof payload.name === 'string' ? payload.name.trim() : '';
  if (!payload || !payload.product || !rating || rating < 1 || rating > 5 || !name) {
    return json({ ok: false, error: 'Invalid review payload' }, 400);
  }

  return resenaSupabase(env, payload);
}

/* ---------- /api/newsletter ----------
   Suscripción al newsletter de Apex (formulario del inicio). Guarda solo el correo en Supabase (marketing.newsletter).
   Al cliente siempre se le responde igual (haya o no estado suscrito antes) y el campo oculto "website" atrapa robots. */
async function handleNewsletter(request, env, ctx) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!usaSupabase(env)) {
    console.error('[newsletter] Supabase no está configurado');
    return json({ ok: false, error: 'No se pudo guardar. Intenta otra vez.' }, 500);
  }
  let body;
  try { body = (await readJsonBody(request)).payload; } catch (err) { return json({ ok: false, error: 'Datos inválidos' }, 400); }
  if (!body || typeof body !== 'object') return json({ ok: false, error: 'Datos inválidos' }, 400);
  if (typeof body.website === 'string' && body.website.trim() !== '') return json({ ok: true });   // robot: se hace como si hubiera salido bien
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return json({ ok: false, error: 'Escribe un correo válido.' }, 400);
  try {
    const r = await supabaseRpc(env, 'newsletter_suscribir', { p_email: email, p_origen: 'inicio' });
    if (!r || r.ok !== true) return json({ ok: false, error: (r && r.error === 'Correo inválido') ? 'Escribe un correo válido.' : 'No se pudo guardar. Intenta otra vez.' }, 400);
    // La clave solo se entrega cuando la suscripción es nueva: el navegador la recuerda para registrar lo que mira el suscriptor.
    if (r.clave) {   // suscripción nueva: correo de bienvenida (en segundo plano; un fallo no afecta a quien se suscribe)
      const envio = enviarBienvenida(env, email, r.clave);
      if (ctx && ctx.waitUntil) ctx.waitUntil(envio);
    }
    return json({ ok: true, clave: r.clave || undefined });
  } catch (err) {
    console.error('[newsletter] Supabase: ' + String(err));
    return json({ ok: false, error: 'No se pudo guardar. Intenta otra vez.' }, 502);
  }
}

/* ---------- Newsletter personalizado ----------
   Al suscribirse, el navegador recuerda una clave (no es el correo). Desde entonces, las páginas de producto que mira ese suscriptor se anotan
   (solo las suyas; de quien no se suscribió no se guarda nada). A todos los suscriptores se les manda un correo los lunes y jueves a las 8:00 (CORREOS_LUNES).
   Cada correo trae su enlace de baja. Los avisos están APAGADOS hasta que la variable NEWSLETTER_AVISOS valga "on" (wrangler.jsonc).
   Remitente: NEWSLETTER_DESDE (por defecto Apex Nutrición <hola@apexnutricionve.com>). Secreto de envío: RESEND_API_KEY (el mismo de los recordatorios). */
const SITIO = 'https://apexnutricionve.com';

async function handleSuscripcionVista(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!usaSupabase(env)) return json({ ok: false }, 500);
  let b;
  try { b = (await readJsonBody(request)).payload; } catch (err) { return json({ ok: false }, 400); }
  if (!b || typeof b.c !== 'string' || typeof b.ruta !== 'string') return json({ ok: false }, 400);
  try {
    await supabaseRpc(env, 'newsletter_registrar_vista', { p_clave: b.c, p_ruta: b.ruta.slice(0, 220), p_titulo: typeof b.titulo === 'string' ? b.titulo.slice(0, 200) : null, p_imagen: typeof b.imagen === 'string' ? b.imagen.slice(0, 260) : null });
  } catch (err) { console.error('[suscripcion] vista: ' + String(err)); return json({ ok: false }, 502); }
  return json({ ok: true });
}

function paginaSimple(titulo, cuerpo) {
  const h = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + titulo + ' · Apex Nutrición</title></head>' +
    '<body style="margin:0;font-family:Arial,Helvetica,sans-serif;background:#F7F5F1;color:#14120F"><main style="max-width:480px;margin:12vh auto;padding:0 20px">' +
    '<p style="font:700 12px monospace;letter-spacing:.2em;text-transform:uppercase;color:#726E67;margin:0 0 12px">Apex Nutrición</p><h1 style="font-size:28px;margin:0 0 12px">' + titulo + '</h1>' + cuerpo +
    '<p style="margin-top:28px"><a href="' + SITIO + '" style="color:#14120F;font-weight:700">Volver a la tienda</a></p></main></body></html>';
  return new Response(h, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } });
}

// Enlace de baja de cada correo: GET muestra el botón de confirmar (así un programa que "visita" el enlace no da de baja a nadie); POST da de baja
// (también sirve para el botón "darse de baja" del propio correo, List-Unsubscribe-Post).
async function handleSuscripcionBaja(request, env, url) {
  const clave = url.searchParams.get('c') || '';
  if (!/^[0-9a-f]{32}$/.test(clave)) return paginaSimple('Enlace no válido', '<p>Este enlace de baja no es válido. Si quieres dejar de recibir correos, escríbenos por WhatsApp.</p>');
  if (request.method === 'GET') {
    return paginaSimple('¿Quieres darte de baja?', '<p style="line-height:1.5">Dejarás de recibir los correos del newsletter de Apex Nutrición.</p>' +
      '<form method="post" action="/api/suscripcion/baja?c=' + clave + '"><button type="submit" style="min-height:52px;padding:0 24px;border:2px solid #14120F;background:#14120F;color:#fff;font:800 15px Arial;letter-spacing:.04em;text-transform:uppercase;cursor:pointer">Sí, darme de baja</button></form>');
  }
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  try {
    if (env.API_LIMITER) { const lim = await env.API_LIMITER.limit({ key: 'baja:' + clientIp(request) }); if (!lim.success) return json({ ok: false, error: 'Too many requests' }, 429); }
  } catch (err) { /* sin limitador: sigue */ }
  if (!usaSupabase(env)) return json({ ok: false }, 500);
  try { await supabaseRpc(env, 'newsletter_baja', { p_clave: clave }); }
  catch (err) { console.error('[suscripcion] baja: ' + String(err)); return paginaSimple('No se pudo', '<p>No pudimos procesar tu baja ahora. Intenta de nuevo en unos minutos o escríbenos por WhatsApp.</p>'); }
  const accept = request.headers.get('Accept') || '';
  if (accept.indexOf('text/html') === -1) return json({ ok: true });
  return paginaSimple('Listo, ya no te escribiremos', '<p style="line-height:1.5">Te diste de baja del newsletter de Apex Nutrición. Si fue un error, puedes volver a suscribirte en la tienda cuando quieras.</p>');
}

function htmlEscapar(t) { return String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

function enlaceSitio(ruta, campana) {
  const sep = String(ruta).indexOf('?') === -1 ? '?' : '&';
  return SITIO + ruta + sep + 'utm_source=newsletter&utm_medium=email&utm_campaign=' + campana;
}

// Los productos de la semana (diseño aprobado por el dueño, 2027-01-01): los mismos 4 productos para toda la lista, del más pedido al menos pedido en los pedidos confirmados de los últimos 30 días.
// Cada tarjeta lleva el logo de su marca (pedido del dueño): assets/email/semana-logo-<marca>.png, 252 × 144, alineado a la izquierda.
// Para cambiarlos: editar SEMANA y poner su foto en assets/email/semana-<foto>.jpg (560 × 560, fondo blanco, producto derecho). Solo sabores disponibles y sin precios.
const SEMANA = [
  { marca: 'Probar', nombre: 'Gomitas energéticas', frase: 'Energía para masticar, con electrolitos y sin cafeína.', sabores: 'Naranja', foto: 'bolt', ruta: '/producto-probar-gomas.html?flavor=Naranja' },
  { marca: 'Going', nombre: 'Geles energéticos', frase: 'Carbohidratos de rápida absorción para sostener el ritmo.', sabores: 'Fresa Banano · Guayaba · Granada · Café', foto: 'geles', ruta: '/categoria.html?cat=geles-energia&sub=gel' },
  { marca: 'Probar', nombre: 'Barras de proteína', frase: '20 g de proteína vegetal para después de entrenar.', sabores: 'Cookie Dough · Peanut Butter Chocolate · Sea Salt Caramel', foto: 'barras', ruta: '/producto-probar-barra.html' },
  { marca: 'Going', nombre: 'Electrolitos', frase: 'Hidratante en bolsa de 300 g para reponer lo que pierdes al sudar.', sabores: 'Uva · Limonada de coco · Pitaya', foto: 'hidratante', ruta: '/producto-going-hidratante-tarro.html' }
];
function filaSemana(o) {
  const enlace = enlaceSitio(o.ruta, 'productos_semana');
  return '<tr><td class="rp" style="padding:0 30px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#FFFFFF;border:2px solid #14120F;table-layout:fixed"><tr>' +
    '<td width="46%" valign="middle" align="center" style="padding:14px 4px 14px 14px"><a href="' + enlace + '"><img src="' + SITIO + '/assets/email/semana-' + o.foto + '.jpg" alt="' + o.nombre + '" width="230" style="display:block;width:100%;max-width:230px;height:auto;border:0;margin:0 auto"></a></td>' +
    '<td width="54%" height="300" valign="middle" style="height:300px;padding:18px 16px 18px 10px;font-family:' + FUENTE_CORREO + ';color:#14120F">' +
    '<img src="' + SITIO + '/assets/email/semana-logo-' + o.marca.toLowerCase() + '.png" alt="' + o.marca + '" width="84" height="48" style="display:block;width:84px;height:48px;border:0;margin:0 0 10px">' +
    '<h2 class="sem" style="margin:0 0 8px;font-family:' + FUENTE_TITULO + ';font-weight:400;font-size:25px;line-height:1.15;letter-spacing:.03em;text-transform:uppercase;color:#14120F">' + o.nombre + '</h2>' +
    '<p style="margin:0 0 8px;font-size:15px;line-height:1.4;color:#222222">' + o.frase + '</p><p style="margin:0 0 14px;font-size:13px;line-height:1.45;color:#555555">' + o.sabores + '</p>' +
    '<table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="#14120F" style="background-color:#14120F"><a href="' + enlace + '" style="display:inline-block;padding:14px 16px;font-size:13px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#FFFFFF;text-decoration:none;white-space:nowrap">Haz click aquí</a></td></tr></table></td></tr></table></td></tr>';
}
function correoSemana(clave, prueba) {
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave, tienda = enlaceSitio('/', 'productos_semana');
  const filas = filaLogo() + filaBandaTitulo('Lo más pedido en Apex', 'Los productos<br>de la semana') +
    '<tr><td style="padding:0;font-size:0;line-height:0"><a href="' + tienda + '"><img src="' + SITIO + '/assets/email/semana-foto.jpg" alt="Corredora en la montaña al atardecer" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>' +
    '<tr><td class="rp" style="padding:26px 36px 20px;font-family:' + FUENTE_CORREO + ';font-size:16px;line-height:1.5;color:#222222">Esto es lo que más piden los deportistas de Apex. Elige el tuyo para tu próximo entrenamiento.</td></tr>' +
    SEMANA.map(function (o) { return filaSemana(o); }).join('') +
    '<tr><td class="rp" align="center" style="padding:14px 30px 12px">' + botonCorreo(tienda, 'Ver toda la tienda') + '</td></tr>' +
    '<tr><td class="rp" align="center" style="padding:4px 36px 30px;font-family:' + FUENTE_CORREO + ';font-size:13px;line-height:1.5;color:#555555">Despacho al instante en Caracas y por MRW o Zoom al resto del país.</td></tr>' + filaMarcas();
  const html = correoMarco('Gomitas, geles, barras y electrolitos: lo que más piden en Apex.', filas, baja).replace('.h1{font-size:27px!important}', '.h1{font-size:30px!important}.sem{font-size:20px!important}');
  const texto = 'Los productos de la semana\n\nEsto es lo que más piden los deportistas de Apex.\n\n' + SEMANA.map(function (o, k) { return (k + 1) + '. ' + o.nombre + ': ' + o.frase + '\n' + o.sabores + '\n' + enlaceSitio(o.ruta, 'productos_semana'); }).join('\n\n') +
    '\n\nToda la tienda: ' + tienda + '\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + 'Los productos de la semana en Apex', html: html, texto: texto, baja: baja };
}

/* ---------- Correos del newsletter (estructura común) ----------
   HTML de correo: fondo blanco y texto negro, con el verde Apex SÓLIDO (#D8F24C, sin degradados) solo en la imagen principal y el botón. Nada de crema ni de
   verde claro (pedido del dueño, 2026-11-28). Tablas y estilos en línea; en celular se ajusta al ancho. Tipo de letra: Anton para el titular (si el programa de correo
   no la carga cae en Impact) y la del sistema para el resto. Las imágenes son de aquí (assets/email y el logo) y llevan texto alternativo. */
const FUENTE_CORREO = "-apple-system,'Segoe UI',Helvetica,Arial,sans-serif";
const FUENTE_TITULO = "Anton,Impact,'Arial Narrow Bold','Helvetica Neue',Arial,sans-serif";
const WHATSAPP_APEX = '584143695233';

function correoMarco(preheader, filas, baja) {
  return '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only"><title>Apex Nutrición</title>' +
    '<link href="https://fonts.googleapis.com/css2?family=Anton&display=swap" rel="stylesheet">' +
    '<style>@media (max-width:620px){.c600{width:100%!important}.rp{padding-left:20px!important;padding-right:20px!important}.h1{font-size:27px!important}}</style></head>' +
    '<body style="margin:0;padding:0;background:#FFFFFF">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:#FFFFFF">' + htmlEscapar(preheader) + '&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF"><tr><td align="center" style="padding:8px 10px">' +
    '<table role="presentation" class="c600" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#FFFFFF;border:1px solid #14120F">' + filas +
    '<tr><td class="rp" style="padding:22px 36px;font-family:' + FUENTE_CORREO + ';font-size:12px;line-height:1.6;color:#666666;border-top:1px solid #DDDDDD">' +
    'Apex Nutrición · <a href="' + SITIO + '" style="color:#666666;text-decoration:underline">apexnutricionve.com</a> · <a href="https://wa.me/' + WHATSAPP_APEX + '" style="color:#666666;text-decoration:underline">WhatsApp</a><br>' +
    'Recibes este correo porque te suscribiste al newsletter de Apex. <a href="' + baja + '" style="color:#666666;text-decoration:underline">Darme de baja</a>.</td></tr>' +
    '</table></td></tr></table></body></html>';
}
function filaLogo() {
  return '<tr><td align="center" style="padding:22px 20px 18px;background:#FFFFFF"><a href="' + SITIO + '"><img src="' + SITIO + '/assets/logo-apex.png" alt="Apex Nutrición" width="150" style="display:block;width:150px;max-width:60%;height:auto;border:0"></a></td></tr>';
}

// Los fondos llevan también bgcolor: hay programas de correo que quitan el color puesto solo en el estilo.
// Banda de título en verde Apex sólido (texto real, sin imagen) y franja negra con los logos de las 5 marcas: piezas comunes de los correos.
function filaBandaTitulo(eyebrow, titulo) {
  return '<tr><td class="rp" bgcolor="#D8F24C" style="background-color:#D8F24C;padding:30px 36px 26px"><p style="margin:0 0 8px;font-family:' + FUENTE_CORREO + ';font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#14120F">' + htmlEscapar(eyebrow) + '</p>' +
    '<h1 class="h1" style="margin:0;font-family:' + FUENTE_TITULO + ';font-weight:400;font-size:34px;line-height:1.1;letter-spacing:.04em;text-transform:uppercase;color:#14120F">' + titulo + '</h1></td></tr>' +
    '<tr><td bgcolor="#14120F" style="background-color:#14120F;font-size:0;line-height:0;height:6px">&nbsp;</td></tr>';
}
function filaMarcas() {
  return '<tr><td bgcolor="#14120F" style="background-color:#14120F;padding:22px 20px"><img src="' + SITIO + '/assets/email/marcas-tinta.png" alt="Going, Probar, Skratch Labs, SaltStick y Honey Stinger" width="560" style="display:block;width:100%;max-width:560px;height:auto;border:0;margin:0 auto"></td></tr>';
}
function botonCorreo(href, texto, fondo) {
  const lima = fondo !== 'tinta';
  return '<table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="' + (lima ? '#D8F24C' : '#14120F') + '" style="background-color:' + (lima ? '#D8F24C' : '#14120F') + ';border:2px solid #14120F"><a href="' + href + '" style="display:inline-block;padding:14px 30px;font-family:' + FUENTE_CORREO + ';font-size:14px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:' + (lima ? '#14120F' : '#FFFFFF') + ';text-decoration:none">' + texto + '</a></td></tr></table>';
}

// Correo de bienvenida: imagen principal en verde Apex sólido con el 10%, UNA frase corta, un botón y la franja de las 5 marcas. Sin código.
// Asunto sin lenguaje de promoción (nada de "oferta" ni signos de %) para que Gmail lo trate como mensaje personal y no como Promociones.
function correoBienvenida(clave, email, prueba) {
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave;
  const enlace = SITIO + '/?utm_source=newsletter&utm_medium=email&utm_campaign=bienvenida';
  const frase = 'COLOCA TU CORREO EN EL CARRITO Y OBTIENES EL 10% DE DESCUENTO EN TU COMPRA!';
  const filas = filaLogo() +
    '<tr><td style="padding:0;background:#D8F24C;font-size:0;line-height:0"><a href="' + enlace + '"><img src="' + SITIO + '/assets/email/bienvenida-hero.jpg" alt="Bienvenido a Apex: 10% de descuento" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>' +
    '<tr><td class="rp" align="center" style="padding:34px 36px 8px"><h1 class="h1" style="margin:0;font-family:' + FUENTE_TITULO + ';font-weight:400;font-size:32px;line-height:1.15;letter-spacing:.04em;text-transform:uppercase;color:#14120F">' + frase + '</h1></td></tr>' +
    '<tr><td class="rp" align="center" style="padding:20px 36px 34px">' + botonCorreo(enlace, 'Ir a la tienda') + '</td></tr>' +
    filaMarcas();
  const html = correoMarco('Coloca tu correo en el carrito y obtienes el 10% de descuento en tu compra.', filas, baja);
  const texto = 'Bienvenido a Apex Nutrición\n\n' + frase + '\n\nIr a la tienda: ' + enlace + '\n\nEquipo Apex Nutrición\nWhatsApp: https://wa.me/' + WHATSAPP_APEX + '\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + 'Bienvenido a Apex Nutrición', html: html, texto: texto, baja: baja };
}

// Saludo de Año Nuevo 2027 (campaña única a todos los suscriptores activos; se envía a mano desde el portal de Marketing). El arte va en tres imágenes con texto
// alternativo (el cierre también: hay programas de correo que quitan los fondos de color y dejaban letras blancas sobre blanco); el mensaje es texto real. `hasta` evita que se mande por error cuando ya pasó la fecha.
const CAMPANA_FELIZ = { tipo: 'feliz-2027', hasta: '2027-01-15T04:00:00Z', lote: 12 };
function correoFeliz2027(clave, prueba) {
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave;
  const enlace = enlaceSitio('/kits.html', 'feliz_2027');
  const mensaje = 'Gracias por entrenar con nosotros en 2026. Que este año te encuentre con salud, cerca de tu gente y con una meta que te ilusione cada mañana.';
  const imagen = function (archivo, alt) {
    return '<tr><td style="padding:0;font-size:0;line-height:0"><a href="' + enlace + '"><img src="' + SITIO + '/assets/email/' + archivo + '" alt="' + alt + '" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>';
  };
  const titulo = 'margin:0;font-family:' + FUENTE_TITULO + ';font-weight:400;line-height:1.2;letter-spacing:.02em;text-transform:uppercase';
  const filas = imagen('feliz-2027-hero.jpg', 'Apex Nutrición: feliz año nuevo 2027') +
    '<tr><td class="rp" align="center" style="padding:42px 45px 38px;background:#FFFFFF"><h1 class="h1" style="' + titulo + ';font-size:44px;color:#14120F">Nuestros mejores deseos</h1>' +
    '<p style="margin:14px 0 0;font-family:' + FUENTE_CORREO + ';font-size:18px;line-height:1.55;color:#14120F">' + mensaje + '</p></td></tr>' +
    imagen('feliz-2027-deseos.jpg', 'Para tu 2027 te deseamos salud, energía, descanso y compañía') +
    imagen('feliz-2027-cierre.jpg', 'Más salud, metas más altas. Arma tu kit. Con cariño, el equipo de Apex Nutrición');
  const html = correoMarco('Gracias por entrenar con nosotros en 2026. Nuestros mejores deseos para tu 2027.', filas, baja);
  const texto = 'Feliz año nuevo 2027\n\n' + mensaje + '\n\nPara tu 2027 te deseamos salud, energía, descanso y compañía.\n\nArma tu kit: ' + enlace +
    '\n\nCon cariño,\nel equipo de Apex Nutrición\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + 'Feliz 2027 de parte de Apex Nutrición', html: html, texto: texto, baja: baja };
}

// "Baja la app" (lunes 2027-01-04), con el arte del banner del inicio (.hero-slide--app). La imagen lleva texto alternativo; los pasos son texto real en negro sobre blanco.
// El enlace lleva ?app=1: en el teléfono la tienda abre el aviso de instalar (initAppInstalable en app.js).
function correoApp(clave, prueba) {
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave;
  const enlace = enlaceSitio('/?app=1', 'baja_la_app');
  const letra = 'font-family:' + FUENTE_CORREO + ';color:#14120F';
  const pasos = function (titulo, lista) {
    return '<h2 style="margin:26px 0 8px;' + letra + ';font-size:18px;line-height:1.3;font-weight:800">' + titulo + '</h2><ol style="margin:0;padding:0 0 0 22px;' + letra + ';font-size:17px;line-height:1.6">' +
      lista.map(function (p) { return '<li style="margin:0 0 4px">' + p + '</li>'; }).join('') + '</ol>';
  };
  const filas = '<tr><td style="padding:0;font-size:0;line-height:0"><a href="' + enlace + '"><img src="' + SITIO + '/assets/email/app-hero.jpg?v=2" alt="Lleva Apex en tu teléfono. Tus geles, hidratación y proteína a un toque. Instalar la app" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>' +
    '<tr><td class="rp" style="padding:38px 45px 40px;background:#FFFFFF"><h1 class="h1" style="margin:0;font-family:' + FUENTE_TITULO + ';font-weight:400;font-size:36px;line-height:1.2;letter-spacing:.02em;text-transform:uppercase;color:#14120F">Así se instala</h1>' +
    '<p style="margin:12px 0 0;' + letra + ';font-size:17px;line-height:1.55">Abre este correo en tu celular y toca <a href="' + enlace + '" style="color:#14120F;font-weight:800;text-decoration:underline">Instalar la app</a>.</p>' +
    pasos('En iPhone', ['Toca <strong>Compartir</strong>, el cuadro con una flecha hacia arriba.', 'Elige <strong>Agregar a inicio</strong>.', 'Toca <strong>Agregar</strong>.']) +
    pasos('En Android', ['Toca <strong>Instalar</strong> en el aviso de Apex.', 'Confirma y listo.']) + '</td></tr>';
  const html = correoMarco('Tus geles, hidratación y proteína a un toque. Se instala en segundos.', filas, baja);
  const texto = 'Lleva Apex en tu teléfono\n\nTus geles, hidratación y proteína a un toque. Se instala en segundos.\n\nÁbrelo en tu celular: ' + enlace +
    '\n\nEn iPhone: toca Compartir, elige Agregar a inicio y toca Agregar.\nEn Android: toca Instalar en el aviso de Apex y confirma.\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + 'Lleva Apex en tu teléfono', html: html, texto: texto, baja: baja };
}

// SaltStick FastChews (jueves 2027-01-07): idea de un correo de SaltStick traducida, con el rojo de la marca y arriba una franja verde con el logo de Apex (pedido del dueño).
// Lo rojo va en imágenes con texto alternativo; la lista es texto real en negro sobre blanco.
function correoSaltstick(clave, prueba) {
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave;
  const enlace = enlaceSitio('/categoria.html?sub=masticable&cat=hidratacion', 'saltstick_va');   // los dos botones van a Hidratación → Masticables (pedido del dueño)
  const foto = SITIO + '/assets/email/saltstick-';
  const VA = ['Masticables que saben a caramelo', 'Inscribir a tus amigos en la carrera contigo', 'Llevar los electrolitos en el bolsillo', 'Terminar más rápido de lo que empezaste'];
  const imagen = function (nombre, alt) {
    return '<tr><td style="padding:0;font-size:0;line-height:0"><a href="' + enlace + '"><img src="' + foto + nombre + '.jpg" alt="' + alt + '" width="600" style="display:block;width:100%;height:auto;border:0"></a></td></tr>';
  };
  const lista = function (pildora, titulo, icono, items) {
    return '<tr><td colspan="2" align="center" style="padding:20px 10px 12px"><img src="' + foto + pildora + '.jpg" alt="' + titulo + '" width="240" height="60" style="display:block;border:0"></td></tr>' +
      items.map(function (t) {
        return '<tr><td width="28%" align="right" valign="middle" style="padding:12px 0"><img src="' + foto + icono + '.jpg" alt="" width="60" height="60" style="display:inline-block;border:0"></td>' +
          '<td valign="middle" style="padding:12px 18px 12px 22px;font-family:Outfit,' + FUENTE_CORREO + ';font-size:18px;line-height:1.25;font-weight:800;text-transform:uppercase;color:#14120F">' + t + '</td></tr>';
      }).join('');
  };
  const filas = imagen('hero', 'Apex Nutrición y SaltStick. 2027: el sabor va. Spoiler: lo aburrido no va. Prueba lo que va') +
    '<tr><td align="center" style="padding:0;background:#FFFFFF"><table role="presentation" width="94%" cellpadding="0" cellspacing="0" style="width:94%;background:#FFFFFF;border:2px solid #E52E2D;border-top:0;border-radius:0 0 14px 14px">' +
    lista('va', 'Va', 'si', VA) + '<tr><td colspan="2" style="height:20px;font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>' +
    '<tr><td style="height:24px;font-size:0;line-height:0">&nbsp;</td></tr>' +
    imagen('cierre', 'Haz de 2027 tu año con más sabor. Electrolitos masticables que te van a gustar. Ver lo que va: SaltStick FastChews Limón Lima, Limonada Rosada y Frutos Rojos');
  const html = correoMarco('Electrolitos masticables con sabor, para llevar en el bolsillo.', filas, baja);
  const texto = '2027: el sabor va\n\nSpoiler: lo aburrido no va.\n\nVA\n- ' + VA.join('\n- ') + '\n\nHaz de 2027 tu año con más sabor. SaltStick FastChews: ' + enlace +
    '\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + '2027: el sabor va', html: html, texto: texto, baja: baja };
}

// Bienvenida automática al suscribirse (solo a suscripciones nuevas; explica el 10% por dejar el correo). Un fallo se anota y no afecta a quien se suscribió.
async function enviarBienvenida(env, email, clave) {
  try {
    if (!env.RESEND_API_KEY) { console.error('[newsletter] bienvenida omitida: falta RESEND_API_KEY'); return; }
    await enviarCorreoNewsletter(env, email, correoBienvenida(clave, email, false));
    await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: email, p_ruta: '/', p_estado: 'enviado', p_detalle: null, p_tipo: 'bienvenida' });
  } catch (err) {
    console.error('[newsletter] bienvenida: ' + String(err));
    try { await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: email, p_ruta: '/', p_estado: 'error', p_detalle: String(err).slice(0, 200), p_tipo: 'bienvenida' }); } catch (e2) { /* sin registro */ }
  }
}

async function enviarCorreoNewsletter(env, para, c) {
  if (!env.RESEND_API_KEY) throw new Error('Falta RESEND_API_KEY');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    // c.unico (opcional): Resend descarta por 24 h un segundo envío con la misma clave, aunque se pulse dos veces.
    headers: Object.assign({ 'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' }, c.unico ? { 'Idempotency-Key': c.unico } : {}),
    body: JSON.stringify(Object.assign({ from: env.NEWSLETTER_DESDE || 'Apex Nutrición <hola@apexnutricionve.com>', to: [para], subject: c.asunto, html: c.html, text: c.texto,
      bcc: c.copia ? [c.copia] : undefined,   // JSON.stringify la omite si no hay copia
      headers: { 'List-Unsubscribe': '<' + c.baja + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } },
      // Dónde llegan las respuestas (el dominio no tiene buzón propio): variable opcional NEWSLETTER_RESPONDER.
      env.NEWSLETTER_RESPONDER ? { reply_to: env.NEWSLETTER_RESPONDER } : {}))
  });
  if (!res.ok) throw new Error('Resend HTTP ' + res.status + ' ' + (await res.text()).slice(0, 120));
}

/* ---------- Correos a todos los suscriptores ----------
   Un lote: manda la campaña `tipo` a los suscriptores activos que aún no la tienen y anota cada envío (newsletter_campana_candidatos + newsletter_marcar_envio), así nadie
   la recibe dos veces aunque se repita. Lo usan el botón del portal y el correo de los lunes. */
async function enviarLoteCampana(env, tipo, armar, ruta, limite) {
  const r = await supabaseRpc(env, 'newsletter_campana_candidatos', { p_tipo: tipo, p_limite: limite });
  let enviados = 0, fallos = 0;
  for (const c of (Array.isArray(r.lista) ? r.lista : [])) {
    let estado = 'enviado', detalle = null;
    try { await enviarCorreoNewsletter(env, c.email, Object.assign(armar(c.clave, false), { unico: tipo + '/' + c.clave })); enviados++; }
    catch (err) { fallos++; estado = 'error'; detalle = String(err).slice(0, 200); console.error('[newsletter] ' + tipo + ': ' + detalle); }
    await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: c.email, p_ruta: ruta, p_estado: estado, p_detalle: detalle, p_tipo: tipo });   // si no se puede anotar, se detiene
    await new Promise(function (ok) { setTimeout(ok, 400); });   // Resend limita los correos por segundo
  }
  return { enviados: enviados, fallos: fallos, pendientes: Math.max(0, r.pendientes - enviados) };
}

// Correo de los lunes y jueves, 8:00 a. m. en Caracas (pedido del dueño, 2026-12-31; reemplaza al envío diario por persona). Un correo por fecha: el día que no está aquí, o que no tiene aprobado: true (visto
// bueno del dueño), no se manda nada. Va en lotes cada 10 minutos entre las 8:00 y las 9:50 (LUNES_CRON) para no pasar el límite de llamadas del Worker; si un correo falla, el siguiente lote lo reintenta.
const LUNES_CRON = '*/10 12-13 * * MON,THU';   // el nombre quedó de cuando era solo los lunes; desde 2027-01-07 también los jueves
const LUNES_LOTE = 15;
const CORREOS_LUNES = {
  '2027-01-04': { nombre: 'Baja la app', tipo: 'app-2027-01-04', armar: correoApp, ruta: '/', aprobado: true },
  '2027-01-07': { nombre: 'SaltStick: el sabor va', tipo: 'saltstick-2027-01-07', armar: correoSaltstick, ruta: '/categoria.html', aprobado: true },
  // Los lunes va "Los productos de la semana": cada viernes se le propone al dueño el cambio de productos y diseño, y sale solo si lo aprueba.
  '2027-01-11': { nombre: 'Los productos de la semana', tipo: 'semana-2027-01-11', armar: correoSemana, ruta: '/', aprobado: false }
};
async function enviarCorreoLunes(env, fecha) {
  try {
    const c = CORREOS_LUNES[fecha];
    if (!c || c.aprobado !== true) return { omitido: 'sin correo aprobado para hoy' };
    if (env.NEWSLETTER_AVISOS !== 'on') return { omitido: 'avisos apagados' };
    return await enviarLoteCampana(env, c.tipo, c.armar, c.ruta, LUNES_LOTE);
  } catch (err) { console.error('[newsletter] lunes: ' + String(err)); return { error: true }; }
}
function fechaCaracas(ms) { return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Caracas' }); }

/* ---------- Reposición: carrito guardado y enlace del correo ----------
   Cada pedido nuevo guarda su carrito base (productos y cantidades) y, si el cliente es suscriptor (clave del navegador) o escribió su correo y aceptó
   recibir correos, queda ligado a ese suscriptor (tienda_guardar_extra). Cuando llega la mercancía se le manda "¡Tenemos tu reposición lista!" con un
   enlace personal: abre el carrito con ese pedido armado y sus datos de entrega puestos (editables). El enlace vale 45 días. */
function limpiarItemCarrito(i) {
  if (!i || typeof i !== 'object' || typeof i.name !== 'string' || !i.name) return null;
  const q = Math.floor(Number(i.quantity)), pr = Number(i.unitPrice);
  if (!(q >= 1 && q <= 999) || !(pr > 0 && pr < 10000)) return null;
  let tiers = null;
  if (i.tiers && typeof i.tiers === 'object') {
    const ent = Array.isArray(i.tiers) ? i.tiers.map(function (v, k) { return [String(k), v]; }) : Object.entries(i.tiers);
    const ok = ent.slice(0, 8).filter(function (e) { return /^\d{1,3}$/.test(e[0]) && Number(e[1]) > 0 && Number(e[1]) < 10000; });
    if (ok.length) tiers = Array.isArray(i.tiers) ? ok.map(function (e) { return Number(e[1]); }) : Object.fromEntries(ok.map(function (e) { return [e[0], Number(e[1])]; }));
  }
  const foto = typeof i.photo === 'string' ? i.photo.replace(/^https:\/\/apexnutricionve\.com\//, '') : '';
  return { name: i.name.slice(0, 160), brand: String(i.brand || '').slice(0, 60), variant: i.variant ? String(i.variant).slice(0, 300) : '',
    photo: /^[A-Za-z0-9._~%/?=&-]{1,200}$/.test(foto) ? foto : '', unitPrice: pr, quantity: q, family: i.family ? String(i.family).slice(0, 80) : null, tiers: tiers, kit: i.kit === true, fixedPrice: i.fixedPrice === true };
}

async function guardarExtraPedido(env, oc, x) {
  try {
    const correo = x.acepta === true && typeof x.correo === 'string' ? x.correo.trim().toLowerCase().slice(0, 254) : '';   // sin la casilla marcada no se guarda el correo
    const clave = typeof x.clave === 'string' && /^[0-9a-f]{32}$/.test(x.clave) ? x.clave : null;
    const carrito = Array.isArray(x.carrito) ? x.carrito.slice(0, 40).map(limpiarItemCarrito).filter(Boolean) : [];
    const num = String(oc).replace(/\D/g, '');
    await supabaseRpc(env, 'tienda_guardar_extra', { p_oc: num, p_correo: correo || null, p_acepta: x.acepta === true, p_clave: clave, p_carrito: carrito.length ? carrito : null });
    // El pedido llevó el 10% por dejar el correo: queda usado (un solo pedido con descuento por correo). Solo si hay con qué identificar al cliente.
    if (x.descuento === true && (correo || clave)) await supabaseRpc(env, 'newsletter_canjear_descuento', { p_email: correo || null, p_clave: clave, p_oc: num });
  } catch (err) {
    console.error('[pedido] extra: ' + String(err));
  }
}

const REPOSICION_ENLACE_EJEMPLO = '0'.repeat(32);
const REPOSICION_ENLACE_EJEMPLO_PROTEINA = '0'.repeat(31) + '1';
const REPOSICION_CARRITO_EJEMPLO_PROTEINA = [
  { name: 'Proteína en Polvo Chocolate Going', brand: 'Going', variant: 'presentación de 600 g', photo: SITIO + '/assets/going/proteina-tarro-chocolate.webp', unitPrice: 32, quantity: 1, family: null, tiers: null, kit: false }
];
const REPOSICION_CARRITO_EJEMPLO = [
  { name: 'Hidratante Uva Going', brand: 'Going', variant: '', photo: SITIO + '/assets/going/hidratante-sobre-uva.webp?v=2', unitPrice: 1.61, quantity: 12, family: '/producto-going-hidratante.html', tiers: [{ units: 1, unitPrice: 1.79 }, { units: 6, unitPrice: 1.68 }, { units: 12, unitPrice: 1.65 }, { units: 24, unitPrice: 1.61 }], kit: false },
  { name: 'Hidratante Coco Going', brand: 'Going', variant: '', photo: SITIO + '/assets/going/hidratante-sobre-coco.webp?v=2', unitPrice: 1.61, quantity: 12, family: '/producto-going-hidratante.html', tiers: [{ units: 1, unitPrice: 1.79 }, { units: 6, unitPrice: 1.68 }, { units: 12, unitPrice: 1.65 }, { units: 24, unitPrice: 1.61 }], kit: false }
];

async function handleReponer(request, env, url) {
  if (request.method !== 'GET') return json({ ok: false, error: 'Method not allowed' }, 405);
  try {
    if (env.API_LIMITER) { const l = await env.API_LIMITER.limit({ key: 'reponer:' + clientIp(request) }); if (!l.success) return json({ ok: false, error: 'Too many requests' }, 429); }
  } catch (err) { /* sin limitador: sigue */ }
  const t = url.searchParams.get('t') || '';
  if (!/^[0-9a-f]{32}$/.test(t)) return json({ ok: false, error: 'Enlace no válido' }, 400);
  // Enlaces de los correos de PRUEBA: arman un carrito de ejemplo (no es de ningún cliente) para ver el recorrido completo.
  if (t === REPOSICION_ENLACE_EJEMPLO || t === REPOSICION_ENLACE_EJEMPLO_PROTEINA) {
    const res0 = json({ ok: true, ejemplo: true, carrito: t === REPOSICION_ENLACE_EJEMPLO ? REPOSICION_CARRITO_EJEMPLO : REPOSICION_CARRITO_EJEMPLO_PROTEINA, cliente: { nombre: 'Cliente de prueba', telefono: '+58 414 0000000', estado: 'Distrito Capital', zona: 'Chacao', ci: '', agencia: '' } }, 200);
    res0.headers.set('Cache-Control', 'no-store'); res0.headers.set('X-Robots-Tag', 'noindex');
    return res0;
  }
  if (!usaSupabase(env)) return json({ ok: false, error: 'No disponible' }, 500);
  let r;
  try { r = await supabaseRpc(env, 'reposicion_leer', { p_enlace: t }); }
  catch (err) { console.error('[reponer] Supabase: ' + String(err)); return json({ ok: false, error: 'No se pudo abrir tu carrito. Intenta de nuevo.' }, 502); }
  const res = json(r && r.ok === true ? r : { ok: false, error: (r && r.error) || 'Enlace no válido' }, r && r.ok === true ? 200 : 404);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Robots-Tag', 'noindex');
  return res;
}

// Recomendaciones al final del correo de reposición (pedido del dueño, 2026-12-31): 2 geles Going y 2 barras Probar, sin repetir los sabores que el cliente ya lleva en su pedido.
// Si un sabor se agota, se quita de esta lista.
const REPOSICION_GELES = [
  { sabor: 'Fresa Banano', busca: 'fresa banano', foto: 'gel-fresa-banano', ruta: '/producto.html?flavor=Fresa%20Banano' },
  { sabor: 'Guayaba', busca: 'guayaba', foto: 'gel-guayaba', ruta: '/producto.html?flavor=Guayaba' },
  { sabor: 'Granada', busca: 'granada', foto: 'gel-granada', ruta: '/producto.html?flavor=Granada' },
  { sabor: 'Café', busca: 'café', foto: 'gel-cafe', ruta: '/producto.html?flavor=Caf%C3%A9' }
];
const REPOSICION_BARRAS = [
  { sabor: 'Cookie Dough', busca: 'cookie dough', foto: 'barra-cookie-dough', ruta: '/producto-probar-barra.html?flavor=Cookie%20Dough' },
  { sabor: 'Peanut Butter Chocolate', busca: 'peanut butter chocolate', foto: 'barra-peanut-butter-chocolate', ruta: '/producto-probar-barra.html?flavor=Peanut%20Butter%20Chocolate' },
  { sabor: 'Sea Salt Caramel', busca: 'sea salt caramel', foto: 'barra-sea-salt-caramel', ruta: '/producto-probar-barra.html?flavor=Sea%20Salt%20Caramel' }
];
// Si en el pedido va proteína en polvo Going (600 g o sobres), el mismo correo recomienda otros productos (pedido del dueño, 2026-12-31): los 3 sabores del hidratante de 300 g y las 2 barras Going.
const REPOSICION_HIDRATANTES = [
  { sabor: 'Uva', foto: 'hidratante-uva', ruta: '/producto-going-hidratante-tarro.html?flavor=Uva' },
  { sabor: 'Coco', foto: 'hidratante-coco', ruta: '/producto-going-hidratante-tarro.html?flavor=Coco' },
  { sabor: 'Pitaya', foto: 'hidratante-pitaya', ruta: '/producto-going-hidratante-tarro.html?flavor=Pitaya' }
];
const REPOSICION_BARRAS_GOING = [
  { sabor: 'Chocolate', foto: 'barra-going-chocolate', ruta: '/producto-going-barra.html?flavor=Chocolate' },
  { sabor: 'Frutos Rojos', foto: 'barra-going-frutos-rojos', ruta: '/producto-going-barra.html?flavor=Frutos%20Rojos' }
];
// El carrito guarda el mismo nombre para el sobre y para la de 600 g: se distinguen por la foto.
function esProteina(i) { return /^prote.na en polvo/i.test(String(i.name || '')); }   // las barras de proteína no
function nombreReposicion(i) {
  const n = String(i.name || '').slice(0, 120), f = String(i.photo || '');
  if (!esProteina(i) || /\d ?g\b/.test(n)) return n;
  return n + (/proteina-tarro/.test(f) ? ' — 600\u00a0g' : /proteina-(chocolate|vainilla)/.test(f) ? ' — Sobre 30\u00a0g' : '');
}
function elegirRecomendados(opciones, tipo, items) {
  const llevados = (items || []).map(function (i) { return String(i.name || '').toLowerCase(); }).filter(function (n) { return n.indexOf(tipo) !== -1; });
  const nuevos = opciones.filter(function (o) { return !llevados.some(function (n) { return n.indexOf(o.busca) !== -1; }); });
  return (nuevos.length >= 2 ? nuevos : opciones).slice(0, 2);   // si ya los lleva casi todos, se muestran los primeros
}
function filasRecomendados(titulo, frase, prefijo, boton, lista) {
  const n = lista.length, ancho = Math.floor(100 / n) + '%', aire = (n > 2 ? 12 : 14) / n;   // 2 o 3 tarjetas por fila, todas del mismo ancho
  const celda = function (o, k) {
    const enlace = enlaceSitio(o.ruta, 'reposicion');
    return '<td width="' + ancho + '" valign="top" style="padding:0 ' + aire * (n - 1 - k) + 'px 0 ' + aire * k + 'px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;border:2px solid #14120F">' +
      '<tr><td align="center" style="padding:14px 10px 6px"><a href="' + enlace + '"><img src="' + SITIO + '/assets/email/repo-' + o.foto + '.jpg" alt="' + prefijo + ' ' + o.sabor + '" width="220" style="display:block;width:100%;max-width:220px;height:auto;border:0;margin:0 auto"></a></td></tr>' +
      '<tr><td align="center" valign="middle" height="44" style="height:44px;padding:4px 8px 10px;font-family:' + FUENTE_CORREO + ';font-size:15px;line-height:1.3;font-weight:800;color:#14120F">' + o.sabor + '</td></tr>' +
      '<tr><td align="center" bgcolor="#14120F" style="background-color:#14120F"><a href="' + enlace + '" style="display:block;padding:14px 6px;font-family:' + FUENTE_CORREO + ';font-size:13px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:#FFFFFF;text-decoration:none">' + boton + '</a></td></tr></table></td>';
  };
  return '<tr><td class="rp" style="padding:22px 36px 12px;font-family:' + FUENTE_CORREO + ';color:#14120F"><p style="margin:0 0 3px;font-size:18px;line-height:1.3;font-weight:800">' + titulo + '</p><p style="margin:0;font-size:15px;line-height:1.45;color:#444444">' + frase + '</p></td></tr>' +
    '<tr><td class="rp" style="padding:0 36px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>' + lista.map(celda).join('') + '</tr></table></td></tr>';
}

// Foto de cada producto del pedido anterior: solo imágenes del sitio. Los kits que cambiaron de foto usan la actual, y las de Navidad ya no se muestran.
const REPOSICION_FOTO_ACTUAL = {
  'assets/navidad/kit-geles.webp': 'assets/kits/kit-6-geles-v2.webp',
  'assets/navidad/kit-hidratantes.webp': 'assets/kits/kit-6-hidratantes.webp',
  'assets/kits/caja-3-sachets.webp': 'assets/kits/caja-3-sachets-v2.webp',
  'assets/kits/kit-recharge.webp': 'assets/kits/kit-recharge-v2.webp'
};
function fotoReposicion(foto) {
  const f = String(foto || '').replace(SITIO + '/', '');
  if (!/^assets\/[a-z0-9/_-]+\.(webp|png|jpg)(\?v=\d+)?$/i.test(f)) return '';
  const actual = REPOSICION_FOTO_ACTUAL[f.split('?')[0]] || f;
  return actual.indexOf('assets/navidad/') === 0 ? '' : SITIO + '/' + actual;
}

// Correo "¡Tenemos tu reposición lista!": lista el pedido anterior y el botón abre el carrito armado.
function correoReposicion(nombre, token, items, clave, prueba) {
  const primero = String(nombre || '').trim().split(/\s+/)[0] || '';
  const enlace = SITIO + '/carrito.html?rep=' + token + '&utm_source=newsletter&utm_medium=email&utm_campaign=reposicion';
  const baja = SITIO + '/api/suscripcion/baja?c=' + clave;
  const lista = (items || []).slice(0, 12).map(function (i) { return { name: nombreReposicion(i), q: Number(i.quantity) || 1, foto: fotoReposicion(i.photo), lado: esProteina(i) ? 120 : 72 }; });
  const proteina = (items || []).some(esProteina);
  const grupos = proteina ? [
    ['Hidratante Going 300 g', 'Repón electrolitos en cada entrenamiento.', 'Hidratante Going 300 g', 'Ver', REPOSICION_HIDRATANTES],
    ['Barras Endurance Going', '32 g de carbohidratos para tus entrenamientos largos.', 'Barra Endurance Going', 'Ver barra', REPOSICION_BARRAS_GOING]
  ] : [
    ['Geles energéticos Going', 'Energía rápida durante el entrenamiento.', 'Gel energético Going', 'Ver gel', elegirRecomendados(REPOSICION_GELES, 'gel', items)],
    ['Barras de proteína Probar', '20 g de proteína vegetal para después de entrenar.', 'Barra de proteína Probar', 'Ver barra', elegirRecomendados(REPOSICION_BARRAS, 'barra', items)]
  ];
  const celda = 'padding:10px 0;border-top:1px solid #DDDDDD;font-family:' + FUENTE_CORREO + ';font-size:15px;line-height:1.35;color:#14120F';
  const fil = lista.map(function (i) {
    return '<tr>' + (i.foto ? '<td width="' + (i.lado + 12) + '" valign="middle" style="' + celda + '"><img src="' + htmlEscapar(i.foto) + '" alt="" width="' + i.lado + '" height="' + i.lado + '" style="display:block;width:' + i.lado + 'px;height:' + i.lado + 'px;object-fit:contain;border:0"></td>' : '') +
      '<td' + (i.foto ? '' : ' colspan="2"') + ' valign="middle" style="' + celda + '">' + htmlEscapar(i.name) + '</td><td valign="middle" align="right" style="' + celda + ';padding-left:12px;font-weight:700;white-space:nowrap">× ' + i.q + '</td></tr>';
  }).join('');
  const filas = filaLogo() + filaBandaTitulo(proteina ? 'Tu proteína Going' : 'Tu reposición', '¡Tenemos tu reposición lista!') +
    '<tr><td class="rp" style="padding:24px 36px 6px;font-family:' + FUENTE_CORREO + '"><p style="margin:0 0 16px;font-size:16px;line-height:1.55;color:#222222">Hola' + (primero ? ' ' + htmlEscapar(primero) : '') + ', entra con el botón: tu carrito ya está armado con tu pedido anterior y tus datos puestos, listo para enviar.</p>' +
    (fil ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 6px">' + fil + '<tr><td colspan="3" style="border-top:1px solid #DDDDDD;font-size:0;line-height:0">&nbsp;</td></tr></table>' : '') + '</td></tr>' +
    '<tr><td class="rp" align="center" style="padding:18px 36px 10px">' + botonCorreo(enlace, 'Ver mi carrito') + '</td></tr>' +
    '<tr><td class="rp" align="center" style="padding:6px 36px 32px;font-family:' + FUENTE_CORREO + ';font-size:13px;line-height:1.5;color:#666666">Puedes cambiar cantidades, corregir tus datos o agregar productos antes de enviar el pedido.</td></tr>' +
    '<tr><td class="rp" bgcolor="#D8F24C" style="background-color:#D8F24C;border-top:6px solid #14120F;padding:24px 36px 22px"><h2 class="h1" style="margin:0;font-family:' + FUENTE_TITULO + ';font-weight:400;font-size:30px;line-height:1.15;letter-spacing:.04em;text-transform:uppercase;color:#14120F">Súmale a tu pedido</h2></td></tr>' +
    grupos.map(function (g) { return filasRecomendados.apply(null, g); }).join('') +
    '<tr><td style="font-size:0;line-height:0;height:26px">&nbsp;</td></tr>' + filaMarcas();
  const html = correoMarco('Tu carrito ya está armado con tu pedido anterior, listo para enviar.', filas, baja);
  const texto = '¡Tenemos tu reposición lista!\n\nHola' + (primero ? ' ' + primero : '') + ', entra y encontrarás tu carrito armado con tu pedido anterior y tus datos puestos, listo para enviar:\n' + enlace + '\n\n' +
    lista.map(function (i) { return '- ' + i.name + ' x' + i.q; }).join('\n') + '\n\nPuedes cambiar cantidades, corregir tus datos o agregar productos antes de enviar el pedido.\n\nSúmale a tu pedido:\n' +
    grupos.map(function (g) { return g[4].map(function (o) { return '- ' + g[2] + ' ' + o.sabor + ': ' + enlaceSitio(o.ruta, 'reposicion'); }).join('\n'); }).join('\n') +
    '\n\n--\nRecibes este correo porque te suscribiste al newsletter de Apex. Darme de baja: ' + baja;
  return { asunto: (prueba ? '[PRUEBA] ' : '') + '¡Tenemos tu reposición lista!', html: html, texto: texto, baja: baja };
}

// Reposición automática (pedido del dueño, 2026-12-31): 25 días después del cierre de su última compra (cuando se confirma en el panel) al cliente suscrito le sale solo este correo, una vez por
// compra, si compró hidratante Going (bolsa, sobres, cajas o kits de hidratantes) o proteína en polvo Going (chocolate de 600 g, o sobres de chocolate o vainilla). Va con la tarea de cada hora, todos los días a las 10:17, 11:17 y 12:17 en Caracas, de a pocos para no pasar el límite de llamadas del Worker; las dos últimas también reintentan
// lo que falló. Quién toca lo decide la base (reposicion_automatica_candidatos).
const REPOSICION_AUTOMATICA = true;   // ponerlo en false lo apaga
const REPOSICION_DIAS = 25;
const REPOSICION_HORAS = [14, 15, 16];   // UTC
const REPOSICION_LOTE = 5;
// Copia oculta para el dueño solo en los envíos de ese día (pedido suyo, para ver que salió). Su correo es el primero de tienda.config "recordatorio_para": no se escribe aquí porque el repositorio es público.
const REPOSICION_COPIA_DIA = '2027-01-01';
async function enviarReposicionAutomatica(env, fecha) {
  try {
    if (!REPOSICION_AUTOMATICA || env.NEWSLETTER_AVISOS !== 'on' || !env.RESEND_API_KEY) return { omitido: true };
    const lista = await supabaseRpc(env, 'reposicion_automatica_candidatos', { p_dias: REPOSICION_DIAS, p_limite: REPOSICION_LOTE });
    let copia = '';
    if (fecha === REPOSICION_COPIA_DIA && Array.isArray(lista) && lista.length) {
      try { copia = String(await supabaseRpc(env, 'tienda_recordatorio_destino', {}) || '').split(',')[0].trim(); }
      catch (err) { console.error('[reposicion] copia: ' + String(err)); }   // sin copia, el cliente recibe su correo igual
    }
    let enviados = 0, fallos = 0;
    for (const c of (Array.isArray(lista) ? lista : [])) {
      let estado = 'enviado', detalle = null;
      try {
        const e = await supabaseRpc(env, 'reposicion_crear_enlace', { p_email: c.email, p_oc: c.oc, p_canal: 'correo' });
        if (!e || e.ok !== true) throw new Error('sin enlace');
        await enviarCorreoNewsletter(env, c.email, Object.assign(correoReposicion(c.nombre, e.enlace, c.items, c.clave, false), { unico: 'reposicion/' + c.oc + '/' + c.clave, copia: copia }));
        enviados++;
      } catch (err) { fallos++; estado = 'error'; detalle = String(err).slice(0, 200); console.error('[reposicion] automática: ' + detalle); }
      await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: c.email, p_ruta: '/carrito.html', p_estado: estado, p_detalle: detalle, p_tipo: 'reposicion' });   // si no se puede anotar, se detiene
      await new Promise(function (ok) { setTimeout(ok, 400); });   // Resend limita los correos por segundo
    }
    return { enviados: enviados, fallos: fallos };
  } catch (err) { console.error('[reposicion] automática: ' + String(err)); return { error: true }; }
}

/* ---------- /api/get-reviews ----------
   Consulta de solo lectura: devuelve las reseñas ya guardadas para un
   producto, para mostrarlas en la ficha (antes solo se podían escribir,
   nunca se mostraban las que ya existían). */
async function handleGetReviews(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);

  if (!usaSupabase(env)) {
    console.error('[get-reviews] Supabase no está configurado (PEDIDOS_BACKEND, SUPABASE_URL, SUPABASE_KEY, SUPABASE_RPC_TOKEN)');
    return json({ ok: false, error: 'Server misconfiguration: database not configured' }, 500);
  }

  let payload;
  try {
    payload = await request.json();
  } catch (err) {
    payload = {};
  }

  const product = payload && typeof payload.product === 'string' ? payload.product.trim() : '';
  return listarResenasSupabase(env, product);
}

/* ---------- /api/descuento ----------
   10% por dejar el correo (reemplaza al descuento de primera compra; no hay código). El carrito pregunta aquí si a ese correo (o a la clave del
   suscriptor de este navegador) todavía le toca: un solo pedido con descuento por correo. Solo lectura; el descuento se marca como usado al
   registrarse el pedido (guardarExtraPedido). */
async function handleDescuento(request, env) {
  if (request.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405);
  if (!usaSupabase(env)) {
    console.error('[descuento] Supabase no está configurado (PEDIDOS_BACKEND, SUPABASE_URL, SUPABASE_KEY, SUPABASE_RPC_TOKEN)');
    return json({ ok: false, error: 'Server misconfiguration: database not configured' }, 500);
  }
  let body;
  try { body = (await readJsonBody(request)).payload; } catch (err) { return json({ ok: false, error: 'Invalid payload (bad JSON)' }, 400); }
  const email = body && typeof body.email === 'string' ? body.email.trim().toLowerCase().slice(0, 254) : '';
  const clave = body && typeof body.clave === 'string' && /^[0-9a-f]{32}$/.test(body.clave) ? body.clave : null;
  if (!clave && !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) return json({ ok: true, disponible: false });
  try {
    const r = await supabaseRpc(env, 'newsletter_descuento_disponible', { p_email: email || null, p_clave: clave });
    const si = !!(r && r.disponible === true);
    return json({ ok: true, disponible: si, tasa: si ? (Number(r.tasa) || 0.10) : undefined });
  } catch (err) {
    console.error('[descuento] Supabase falló: ' + String(err));
    return json({ ok: false, error: 'Could not reach the database' }, 502);
  }
}

/* ---------- Supabase: el lugar donde viven los pedidos ----------
   Variables: SUPABASE_URL y SUPABASE_KEY (llave pública, van en wrangler.jsonc), SUPABASE_RPC_TOKEN (secreto: el código
   que abre las funciones tienda_* de la base), PEDIDOS_BACKEND = "supabase" (obligatorio: ya no existe otro
   respaldo), y para GA4: GA4_API_SECRET (secreto), GA4_MEASUREMENT_ID, GA4_DEBUG ("1" = solo validar).
   La base asigna el número de pedido (OC), guarda el pedido como Pending y, al confirmarlo en el panel, pasa a venta. */
function usaSupabase(env) {
  return env.PEDIDOS_BACKEND === 'supabase' && !!env.SUPABASE_URL && !!env.SUPABASE_KEY && !!env.SUPABASE_RPC_TOKEN;
}

async function supabaseRpc(env, fn, args) {
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, 12000);
  try {
    const res = await fetch(env.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: { 'apikey': env.SUPABASE_KEY, 'Authorization': 'Bearer ' + env.SUPABASE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.assign({ p_token: env.SUPABASE_RPC_TOKEN }, args || {})),
      signal: ctl.signal
    });
    const text = await res.text();
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 200));
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

async function crearPedidoSupabase(env, o, ctx) {
  try {
    const r = await supabaseRpc(env, 'tienda_crear_pedido', { p_pedido: {
      cliente: o.customerName, telefono: o.phone, zona: o.location, estado_geo: o.state || '', ci: o.ci || '', agencia_mrw: o.mrwAddress || '',
      ga_client_id: o.gaClientId || '', ga_session_id: o.gaSessionId || '',
      items: o.items.map(function (i) { return { product: i.product, brand: i.brand || '', unitPrice: i.unitPrice, quantity: i.quantity }; })
    } });
    if (!r || r.ok !== true) {
      console.error('[submit-order] Supabase rechazó el pedido: ' + JSON.stringify(r));
      return json({ ok: false, error: (r && r.error) || 'Could not save order' }, 502);
    }
    // Carrito base, correo (si aceptó) y clave del suscriptor: se guardan en segundo plano y NUNCA afectan al pedido.
    if (o.extra && typeof o.extra === 'object' && ctx && ctx.waitUntil) ctx.waitUntil(guardarExtraPedido(env, r.orderId, o.extra));
    return json({ ok: true, orderId: r.orderId }, 200);
  } catch (err) {
    console.error('[submit-order] Supabase falló: ' + String(err));
    return json({ ok: false, error: 'Could not reach the database' }, 502);
  }
}

async function resenaSupabase(env, payload) {
  try {
    const r = await supabaseRpc(env, 'tienda_resena_crear', { p_resena: { product: payload.product, brand: payload.brand || '', rating: Number(payload.rating), review: payload.review || '', name: payload.name, url: payload.url || '' } });
    return json(r && r.ok ? { ok: true } : { ok: false, error: 'Could not save review' }, r && r.ok ? 200 : 502);
  } catch (err) {
    console.error('[submit-review] Supabase falló: ' + String(err));
    return json({ ok: false, error: 'Could not reach the database' }, 502);
  }
}

async function listarResenasSupabase(env, product) {
  try {
    return json(await supabaseRpc(env, 'tienda_resenas_listar', { p_producto: product }), 200);
  } catch (err) {
    console.error('[get-reviews] Supabase falló: ' + String(err));
    return json({ ok: false, error: 'Could not reach the database' }, 502);
  }
}

/* ---------- GA4: venta confirmada = evento "purchase" (Measurement Protocol) ----------
   Reglas: un purchase por pedido (la base lo "reclama" y nadie más lo manda), fechado el
   día en que el cliente pidió si es reciente (GA4 acepta hasta 72 h), con la sesión y fuente del visitante si se guardaron;
   si no, un identificador anónimo derivado del teléfono (o del nombre). Los teléfonos del equipo no identifican a nadie. */
const GA4_TELEFONOS_EQUIPO = ['4141742967'];
const GA4_MAX_ATRASO_MS = 70 * 60 * 60 * 1000;

function sinTildes(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }

function telefonoIdentifica(env, phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length < 10) return false;
  const extra = String(env.GA4_SHARED_PHONES || '').split(',').map(function (x) { return x.replace(/\D/g, '').slice(-10); }).filter(Boolean);
  return GA4_TELEFONOS_EQUIPO.concat(extra).indexOf(d.slice(-10)) === -1;
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
}

async function ga4ClientIdAnonimo(env, phone, name) {
  const digits = telefonoIdentifica(env, phone) ? String(phone).replace(/\D/g, '').slice(-10) : '';
  const key = digits ? 'tel:' + digits : 'nombre:' + sinTildes(name).trim();
  if (key === 'nombre:') return '';
  return 'apex.' + (await sha256Hex('apex-ga4:' + key)).slice(0, 20);
}

// d = datos del pedido que devuelve tienda_ga4_reclamar. Devuelve el cuerpo del purchase, o null si no hay cómo identificar al cliente.
async function ga4CuerpoCompra(env, d, nowMs) {
  const clientId = String(d.clientId || '').trim() || await ga4ClientIdAnonimo(env, d.telefono, d.cliente);
  if (!clientId) return null;
  let value = 0;
  const items = (d.items || []).map(function (it) {
    const price = Number(it.precio) || 0;
    const quantity = Number(it.cantidad) || 1;
    value += price * quantity;
    const item = { item_name: String(it.producto || ''), item_brand: String(it.marca || ''), item_category: String(it.categoria || ''), price: Math.round(price * 100) / 100, quantity: quantity };
    if (it.subcategoria) item.item_category2 = String(it.subcategoria);
    return item;
  });
  const params = { transaction_id: String(d.oc), value: Math.round(value * 100) / 100, currency: 'USD', items: items, engagement_time_msec: 1 };
  const delivery = String(d.entrega || '');
  if (delivery.indexOf('$') !== -1) { const n = parseFloat(delivery.replace(/[^0-9.\-]/g, '')); if (n > 0) params.shipping = n; }
  if (d.sessionId) params.session_id = String(d.sessionId);
  const body = { client_id: clientId, events: [{ name: 'purchase', params: params }] };
  const orderMs = Number(d.createdMs);
  const now = nowMs || Date.now();
  if (orderMs > 0 && orderMs <= now && now - orderMs <= GA4_MAX_ATRASO_MS) body.timestamp_micros = String(Math.round(orderMs) * 1000);
  return body;
}

// Manda UNA venta a GA4. Nunca lanza error ni toca la respuesta del panel: un fallo se anota y la revisión de cada hora reintenta.
async function enviarCompraGa4(env, oc) {
  if (!env.GA4_API_SECRET) { console.error('[ga4] Falta GA4_API_SECRET: la venta ' + oc + ' queda pendiente de enviar'); return; }
  let datos = null;
  try {
    datos = await supabaseRpc(env, 'tienda_ga4_reclamar', { p_oc: oc });
    if (!datos) return;   // ya se había enviado, o el pedido no está confirmado
    const body = await ga4CuerpoCompra(env, datos);
    const debug = env.GA4_DEBUG === '1';
    let enviada = false;
    if (!body) {
      console.error('[ga4] Pedido ' + oc + ' sin forma de identificar al cliente');
    } else {
      const url = 'https://www.google-analytics.com/' + (debug ? 'debug/mp/collect' : 'mp/collect') + '?measurement_id=' + encodeURIComponent(env.GA4_MEASUREMENT_ID || 'G-CKJ8VQSLLE') + '&api_secret=' + encodeURIComponent(env.GA4_API_SECRET);
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) console.error('[ga4] Pedido ' + oc + ' HTTP ' + res.status);
      else if (debug) console.log('[ga4 debug] ' + oc + ' ' + (await res.text()).slice(0, 400));
      enviada = res.ok && !debug;   // en modo depuración Google no registra nada: la venta sigue pendiente
    }
    if (!enviada) await supabaseRpc(env, 'tienda_ga4_liberar', { p_oc: oc });
  } catch (err) {
    console.error('[ga4] Pedido ' + oc + ' falló: ' + String(err));
    if (datos) { try { await supabaseRpc(env, 'tienda_ga4_liberar', { p_oc: oc }); } catch (e) { /* se reintenta en la próxima revisión */ } }
  }
}

// Manda a GA4 el reembolso (refund) de una venta cancelada. Nunca lanza error ni toca la respuesta del panel.
async function enviarReembolsoGa4(env, r) {
  if (!env.GA4_API_SECRET) { console.error('[ga4] Falta GA4_API_SECRET: el reembolso de ' + (r && r.oc) + ' no se mandó'); return; }
  try {
    const clientId = String(r.clientId || '').trim() || await ga4ClientIdAnonimo(env, r.telefono, r.cliente);
    if (!clientId) { console.error('[ga4] Reembolso ' + r.oc + ' sin forma de identificar al cliente'); return; }
    const body = { client_id: clientId, events: [{ name: 'refund', params: { transaction_id: String(r.oc), value: Math.round((Number(r.total) || 0) * 100) / 100, currency: 'USD', engagement_time_msec: 1 } }] };
    const url = 'https://www.google-analytics.com/mp/collect?measurement_id=' + encodeURIComponent(env.GA4_MEASUREMENT_ID || 'G-CKJ8VQSLLE') + '&api_secret=' + encodeURIComponent(env.GA4_API_SECRET);
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) console.error('[ga4] Reembolso ' + r.oc + ' HTTP ' + res.status);
  } catch (err) {
    console.error('[ga4] Reembolso ' + (r && r.oc) + ' falló: ' + String(err));
  }
}

async function sincronizarVentasGa4(env) {
  try {
    const pendientes = await supabaseRpc(env, 'tienda_ga4_pendientes', {});
    for (const oc of (pendientes || []).slice(0, 50)) await enviarCompraGa4(env, oc);
  } catch (err) {
    console.error('[ga4] La revisión de ventas sin enviar falló: ' + String(err));
  }
}

/* ---------- Recordatorio por correo: pedidos pendientes por cerrar ----------
   Lunes 8:00 a.m. y viernes 4:00 p.m. (hora de Caracas = UTC-4; cada uno con un reintento una hora después, que solo actúa si el
   primero falló). Manda un correo con los pedidos sin confirmar y los confirmados sin entrega cerrada, SOLO si hay alguno.
   Se manda con Resend (secreto RESEND_API_KEY; remitente en RECORDATORIO_DESDE, por defecto recordatorio@apexnutricionve.com).
   El destinatario vive en la base (tienda.config, clave "recordatorio_para"), no en el código: este repositorio es público.
   Cada envío queda anotado en tienda.recordatorios_enviados (enviado / omitido / error) y nunca se repite el mismo día. */
// En Cloudflare el día de la semana cuenta desde 1 = domingo (no desde lunes): por eso se escribe con nombre (MON, FRI), no con número.
const RECORDATORIO_CRONS = ['0 20 * * FRI', '0 21 * * FRI'];   // el de los lunes va con LUNES_CRON
const RECORDATORIO_PANEL_URL = 'https://apexnutricionve.com/panel';

function escHtml(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function esperaLegible(ms) {
  const min = Math.max(0, Math.floor(ms / 60000));
  if (min < 60) return 'hace ' + min + ' min';
  if (min < 1440) return 'hace ' + Math.floor(min / 60) + ' h';
  const d = Math.floor(min / 1440);
  return 'hace ' + d + (d === 1 ? ' día' : ' días');
}

function armarCorreoPendientes(pend, ahoraMs, prueba) {
  const nuevos = pend.filter(function (o) { return o.stage === 'new'; });
  const entrega = pend.filter(function (o) { return o.stage !== 'new'; });
  const dinero = function (n) { return '$' + Number(n).toFixed(2).replace('.', ','); };
  const falta = function (o) { return o.stage === 'delivery' ? 'Falta indicar cómo se entregó' : 'Falta el monto del delivery'; };
  const asunto = (prueba ? '[PRUEBA] ' : '') + 'Apex: ' + (pend.length ? pend.length + (pend.length === 1 ? ' pedido pendiente' : ' pedidos pendientes') + ' por cerrar' : 'no hay pedidos pendientes');
  const tdb = 'padding:8px 10px;border-bottom:1px solid #E4DFD5';
  const tabla = function (titulo, arr, tercera) {
    if (!arr.length) return '';
    return '<h3 style="margin:22px 0 6px;font-size:16px">' + titulo + ' (' + arr.length + ')</h3>' +
      '<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr style="background:#F7F5F1;text-align:left"><th style="padding:8px 10px">Pedido</th><th style="padding:8px 10px">Cliente</th><th style="padding:8px 10px;text-align:right">Total</th><th style="padding:8px 10px">Estado</th></tr></thead><tbody>' +
      arr.map(function (o) {
        return '<tr><td style="' + tdb + ';font-weight:700">' + escHtml(o.id) + '</td><td style="' + tdb + '">' + escHtml(o.customer || '(sin nombre)') + '</td><td style="' + tdb + ';text-align:right">' + dinero(o.total) + '</td><td style="' + tdb + ';color:#514D48">' + escHtml(tercera(o)) + '</td></tr>';
      }).join('') + '</tbody></table>';
  };
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#14120F;max-width:640px">' +
    '<h2 style="margin:0 0 4px;font-size:20px">Pedidos pendientes por cerrar</h2>' +
    '<p style="margin:0 0 8px;color:#514D48">' + (pend.length ? 'Estos pedidos siguen sin cerrar en el panel.' : 'No hay pedidos pendientes. Todo está al día.') + '</p>' +
    tabla('Sin confirmar', nuevos, function (o) { return esperaLegible(ahoraMs - o.createdMs); }) +
    tabla('Confirmados, falta cerrar la entrega', entrega, function (o) { return falta(o) + ' · ' + esperaLegible(ahoraMs - o.createdMs); }) +
    '<p style="margin:24px 0"><a href="' + RECORDATORIO_PANEL_URL + '" style="background:#14120F;color:#fff;padding:12px 20px;text-decoration:none;font-weight:700">Abrir el panel de pedidos</a></p>' +
    '<p style="font-size:12px;color:#726E67">Este recordatorio se envía los lunes y los viernes, solo si hay pedidos pendientes.</p></div>';
  const lineas = function (arr, tercera) { return arr.map(function (o) { return '- ' + o.id + ' · ' + (o.customer || '(sin nombre)') + ' · ' + dinero(o.total) + ' · ' + tercera(o); }).join('\n'); };
  const text = 'Pedidos pendientes por cerrar\n\n' +
    (nuevos.length ? 'SIN CONFIRMAR (' + nuevos.length + ')\n' + lineas(nuevos, function (o) { return esperaLegible(ahoraMs - o.createdMs); }) + '\n\n' : '') +
    (entrega.length ? 'CONFIRMADOS, FALTA CERRAR LA ENTREGA (' + entrega.length + ')\n' + lineas(entrega, function (o) { return falta(o) + ' · ' + esperaLegible(ahoraMs - o.createdMs); }) + '\n\n' : '') +
    (pend.length ? '' : 'No hay pedidos pendientes. Todo está al día.\n\n') + 'Panel: ' + RECORDATORIO_PANEL_URL;
  return { subject: asunto, html: html, text: text };
}

// prueba = true: manda el correo ya mismo aunque no haya pendientes, con "[PRUEBA]" en el asunto (botón del panel).
async function enviarRecordatorioPedidos(env, prueba) {
  if (!usaSupabase(env)) return { estado: 'omitido', detalle: 'Supabase apagado' };
  const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' });
  const clave = prueba ? 'prueba:' + Date.now() : 'rec:' + hoy;
  try {
    if (!(await supabaseRpc(env, 'tienda_recordatorio_iniciar', { p_clave: clave, p_tipo: prueba ? 'prueba' : 'semanal' }))) return { estado: 'omitido', detalle: 'ya se envió hoy' };
    let estado = 'error', pendientes = null, detalle = '';
    try {
      if (!env.RESEND_API_KEY) {
        detalle = 'Falta RESEND_API_KEY';
      } else {
        const lista = await supabaseRpc(env, 'tienda_panel_listar', {});
        const pend = (lista.orders || []).filter(function (o) { return o.stage !== 'done'; }).sort(function (a, b) { return a.createdMs - b.createdMs; });
        pendientes = pend.length;
        if (!pend.length && !prueba) {
          estado = 'omitido'; detalle = 'sin pendientes';
        } else {
          const para = String(await supabaseRpc(env, 'tienda_recordatorio_destino', {}) || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          if (!para.length) throw new Error('No hay destinatario guardado');
          const correo = armarCorreoPendientes(pend, lista.now, prueba);
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from: env.RECORDATORIO_DESDE || 'Apex Nutrición <recordatorio@apexnutricionve.com>', to: para, subject: correo.subject, html: correo.html, text: correo.text })
          });
          if (res.ok) { estado = 'enviado'; detalle = 'ok'; } else { detalle = 'Resend HTTP ' + res.status + ' ' + (await res.text()).slice(0, 150); }
        }
      }
    } catch (err) {
      detalle = String(err).slice(0, 200);
    }
    await supabaseRpc(env, 'tienda_recordatorio_cerrar', { p_clave: clave, p_estado: estado, p_pendientes: pendientes, p_detalle: detalle });
    if (estado === 'error') console.error('[recordatorio] ' + detalle);
    return { estado: estado, pendientes: pendientes, detalle: detalle };
  } catch (err) {
    console.error('[recordatorio] falló: ' + String(err));
    return { estado: 'error', detalle: String(err).slice(0, 200) };
  }
}

/* ---------- Vigilancia de Black Friday 2026 (23 al 29 de nov) ----------
   Cada hora (el mismo cron de GA4) revisa los pedidos nuevos con productos de la oferta y manda un correo a los mismos
   destinatarios del recordatorio: 1) cuando entra el PRIMER pedido con algún producto de Black Friday (diga si los precios
   quedaron bien o no); 2) cuando un pedido posterior trae un precio que no cuadra. Solo lee: nunca cambia pedidos.
   El correo no lleva nombres ni teléfonos, solo número de pedido, productos y montos. Cada aviso se anota en
   tienda.recordatorios_enviados con clave "bf:..." (tipo "semanal") y no se repite. Los precios esperados son los de app.js
   (BF_RATE = 0.25): proteína chocolate 600 g $24,00; Skratch bolsa 440 g $26,66; hidratante $1,2075 por sobre con 24 o más. */
const BF_PEDIDOS_DESDE_MS = Date.parse('2026-11-23T04:00:00Z');   // 23 nov 00:00, Caracas
const BF_PEDIDOS_HASTA_MS = Date.parse('2026-11-30T04:00:00Z');   // fin del 29 nov, Caracas
const BF_VIGILAR_HASTA_MS = Date.parse('2026-12-02T04:00:00Z');   // deja de consultar pasado el 1 de dic

function bfUsd(n) { return '$' + Number(n).toFixed(2).replace('.', ','); }

// Devuelve { hayBf, ok, lineas: [{ texto, ok }] } para un pedido del panel (o.items: { product, brand, qty, price }).
function bfRevisarPedido(o) {
  const items = o.items || [];
  const lineas = [];
  const sobres = items.filter(function (i) { return /hidratante/i.test(i.product) && !/300\s*g/i.test(i.product) && Number(i.price) < 10; });
  const sobresTotal = sobres.reduce(function (a, i) { return a + Number(i.qty); }, 0);
  const revisa = function (i, nombre, esperado, tol) {
    const real = Number(i.price);
    const ok = Math.abs(real - esperado) <= tol;
    lineas.push({ ok: ok, texto: nombre + ' × ' + i.qty + ': ' + (ok ? 'precio ' + bfUsd(real) + ' (con 25% OFF)' : 'precio ' + real.toFixed(4).replace('.', ',') + ', se esperaba ' + esperado.toFixed(4).replace('.', ',') + ' (25% OFF)') });
  };
  items.forEach(function (i) {
    const nombre = String(i.product || '');
    if (/prote[ií]na en polvo chocolate/i.test(nombre) && !/sobre/i.test(nombre) && (/600\s*g/i.test(nombre) || Number(i.price) >= 20)) revisa(i, 'Proteína chocolate 600 g', 24, 0.01);
    else if (/skratch/i.test(nombre + ' ' + (i.brand || '')) && /bolsa/i.test(nombre) && /440/.test(nombre)) revisa(i, nombre.replace(/Sport Hydration Drink Mix\s*/i, 'Skratch bolsa ').replace(/\s*—.*$/, ''), 26.6625, 0.01);
    else if (sobresTotal >= 24 && sobres.indexOf(i) !== -1) revisa(i, nombre.replace(/\s*Going$/i, '') + ' (caja de ' + sobresTotal + ')', 38.64 / 24 * 0.75, 0.005);
  });
  return { hayBf: lineas.length > 0, ok: lineas.every(function (l) { return l.ok; }), lineas: lineas };
}

function bfArmarCorreo(o, rev, primero) {
  const estado = rev.ok ? 'todo bien' : 'REVISAR PRECIOS';
  const asunto = 'Black Friday: ' + (primero ? 'primer pedido con oferta' : 'pedido con precio distinto') + ' (' + o.id + ') — ' + estado;
  const fecha = new Date(o.createdMs).toLocaleString('es-VE', { timeZone: 'America/Caracas', dateStyle: 'medium', timeStyle: 'short' });
  const filas = rev.lineas.map(function (l) { return '<li style="margin:4px 0;color:' + (l.ok ? '#14120F' : '#B3261E') + '">' + (l.ok ? '✓ ' : '✗ ') + escHtml(l.texto) + '</li>'; }).join('');
  const html = '<div style="font-family:Arial,Helvetica,sans-serif;color:#14120F;max-width:640px">' +
    '<h2 style="margin:0 0 4px;font-size:20px">' + (primero ? 'Entró el primer pedido con Black Friday' : 'Un pedido de Black Friday trae un precio distinto') + '</h2>' +
    '<p style="margin:0 0 10px;color:#514D48">Pedido <strong>' + escHtml(o.id) + '</strong> · ' + escHtml(fecha) + ' (hora de Caracas) · total de productos ' + bfUsd(o.total) + '</p>' +
    '<p style="margin:0 0 6px;font-weight:700">' + (rev.ok ? 'Los precios de la oferta quedaron como deben.' : 'Algún precio de la oferta no coincide con lo esperado.') + '</p>' +
    '<ul style="padding-left:18px;margin:0 0 14px;font-size:14px">' + filas + '</ul>' +
    '<p style="margin:0 0 14px;font-size:14px;color:#514D48">Cuando lo confirmes en el panel, la venta pasa a GA4 sola (en menos de una hora).</p>' +
    '<p style="margin:18px 0"><a href="' + RECORDATORIO_PANEL_URL + '" style="background:#14120F;color:#fff;padding:12px 20px;text-decoration:none;font-weight:700">Abrir el panel de pedidos</a></p>' +
    '<p style="font-size:12px;color:#726E67">Aviso automático de Black Friday (23 al 29 de nov). Solo lee los pedidos; no cambia nada.</p></div>';
  const text = asunto + '\n\nPedido ' + o.id + ' · ' + fecha + ' · total de productos ' + bfUsd(o.total) + '\n' +
    rev.lineas.map(function (l) { return (l.ok ? '[ok] ' : '[REVISAR] ') + l.texto; }).join('\n') + '\n\nPanel: ' + RECORDATORIO_PANEL_URL;
  return { subject: asunto, html: html, text: text };
}

async function bfEnviarAviso(env, clave, correo) {
  if (!(await supabaseRpc(env, 'tienda_recordatorio_iniciar', { p_clave: clave, p_tipo: 'semanal' }))) return;
  let estado = 'error', detalle = '';
  try {
    if (!env.RESEND_API_KEY) throw new Error('Falta RESEND_API_KEY');
    const para = String(await supabaseRpc(env, 'tienda_recordatorio_destino', {}) || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
    if (!para.length) throw new Error('No hay destinatario guardado');
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.RECORDATORIO_DESDE || 'Apex Nutrición <recordatorio@apexnutricionve.com>', to: para, subject: correo.subject, html: correo.html, text: correo.text })
    });
    if (res.ok) { estado = 'enviado'; detalle = 'ok'; } else { detalle = 'Resend HTTP ' + res.status + ' ' + (await res.text()).slice(0, 150); }
  } catch (err) {
    detalle = String(err).slice(0, 200);
  }
  await supabaseRpc(env, 'tienda_recordatorio_cerrar', { p_clave: clave, p_estado: estado, p_pendientes: null, p_detalle: detalle });
  if (estado === 'error') console.error('[black-friday] ' + detalle);
}

async function vigilarBlackFriday(env) {
  const ahora = Date.now();
  if (ahora < BF_PEDIDOS_DESDE_MS || ahora > BF_VIGILAR_HASTA_MS) return;
  try {
    const lista = await supabaseRpc(env, 'tienda_panel_listar', {});
    const pedidos = (lista.orders || []).filter(function (o) { return o.createdMs >= BF_PEDIDOS_DESDE_MS && o.createdMs < BF_PEDIDOS_HASTA_MS; })
      .sort(function (a, b) { return a.createdMs - b.createdMs; });
    let primeroId = null;
    for (const o of pedidos) {
      const rev = bfRevisarPedido(o);
      if (!rev.hayBf) continue;
      if (primeroId === null) {
        primeroId = o.id;
        await bfEnviarAviso(env, 'bf:primero', bfArmarCorreo(o, rev, true));
      } else if (!rev.ok) {
        await bfEnviarAviso(env, 'bf:alerta:' + o.id, bfArmarCorreo(o, rev, false));
      }
    }
  } catch (err) {
    console.error('[black-friday] La revisión falló: ' + String(err));
  }
}

/* ---------- Pedidos relacionados ----------
   Un cliente cancela (o repite) un pedido y hace otro enseguida: la base enlaza cada pedido cancelado con el pedido del mismo cliente
   (mismo teléfono, o nombre y productos parecidos, en un rango de 72 horas) y lo guarda en tienda.pedido_relacion. Corre cada hora
   y al cancelar; es idempotente. Nunca lanza error. */
async function relacionarPedidos(env) {
  try {
    if (!usaSupabase(env)) return;
    const r = await supabaseRpc(env, 'tienda_relacionar_pedidos', {});
    if (!r || r.ok !== true) console.error('[pedidos] No se pudieron relacionar: ' + JSON.stringify(r).slice(0, 160));
  } catch (err) {
    console.error('[pedidos] Relacionar pedidos: ' + String(err));
  }
}

/* ---------- Panel de pedidos (panel.html) ----------
   La persona que recibe los pedidos entra con un código compartido y ve los pedidos por etapa. Este Worker es el único
   que habla con Supabase (con SUPABASE_RPC_TOKEN); el navegador nunca ve esas claves.
   Variable del Worker (secreta): PANEL_CODE (el código que se escribe para entrar). Sin ella el panel responde 503 y no se expone nada.
   Sesión: cookie firmada (HMAC con el propio código) que dura 14 días. Si se cambia PANEL_CODE, todas las
   sesiones abiertas dejan de valer. Intentos de entrada: los limita guardPublicApi (5 por minuto por IP). */
const PANEL_COOKIE = 'apex_panel';
const PANEL_SESSION_SECONDS = 14 * 24 * 3600;
const PANEL_ACTIONS = ['completed', 'canceled', 'pickup', 'delivery', 'delivery_price', 'confirm_delivery'];
const PANEL_LIST_CACHE_MS = 4000;   // varias pantallas abiertas comparten la misma lectura de la base
let panelListCache = null;          // { t, orders }

function panelJson(body, status) {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Robots-Tag', 'noindex');
  return res;
}

async function hmacBase64Url(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
  let bin = '';
  for (let i = 0; i < sig.length; i++) bin += String.fromCharCode(sig[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Compara dos textos sin que el tiempo delate en qué letra difieren (se comparan sus firmas).
async function safeEqual(a, b) {
  const pair = await Promise.all([hmacBase64Url('apex-panel-compare', String(a)), hmacBase64Url('apex-panel-compare', String(b))]);
  let diff = pair[0].length ^ pair[1].length;
  for (let i = 0; i < pair[0].length && i < pair[1].length; i++) diff |= pair[0].charCodeAt(i) ^ pair[1].charCodeAt(i);
  return diff === 0;
}

async function panelMakeToken(env) {
  const exp = Math.floor(Date.now() / 1000) + PANEL_SESSION_SECONDS;
  return exp + '.' + await hmacBase64Url(env.PANEL_CODE + '|apex-panel-session', String(exp));
}

async function panelIsAuthed(request, env) {
  const match = (request.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + PANEL_COOKIE + '=([^;]+)'));
  if (!match) return false;
  const parts = match[1].split('.');
  if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !parts[1]) return false;
  if (Number(parts[0]) < Date.now() / 1000) return false;
  return safeEqual(parts[1], await hmacBase64Url(env.PANEL_CODE + '|apex-panel-session', parts[0]));
}

function panelCookie(value, maxAge) {
  return PANEL_COOKIE + '=' + value + '; Path=/api/panel; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict';
}

async function handlePanel(request, env, url, ctx) {
  if (!env.PANEL_CODE || !usaSupabase(env)) {
    console.error('[panel] Faltan PANEL_CODE o la configuración de Supabase en las variables del Worker');
    return panelJson({ ok: false, error: 'Panel not configured' }, 503);
  }
  const route = url.pathname.slice('/api/panel/'.length);

  if (route === 'login') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.ORDER_LIMITER, 'panel-login');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let code = '';
    try {
      const body = await readJsonBody(request);
      code = body.payload && typeof body.payload.code === 'string' ? body.payload.code : '';
    } catch (err) { /* código vacío: falla abajo */ }
    if (!code || code.length > 200 || !(await safeEqual(code, env.PANEL_CODE))) {
      console.error('[panel] Código incorrecto desde ' + clientIp(request));
      return panelJson({ ok: false, error: 'Unauthorized' }, 401);
    }
    const res = panelJson({ ok: true });
    res.headers.append('Set-Cookie', panelCookie(await panelMakeToken(env), PANEL_SESSION_SECONDS));
    return res;
  }

  if (route === 'logout') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const res = panelJson({ ok: true });
    res.headers.append('Set-Cookie', panelCookie('', 0));
    return res;
  }

  if (!(await panelIsAuthed(request, env))) return panelJson({ ok: false, error: 'Unauthorized' }, 401);

  if (route === 'orders') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    if (panelListCache && Date.now() - panelListCache.t < PANEL_LIST_CACHE_MS) {
      return panelJson({ ok: true, now: Date.now(), orders: panelListCache.orders });
    }
    let result;
    try { result = await supabaseRpc(env, 'tienda_panel_listar', {}); } catch (err) { console.error('[panel] Supabase (listar): ' + String(err)); result = { ok: false, error: 'No se pudo leer los pedidos' }; }
    if (!result || result.ok !== true || !Array.isArray(result.orders)) {
      console.error('[panel] No se pudo leer los pedidos: ' + (result && result.error));
      return panelJson({ ok: false, error: 'No se pudo leer los pedidos. Intenta otra vez.' }, 502);
    }
    panelListCache = { t: Date.now(), orders: result.orders };
    return panelJson({ ok: true, now: Date.now(), orders: result.orders });
  }

  // Tablero de ventas: totales, por día, por producto y marca, y comparación con otro periodo. Solo lectura.
  if (route === 'ventas') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const q = url.searchParams;
    const fecha = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null; };
    const hasta = fecha(q.get('hasta'));
    if (!hasta) return panelJson({ ok: false, error: 'Falta la fecha final.' }, 400);
    let r;
    try {
      r = await supabaseRpc(env, 'tienda_dashboard_ventas', { p_desde: fecha(q.get('desde')), p_hasta: hasta, p_cdesde: fecha(q.get('cdesde')), p_chasta: fecha(q.get('chasta')) });
    } catch (err) {
      console.error('[panel] Supabase (ventas): ' + String(err));
      return panelJson({ ok: false, error: 'No se pudieron leer las ventas. Intenta otra vez.' }, 502);
    }
    if (!r || r.ok !== true) return panelJson({ ok: false, error: (r && r.error) || 'No se pudieron leer las ventas.' }, 400);
    return panelJson(r);
  }

  if (route === 'recordatorio-prueba') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'panel-recordatorio-prueba');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    const r = await enviarRecordatorioPedidos(env, true);
    return panelJson({ ok: r.estado === 'enviado', estado: r.estado, pendientes: r.pendientes === undefined ? null : r.pendientes, error: r.estado === 'enviado' ? undefined : (r.detalle || 'No se pudo enviar') }, r.estado === 'enviado' ? 200 : 502);
  }

  if (route === 'action') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'panel-action');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let body;
    try { body = (await readJsonBody(request)).payload; } catch (err) { return panelJson({ ok: false, error: 'Bad JSON' }, 400); }
    const orderId = body && typeof body.orderId === 'string' ? body.orderId : '';
    const action = body && body.action;
    const value = body && typeof body.value === 'string' ? body.value.trim() : null;
    if (!/^\d{1,8}$/.test(orderId)) return panelJson({ ok: false, error: 'Número de pedido inválido' }, 400);
    if (PANEL_ACTIONS.indexOf(action) === -1) return panelJson({ ok: false, error: 'Acción no permitida' }, 400);
    if (action === 'delivery_price' && (!value || value.length > 80)) return panelJson({ ok: false, error: 'Escribe el monto del delivery (o una nota corta).' }, 400);
    // Confirmar + registrar la entrega en un solo paso: tipo (delivery / pickup), quién paga y monto.
    // También sirve para cerrar la entrega de un pedido que ya estaba confirmado pero sin entrega.
    if (action === 'confirm_delivery') {
      const tipo = body && body.tipo;
      const paga = body && body.paga;
      if (tipo !== 'delivery' && tipo !== 'pickup') return panelJson({ ok: false, error: 'Elige Delivery o Pick up.' }, 400);
      if (tipo === 'delivery' && paga !== 'Cliente' && paga !== 'Tienda') return panelJson({ ok: false, error: 'Elige quién paga el delivery.' }, 400);
      if (tipo === 'delivery' && (!value || value.length > 80)) return panelJson({ ok: false, error: 'Escribe el monto del delivery (o una nota corta).' }, 400);
      panelListCache = null;
      let conf;
      try { conf = await supabaseRpc(env, 'tienda_panel_accion', { p_oc: orderId, p_accion: 'completed', p_valor: null }); }
      catch (err) { console.error('[panel] Supabase (confirmar): ' + String(err)); conf = { ok: false, error: 'No se pudo guardar. Intenta otra vez.' }; }
      if (!conf || conf.ok !== true) { panelListCache = null; return panelJson({ ok: false, error: (conf && conf.error) || 'No se pudo guardar. Intenta otra vez.' }, 400); }
      // Pedido confirmado = venta: se manda a GA4 en segundo plano (un fallo no afecta al panel).
      if (conf.enviar_ga4) {
        const envio = enviarCompraGa4(env, orderId);
        if (ctx && ctx.waitUntil) ctx.waitUntil(envio); else await envio;
      }
      let r;
      try { r = await supabaseRpc(env, 'tienda_panel_editar_entrega', { p_oc: orderId, p_tipo: tipo, p_paga: tipo === 'delivery' ? paga : null, p_valor: tipo === 'delivery' ? value : null }); }
      catch (err) { console.error('[panel] Supabase (entrega): ' + String(err)); r = { ok: false, error: 'No se pudo guardar la entrega.' }; }
      panelListCache = null;
      // Si la entrega falló, el pedido ya quedó confirmado y sigue en la lista pidiendo la entrega.
      if (!r || r.ok !== true) return panelJson({ ok: false, error: 'El pedido quedó confirmado, pero falta guardar la entrega: ' + ((r && r.error) || 'intenta otra vez.') }, 400);
      return panelJson({ ok: true });
    }
    panelListCache = null;
    let result;
    try {
      result = await supabaseRpc(env, 'tienda_panel_accion', { p_oc: orderId, p_accion: action, p_valor: action === 'delivery_price' ? value : null });
    } catch (err) {
      console.error('[panel] Supabase (acción ' + action + '): ' + String(err));
      result = { ok: false, error: 'No se pudo guardar. Intenta otra vez.' };
    }
    // Pedido confirmado = venta: se manda a GA4 (en segundo plano; un fallo no afecta al panel).
    if (result && result.ok === true && action === 'completed' && result.enviar_ga4) {
      const envio = enviarCompraGa4(env, orderId);
      if (ctx && ctx.waitUntil) ctx.waitUntil(envio); else await envio;
    }
    // Cancelar un pedido que ya era venta: GA4 recibe el reembolso para dejar de contarla.
    if (result && result.ok === true && action === 'canceled' && result.reembolso) {
      const rem = enviarReembolsoGa4(env, result.reembolso);
      if (ctx && ctx.waitUntil) ctx.waitUntil(rem); else await rem;
    }
    // Un pedido cancelado se enlaza enseguida con otro del mismo cliente (si lo hay), en segundo plano.
    if (result && result.ok === true && action === 'canceled') {
      const rel = relacionarPedidos(env);
      if (ctx && ctx.waitUntil) ctx.waitUntil(rel);
    }
    panelListCache = null;
    if (!result || result.ok !== true) {
      console.error('[panel] Acción ' + action + ' en ' + orderId + ' falló: ' + (result && result.error));
      return panelJson({ ok: false, error: (result && result.error) || 'No se pudo guardar. Intenta otra vez.' }, 400);
    }
    return panelJson({ ok: true });
  }

  return panelJson({ ok: false, error: 'Not found' }, 404);
}

/* ---------- /api/promos: descuentos con fecha, leídos de la hoja de Google ----------
   La hoja "APEX - Cargar descuentos" (pestaña DESCUENTOS) se publica como CSV (Archivo > Compartir > Publicar en la web) y su
   dirección va en la variable PROMOS_CSV_URL (wrangler.jsonc). Solo se aceptan las filas con ESTADO = LISTO. El sitio (app.js) usa
   esta respuesta para calcular los descuentos del carrito, las etiquetas y la barra de anuncio. Sin la variable o con la hoja
   caída responde error y el sitio usa su última copia guardada. Solo lectura: nunca escribe nada. Sin datos de clientes. */
const PROMOS_CACHE_MS = 5 * 60 * 1000;
let promosCache = null;   // { t, promos }

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; } }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function promoFechaIso(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function promosDesdeCsv(text) {
  const rows = parseCsv(text);
  const start = rows.findIndex(function (r) { return /^1\.\s*Promoci/i.test(String(r[0] || '').trim()); });
  if (start < 0) throw new Error('No se encontró el encabezado de la hoja');
  const promos = [];
  const descartadas = [];
  rows.slice(start + 1).forEach(function (r) {
    if (!String(r[0] || '').trim()) return;
    if (String(r[7] || '').trim() !== 'LISTO') { descartadas.push(String(r[0]).trim() + ' / ' + String(r[1] || '').trim()); return; }
    const rate = Number(String(r[2] || '').replace('%', '').replace(',', '.').trim()) / 100;
    const desde = promoFechaIso(r[3]);
    const hasta = promoFechaIso(r[4]);
    const min = Math.max(1, Math.floor(Number(String(r[5] || '1').trim()) || 1));
    if (!(rate > 0 && rate <= 0.9) || !desde || !hasta || desde > hasta) { descartadas.push(String(r[0]).trim() + ' / ' + String(r[1] || '').trim()); return; }
    promos.push({
      nombre: String(r[0]).trim().slice(0, 60),
      producto: String(r[1] || '').trim().slice(0, 120),
      rate: Math.round(rate * 10000) / 10000,
      desde: desde,
      hasta: hasta,
      min: min,
      base: min > 1 ? 'caja' : 'normal'   // con caja (12, 24...) el % se calcula sobre el precio de la caja; con 1 unidad, sobre el normal
    });
  });
  return { promos: promos, descartadas: descartadas.length };
}

async function handlePromos(request, env) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (request.method !== 'GET') return new Response(JSON.stringify({ ok: false, error: 'Method not allowed' }), { status: 405, headers: headers });
  if (!env.PROMOS_CSV_URL) {
    headers['Cache-Control'] = 'no-store';
    return new Response(JSON.stringify({ ok: false, error: 'La hoja de descuentos todavía no está publicada' }), { status: 503, headers: headers });
  }
  if (promosCache && Date.now() - promosCache.t < PROMOS_CACHE_MS) {
    headers['Cache-Control'] = 'public, max-age=60';
    return new Response(JSON.stringify({ ok: true, promos: promosCache.promos, descartadas: promosCache.descartadas }), { headers: headers });
  }
  try {
    const ctl = new AbortController();
    const timer = setTimeout(function () { ctl.abort(); }, 8000);
    let res;
    try { res = await fetch(env.PROMOS_CSV_URL, { signal: ctl.signal, redirect: 'follow' }); } finally { clearTimeout(timer); }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const parsed = promosDesdeCsv(await res.text());
    // Black Friday se quitó (2026-11-28, pedido del dueño): sus filas en la hoja ya no se muestran ni se aplican.
    parsed.promos = parsed.promos.filter(function (pr) { return pr.nombre !== 'Black Friday'; });
    promosCache = { t: Date.now(), promos: parsed.promos, descartadas: parsed.descartadas };
    headers['Cache-Control'] = 'public, max-age=60';
    return new Response(JSON.stringify({ ok: true, promos: parsed.promos, descartadas: parsed.descartadas }), { headers: headers });
  } catch (err) {
    console.error('[promos] ' + String(err));
    // Si la hoja falla pero hay una copia anterior en memoria, se entrega esa.
    if (promosCache) {
      headers['Cache-Control'] = 'no-store';
      return new Response(JSON.stringify({ ok: true, promos: promosCache.promos, descartadas: promosCache.descartadas, vieja: true }), { headers: headers });
    }
    headers['Cache-Control'] = 'no-store';
    return new Response(JSON.stringify({ ok: false, error: 'No se pudo leer la hoja de descuentos' }), { status: 502, headers: headers });
  }
}


/* ---------- Panel de marketing (marketing.html) ----------
   Portal para el equipo de marketing: solo tráfico del sitio (Google Analytics vía Windsor). NO muestra ni guarda ventas,
   ingresos ni datos de dinero de la empresa, y su código (MARKETING_CODE) es distinto al del panel de pedidos: con él no se
   puede abrir /api/panel/*. Variables del Worker (secretas): MARKETING_CODE (código de entrada) y WINDSOR_API_KEY (lectura de GA4).
   Los datos se copian a Supabase (esquema `marketing`) cada 6 horas y con el botón "Actualizar ahora". */
const MKT_COOKIE = 'apex_marketing';
const MKT_SESSION_SECONDS = 14 * 24 * 3600;
const MKT_HORAS_SYNC = [0, 6, 12, 18];   // hora UTC en que la revisión horaria también copia los datos de Windsor
const MKT_GA4_BASE = 'https://connectors.windsor.ai/googleanalytics4';

async function mktMakeToken(env) {
  const exp = Math.floor(Date.now() / 1000) + MKT_SESSION_SECONDS;
  return exp + '.' + await hmacBase64Url(env.MARKETING_CODE + '|apex-marketing-session', String(exp));
}

async function mktIsAuthed(request, env) {
  const match = (request.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + MKT_COOKIE + '=([^;]+)'));
  if (!match) return false;
  const parts = match[1].split('.');
  if (parts.length !== 2 || !/^\d+$/.test(parts[0]) || !parts[1]) return false;
  if (Number(parts[0]) < Date.now() / 1000) return false;
  return safeEqual(parts[1], await hmacBase64Url(env.MARKETING_CODE + '|apex-marketing-session', parts[0]));
}

function mktCookie(value, maxAge) {
  return MKT_COOKIE + '=' + value + '; Path=/api/marketing; Max-Age=' + maxAge + '; HttpOnly; Secure; SameSite=Strict';
}

function ymd(d) { return d.toISOString().slice(0, 10); }

// La llave de Windsor tal como quedó guardada en Cloudflare, ya limpia: sin espacios ni saltos de línea, y si pegaron la URL completa o
// "api_key=..." se queda solo con el valor. (Una llave con un espacio o un salto de línea al final es la causa más común de "API key inválida".)
function windsorKey(env) {
  let k = String(env.WINDSOR_API_KEY || '').trim();
  const m = k.match(/api_key=([^&\s"']+)/);
  if (m) k = m[1];
  return k.replace(/^["']+|["']+$/g, '').trim();
}

// Pide una tabla a Windsor (GA4). Devuelve la lista de filas o lanza error (con el motivo que dé Windsor).
async function windsorGa4(env, campos, desde, hasta, espera) {
  const ctl = new AbortController();
  const timer = setTimeout(function () { ctl.abort(); }, espera || 25000);
  try {
    const u = MKT_GA4_BASE + '?api_key=' + encodeURIComponent(windsorKey(env)) + '&fields=' + campos.join(',') + '&date_from=' + desde + '&date_to=' + hasta;
    const res = await fetch(u, { signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) {
      const pista = /api key/i.test(text) ? ' [llave: ' + windsorKey(env).length + ' caracteres]' : '';
      throw new Error('Windsor HTTP ' + res.status + ' ' + text.replace(/api_key=[^&"\s]+/g, 'api_key=***').slice(0, 120) + pista);
    }
    const body = text ? JSON.parse(text) : {};
    return Array.isArray(body) ? body : (body && Array.isArray(body.data) ? body.data : []);
  } finally {
    clearTimeout(timer);
  }
}

// Pide un rango largo en tramos de 30 días (Windsor responde más rápido y sin topes de filas).
async function windsorGa4Tramos(env, campos, desde, hasta) {
  const filas = [];
  let ini = new Date(desde + 'T00:00:00Z');
  const fin = new Date(hasta + 'T00:00:00Z');
  while (ini <= fin) {
    const fTramo = new Date(Math.min(ini.getTime() + 29 * 86400000, fin.getTime()));
    const rows = await windsorGa4(env, campos, ymd(ini), ymd(fTramo));
    for (let i = 0; i < rows.length; i++) filas.push(rows[i]);
    ini = new Date(fTramo.getTime() + 86400000);
  }
  return filas;
}

const num = function (v) { const n = Number(v); return isFinite(n) ? n : 0; };

// Cada tabla: campos que se piden a Windsor y cómo se pasan a las columnas de Supabase. Nunca se piden compras ni ingresos.
const MKT_TABLAS = {
  dia: { campos: ['date', 'sessions', 'totalusers', 'newusers', 'screen_page_views', 'engaged_sessions', 'average_session_duration', 'add_to_carts', 'checkouts'],
    fila: function (r) { return { dia: r.date, sesiones: num(r.sessions), usuarios: num(r.totalusers), nuevos: num(r.newusers), paginas_vistas: num(r.screen_page_views), sesiones_activas: num(r.engaged_sessions), duracion_prom: Math.round(num(r.average_session_duration) * 100) / 100, add_carrito: num(r.add_to_carts), inicia_compra: num(r.checkouts) }; } },
  fuente: { campos: ['date', 'source', 'medium', 'sessions', 'totalusers'],
    fila: function (r) { return { dia: r.date, fuente: r.source, medio: r.medium, sesiones: num(r.sessions), usuarios: num(r.totalusers) }; } },
  dispositivo: { campos: ['date', 'devicecategory', 'sessions', 'totalusers'],
    fila: function (r) { return { dia: r.date, dispositivo: r.devicecategory, sesiones: num(r.sessions), usuarios: num(r.totalusers) }; } },
  pagina: { campos: ['date', 'page_path', 'screen_page_views', 'totalusers'], filtro: function (r) { return !!r.page_path; },
    fila: function (r) { return { dia: r.date, ruta: r.page_path, vistas: num(r.screen_page_views), usuarios: num(r.totalusers) }; } },
  ciudad: { campos: ['date', 'country', 'city', 'sessions'],
    fila: function (r) { return { dia: r.date, pais: r.country, ciudad: r.city, sesiones: num(r.sessions) }; } }
};

// ¿Faltan datos de los últimos 90 días? Si la última carga falló hace menos de 3 horas no insiste (evita repetir cada hora).
async function marketingNecesitaHistorial(env, ahora) {
  try {
    const r = await supabaseRpc(env, 'marketing_leer', { p_desde: ymd(new Date(ahora.getTime() - 89 * 86400000)), p_hasta: ymd(ahora) });
    if (!r || r.ok !== true) return false;
    const u = r.ultima_sync;
    if (u && u.fin && u.estado !== 'ok' && Date.now() - new Date(u.fin).getTime() < 3 * 3600 * 1000) return false;
    const completo = r.actual && r.actual.dias_con_datos >= 60 && r.fuentes.length && r.dispositivos.length && r.paginas.length && r.ciudades.length;
    return !completo;
  } catch (err) {
    return false;
  }
}

// Copia a Supabase los últimos `dias` días de Google Analytics. Sin `forzar`, solo corre en las horas de MKT_HORAS_SYNC.
// Cada tabla va por separado: si una falla, las demás se guardan igual y el motivo queda en el registro. Devuelve { ok, filas, error }.
async function sincronizarMarketing(env, forzar, dias) {
  try {
    if (!env.WINDSOR_API_KEY || !usaSupabase(env)) return { ok: false, error: 'Falta WINDSOR_API_KEY o Supabase' };
    const ahora = new Date();
    // Si todavía falta historial (primera vez o una tabla vacía), la revisión horaria lo trae sola: nadie tiene que pulsar nada.
    const historial = !forzar && await marketingNecesitaHistorial(env, ahora);
    if (!forzar && !historial && (MKT_HORAS_SYNC.indexOf(ahora.getUTCHours()) === -1 || ahora.getUTCMinutes() > 30)) return { ok: true, omitido: true };
    const n = historial ? 90 : Math.max(1, Math.min(90, Math.floor(num(dias)) || 3));
    const hasta = ymd(ahora);
    const desde = ymd(new Date(ahora.getTime() - (n - 1) * 86400000));
    let total = 0;
    const fallos = [];
    for (const nombre of Object.keys(MKT_TABLAS)) {
      const t = MKT_TABLAS[nombre];
      try {
        let rows = await windsorGa4Tramos(env, t.campos, desde, hasta);
        if (t.filtro) rows = rows.filter(t.filtro);
        const filas = rows.map(t.fila);
        for (let i = 0; i < filas.length; i += 500) {
          const r = await supabaseRpc(env, 'marketing_guardar', { p_tabla: nombre, p_filas: filas.slice(i, i + 500) });
          if (!r || r.ok !== true) throw new Error('No se guardó: ' + (r && r.error));
          total += filas.slice(i, i + 500).length;
        }
      } catch (err) {
        console.error('[marketing] ' + nombre + ': ' + String(err));
        fallos.push(nombre + ' (' + String(err).replace(/^Error: /, '').slice(0, 140) + ')');
      }
    }
    await supabaseRpc(env, 'marketing_registrar_sync', { p_estado: fallos.length ? (total ? 'parcial' : 'error') : 'ok', p_filas: total, p_detalle: fallos.length ? 'Fallaron: ' + fallos.join('; ') : desde + ' a ' + hasta });
    if (!total) {
      const llave = fallos.length && fallos.every(function (f) { return /api key/i.test(f); });
      return { ok: false, error: llave ? 'Windsor no aceptó la llave. Hay que volver a copiarla en el secreto WINDSOR_API_KEY de Cloudflare.' : 'No se pudo traer los datos de Google Analytics.' };
    }
    return { ok: true, filas: total, fallos: fallos.length };
  } catch (err) {
    console.error('[marketing] Sincronización: ' + String(err));
    try { await supabaseRpc(env, 'marketing_registrar_sync', { p_estado: 'error', p_filas: 0, p_detalle: String(err).slice(0, 300) }); } catch (e2) { /* sin registro */ }
    return { ok: false, error: 'No se pudo traer los datos de Google Analytics.' };
  }
}

/* ---------- Instagram de Apex (panel de marketing) ----------
   Los datos llegan con la lectura semanal de los lunes (esquema redes_sociales; un trigger los copia a marketing.ig_perfil / ig_post).
   Ya no se usa Apify ni ninguna llamada automática a Instagram. */
const IG_USUARIO = 'apexnutricionve';

/* Secciones Productos y App: se piden a Windsor (GA4) en el momento, sin pasar por Supabase, y se guardan 30 minutos en la caché de Cloudflare.
   Igual que el resto del portal: nunca se piden compras ni ingresos. */
async function ga4EnVivo(env, q, nombre, armar) {
  const fecha = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') && !isNaN(Date.parse(v)) ? v : null; };
  const desde = fecha(q.get('desde')), hasta = fecha(q.get('hasta'));
  if (!desde || !hasta || hasta < desde) return panelJson({ ok: false, error: 'Faltan las fechas.' }, 400);
  if (Date.parse(hasta) - Date.parse(desde) > 400 * 86400000) return panelJson({ ok: false, error: 'Elige un periodo de un año o menos.' }, 400);
  if (!env.WINDSOR_API_KEY) return panelJson({ ok: false, error: 'Falta la conexión con Google Analytics.' }, 502);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const clave = new Request('https://apexnutricionve.com/__marketing-' + nombre + '/' + desde + '/' + hasta);
  try {
    const guardado = cache && await cache.match(clave);
    if (guardado) return panelJson(await guardado.json());
    const r = Object.assign({ ok: true, actualizado: new Date().toISOString() }, await armar(env, desde, hasta));
    if (cache) await cache.put(clave, new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=1800' } }));
    return panelJson(r);
  } catch (err) {
    console.error('[marketing] ' + nombre + ': ' + String(err));
    return panelJson({ ok: false, error: 'Google Analytics no respondió. Intenta otra vez en un minuto.' }, 502);
  }
}

// Vistas (view_item) y unidades agregadas al carrito (add_to_cart) por producto.
async function mktProductos(env, desde, hasta) {
  const filas = await windsorGa4(env, ['item_name', 'item_brand', 'items_viewed', 'items_added_to_cart'], desde, hasta, 60000);
  return { productos: filas.filter(function (f) { return f.item_name && f.item_name !== '(not set)'; }).slice(0, 500).map(function (f) {
    return { nombre: String(f.item_name).slice(0, 160), marca: String(f.item_brand || '').slice(0, 60), vistas: num(f.items_viewed), agregados: num(f.items_added_to_cart) };
  }) };
}

// App instalable: visitas que llegan desde el ícono (start_url de apex.webmanifest lleva utm_source=app) y los eventos de initAppInstalable (app.js).
const MKT_EVENTOS_APP = ['app_aviso_visto', 'app_instalar_clic', 'app_instalada'];
async function mktApp(env, desde, hasta) {
  const p = await Promise.all([
    windsorGa4(env, ['date', 'source', 'medium', 'sessions', 'add_to_carts'], desde, hasta, 60000),
    windsorGa4(env, ['event_name', 'event_count'], desde, hasta, 60000)
  ]);
  const dias = {}, eventos = {};
  let visitas = 0, total = 0, agregados = 0;
  p[0].forEach(function (f) {
    total += num(f.sessions);
    if (String(f.source).toLowerCase() !== 'app') return;
    visitas += num(f.sessions); agregados += num(f.add_to_carts);
    if (f.date) dias[f.date] = (dias[f.date] || 0) + num(f.sessions);
  });
  MKT_EVENTOS_APP.forEach(function (n) { eventos[n] = 0; });
  p[1].forEach(function (f) { if (MKT_EVENTOS_APP.indexOf(f.event_name) >= 0) eventos[f.event_name] += num(f.event_count); });
  return { visitas: visitas, visitas_sitio: total, agregados: agregados, eventos: eventos, dias: Object.keys(dias).sort().map(function (d) { return { dia: d, sesiones: dias[d] }; }) };
}

async function handleMarketing(request, env, url) {
  if (!env.MARKETING_CODE || !usaSupabase(env)) {
    console.error('[marketing] Falta MARKETING_CODE o la configuración de Supabase');
    return panelJson({ ok: false, error: 'Marketing not configured' }, 503);
  }
  const route = url.pathname.slice('/api/marketing/'.length);

  if (route === 'login') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.ORDER_LIMITER, 'marketing-login');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let code = '';
    try {
      const body = await readJsonBody(request);
      code = body.payload && typeof body.payload.code === 'string' ? body.payload.code : '';
    } catch (err) { /* código vacío: falla abajo */ }
    if (!code || code.length > 200 || !(await safeEqual(code, env.MARKETING_CODE))) {
      console.error('[marketing] Código incorrecto desde ' + clientIp(request));
      return panelJson({ ok: false, error: 'Unauthorized' }, 401);
    }
    const res = panelJson({ ok: true });
    res.headers.append('Set-Cookie', mktCookie(await mktMakeToken(env), MKT_SESSION_SECONDS));
    return res;
  }

  if (route === 'logout') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const res = panelJson({ ok: true });
    res.headers.append('Set-Cookie', mktCookie('', 0));
    return res;
  }

  if (!(await mktIsAuthed(request, env))) return panelJson({ ok: false, error: 'Unauthorized' }, 401);

  if (route === 'datos') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const q = url.searchParams;
    const fecha = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null; };
    const desde = fecha(q.get('desde')), hasta = fecha(q.get('hasta'));
    if (!desde || !hasta) return panelJson({ ok: false, error: 'Faltan las fechas.' }, 400);
    let r;
    try {
      r = await supabaseRpc(env, 'marketing_leer', { p_desde: desde, p_hasta: hasta, p_cdesde: fecha(q.get('cdesde')), p_chasta: fecha(q.get('chasta')) });
    } catch (err) {
      console.error('[marketing] Supabase (leer): ' + String(err));
      return panelJson({ ok: false, error: 'No se pudieron leer los datos. Intenta otra vez.' }, 502);
    }
    if (!r || r.ok !== true) return panelJson({ ok: false, error: (r && r.error) || 'No se pudieron leer los datos.' }, 400);
    return panelJson(r);
  }

  if (route === 'actualizar') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-actualizar');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let dias = 3;
    try { const b = await readJsonBody(request); if (b.payload && b.payload.dias) dias = num(b.payload.dias); } catch (err) { /* usa 3 días */ }
    const r = await sincronizarMarketing(env, true, dias);
    return panelJson({ ok: r.ok, filas: r.filas, error: r.ok ? undefined : r.error }, r.ok ? 200 : 502);
  }

  if (route === 'productos' || route === 'app') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-ga4');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    return ga4EnVivo(env, url.searchParams, route, route === 'app' ? mktApp : mktProductos);
  }

  if (route === 'instagram') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const q = url.searchParams;
    const fecha = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null; };
    const desde = fecha(q.get('desde')), hasta = fecha(q.get('hasta'));
    if (!desde || !hasta) return panelJson({ ok: false, error: 'Faltan las fechas.' }, 400);
    let r, ult = null;
    try {
      r = await supabaseRpc(env, 'marketing_ig_leer', { p_usuario: IG_USUARIO, p_desde: desde, p_hasta: hasta, p_cdesde: fecha(q.get('cdesde')), p_chasta: fecha(q.get('chasta')) });
      ult = await supabaseRpc(env, 'marketing_ig_ultima', {});
    } catch (err) {
      console.error('[marketing] Supabase (instagram): ' + String(err));
      return panelJson({ ok: false, error: 'No se pudieron leer los datos de Instagram. Intenta otra vez.' }, 502);
    }
    if (!r || r.ok !== true) return panelJson({ ok: false, error: (r && r.error) || 'No se pudieron leer los datos de Instagram.' }, 400);
    r.ultima_sync = ult;
    return panelJson(r);
  }

  if (route === 'newsletter') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const q = url.searchParams;
    const fecha = function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null; };
    const desde = fecha(q.get('desde')), hasta = fecha(q.get('hasta'));
    if (!desde || !hasta) return panelJson({ ok: false, error: 'Faltan las fechas.' }, 400);
    let r;
    try { r = await supabaseRpc(env, 'newsletter_resumen', { p_desde: desde, p_hasta: hasta }); }
    catch (err) { console.error('[marketing] Supabase (newsletter): ' + String(err)); return panelJson({ ok: false, error: 'No se pudieron leer los datos del newsletter.' }, 502); }
    if (!r || typeof r !== 'object') return panelJson({ ok: false, error: 'No se pudieron leer los datos del newsletter.' }, 502);
    r.ok = true; r.avisos_activos = env.NEWSLETTER_AVISOS === 'on';
    const hoy = fechaCaracas(Date.now()), prox = Object.keys(CORREOS_LUNES).sort().filter(function (f) { return f >= hoy && CORREOS_LUNES[f].aprobado === true; })[0];
    r.proximo = prox ? { fecha: prox, nombre: CORREOS_LUNES[prox].nombre } : null;
    return panelJson(r);
  }

  if (route === 'newsletter-prueba') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-newsletter-prueba');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let b;
    try { b = (await readJsonBody(request)).payload; } catch (err) { return panelJson({ ok: false, error: 'Bad JSON' }, 400); }
    const para = b && typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (!para || para.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(para)) return panelJson({ ok: false, error: 'Escribe un correo válido.' }, 400);
    const tipo = b && (b.tipo === 'bienvenida' || b.tipo === 'feliz2027' || b.tipo === 'app' || b.tipo === 'saltstick') ? b.tipo : 'semana';
    const clavePrueba = '0'.repeat(32);
    try {
      await enviarCorreoNewsletter(env, para, tipo === 'bienvenida' ? correoBienvenida(clavePrueba, para, true) : tipo === 'feliz2027' ? correoFeliz2027(clavePrueba, true) : tipo === 'app' ? correoApp(clavePrueba, true) : tipo === 'saltstick' ? correoSaltstick(clavePrueba, true) : correoSemana(clavePrueba, true));
      try { await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: para, p_ruta: '/', p_estado: 'prueba', p_detalle: tipo, p_tipo: 'prueba' }); } catch (e2) { /* sin registro */ }
    } catch (err) {
      console.error('[marketing] correo de prueba: ' + String(err));
      return panelJson({ ok: false, error: 'No se pudo enviar el correo de prueba.' }, 502);
    }
    return panelJson({ ok: true });
  }

  // Campaña única (saludo 2027): GET dice cuántos faltan; POST manda un lote y dice cuántos quedan (el portal repite hasta terminar). Solo cantidades, sin correos.
  if (route === 'newsletter-campana') {
    if (request.method !== 'GET' && request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const vencida = Date.now() > Date.parse(CAMPANA_FELIZ.hasta);
    const leer = function (limite) { return supabaseRpc(env, 'newsletter_campana_candidatos', { p_tipo: CAMPANA_FELIZ.tipo, p_limite: limite }); };
    if (request.method === 'GET') {
      try { const r = await leer(0); return panelJson({ ok: true, pendientes: r.pendientes, enviados: r.enviados, vencida: vencida }); }
      catch (err) { console.error('[marketing] campaña: ' + String(err)); return panelJson({ ok: false, error: 'El envío a todos todavía no está activado.' }, 502); }
    }
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-campana');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let b;
    try { b = (await readJsonBody(request)).payload; } catch (err) { return panelJson({ ok: false, error: 'Bad JSON' }, 400); }
    if (!b || b.confirmar !== true) return panelJson({ ok: false, error: 'Falta confirmar el envío.' }, 400);
    if (vencida) return panelJson({ ok: false, error: 'Este saludo ya pasó de fecha.' }, 409);
    if (!env.RESEND_API_KEY) return panelJson({ ok: false, error: 'Falta RESEND_API_KEY.' }, 503);
    try { return panelJson(Object.assign({ ok: true }, await enviarLoteCampana(env, CAMPANA_FELIZ.tipo, correoFeliz2027, '/kits.html', CAMPANA_FELIZ.lote))); }
    catch (err) { console.error('[marketing] campaña: ' + String(err)); return panelJson({ ok: false, error: 'Se detuvo el envío: no se pudo leer la lista o anotar a quién ya se le mandó.' }, 502); }
  }

  if (route === 'reposicion') {
    if (request.method !== 'GET') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    let est, cand;
    try { est = await supabaseRpc(env, 'reposicion_estado', {}); cand = await supabaseRpc(env, 'reposicion_candidatos', { p_limite: 500 }); }
    catch (err) { console.error('[marketing] Supabase (reposicion): ' + String(err)); return panelJson({ ok: false, error: 'No se pudieron leer los datos de reposición.' }, 502); }
    return panelJson({ ok: true, ligados: est && est.ligados || 0, con_carrito: est && est.con_carrito || 0, enviados_30d: est && est.enviados_30d || 0, abiertos_30d: est && est.abiertos_30d || 0, listos: Array.isArray(cand) ? cand.length : 0 });
  }

  if (route === 'reposicion-enviar') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-reposicion');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let b;
    try { b = (await readJsonBody(request)).payload; } catch (err) { return panelJson({ ok: false, error: 'Bad JSON' }, 400); }
    if (!b || b.confirmar !== true) return panelJson({ ok: false, error: 'Falta confirmar el envío.' }, 400);
    if (!env.RESEND_API_KEY) return panelJson({ ok: false, error: 'Falta RESEND_API_KEY.' }, 503);
    let lista;
    try { lista = await supabaseRpc(env, 'reposicion_candidatos', { p_limite: 100 }); } catch (err) { return panelJson({ ok: false, error: 'No se pudo leer la lista.' }, 502); }
    let enviados = 0, fallos = 0;
    for (const c of (Array.isArray(lista) ? lista : [])) {
      try {
        const e = await supabaseRpc(env, 'reposicion_crear_enlace', { p_email: c.email, p_oc: c.oc, p_canal: 'correo' });
        if (!e || e.ok !== true) throw new Error('sin enlace');
        await enviarCorreoNewsletter(env, c.email, correoReposicion(c.nombre, e.enlace, c.items, c.clave, false));
        try { await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: c.email, p_ruta: '/carrito.html', p_estado: 'enviado', p_detalle: null, p_tipo: 'reposicion' }); } catch (e2) { /* sin registro */ }
        enviados++;
      } catch (err) {
        fallos++;
        console.error('[marketing] reposición: ' + String(err));
        try { await supabaseRpc(env, 'newsletter_marcar_envio', { p_email: c.email, p_ruta: '/carrito.html', p_estado: 'error', p_detalle: String(err).slice(0, 200), p_tipo: 'reposicion' }); } catch (e2) { /* sin registro */ }
      }
    }
    return panelJson({ ok: true, enviados: enviados, fallos: fallos });
  }

  if (route === 'reposicion-prueba') {
    if (request.method !== 'POST') return panelJson({ ok: false, error: 'Method not allowed' }, 405);
    const blocked = await guardPublicApi(request, env.API_LIMITER, 'marketing-reposicion-prueba');
    if (blocked) { blocked.headers.set('Cache-Control', 'no-store'); return blocked; }
    let b;
    try { b = (await readJsonBody(request)).payload; } catch (err) { return panelJson({ ok: false, error: 'Bad JSON' }, 400); }
    const para = b && typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
    if (!para || para.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(para)) return panelJson({ ok: false, error: 'Escribe un correo válido.' }, 400);
    // La prueba usa siempre un pedido de ejemplo: nunca el nombre ni los datos de un cliente.
    const correo = b.tipo === 'proteina'
      ? correoReposicion('Cliente', REPOSICION_ENLACE_EJEMPLO_PROTEINA, REPOSICION_CARRITO_EJEMPLO_PROTEINA, '0'.repeat(32), true)
      : correoReposicion('Cliente', REPOSICION_ENLACE_EJEMPLO, REPOSICION_CARRITO_EJEMPLO, '0'.repeat(32), true);
    try { await enviarCorreoNewsletter(env, para, correo); }
    catch (err) { console.error('[marketing] prueba reposición: ' + String(err)); return panelJson({ ok: false, error: 'No se pudo enviar el correo de prueba.' }, 502); }
    return panelJson({ ok: true });
  }

  return panelJson({ ok: false, error: 'Not found' }, 404);
}

export { validateOrder };   // para scripts/test-pedido.mjs
