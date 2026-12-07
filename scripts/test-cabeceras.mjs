// Prueba: todas las respuestas del Worker llevan las cabeceras de seguridad y solo el HTML lleva la CSP en modo reporte. Uso: node scripts/test-cabeceras.mjs
import w from '../worker/index.js';
const env = { ASSETS: { fetch: async (r) => new Response('x', { headers: { 'Content-Type': r.url.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0' } }) } };
const t = async (path, method='GET') => { const r = await w.fetch(new Request('https://apexnutricionve.com'+path, {method}), env, {waitUntil(){}}); return r; };
const a = await t('/'); const b = await t('/panel'); const c = await t('/styles.css'); const d = await t('/api/promos');
const need = ['strict-transport-security','x-content-type-options','x-frame-options','referrer-policy','permissions-policy'];
for (const [n,r] of [['/',a],['/panel(redirect)',b],['/styles.css',c],['/api/promos',d]]) console.log(n, r.status, need.every(h=>r.headers.get(h)), 'csp-ro:', !!r.headers.get('content-security-policy-report-only'), 'cache:', r.headers.get('cache-control'));
if (!need.every(h=>a.headers.get(h)&&b.headers.get(h)&&c.headers.get(h)&&d.headers.get(h))) process.exit(1);
if (!a.headers.get('content-security-policy-report-only') || c.headers.get('content-security-policy-report-only')) process.exit(2);
console.log('OK');
