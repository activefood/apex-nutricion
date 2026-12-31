'use strict';

/* ---------- Bloqueo de pellizco para zoom (iOS Safari) ----------
   maximum-scale=1.0 en el viewport y touch-action en el CSS no siempre
   alcanzan en Safari de iPhone — a veces igual deja hacer zoom por
   pellizco. gesturestart/gesturechange son eventos propios de WebKit que
   se disparan específicamente con ese gesto; cancelarlos es la forma más
   directa de bloquearlo, sin afectar el scroll normal. */
['gesturestart', 'gesturechange', 'gestureend'].forEach(function(type){
  document.addEventListener(type, function(e){ e.preventDefault(); }, { passive: false });
});

/* ---------- Reset de zoom pegado por sitio (Safari) ----------
   Safari en iPhone permite fijar un nivel de zoom guardado para todo un
   sitio (ícono "Aa" en la barra de direcciones) que no depende de nada de
   esta página — ni maximum-scale ni gesturestart lo evitan, porque no es un
   gesto, es una preferencia ya guardada que se vuelve a aplicar en cada
   carga. window.visualViewport.scale expone el zoom real con el que se
   está viendo la página ahora mismo; si no es 1, se lo forzamos una sola
   vez al cargar (no en cada resize/scroll) para no pelear con un zoom que
   alguien haga a propósito durante la sesión. */
if (window.visualViewport) {
  window.addEventListener('load', function(){
    if (Math.abs(window.visualViewport.scale - 1) < 0.01) return;
    var meta = document.querySelector('meta[name="viewport"]');
    if (!meta) return;
    var original = meta.getAttribute('content');
    meta.setAttribute('content', original + ', user-scalable=no');
    requestAnimationFrame(function(){
      meta.setAttribute('content', original);
    });
  });
}

/* ---------- 10% por dejar el correo ----------
   Sin código: cuando el cliente escribe su correo en el carrito y marca la casilla de recibir correos (o ya se suscribió en este navegador),
   el carrito pregunta a /api/descuento si a ese correo todavía le toca y aplica el 10% solo. Es un solo pedido con descuento por correo: el Worker lo marca
   como usado al registrarse el pedido. Ya no existe el descuento de primera compra (APEX2026). */
const NEWSLETTER_COUPON_RATE = 0.10;
let appliedCoupon = null; // { code, rate } mientras dure la sesión del carrito, o null

/* Promos automáticas por producto (10%, sin código). No se combinan con el 10% del correo: en cada producto aplica solo el mayor.
   - Bolsas de hidratante (Going 300 g y Skratch Labs 440 g): hasta el día de la Carrera Nike
     (8-nov-2026, hora de Caracas, inclusive).
   - Barras de proteína Probar: hasta PROBAR_PROMO_LAST_DAY (misma fecha por defecto; cambiar aquí). */
const PRODUCT_PROMO_RATE = 0.10;
const BAG_PROMO_LAST_DAY = '2026-11-08';
const PROBAR_PROMO_LAST_DAY = '2026-11-08';
const PROMO_BADGE_SELECTOR = '[data-bag-promo],[data-probar-promo]';
const PROMO_BADGE_SVG = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.3" fill="currentColor"/></svg>10% OFF';

/* ---------- Promociones con fecha (Black Friday, Cyber Monday y las que vengan) ----------
   Los porcentajes, fechas, productos y cantidades mínimas salen de la hoja de Google "APEX - Cargar descuentos":
   el Worker (/api/promos) lee la hoja publicada y entrega las filas con ESTADO = LISTO. Si el Worker no responde se usa la
   última copia guardada en este navegador (hasta 3 días) y, si no hay, PROMOS_RESPALDO (fechas dentro: si ya vencieron, no aplican).
   Regla del dueño: los descuentos NO se suman. Con un producto en promo en el carrito aplica SOLO el descuento de la promo
   (couponForCart) y un producto con precio por cantidad no recibe además el 10% del correo (hasVolumeDiscount).
   Las imágenes de los banners y las tarjetas de la página de ofertas siguen siendo manuales (index.html / ofertas.html). */
const PROMO_COUPON_NAME = 'Primera compra (siempre)';   // fila vieja de la hoja: ya no se usa y se ignora
const PROMOS_CACHE_KEY = 'apex_promos_v1';
const PROMOS_FRESH_MS = 10 * 60 * 1000;
const PROMOS_STALE_MAX_MS = 3 * 24 * 60 * 60 * 1000;

/* Producto de la hoja -> cómo se reconoce en el carrito, en las tarjetas y en la ficha.
   m = patrones que TODOS deben cumplirse; x = patrones que NINGUNO debe cumplirse; fn = regla propia. */
function protRule(flavor, size600){
  return function(item){
    const text = (item.name || '') + ' ' + (item.variant || '');
    if(!new RegExp('prote[ií]na en polvo ' + flavor, 'i').test(text)) return false;
    const is600 = /600 g/i.test(text) || /proteina-tarro/i.test(item.photo || '') || /producto-going-proteina-tarro/.test(item.family || '');
    return size600 ? is600 : !is600;
  };
}
const PROMO_CATALOG = {
  'Going · Gel Energético Café': { m: [/gel energ[eé]tico caf[eé]/i] },
  'Going · Gel Energético Fresa Banano': { m: [/gel energ[eé]tico fresa banano/i] },
  'Going · Gel Energético Granada (sin cafeína)': { m: [/gel energ[eé]tico granada/i] },
  'Going · Gel Energético Guayaba': { m: [/gel energ[eé]tico guayaba/i] },
  'Going · Barra Endurance Chocolate': { m: [/barra endurance chocolate/i] },
  'Going · Barra Endurance Frutos Rojos': { m: [/barra endurance frutos rojos/i] },
  'Going · Hidratante Uva (sobres)': { m: [/hidratante uva/i], x: [/300 g/i] },
  'Going · Hidratante Coco (sobres)': { m: [/hidratante coco/i], x: [/300 g/i] },
  'Going · Hidratante Pitaya (sobres)': { m: [/hidratante pitaya/i], x: [/300 g/i] },
  'Going · Hidratante Uva 300 g (tarro)': { m: [/hidratante uva/i, /300 g/i] },
  'Going · Hidratante Coco 300 g (tarro)': { m: [/hidratante coco/i, /300 g/i] },
  'Going · Hidratante Pitaya 300 g (tarro)': { m: [/hidratante pitaya/i, /300 g/i] },
  'Going · Proteína Chocolate 600 g': { fn: protRule('chocolate', true) },
  'Going · Proteína Vainilla 600 g': { fn: protRule('vainilla', true) },
  'Going · Proteína Chocolate sobre 30 g': { fn: protRule('chocolate', false) },
  'Going · Proteína Vainilla sobre 30 g': { fn: protRule('vainilla', false) },
  'Going · Kit Carrera 10K': { m: [/kit carrera 10k/i] },
  'Going · Kit Media Maratón 21K': { m: [/kit media marat[oó]n 21k/i] },
  'Going · Kit Maratón 42K': { m: [/kit marat[oó]n 42k/i], x: [/media/i] },
  'Going · Kit Gran Fondo': { m: [/kit gran fondo/i] },
  'Going · Kit Recharge': { m: [/kit recharge/i] },
  'Honey Stinger · Gel Acai Pomegranate': { m: [/gel energ[eé]tico org[aá]nico acai pomegranate/i] },
  'Honey Stinger · Gel Fruit Smoothie': { m: [/gel energ[eé]tico org[aá]nico fruit smoothie/i] },
  'Honey Stinger · Gel Gold': { m: [/gel energ[eé]tico org[aá]nico gold/i] },
  'Honey Stinger · Gel con cafeína Strawberry Kiwi': { m: [/gel energ[eé]tico org[aá]nico.*strawberry kiwi/i] },
  'Honey Stinger · Gomitas Citrus Splash': { m: [/gomitas energ[eé]ticas org[aá]nicas citrus splash/i] },
  'Honey Stinger · Gomitas Fruit Smoothie': { m: [/gomitas energ[eé]ticas org[aá]nicas fruit smoothie/i] },
  'Honey Stinger · Waffle Chocolate': { m: [/waffle energ[eé]tico org[aá]nico chocolate/i] },
  'Honey Stinger · Waffle Miel': { m: [/waffle energ[eé]tico org[aá]nico miel/i] },
  'Honey Stinger · Waffle Vainilla': { m: [/waffle energ[eé]tico org[aá]nico vainilla/i] },
  'Probar · Barra Cookie Dough': { m: [/barra de prote[ií]na cookie dough/i] },
  'Probar · Barra Peanut Butter Chocolate': { m: [/barra de prote[ií]na peanut butter chocolate/i] },
  'Probar · Barra Sea Salt Caramel': { m: [/barra de prote[ií]na sea salt caramel/i] },
  'Probar · Gomas Bolt Fresa': { m: [/gomas energ[eé]ticas bolt fresa/i] },
  'Probar · Gomas Bolt Naranja': { m: [/gomas energ[eé]ticas bolt naranja/i] },
  'SaltStick · Cápsulas de Electrolitos': { m: [/c[aá]psulas de electrolitos/i] },
  'SaltStick · FastChews Frutos Rojos': { m: [/fastchews frutos rojos/i] },
  'SaltStick · FastChews Limonada Rosada': { m: [/fastchews limonada rosada/i] },
  'SaltStick · FastChews Limón Lima': { m: [/fastchews lim[oó]n lima/i] },
  'SaltStick · FastChews Naranja': { m: [/fastchews naranja/i] },
  'Skratch Labs · Bolsa 440 g Fresa Limonada': { m: [/fresa limonada/i, /bolsa 440 g/i] },
  'Skratch Labs · Bolsa 440 g Limón Lima': { m: [/lim[oó]n lima/i, /bolsa 440 g/i], x: [/fastchews/i] },
  'Skratch Labs · Sobres Fresa Limonada': { m: [/skratch/i, /fresa limonada/i], x: [/bolsa 440/i] },
  'Skratch Labs · Sobres Limón Lima': { m: [/skratch/i, /lim[oó]n lima/i], x: [/bolsa 440/i, /fastchews/i] },
  'Todos los productos': { fn: function(){ return true; } }
};
function promoProductMatches(key, item){
  const rule = PROMO_CATALOG[key];
  if(!rule) return false;
  if(rule.fn) return rule.fn(item);
  const text = (item.brand || '') + ' ' + (item.name || '') + ' ' + (item.variant || '');
  return (rule.m || []).every(function(re){ return re.test(text); }) && !(rule.x || []).some(function(re){ return re.test(text); });
}

/* Copia de respaldo (la misma de la hoja el 2026-11-23): solo se usa si no hay hoja ni copia guardada. */
function respaldoFila(nombre, producto, pct, desde, hasta, min, base){
  return { nombre: nombre, producto: producto, rate: pct / 100, desde: desde, hasta: hasta, min: min, base: base };
}
const PROMOS_RESPALDO = [
  respaldoFila('Cyber Monday', 'Skratch Labs · Bolsa 440 g Fresa Limonada', 50, '2026-11-30', '2026-11-30', 1, 'normal'),
  respaldoFila('Cyber Monday', 'Skratch Labs · Bolsa 440 g Limón Lima', 50, '2026-11-30', '2026-11-30', 1, 'normal'),
  respaldoFila('Cyber Monday', 'Skratch Labs · Sobres Fresa Limonada', 50, '2026-11-30', '2026-11-30', 12, 'caja'),
  respaldoFila('Cyber Monday', 'Skratch Labs · Sobres Limón Lima', 50, '2026-11-30', '2026-11-30', 12, 'caja'),
  respaldoFila('Cyber Monday', 'SaltStick · FastChews Frutos Rojos', 50, '2026-11-30', '2026-11-30', 24, 'caja'),
  respaldoFila('Cyber Monday', 'SaltStick · FastChews Limonada Rosada', 50, '2026-11-30', '2026-11-30', 24, 'caja'),
  respaldoFila('Cyber Monday', 'SaltStick · FastChews Limón Lima', 50, '2026-11-30', '2026-11-30', 24, 'caja'),
  respaldoFila('Cyber Monday', 'SaltStick · FastChews Naranja', 50, '2026-11-30', '2026-11-30', 24, 'caja'),
  respaldoFila('Cyber Monday', 'SaltStick · Cápsulas de Electrolitos', 50, '2026-11-30', '2026-11-30', 24, 'caja')
];

function readPromosCache(maxAgeMs){
  try {
    const raw = localStorage.getItem(PROMOS_CACHE_KEY);
    if(!raw) return null;
    const o = JSON.parse(raw);
    if(!o || !Array.isArray(o.promos) || !(Date.now() - o.t <= maxAgeMs)) return null;
    return o;
  } catch(e){ return null; }
}
let PROMOS = (function(){
  const c = readPromosCache(PROMOS_STALE_MAX_MS);
  return c ? c.promos : PROMOS_RESPALDO;
})();
/* Pide las promos al Worker (como mucho cada 10 minutos). Si cambiaron, el carrito se repinta; las demás páginas se recargan una vez, solo si cambió una promo vigente hoy. */
function refreshPromos(){
  if(readPromosCache(PROMOS_FRESH_MS)) return;
  fetch('/api/promos', { cache: 'no-store' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(d){
    if(!d || d.ok !== true || !Array.isArray(d.promos)) return;
    const changed = JSON.stringify(d.promos) !== JSON.stringify(PROMOS);
    try { localStorage.setItem(PROMOS_CACHE_KEY, JSON.stringify({ t: Date.now(), promos: d.promos })); } catch(e){}
    if(!changed) return;
    const before = JSON.stringify(activePromos());
    PROMOS = d.promos;
    if(typeof window.__apexCartRerender === 'function'){ window.__apexCartRerender(); return; }
    // Solo se recarga si cambió algo vigente hoy: recargar sin motivo borraba los filtros que el cliente acababa de marcar.
    if(JSON.stringify(activePromos()) === before) return;
    try {
      if(sessionStorage.getItem('apex_promos_reload')) return;
      sessionStorage.setItem('apex_promos_reload', '1');
    } catch(e){ return; }
    location.reload();
  }).catch(function(){});
}

function promoActive(p){
  const t = todayCaracas();
  return t >= p.desde && t <= p.hasta;
}
function activePromos(){
  return PROMOS.filter(function(p){ return p.nombre !== PROMO_COUPON_NAME && promoActive(p); });
}
function promoNameActive(nombre){
  return activePromos().some(function(p){ return p.nombre === nombre; });
}
function bfActive(){ return promoNameActive('Black Friday'); }
function cmActive(){ return promoNameActive('Cyber Monday'); }
function eventActive(){ return activePromos().length > 0; }
/* ¿Alcanza la cantidad mínima? Con precios por cantidad la mínima es la caja (appliedTierUnits); sin ellos, las unidades del carrito. */
function promoUnitsOk(promo, item){
  const min = promo.min || 1;
  if(min <= 1) return true;
  return (item.appliedTierUnits || 0) >= min || (!item.family && (item.quantity || 0) >= min);
}
/* La promo vigente que le toca a este producto (si hay varias, la de mayor porcentaje). */
function promoForItem(item){
  let best = null;
  activePromos().forEach(function(p){
    if(!promoUnitsOk(p, item) || !promoProductMatches(p.producto, item)) return;
    if(!best || p.rate > best.rate) best = p;
  });
  return best;
}
/* Porcentaje que efectivamente se rebaja sobre el precio que ya trae el carrito. "Precio normal" parte del precio de 1 unidad; "Precio de la caja", del precio por cantidad ya aplicado. */
function promoEffectiveRate(item, promo){
  let basePrice = item.unitPrice;
  if(promo.base === 'normal' && item.tiers && item.tiers.length) basePrice = Math.max(item.unitPrice, item.tiers[0].unitPrice);
  const finalUnit = Math.min(item.unitPrice, basePrice * (1 - promo.rate));
  return item.unitPrice > 0 ? 1 - finalUnit / item.unitPrice : 0;
}
function isEventItem(item){ return !!promoForItem(item); }
function uniq(list){ return list.filter(function(v, i){ return list.indexOf(v) === i; }); }
/* Nombres y porcentajes de las promos que tocan los productos de este carrito, para las etiquetas. */
function promoNamesFor(items){
  return uniq(items.map(promoForItem).filter(Boolean).map(function(p){ return p.nombre; }));
}
function promoPctFor(items){
  const rates = uniq(items.map(promoForItem).filter(Boolean).map(function(p){ return Math.round(p.rate * 100); })).sort(function(a, b){ return a - b; });
  return rates.join('/') + '%';
}

function bagPromoActive(){
  return todayCaracas() <= BAG_PROMO_LAST_DAY;
}
function probarPromoActive(){
  return todayCaracas() <= PROBAR_PROMO_LAST_DAY;
}
function isProbarBarName(name){
  return /barra de prote[ií]na/i.test(name || '') && /probar/i.test(name || '');
}
function isProbarBarItem(item){
  return /barra de prote[ií]na/i.test(item.name || '') && /probar/i.test((item.brand || '') + ' ' + (item.name || ''));
}
/* ¿Está vigente la promo a la que pertenece esta insignia? */
function promoBadgeActive(el){
  return el.hasAttribute('data-probar-promo') ? probarPromoActive() : bagPromoActive();
}
function createPromoBadge(inline){
  const badge = document.createElement('span');
  badge.className = 'tag tag--discount' + (inline ? ' tag--inline' : '');
  badge.setAttribute('data-probar-promo', '');
  badge.hidden = true;
  badge.innerHTML = PROMO_BADGE_SVG;
  return badge;
}
/* Las barras Probar aparecen en varias páginas (inicio, catálogo, marca, ficha, "también te puede
   gustar"): en vez de repetir el HTML en cada una, la insignia se agrega aquí por nombre. */
function addProbarPromoBadges(){
  document.querySelectorAll('.product-card').forEach(function(card){
    const nameEl = card.querySelector('.product-name');
    const media = card.querySelector('.product-media');
    if(!nameEl || !media || !isProbarBarName(nameEl.textContent) || card.querySelector(PROMO_BADGE_SELECTOR)) return;
    media.insertBefore(createPromoBadge(false), media.firstChild);
  });
  const row = document.querySelector('.pdp-price-row');
  const title = document.getElementById('pdp-main-title');
  if(row && title && isProbarBarName(title.textContent) && !row.querySelector(PROMO_BADGE_SELECTOR)){
    row.appendChild(createPromoBadge(true));
  }
}
/* Insignias "10% OFF" y precio de oferta (se tacha el original y se muestra el nuevo) en los
   productos en promo, solo mientras su promo está activa. El carrito sigue recibiendo el
   precio original: el 10% lo aplica el propio carrito (applyFamilyPricing + cartDiscount). */
function initBagPromoBadges(){
  addProbarPromoBadges();
  document.querySelectorAll(PROMO_BADGE_SELECTOR).forEach(function(el){ el.hidden = !promoBadgeActive(el); });

  document.querySelectorAll('.product-card').forEach(function(card){
    const badge = card.querySelector(PROMO_BADGE_SELECTOR);
    if(!badge || !promoBadgeActive(badge)) return;
    const priceEl = card.querySelector('.product-price');
    if(!priceEl || priceEl.dataset.originalUsd) return;
    const original = parsePriceText(priceEl.textContent);
    if(original == null) return;
    priceEl.dataset.originalUsd = String(original);
    priceEl.classList.add('on-sale');
    let usdSpan = priceEl.querySelector('.product-price-usd');
    if(!usdSpan){
      priceEl.innerHTML = '';
      usdSpan = document.createElement('span');
      usdSpan.className = 'product-price-usd';
      priceEl.appendChild(usdSpan);
    }
    usdSpan.innerHTML = '<span>' + formatPrice(original * (1 - PRODUCT_PROMO_RATE)) + '</span><span class="was">' + formatPrice(original) + '</span>';
  });

  const row = document.querySelector('.pdp-price-row');
  const pdpPrice = document.getElementById('pdp-price');
  const rowBadge = row && row.querySelector(PROMO_BADGE_SELECTOR);
  if(row && pdpPrice && rowBadge && promoBadgeActive(rowBadge) && !row.classList.contains('on-sale')){
    const original = parsePriceText(pdpPrice.textContent);
    if(original != null){
      const sale = document.createElement('span');
      sale.className = 'pdp-price-sale';
      sale.textContent = formatPrice(original * (1 - PRODUCT_PROMO_RATE));
      row.classList.add('on-sale');
      row.insertBefore(sale, pdpPrice);
    }
  }
}
/* ---------- Black Friday: etiqueta "25% OFF" y precio tachado ----------
   Se agregan por nombre del producto (como las barras Probar), en tarjetas de cualquier página y en la ficha.
   El carrito sigue recibiendo el precio normal: el 25% lo aplica el carrito (promoRateForItem). */
function bfBadge(inline, rate){
  const badge = document.createElement('span');
  badge.className = 'tag tag--discount' + (inline ? ' tag--inline' : '');
  badge.setAttribute('data-bf-badge', '');
  badge.innerHTML = PROMO_BADGE_SVG.replace('10% OFF', Math.round(rate * 100) + '% OFF');
  return badge;
}
/* Producto de la ficha como si fuera una línea del carrito: sabor y presentación elegidos (la caja es la presentación activa). */
function pdpItem(units){
  const title = document.getElementById('pdp-main-title');
  if(!title) return null;
  const pill = document.querySelector('[data-pill-group="presentation"] .pill--active');
  const photo = document.getElementById('pdp-main-photo');
  return {
    name: title.textContent,
    brand: '',
    photo: photo ? (photo.getAttribute('src') || '') : '',
    variant: pill ? pill.textContent.trim() : '',
    family: location.pathname,
    quantity: 1,
    appliedTierUnits: units != null ? units : (pill ? pillUnits(pill) : 0)
  };
}
/* La promo que le toca a la ficha con lo que está elegido ahora (o null). */
function pdpPromo(){
  const item = pdpItem();
  return item ? promoForItem(item) : null;
}
/* Promo de la ficha que solo se activa con una caja (min > 1) y todavía no está elegida: para avisar dónde está el descuento. */
function pdpBoxPromoHint(){
  let found = null;
  activePromos().forEach(function(p){
    if((p.min || 1) <= 1) return;
    const item = pdpItem(p.min);
    if(item && promoUnitsOk(p, item) && promoProductMatches(p.producto, item) && (!found || p.rate > found.rate)) found = p;
  });
  return found;
}
/* Ficha de producto: se llama al cargar y cada vez que cambia el sabor o la presentación. */
function applyBfPdp(){
  const row = document.querySelector('.pdp-price-row');
  const priceEl = document.getElementById('pdp-price');
  if(!row || !priceEl) return;
  const promo = pdpPromo();
  const rate = promo ? promo.rate : 0;
  const oldSale = row.querySelector('.pdp-price-sale[data-bf]');
  const oldBadge = row.querySelector('[data-bf-badge]');
  const hint = document.querySelector('[data-bf-hint]');
  if(!rate){
    if(oldSale) oldSale.remove();
    if(oldBadge) oldBadge.remove();
    if(oldSale){ row.classList.remove('on-sale'); delete row.dataset.saleRate; }
    // Si el descuento es por caja y todavía no está elegida, se avisa dónde está el descuento.
    const boxPromo = pdpBoxPromoHint();
    if(boxPromo){
      if(!hint){
        const p = document.createElement('p');
        p.className = 'pdp-bf-hint';
        p.setAttribute('data-bf-hint', '');
        const mezcla = /capsulas/.test(location.pathname) ? '' : ' (puedes mezclar sabores)';
        p.innerHTML = '<strong>' + boxPromo.nombre + ':</strong> elige la <strong>Caja x' + boxPromo.min + '</strong>' + mezcla + ' y llévala con ' + Math.round(boxPromo.rate * 100) + '% OFF.';
        row.parentNode.insertBefore(p, row.nextSibling);
      }
    }
    return;
  }
  if(hint) hint.remove();
  const original = parsePriceText(priceEl.textContent);
  if(original == null) return;
  let sale = oldSale;
  if(!sale){
    sale = document.createElement('span');
    sale.className = 'pdp-price-sale';
    sale.setAttribute('data-bf', '');
    row.insertBefore(sale, priceEl);
  }
  sale.textContent = formatPrice(original * (1 - rate));
  if(!oldBadge) row.appendChild(bfBadge(true, rate));
  row.classList.add('on-sale');
  row.dataset.saleRate = String(rate);
  injectPdpBsPrice();
}
function initBlackFridayPrices(){
  if(!eventActive()) return;
  document.querySelectorAll('.product-card').forEach(function(card){
    const nameEl = card.querySelector('.product-name');
    const media = card.querySelector('.product-media');
    const priceEl = card.querySelector('.product-price');
    if(!nameEl || !media || !priceEl || card.querySelector('[data-bf-badge]')) return;
    const brandEl = card.querySelector('.product-brand');
    const cardPromo = promoForItem({ name: nameEl.textContent, brand: brandEl ? brandEl.textContent : '', variant: '', photo: '', family: '', quantity: 1, appliedTierUnits: 0 });
    if(!cardPromo) return;
    const cardRate = cardPromo.rate;
    // La tarjeta ya trae una promo de 10% de otra fecha (apagada): se muestra solo el 25%.
    const old = card.querySelector(PROMO_BADGE_SELECTOR);
    if(old) old.remove();
    media.insertBefore(bfBadge(false, cardRate), media.firstChild);
    const original = priceEl.dataset.originalUsd ? parseFloat(priceEl.dataset.originalUsd) : parsePriceText(priceEl.textContent);
    if(original == null) return;
    priceEl.dataset.originalUsd = String(original);
    priceEl.dataset.saleRate = String(cardRate);
    priceEl.classList.add('on-sale');
    let usdSpan = priceEl.querySelector('.product-price-usd');
    if(!usdSpan){
      priceEl.innerHTML = '';
      usdSpan = document.createElement('span');
      usdSpan.className = 'product-price-usd';
      priceEl.appendChild(usdSpan);
    }
    usdSpan.innerHTML = '<span>' + formatPrice(original * (1 - cardRate)) + '</span><span class="was">' + formatPrice(original) + '</span>';
  });
  const title = document.getElementById('pdp-main-title');
  if(title){
    applyBfPdp();
    // El sabor de la ficha cambia el título (la proteína solo es Black Friday en Chocolate): se revisa de nuevo.
    new MutationObserver(applyBfPdp).observe(title, { childList: true, characterData: true, subtree: true });
  }
}

/* ---------- Ofertas (página ofertas.html y sección del inicio) ----------
   Cada tarjeta ([data-deals-group]) se muestra solo mientras la promo de su grupo está vigente. En la
   página, si ninguna lo está se muestra el aviso de "no hay ofertas"; en el inicio, la sección
   ([data-deals-section]) se oculta completa. */
function initOffersPage(){
  const cards = document.querySelectorAll('[data-deals-group]');
  if(!cards.length) return;
  const bf = bfActive();
  const cm = cmActive();
  const active = { bag: bagPromoActive(), probar: probarPromoActive(), kits: true, kitsapex: kitsActivos(), box24: true, pair: true, gift: true, bf: bf, cm: cm };   // kits, cajas x24 y pareja de bolsas no tienen fecha de fin
  let any = false;
  document.querySelectorAll('[data-bf-only]').forEach(function(el){ el.hidden = !bf; });
  document.querySelectorAll('[data-cm-only]').forEach(function(el){ el.hidden = !cm; });
  cards.forEach(function(card){
    const on = !!active[card.dataset.dealsGroup] && !(bf && card.hasAttribute('data-hide-in-bf')) && !(cm && card.hasAttribute('data-hide-in-cm'));
    card.hidden = !on;
    if(on) any = true;
  });
  document.querySelectorAll('[data-deals-section]').forEach(function(sec){ sec.hidden = !any; });
  const emptyEl = document.getElementById('ofertas-empty');
  if(emptyEl) emptyEl.hidden = any;
  const grid = document.getElementById('ofertas-grid');
  if(grid) grid.hidden = !any;
  document.querySelectorAll('.deals-note').forEach(function(el){ el.hidden = !(active.bag || active.probar); });   // la nota habla del 10% de las promos con fecha
}

function isBagHydrationItem(item){
  return /hidratante.*300 g|bolsa 440 g/i.test(item.name || '');
}
function itemPromoActive(item){
  return (bagPromoActive() && isBagHydrationItem(item)) || (probarPromoActive() && isProbarBarItem(item));
}
/* Descuento automático del producto (sin código): Black Friday 25%, o el 10% de las promos con fecha. */
function promoRateForItem(item){
  const promo = promoForItem(item);
  if(promo) return promoEffectiveRate(item, promo);
  return itemPromoActive(item) ? PRODUCT_PROMO_RATE : 0;
}
/* Con un producto de Black Friday / Cyber Monday en el carrito aplica SOLO el descuento del evento (a los productos de la lista):
   el 10% del correo no se suma ni se usa en los demás productos (y no se gasta). Sin evento, el código vale como siempre. */
function couponForCart(pricedCart, coupon){
  return coupon && !pricedCart.some(isEventItem) ? coupon : null;
}
/* El 10% del correo y la promo del producto no se suman: gana el mayor. */
/* Producto que ya tiene un descuento por cantidad (caja x6/x12/x24 o pareja de bolsas): no recibe además el código. */
function hasVolumeDiscount(item){
  return (item.appliedTierUnits || 0) > 1 || !!item.appliedPair;
}
function discountRateForItem(coupon, item){
  if(item.fixedPrice) return 0;   // kits Apex: precio fijo, sin descuentos
  if(hasVolumeDiscount(item)) return promoRateForItem(item);
  return Math.max(coupon ? coupon.rate : 0, promoRateForItem(item));
}
/* Nombre de las promos presentes en el carrito, para las etiquetas de descuento. */
function promoLabelForCart(cart){
  const priced = applyFamilyPricing(cart);
  const names = [];
  promoNamesFor(priced).forEach(function(n){ names.push(n); });
  if(priced.some(function(i){ return bagPromoActive() && isBagHydrationItem(i); })) names.push('hidratantes en bolsa');
  if(priced.some(function(i){ return probarPromoActive() && isProbarBarItem(i); })) names.push('barras Probar');
  return names.join(' y ') || 'promoción';
}
function cartDiscount(pricedCart, coupon){
  return pricedCart.reduce(function(sum, item){
    return sum + item.unitPrice * item.quantity * discountRateForItem(coupon, item);
  }, 0);
}
/* Texto del descuento para el resumen del carrito y el mensaje del pedido. */
function discountLabelFor(cart, coupon){
  const priced = applyFamilyPricing(cart);
  const ev = priced.filter(isEventItem);
  if(coupon){
    // Los descuentos no se suman: en cada producto aplica solo el mayor (el del evento o el 10% del correo).
    const base = 'newsletter ' + Math.round(coupon.rate * 100) + '%';
    const pct = promoPctFor(ev);
    const evName = promoNamesFor(ev).join(' y ');
    let txt;
    if(!ev.length) txt = base;
    else txt = evName + ' ' + pct + ', no se suma al 10% del correo';
    return txt;
  }
  const rates = [];
  priced.forEach(function(i){
    const r = promoRateForItem(i);
    if(r > 0 && rates.indexOf(r) < 0) rates.push(r);
  });
  return rates.sort().map(function(r){ return Math.round(r * 100) + '%'; }).join(' / ') + ' ' + promoLabelForCart(cart);
}


/* Barra negra de anuncio (arriba del header, en todas las páginas): a quien
   todavía no se ha suscrito al newsletter le ofrece el 10% junto al envío gratis. */
/* Kits Apex a precio fijo (kits.html): sus avisos y sus tarjetas de Hot Deals salen entre estas fechas (hora de Caracas, inclusive). */
const KITS_DESDE = '2026-11-29';
const KITS_HASTA = '';   // vacío = sin fecha de fin (2026-12-28, pedido del dueño); para terminar la promoción, poner el último día: 'AAAA-MM-DD'
function kitsActivos(){ const h = todayCaracas(); return h >= KITS_DESDE && (!KITS_HASTA || h <= KITS_HASTA); }
function initKitsApex(){
  const on = kitsActivos();
  document.querySelectorAll('[data-kits-only]').forEach(function(el){ el.hidden = !on; });
}

function initAnnounceBar(){
  const el = document.querySelector('.announce p');
  if(!el) return;
  const meses = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const dias = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const msgs = [];

  // 1) Eventos con fecha que ya empezaron (Cyber Monday, etc.): la promo de mayor porcentaje (si empatan, la primera de la hoja).
  const vigentes = activePromos();
  if(vigentes.length){
    const top = vigentes.reduce(function(m, p){ return p.rate > m.rate ? p : m; }, vigentes[0]);
    const mismas = vigentes.filter(function(p){ return p.nombre === top.nombre; });
    const pct = Math.max.apply(null, uniq(mismas.map(function(p){ return Math.round(p.rate * 100); })));
    const hasta = mismas.reduce(function(m, p){ return p.hasta > m ? p.hasta : m; }, mismas[0].hasta);
    const d = new Date(hasta + 'T12:00:00');
    const fecha = d.getDate() + ' de ' + meses[d.getMonth()];
    const desde = mismas.reduce(function(m, p){ return p.desde < m ? p.desde : m; }, mismas[0].desde);
    const cuando = desde === hasta ? 'solo hoy ' + dias[d.getDay()] + ' ' + fecha : 'hasta el ' + fecha;
    const emoji = top.nombre === 'Cyber Monday' ? '💧' : '🏷️';
    const que = top.nombre === 'Cyber Monday' ? 'en hidratación' : 'en productos seleccionados';
    msgs.push('<a href="ofertas.html">' + emoji + ' <strong>' + top.nombre.toUpperCase() + ': ' + pct + '% OFF</strong> ' + que + ', ' + cuando + '</a>');
  } else {
    // 2) Aviso previo: un evento (Cyber Monday) que empieza en los próximos 3 días se anuncia antes de que arranque.
    const hoy = todayCaracas();
    const proximas = PROMOS.filter(function(p){ return p.nombre !== PROMO_COUPON_NAME && p.desde > hoy && diasHasta(hoy, p.desde) <= 3; });
    if(proximas.length){
      const top = proximas.reduce(function(m, p){ return p.rate > m.rate ? p : m; }, proximas[0]);
      const d = new Date(top.desde + 'T12:00:00');
      const emoji = top.nombre === 'Cyber Monday' ? '💧' : '🏷️';
      const que = top.nombre === 'Cyber Monday' ? 'en hidratación' : 'en productos seleccionados';
      msgs.push('<a href="ofertas.html">' + emoji + ' Aprovecha tu <strong>' + top.nombre.toUpperCase() + '</strong>: ' + Math.round(top.rate * 100) + '% OFF ' + que + ', ' + dias[d.getDay()] + ' ' + d.getDate() + ' de ' + meses[d.getMonth()] + '</a>');
    }
  }
  // 3) Kits Apex (desde KITS_DESDE)
  if(kitsActivos()) msgs.push('<a href="kits.html">🏃 <strong>ARMA TU KIT</strong>: kits desde $9,99 · tú eliges los sabores</a>');
  // 4) Newsletter (siempre, también para quien ya se suscribió: el dueño pidió verlo en la barra)
  msgs.push('🎉 Obtén <strong>10% de descuento</strong> inscribiéndote a nuestro newsletter');
  // 5) Envío gratis (siempre)
  msgs.push('🚚 Envío gratis desde <strong>$30</strong> en Caracas');

  /* Franja que corre sin parar de derecha a izquierda (como la de The Feed). Los mensajes se repiten las veces que haga falta para que nunca haya un hueco y el
     movimiento sea continuo; la copia es solo decoración (aria-hidden), el primer juego es el que leen los lectores de pantalla. Se detiene con el cursor encima
     o con el foco en un enlace; con "reducir movimiento" no se mueve (se puede desplazar con el dedo o el teclado). Si hay un solo mensaje, queda quieto. */
  const caja = el.closest('.announce');
  if(!caja || msgs.length < 2){ el.innerHTML = msgs[0]; return; }
  function juego(oculto){
    const g = document.createElement('div');
    g.className = 'announce-set';
    if(oculto) g.setAttribute('aria-hidden', 'true');
    g.innerHTML = msgs.map(function(m){ return '<span class="announce-item">' + m + '</span>'; }).join('');
    if(oculto) g.querySelectorAll('a').forEach(function(a){ a.tabIndex = -1; });
    return g;
  }
  const marco = document.createElement('div');
  marco.className = 'announce-marquee';
  marco.setAttribute('role', 'region');
  marco.setAttribute('aria-label', 'Avisos de la tienda');
  const pista = document.createElement('div');
  pista.className = 'announce-track';
  marco.appendChild(pista);
  caja.replaceChildren(marco);
  function armar(){
    pista.textContent = '';
    const primero = juego(false);
    pista.appendChild(primero);
    const w = primero.getBoundingClientRect().width;
    if(!w) return;
    const copias = Math.max(1, Math.ceil(window.innerWidth / w)) + 1;
    for(let k = 0; k < copias; k++) pista.appendChild(juego(true));
    pista.style.setProperty('--w', w + 'px');
    pista.style.animationDuration = Math.max(12, w / 55) + 's';   // unos 55 px por segundo
  }
  armar();
  if(document.fonts && document.fonts.ready) document.fonts.ready.then(armar);
  let tt = null;
  window.addEventListener('resize', function(){ clearTimeout(tt); tt = setTimeout(armar, 200); });
}

/* ---------- Tasa BCV (Banco Central de Venezuela) ---------- */
const BCV_CACHE_KEY = 'apex_bcv_rate';
let bcvRate = null; // Bs por $1, null hasta que se obtenga (o si falla)

function diasHasta(a, b){ return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000); }
function todayCaracas(){
  // Solo en localhost: ?hoy=2026-11-27 simula esa fecha (y ?hoy= la quita) para ver promos con fecha antes de que lleguen.
  try {
    if(/^(localhost|127\.0\.0\.1)$/.test(location.hostname)){
      const q = new URLSearchParams(location.search).get('hoy');
      if(q !== null) sessionStorage.setItem('apex_hoy', q);
      const fake = sessionStorage.getItem('apex_hoy');
      if(/^\d{4}-\d{2}-\d{2}$/.test(fake)) return fake;
    }
  } catch(e){}
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Caracas' }); // YYYY-MM-DD
}

function loadCachedBcvRate(){
  try {
    const raw = localStorage.getItem(BCV_CACHE_KEY);
    if(!raw) return null;
    const parsed = JSON.parse(raw);
    if(parsed && parsed.cachedDate === todayCaracas() && typeof parsed.rate === 'number') return parsed.rate;
    return null;
  } catch(e){ return null; }
}

function saveCachedBcvRate(rate){
  try {
    localStorage.setItem(BCV_CACHE_KEY, JSON.stringify({ rate: rate, cachedDate: todayCaracas() }));
  } catch(e){ /* localStorage no disponible, no es crítico */ }
}

function fetchBcvRate(){
  const cached = loadCachedBcvRate();
  if(cached != null){
    bcvRate = cached;
    return Promise.resolve(bcvRate);
  }
  return fetch('https://ve.dolarapi.com/v1/dolares/oficial')
    .then(function(res){ if(!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
    .then(function(data){
      const rate = Number(data && data.promedio);
      if(!rate || isNaN(rate)) throw new Error('Tasa inválida');
      bcvRate = rate;
      saveCachedBcvRate(rate);
      return bcvRate;
    })
    .catch(function(err){
      console.error('No se pudo obtener la tasa BCV: ' + err);
      bcvRate = null;
      return null;
    });
}

/* Formatos numéricos venezolanos: coma decimal, punto de miles en bolívares.
   Los montos en dólares van sin separador de miles porque parsePriceText y
   addProductToCart vuelven a leer ese texto como número. */
const BS_FORMAT = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
const USD_FORMAT = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });
const RATING_FORMAT = new Intl.NumberFormat('es-VE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function formatBsNumber(usdAmount){
  if(bcvRate == null || usdAmount == null || isNaN(usdAmount)) return null;
  return BS_FORMAT.format(usdAmount * bcvRate);
}

function parsePriceText(text){
  if(!text) return null;
  const match = String(text).match(/\$\s*([\d.,]+)/);
  if(!match) return null;
  const num = parseFloat(match[1].replace(',', '.'));
  return isNaN(num) ? null : num;
}

/* Agrega "≈ Bs ..." debajo del precio en cada tarjeta de producto (catálogo, home, búsqueda) */
function injectProductCardBsPrices(){
  if(bcvRate == null) return;
  document.querySelectorAll('.product-card .product-price').forEach(function(el){
    let usdSpan = el.querySelector('.product-price-usd');
    if(!usdSpan){
      const text = el.textContent;
      el.innerHTML = '';
      usdSpan = document.createElement('span');
      usdSpan.className = 'product-price-usd';
      usdSpan.textContent = text;
      el.appendChild(usdSpan);
    }
    const usd = el.dataset.originalUsd
      ? parseFloat(el.dataset.originalUsd) * (1 - (parseFloat(el.dataset.saleRate) || PRODUCT_PROMO_RATE))
      : parsePriceText(usdSpan.textContent);
    const bsFormatted = formatBsNumber(usd);
    if(bsFormatted == null) return;
    let bsSpan = el.querySelector('.product-price-bs');
    if(!bsSpan){
      bsSpan = document.createElement('span');
      bsSpan.className = 'product-price-bs';
      el.appendChild(bsSpan);
    }
    bsSpan.textContent = '≈ Bs ' + bsFormatted;
  });
}

/* Agrega "≈ Bs ... · Tasa BCV: Bs ..." debajo del precio en la ficha de producto (PDP) */
function injectPdpBsPrice(){
  if(bcvRate == null) return;
  const priceEl = document.getElementById('pdp-price');
  const bsEl = document.getElementById('pdp-price-bs');
  if(!priceEl || !bsEl) return;
  const row = priceEl.closest('.pdp-price-row');
  const onSale = row && row.classList.contains('on-sale');
  const usd = parsePriceText(priceEl.textContent) * (onSale ? 1 - (parseFloat(row.dataset.saleRate) || PRODUCT_PROMO_RATE) : 1);
  const bsFormatted = formatBsNumber(usd);
  if(bsFormatted == null) return;
  bsEl.textContent = '≈ Bs ' + bsFormatted + ' · Tasa BCV: Bs ' + formatBsNumber(1);
}

/* ---------- Eventos de embudo para GA4 (view_item / add_to_cart / begin_checkout) ----------
   Antes el sitio solo mandaba el pageview automático — no había forma de ver en
   qué paso se cae la gente entre entrar y llegar a WhatsApp. */
function trackEvent(name, params){
  try { if(typeof gtag === 'function') gtag('event', name, params || {}); } catch(e){}
}

/* ---------- Carrito real (localStorage) ---------- */
const CART_STORAGE_KEY = 'apex_cart';

function getCart(){
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch(e){
    return [];
  }
}

function saveCart(cart){
  try {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  } catch(e){
    console.error('No se pudo guardar el carrito: ' + e);
  }
}

function cartTotalQty(cart){
  return cart.reduce(function(sum, item){ return sum + item.quantity; }, 0);
}

function initCartCount(){
  const totalQty = cartTotalQty(getCart());
  document.querySelectorAll('[data-cart-count]').forEach(function(el){
    el.textContent = totalQty;
  });
}

// Tope de unidades por línea del carrito. Antes era 10 pensando en "cantidad
// de tarros/paquetes"; ahora que las cajas (x6/x12/x24) se guardan como
// unidades individuales para poder mezclar sabores, 10 sería demasiado bajo
// (ni siquiera cabría una sola caja de x12).
const CART_LINE_QTY_MAX = 120;

/* Agrega un producto al carrito real, combinando cantidad si ya existe la misma variante. */
/* ---------- Avisos para lectores de pantalla ----------
   Región aria-live compartida: cambios que solo se ven ("Agregado ✓",
   cantidades en el carrito) también se anuncian. */
let liveRegion = null;
function initLiveRegion(){
  if(liveRegion) return;
  liveRegion = document.createElement('div');
  liveRegion.className = 'visually-hidden';
  liveRegion.setAttribute('role', 'status');
  liveRegion.setAttribute('aria-live', 'polite');
  document.body.appendChild(liveRegion);
}
function announce(text){
  initLiveRegion();
  liveRegion.textContent = '';
  setTimeout(function(){ liveRegion.textContent = text; }, 50);
}

/* Honey Stinger todavía no tiene inventario ("Próximamente"): no se puede agregar al carrito. */
function isComingSoonItem(item){
  return /honey stinger/i.test((item.brand || '') + ' ' + (item.name || ''));
}

/* No disponible por ahora (hay existencias en otros sabores/presentaciones): no se puede agregar. */
function isOutOfStockItem(item){
  const name = item.name || '';
  return /prote[ií]na en polvo vainilla\s*—\s*600 g/i.test(name) ||
    /fastchews naranja/i.test(name) ||
    /gomas energ[eé]ticas bolt fresa/i.test(name) ||
    (item.kit === true && /masticable saltstick naranja/i.test(item.variant || '')) ||
    (item.kit === true && /prote[ií]na vainilla 600 g/i.test(item.variant || ''));
}

function addItemToCart(item){
  if(isComingSoonItem(item)){
    announce(item.name + ' no está disponible por ahora.');
    return;
  }
  if(isOutOfStockItem(item)){
    announce(item.name + ' no está disponible por ahora.');
    return;
  }
  const cart = getCart();
  const existing = cart.find(function(c){ return c.name === item.name && c.brand === item.brand && c.variant === item.variant; });
  if(existing){
    existing.quantity = Math.min(CART_LINE_QTY_MAX, existing.quantity + item.quantity);
  } else {
    cart.push({
      name: item.name,
      brand: item.brand,
      photo: item.photo,
      variant: item.variant,
      unitPrice: item.unitPrice,
      quantity: Math.min(CART_LINE_QTY_MAX, item.quantity),
      // "family" agrupa sabores de un mismo producto (ej. FastChews Naranja
      // y Frutos Rojos comparten family) para poder sumar unidades entre
      // sabores y aplicar el descuento por cantidad aunque estén mezclados.
      // "tiers" es la tabla de precios por unidad en cada tramo (1/6/12/24)
      // tal como está configurada en la ficha de ese producto.
      family: item.family || null,
      tiers: item.tiers || null,
      kit: !!item.kit,   // kit de Hot Deals: su detalle (variant) se manda también en el pedido
      fixedPrice: !!item.fixedPrice   // kit Apex: precio fijo, no recibe el 10% ni otras promociones
    });
  }
  saveCart(cart);
  initCartCount();
  announce(item.name + ' agregado al carrito.');
  trackEvent('add_to_cart', {
    currency: 'USD',
    value: item.unitPrice * item.quantity,
    items: [{ item_name: item.name, item_brand: item.brand, price: item.unitPrice, quantity: item.quantity }]
  });
}

/* Agrupa el carrito por "family" y recalcula el precio por unidad de cada
   línea según el total combinado de unidades de esa familia (sumando todos
   los sabores). Tramos: si el total llega al umbral de una caja (6/12/24),
   TODAS las unidades de esa familia pagan el precio por unidad de esa caja,
   sin importar cómo estén repartidas entre sabores. No modifica el carrito
   guardado — devuelve una copia con el unitPrice ya recalculado. */
function applyFamilyPricing(cart){
  const totalsByFamily = {};
  cart.forEach(function(item){
    if(!item.family) return;
    totalsByFamily[item.family] = (totalsByFamily[item.family] || 0) + item.quantity;
  });

  return applyPairBagPricing(cart.map(function(item){
    if(!item.family || !item.tiers || !item.tiers.length) return item;
    const totalQty = totalsByFamily[item.family];
    let bestTier = item.tiers[0];
    item.tiers.forEach(function(tier){
      if(totalQty >= tier.units && tier.units >= bestTier.units) bestTier = tier;
    });
    if(bestTier.unitPrice === item.unitPrice && bestTier.units <= 1) return item;
    const priced = Object.assign({}, item);
    priced.unitPrice = bestTier.unitPrice;
    priced.appliedTierUnits = bestTier.units;
    return priced;
  }));
}

/* 2 bolsas de Hidratante Going de 300 g (cualquier sabor, mezclados o no) = $47,50 en vez de $51,98.
   Cada pareja del carrito se cobra a ese precio; la bolsa que sobra paga el normal. Como todas valen lo mismo,
   el descuento se reparte parejo entre las bolsas (2 bolsas = $23,75 c/u; 3 = $47,50 + $25,99). */
const PAIR_BAG_PRICE = 47.50;
function isPairBagItem(item){
  // Desde la ficha el "300 g" viaja en variant ("presentación de 300 g"); desde Hot Deals va en el nombre.
  const text = (item.name || '') + ' ' + (item.variant || '');
  return !item.kit && /hidratante/i.test(item.name || '') && /300 g/i.test(text) && /going/i.test((item.brand || '') + ' ' + (item.name || ''));
}
function applyPairBagPricing(cart){
  const bags = cart.filter(isPairBagItem);
  const total = bags.reduce(function(n, i){ return n + i.quantity; }, 0);
  const pairs = Math.floor(total / 2);
  if(!pairs) return cart;
  return cart.map(function(item){
    if(!isPairBagItem(item)) return item;
    const saving = 2 * item.unitPrice - PAIR_BAG_PRICE;
    if(saving <= 0) return item;
    const priced = Object.assign({}, item);
    priced.unitPrice = item.unitPrice - (pairs * saving) / total;
    priced.appliedPair = true;
    return priced;
  });
}

// Lee cuántas unidades representa una píldora de presentación ("Individual" = 1,
// "Caja x6" = 6, etc.) a partir de su propio texto, para no depender de ningún
// atributo nuevo en el HTML.
function pillUnits(pill){
  if(!pill) return 1;
  const match = pill.textContent.trim().match(/Caja\s*x\s*(\d+)/i);
  return match ? parseInt(match[1], 10) : 1;
}

/* Lee el producto/precio/foto actuales de la ficha (ya reflejan el sabor/presentación elegidos) y lo agrega al carrito real.
   Si la ficha tiene selector de "Presentación" (cajas de 6/12/24), la cantidad
   se guarda como unidades individuales (no cajas) y se etiqueta con una
   "family" — así el carrito puede sumar unidades de distintos sabores de la
   misma ficha y aplicar el descuento por volumen aunque el cliente mezcle. */
function addProductToCart(quantity){
  const titleEl = document.getElementById('pdp-main-title');
  const priceEl = document.getElementById('pdp-price');
  const brandEl = document.querySelector('.pdp-brand');
  const photoEl = document.getElementById('pdp-main-photo');
  const unitEl = document.querySelector('.pdp-price-unit');
  if(!titleEl || !priceEl) return;

  const presentationGroup = document.querySelector('[data-pill-group="presentation"]');
  const totalPrice = parseFloat(priceEl.textContent.replace(/[^0-9,.-]/g, '').replace(',', '.')) || 0;

  let family = null;
  let tiers = null;
  let units = 1;

  if(presentationGroup){
    const activePill = presentationGroup.querySelector('.pill--active') || presentationGroup.querySelector('.pill');
    units = pillUnits(activePill);
    tiers = Array.from(presentationGroup.querySelectorAll('.pill')).map(function(pill){
      const n = pillUnits(pill);
      const total = parseFloat(pill.dataset.price) || 0;
      return { units: n, unitPrice: n > 0 ? total / n : total };
    });
    family = window.location.pathname;
  }

  const totalUnits = units * quantity;
  const unitPrice = units > 0 ? totalPrice / units : totalPrice;

  addItemToCart({
    name: titleEl.textContent.trim(),
    brand: brandEl ? brandEl.textContent.trim() : '',
    photo: photoEl ? photoEl.src : '',
    variant: family ? (totalUnits + ' unidad' + (totalUnits === 1 ? '' : 'es')) : (unitEl ? unitEl.textContent.trim() : ''),
    unitPrice: unitPrice,
    quantity: family ? totalUnits : quantity,
    family: family,
    tiers: tiers
  });
}

/* Lee el producto/precio/foto de una tarjeta de catálogo y lo agrega al carrito real. */
function addCardToCart(card){
  if(!card) return;
  const nameEl = card.querySelector('.product-name');
  const priceEl = card.querySelector('.product-price');
  const brandEl = card.querySelector('.product-brand');
  const photoEl = card.querySelector('.product-photo');
  if(!nameEl || !priceEl) return;

  // Kit: un solo producto con precio propio; el contenido viaja en "variant" y también en el nombre del pedido (ver el envío)
  if(card.hasAttribute('data-kit')){
    addItemToCart({
      name: nameEl.textContent.trim(),
      brand: brandEl ? brandEl.textContent.trim() : '',
      photo: photoEl ? photoEl.src : '',
      variant: card.dataset.kitContents || '',
      unitPrice: parseFloat(card.dataset.kitPrice) || 0,
      quantity: 1,
      kit: true
    });
    return;
  }

  addItemToCart({
    name: nameEl.textContent.trim(),
    brand: brandEl ? brandEl.textContent.trim() : '',
    photo: photoEl ? photoEl.src : '',
    variant: '',
    unitPrice: parseFloat(priceEl.dataset.originalUsd) || parsePriceText(priceEl.textContent) || 0,
    quantity: 1
  });
}

/* ---------- Botón "Agregar al carrito" en las tarjetas de catálogo ---------- */
function initCardAddToCartButtons(){
  document.querySelectorAll('[data-add-to-cart-card]').forEach(function(btn){
    btn.addEventListener('click', function(e){
      e.preventDefault();
      e.stopPropagation();
      addCardToCart(btn.closest('.product-card'));
      btn.classList.add('added');
      const label = btn.textContent;
      btn.textContent = 'Agregado ✓';
      setTimeout(function(){ btn.textContent = label; btn.classList.remove('added'); }, 1400);
    });
  });
}

/* El nombre del producto siempre termina en la marca, pero para Going se
   usa la forma corta "Going" en vez del nombre completo "Going Nutrición"
   (que sí se sigue mostrando tal cual en la etiqueta de marca aparte). */
function shortBrandName(brand){
  return brand === 'Going Nutrición' ? 'Going' : brand;
}

function escapeHtml(str){
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------- Mega menú (escritorio) ---------- */
function initMegaMenu(){
  const items = document.querySelectorAll('.nav-item.has-mega');
  items.forEach(function(item){
    let closeTimer = null;
    const trigger = item.querySelector('.nav-trigger');

    function open(){
      clearTimeout(closeTimer);
      items.forEach(function(other){ if(other !== item) other.classList.remove('open'); });
      item.classList.add('open');
      if(trigger) trigger.setAttribute('aria-expanded', 'true');
    }
    function close(){
      closeTimer = setTimeout(function(){
        item.classList.remove('open');
        if(trigger) trigger.setAttribute('aria-expanded', 'false');
      }, 120);
    }

    item.addEventListener('mouseenter', open);
    item.addEventListener('mouseleave', close);
    item.addEventListener('focusin', open);
    item.addEventListener('focusout', function(e){
      if(!item.contains(e.relatedTarget)) close();
    });

    if(trigger){
      trigger.setAttribute('aria-expanded', 'false');
      trigger.addEventListener('click', function(){
        const isOpen = item.classList.contains('open');
        items.forEach(function(other){ other.classList.remove('open'); });
        if(!isOpen){ item.classList.add('open'); trigger.setAttribute('aria-expanded', 'true'); }
        else { trigger.setAttribute('aria-expanded', 'false'); }
      });
    }
  });

  document.addEventListener('keydown', function(e){
    if(e.key === 'Escape'){
      items.forEach(function(item){ item.classList.remove('open'); });
    }
  });
}

/* ---------- Menú móvil ---------- */
function initMobileMenu(){
  const toggle = document.querySelector('.menu-toggle');
  const panel = document.querySelector('.mobile-nav');
  if(!toggle || !panel) return;

  const header = document.querySelector('.site-header');
  /* El panel arranca justo debajo del encabezado: con la barra de envío visible (arriba del todo) el encabezado
     queda más abajo de 70px y el panel lo tapaba. */
  function placePanel(){
    if(header) panel.style.top = Math.max(header.getBoundingClientRect().bottom, 0) + 'px';
  }

  toggle.addEventListener('click', function(){
    const isOpen = panel.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(isOpen));
    /* Sin overflow:hidden en el body: en iPhone rompía el encabezado sticky y la hamburguesa desaparecía al hacer scroll */
    if(isOpen) placePanel();
  });
  window.addEventListener('scroll', function(){
    if(panel.classList.contains('open')) placePanel();
  }, { passive: true });
}

/* ---------- Boletín ----------
   Formulario del inicio: manda el correo a /api/suscribir (el Worker lo guarda en Supabase). Solo el correo; el campo oculto "website" es una trampa para robots. */
function initNewsletterForms(){
  document.querySelectorAll('[data-aviso-form]').forEach(function(form){
    const input = form.querySelector('input[type="email"]');
    const trap = form.querySelector('input[name="website"]');
    const btn = form.querySelector('button[type="submit"]');
    const box = form.closest('.aviso-caja') || form.parentNode;
    const success = box.querySelector('[data-aviso-exito]');
    const error = box.querySelector('[data-aviso-error]');
    function mostrarError(msg){ if(error){ error.textContent = msg; error.hidden = false; } }
    form.addEventListener('submit', async function(e){
      e.preventDefault();
      if(error) error.hidden = true;
      const email = input ? input.value.trim() : '';
      if(!email || !/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)){ mostrarError('Escribe un correo válido, por ejemplo nombre@correo.com.'); if(input) input.focus(); return; }
      if(btn){ btn.disabled = true; btn.textContent = 'Enviando…'; }
      try {
        const res = await fetch('/api/suscribir', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email, website: trap ? trap.value : '' }) });
        let j = null;
        try { j = await res.json(); } catch(err){}
        if(!res.ok || !j || j.ok !== true) throw new Error((j && j.error) || (res.status === 429 ? 'Demasiados intentos. Espera un minuto y vuelve a probar.' : 'No se pudo guardar. Intenta otra vez.'));
        if(j.clave && /^[0-9a-f]{32}$/.test(j.clave)){ try { localStorage.setItem('apex_sub', j.clave); } catch(err){} }   // el navegador recuerda al suscriptor (no su correo)
        form.hidden = true;
        if(success){
          // Solo a una suscripción nueva se le manda el código; si el correo ya estaba, se le dice dónde está.
          if(!j.clave) success.textContent = 'Ese correo ya estaba suscrito. Para tu 10%, escribe este mismo correo en el carrito (con la casilla marcada) y se aplica solo.';
          success.classList.add('visible');
        }
        form.dispatchEvent(new CustomEvent('newsletter:ok', { bubbles: true }));
        if(typeof trackEvent === 'function'){ try { trackEvent('generate_lead', { method: 'newsletter' }); } catch(err){} }
      } catch(err){
        mostrarError(err.message || 'No se pudo guardar. Intenta otra vez.');
        if(btn){ btn.disabled = false; btn.textContent = 'Suscribirme'; }
      }
    });
  });
}

/* ---------- Newsletter: cartelito flotante (en todas las páginas, menos el carrito) ----------
   Se arma aquí (un solo lugar) y se pone al final de cada página. Sale a los 8 s o al bajar el 25% de la página; en las páginas siguientes de la misma
   visita sale a los 2,5 s. Se queda en todas las páginas hasta que la persona se suscribe (nunca más) o toca la × (se esconde por 6 horas: si vuelve
   otro día y no se había suscrito, le sale otra vez). Sin animación (solo el carrusel puede animar al entrar) y sin quitarle el foco a nada: no es modal.
   En el carrito no sale, para no estorbar la compra. */
const AVISO_HTML = '<button class="aviso-flotante-cerrar" type="button" data-aviso-cerrar aria-label="Cerrar el aviso del newsletter">&times;</button>' +
  '<div class="aviso-caja"><p class="eyebrow">Newsletter de Apex</p><h2 class="h-28">10% de descuento</h2>' +
  '<p class="aviso-texto">Suscríbete a nuestro newsletter y obtén un <strong>10% de descuento</strong> en tu compra. Se aplica solo cuando escribes tu correo en el carrito.</p>' +
  '<form class="aviso-form" data-aviso-form novalidate><label class="visually-hidden" for="aviso-correo">Tu correo</label>' +
  '<input id="aviso-correo" type="email" name="email" inputmode="email" autocomplete="email" placeholder="tu@correo.com" maxlength="254" required>' +
  '<input class="aviso-trampa" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">' +
  '<button class="btn btn--primary" type="submit">Suscribirme</button></form>' +
  '<p class="aviso-error" data-aviso-error role="alert" hidden></p>' +
  '<p class="aviso-exito" data-aviso-exito role="status">¡Listo! Tu 10% de descuento ya está activo: se aplica solo en tu carrito. Te enviamos un correo de bienvenida; si no lo ves, revisa Promociones o Spam y muévelo a Principal.</p>' +
  '<p class="aviso-nota">Al suscribirte aceptas recibir correos de Apex Nutrición, incluidos avisos de los productos que veas en el sitio. Puedes darte de baja en cualquier momento desde un enlace en cada correo.</p></div>';

function avisoSuscrito(){
  try { if(localStorage.getItem('apex_sub')) return true; const p = JSON.parse(localStorage.getItem('apex_newsletter') || 'null'); return !!(p && p.estado === 'suscrito'); }
  catch(e){ return false; }
}
function crearAvisoFlotante(){
  // Para probar: abrir cualquier página con ?aviso=1 borra las marcas de este navegador (suscrito, cerrado) y el cartelito vuelve a salir.
  try { if(new URLSearchParams(location.search).has('aviso')){ ['apex_sub', 'apex_newsletter'].forEach(function(k){ localStorage.removeItem(k); }); ['apex_aviso_cerrado', 'apex_aviso_visto'].forEach(function(k){ sessionStorage.removeItem(k); }); } } catch(e){}
  if(document.querySelector('[data-aviso-flotante]')) return;
  if(/carrito\.html$/.test(location.pathname)) return;      // en el carrito no estorba la compra
  if(avisoSuscrito()) return;                                 // ya está suscrito: ni se arma
  const box = document.createElement('aside');
  box.className = 'aviso-flotante';
  box.setAttribute('data-aviso-flotante', '');
  box.setAttribute('aria-label', 'Newsletter de Apex');
  box.hidden = true;
  box.innerHTML = AVISO_HTML;
  document.body.appendChild(box);
}
function initNewsletterFloat(){
  const box = document.querySelector('[data-aviso-flotante]');
  if(!box) return;
  const KEY = 'apex_newsletter';
  function leer(){ try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch(e){ return null; } }
  function guardar(estado, ms){ try { localStorage.setItem(KEY, JSON.stringify({ estado: estado, hasta: ms ? Date.now() + ms : 0 })); } catch(e){} }
  const prev = leer();
  if(prev && prev.estado === 'suscrito') return;   // solo suscribirse lo apaga para siempre
  let cerrado = false;
  try { cerrado = sessionStorage.getItem('apex_aviso_cerrado') === '1'; } catch(e){}   // la × lo esconde solo durante esta visita: al volver, sale otra vez
  let visto = false, timer = null;
  function cerrar(){ try { sessionStorage.setItem('apex_aviso_cerrado', '1'); } catch(e){} box.hidden = true; }
  function mostrar(){
    if(visto) return; visto = true;
    clearTimeout(timer); window.removeEventListener('scroll', alBajar);
    try { sessionStorage.setItem('apex_aviso_visto', '1'); } catch(e){}
    box.hidden = false;
  }
  function alBajar(){
    const h = document.documentElement.scrollHeight - window.innerHeight;
    if(h > 0 && window.scrollY / h >= 0.15) mostrar();
  }
  let yaVisto = false;
  try { yaVisto = sessionStorage.getItem('apex_aviso_visto') === '1'; } catch(e){}
  if(!cerrado) timer = setTimeout(mostrar, yaVisto ? 1000 : 1500);   // antes 5 s / 2 s: el dueño lo sentía muy tardado
  if(!cerrado && !yaVisto) window.addEventListener('scroll', alBajar, { passive: true });
  box.querySelector('[data-aviso-cerrar]').addEventListener('click', cerrar);
  box.addEventListener('keydown', function(e){ if(e.key === 'Escape') cerrar(); });
  box.addEventListener('newsletter:ok', function(){ guardar('suscrito', 0); setTimeout(function(){ box.hidden = true; }, 6000); });
  // Botón "Quiero mi 10%" del banner del inicio: abre el cartelito (aunque se haya cerrado con la ×) y deja listo el campo. Si ya se suscribió, el enlace sigue al carrito.
  document.querySelectorAll('[data-abrir-newsletter]').forEach(function(a){
    a.addEventListener('click', function(e){
      if(avisoSuscrito()) return;
      e.preventDefault();
      mostrar(); box.hidden = false;
      const campo = box.querySelector('input[type="email"]');
      if(campo) campo.focus();
    });
  });
}

/* ---------- App instalable (2026-12-31) ----------
   apex.webmanifest permite agregar la tienda a la pantalla del teléfono. No hay service worker a propósito: nada queda guardado, la app siempre muestra los precios al día.
   Dos entradas, solo en teléfonos y tabletas y nunca dentro de la app ya instalada: la opción "Instala la app" del menú (siempre) y un aviso pequeño (desde la segunda
   página de la visita, nunca junto al cartelito del newsletter ni en el carrito; al cerrarlo descansa 30 días). Android abre su propia ventana de instalar; donde no la
   hay (iPhone, navegador de Instagram) salen los pasos. Para probar: ?app=1 borra las marcas y muestra el aviso. */
let apexInstalar = null, instalarApp = null;
window.addEventListener('beforeinstallprompt', function(e){ e.preventDefault(); apexInstalar = e; });
/* Se arma 2,5 s después de cargar la página (o al tocar el menú, si es antes), para no competir con la carga. */
function initAppInstalable(){
  let listo = false;
  function arrancar(){ if(!listo){ listo = true; armarAppInstalable(); } }
  const menu = document.querySelector('.menu-toggle');
  if(menu) menu.addEventListener('click', arrancar);
  document.querySelectorAll('[data-instalar-app]').forEach(function(b){ b.addEventListener('click', function(){ arrancar(); if(instalarApp) instalarApp(); }); });   // banner del inicio
  function esperar(){ setTimeout(arrancar, 2500); }
  if(document.readyState === 'complete') esperar(); else window.addEventListener('load', esperar);
}
function armarAppInstalable(){
  const nav = document.querySelector('#mobile-nav');
  const instalada = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  if(!nav || instalada || !window.matchMedia('(pointer: coarse)').matches) return;
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const dentroDeRed = /Instagram|FBAN|FBAV|TikTok|musical_ly|Bytedance/i.test(ua);
  const KEY = 'apex_app_aviso';
  let aviso = null;
  function medir(nombre){ if(typeof gtag === 'function') gtag('event', nombre); }
  function descansar(dias){ try { localStorage.setItem(KEY, String(Date.now() + dias * 864e5)); } catch(e){} if(aviso) aviso.hidden = true; }

  function pasos(){
    if(dentroDeRed) return ['Toca los tres puntos <strong>•••</strong> de arriba.', 'Elige <strong>Abrir en el navegador</strong>.', 'Ya en el navegador, abre el menú de Apex y toca <strong>Instala la app</strong>.'];
    if(ios) return ['Toca <strong>Compartir</strong>, el cuadro con una flecha hacia arriba. Si no lo ves, toca antes los tres puntos <strong>•••</strong>.', 'Elige <strong>Agregar a inicio</strong>.', 'Toca <strong>Agregar</strong>.'];
    return ['Abre el menú del navegador (los tres puntos).', 'Elige <strong>Instalar app</strong> o <strong>Agregar a la pantalla principal</strong>.', 'Confirma.'];
  }
  function mostrarPasos(){
    let d = document.querySelector('.app-pasos');
    if(!d){
      d = document.createElement('dialog');
      d.className = 'app-pasos';
      d.setAttribute('aria-labelledby', 'app-pasos-titulo');
      d.innerHTML = '<img src="/assets/app/icon-192.png?v=2" alt="" width="56" height="56"><h2 class="h-28" id="app-pasos-titulo">Instala la app de Apex</h2>' +
        '<ol class="promo-steps">' + pasos().map(function(p){ return '<li><span>' + p + '</span></li>'; }).join('') + '</ol>' +
        '<button type="button" class="btn btn--primary" data-app-cerrar>Entendido</button>';
      document.body.appendChild(d);
      d.querySelector('[data-app-cerrar]').addEventListener('click', function(){ d.close(); });
      d.addEventListener('click', function(e){ if(e.target === d) d.close(); });
    }
    if(d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  function instalar(){
    medir('app_instalar_clic');
    if(!apexInstalar){ mostrarPasos(); return; }
    const pregunta = apexInstalar;
    apexInstalar = null;   // el navegador solo deja usarla una vez
    pregunta.prompt();
    pregunta.userChoice.then(function(r){ descansar(r.outcome === 'accepted' ? 365 : 30); });
  }

  instalarApp = instalar;
  const enlace = document.createElement('button');
  enlace.type = 'button';
  enlace.className = 'mobile-plain mobile-app';
  enlace.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 7v7m-3-3 3 3 3-3"/></svg>INSTALA LA APP';
  enlace.addEventListener('click', instalar);
  nav.appendChild(enlace);
  window.addEventListener('appinstalled', function(){ medir('app_instalada'); descansar(365); enlace.hidden = true; });

  const prueba = new URLSearchParams(location.search).has('app');
  let paginas = 1, hasta = 0, newsletterCerrado = false;
  try {
    if(prueba) localStorage.removeItem(KEY);
    paginas = (Number(sessionStorage.getItem('apex_app_paginas')) || 0) + 1;
    sessionStorage.setItem('apex_app_paginas', String(paginas));
    hasta = Number(localStorage.getItem(KEY)) || 0;
    newsletterCerrado = sessionStorage.getItem('apex_aviso_cerrado') === '1';
  } catch(e){ return; }
  if(!prueba && (paginas < 2 || dentroDeRed || Date.now() < hasta || /carrito\.html$/.test(location.pathname) || !(newsletterCerrado || avisoSuscrito()))) return;
  setTimeout(function(){
    const news = document.querySelector('[data-aviso-flotante]');
    if((news && !news.hidden) || nav.classList.contains('open') || (!ios && !apexInstalar && !prueba)) return;   // en Android solo si de verdad se puede instalar
    aviso = document.createElement('aside');
    aviso.className = 'aviso-app';
    aviso.setAttribute('aria-label', 'Instala la app de Apex');
    aviso.innerHTML = '<img src="/assets/app/icon-192.png?v=2" alt="" width="48" height="48"><p><strong>Apex en tu teléfono</strong>Compra más rápido, sin buscar la página.</p>' +
      '<button type="button" class="btn btn--primary" data-app-si>Instalar</button><button type="button" class="aviso-app-cerrar" data-app-no aria-label="Cerrar">×</button>';
    aviso.querySelector('[data-app-si]').addEventListener('click', instalar);
    aviso.querySelector('[data-app-no]').addEventListener('click', function(){ descansar(30); });
    document.body.appendChild(aviso);
    const wa = document.querySelector('.wa-float');   // en las fichas el botón de WhatsApp sube sobre la barra de compra: ahí el aviso no cabe y no sale
    if(wa && wa.getBoundingClientRect().top < aviso.getBoundingClientRect().bottom && wa.offsetWidth){ aviso.remove(); aviso = null; return; }
    document.querySelectorAll('[data-abrir-newsletter]').forEach(function(a){ a.addEventListener('click', function(){ if(aviso) aviso.hidden = true; }); });
    medir('app_aviso_visto');
  }, 300);
}

/* Franja del newsletter del inicio: solo anuncia el 10% (sin campo ni botón); la suscripción se hace en el cartelito flotante. A quien ya se suscribió no se le muestra,
   y al suscribirse desde el cartelito se esconde. */
function initFranjaNewsletter(){
  const franja = document.querySelector('[data-franja-newsletter]');
  if(!franja) return;
  if(avisoSuscrito()) franja.hidden = true;
  document.addEventListener('newsletter:ok', function(){ setTimeout(function(){ franja.hidden = true; }, 6000); });
}

/* ---------- Kits Apex (kits.html) ----------
   Tres kits de precio fijo donde el cliente elige los sabores: 6 hidratantes Going ($9,99), 6 geles Going ($19,99) y el de 9 productos ($39,99). Cada kit va al
   carrito como UNA línea (kit: true, fixedPrice: true) con los sabores elegidos en "variant"; el detalle viaja también en el nombre del pedido.
   No reciben el 10% del newsletter ni otras promociones (discountRateForItem). */
function initArmaTuKit(){
  document.querySelectorAll('[data-kit-nav]').forEach(function(kit){
    const btn = kit.querySelector('[data-agregar]');
    const contadores = Array.from(kit.querySelectorAll('[data-contador]'));
    const unicos = Array.from(kit.querySelectorAll('[data-unico]'));
    const esNueve = kit.dataset.kitId === 'nueve';

    function cantidades(c){
      return Array.from(c.querySelectorAll('[data-sabor]')).map(function(r){ return { sabor: r.dataset.sabor, n: parseInt(r.querySelector('output').textContent, 10) || 0 }; });
    }
    function suma(c){ return cantidades(c).reduce(function(a, x){ return a + x.n; }, 0); }
    function precio(){ return parseFloat(kit.dataset.kitPrecio); }
    function listo(){
      return contadores.every(function(c){ return suma(c) === parseInt(c.dataset.total, 10); }) &&
             unicos.every(function(u){ return !!u.querySelector('[aria-pressed="true"]'); });
    }
    function pintar(){
      contadores.forEach(function(c){
        const total = parseInt(c.dataset.total, 10), s = suma(c);
        const cuenta = c.querySelector('[data-cuenta]');
        cuenta.textContent = s === total ? '✓ ' + s + ' de ' + total + ' elegidos' : 'Llevas ' + s + ' de ' + total;
        cuenta.classList.toggle('ok', s === total);
        c.querySelectorAll('[data-mas]').forEach(function(b){ b.disabled = s >= total; });
        c.querySelectorAll('[data-sabor]').forEach(function(r){ r.querySelector('[data-menos]').disabled = (parseInt(r.querySelector('output').textContent, 10) || 0) === 0; });
      });
      const ok = listo();
      btn.disabled = !ok;
      btn.textContent = ok ? 'Agregar al carrito · ' + formatPrice(precio()) : (esNueve ? 'Elige tus sabores' : 'Elige tus 6 sabores');
    }
    function descripcion(c){
      return cantidades(c).filter(function(x){ return x.n > 0; }).map(function(x){ return x.n + ' ' + x.sabor; }).join(', ');
    }
    kit.querySelectorAll('[data-sabor]').forEach(function(r){
      const out = r.querySelector('output');
      const c = r.closest('[data-contador]');
      r.querySelector('[data-mas]').addEventListener('click', function(){ if(suma(c) < parseInt(c.dataset.total, 10)){ out.textContent = String((parseInt(out.textContent, 10) || 0) + 1); pintar(); } });
      r.querySelector('[data-menos]').addEventListener('click', function(){ const v = parseInt(out.textContent, 10) || 0; if(v > 0){ out.textContent = String(v - 1); pintar(); } });
    });
    unicos.forEach(function(u){
      u.querySelectorAll('[data-valor]').forEach(function(o){
        o.addEventListener('click', function(){
          u.querySelectorAll('[data-valor]').forEach(function(x){ x.setAttribute('aria-pressed', String(x === o)); });
          pintar();
        });
      });
    });
    btn.addEventListener('click', function(){
      if(!listo()) return;
      const nombre = kit.dataset.kitNombre;
      let variant;
      if(esNueve){
        // Mismo orden que en pantalla: hidratación, gel y barras.
        variant = Array.from(kit.querySelectorAll('.kit-grupo')).map(function(g){
          return g.dataset.nombre + (g.hasAttribute('data-contador') ? ': ' + descripcion(g) : ' ' + g.querySelector('[aria-pressed="true"]').dataset.valor);
        }).concat('Cápsula de sal SaltStick').join(' · ');
      } else {
        variant = descripcion(contadores[0]);
      }
      addItemToCart({ name: nombre, brand: kit.dataset.kitMarca, photo: kit.dataset.kitFoto, variant: variant, unitPrice: precio(), quantity: 1, family: null, tiers: null, kit: true, fixedPrice: true });
      announce(nombre + ' agregado al carrito.');
      btn.textContent = 'Agregado ✓ · Ver el carrito';
      btn.classList.add('is-agregado');
      btn.onclick = function(){ location.href = 'carrito.html'; };
      setTimeout(function(){ btn.onclick = null; btn.classList.remove('is-agregado'); pintar(); }, 3200);
      try { trackEvent('add_to_cart', { currency: 'USD', value: precio(), items: [{ item_name: nombre, item_brand: kit.dataset.kitMarca, price: precio(), quantity: 1 }] }); } catch(e){}
    });
    pintar();
  });
}

/* ---------- Etiquetas "Nueva imagen" y "Nuevo sabor" ----------
   Se ponen solas, según la foto, en la esquina de cada tarjeta de producto y de la foto principal de la ficha (ahí cambian con el sabor elegido).
   Un solo lugar para todas las páginas; también revisa tarjetas que se pinten después (búsqueda, filtros).
   - Nueva imagen: hidratantes y barras Endurance de Going (empaque rediseñado).
   - Nuevo sabor: barra Cookie Dough de Probar. */
const ETIQUETAS_FOTO = [
  { re: /assets\/going\/(hidratante-(sobre-)?(uva|coco|pitaya)|barra-(chocolate-mani|frutos))\./, texto: 'Nueva imagen' },
  { re: /assets\/probar\/[a-z0-9-]*cookie[a-z0-9-]*\./, texto: 'Nuevo sabor' }
];
function initEtiquetaNuevaImagen(){
  function textoPara(img){
    const e = ETIQUETAS_FOTO.find(function(x){ return x.re.test(img.getAttribute('src') || ''); });
    return e ? e.texto : '';
  }
  function poner(caja, texto){
    const actual = caja.querySelector('.tag--nueva-imagen');
    if(!texto){ if(actual) actual.remove(); return; }
    if(actual){ if(actual.textContent !== texto) actual.textContent = texto; return; }
    const t = document.createElement('span');
    t.className = 'tag tag--nueva-imagen';
    t.textContent = texto;
    caja.appendChild(t);
  }
  function marcar(){
    document.querySelectorAll('.product-media').forEach(function(m){
      const img = m.querySelector('img.product-photo');
      if(img) poner(m, textoPara(img));
    });
    const main = document.getElementById('pdp-main-photo');
    if(main){
      const g = main.closest('.pdp-gallery') || main.parentNode;
      const texto = textoPara(main);
      if(texto && getComputedStyle(g).position === 'static') g.style.position = 'relative';
      poner(g, texto);
    }
  }
  marcar();
  if('MutationObserver' in window){
    let espera = null;
    new MutationObserver(function(){ clearTimeout(espera); espera = setTimeout(marcar, 150); }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  }
}

/* ---------- Reposición: el enlace del correo (carrito.html?rep=...) ----------
   1) Con ?rep=<enlace> se pide a /api/reponer el carrito guardado de ese pedido y sus datos de entrega; el carrito se arma (reemplaza el de este
      navegador), los datos quedan en sessionStorage y la página se recarga limpia.
   2) Al cargar el carrito se llenan los datos (nombre, teléfono, entrega, estado, zona, C.I. y agencia) y se avisa; todo se puede editar y se pueden agregar más productos. */
function mostrarAvisoReposicion(texto, malo){
  const b = document.getElementById('rep-banner');
  if(!b) return;
  b.textContent = texto; b.hidden = false; b.classList.toggle('rep-banner--error', !!malo);
}
function initReposicion(){
  if(!/carrito\.html$/.test(location.pathname)) return;
  const token = new URLSearchParams(location.search).get('rep');
  if(!token) return;
  if(!/^[0-9a-f]{32}$/.test(token)){ history.replaceState(null, '', location.pathname); mostrarAvisoReposicion('Este enlace de tu carrito no es válido. Puedes armar tu pedido aquí normalmente.', true); return; }
  document.documentElement.classList.add('rep-cargando');
  fetch('/api/reponer?t=' + token, { credentials: 'omit' })
    .then(function(res){ return res.json().catch(function(){ return null; }).then(function(j){ return { ok: res.ok, j: j }; }); })
    .then(function(r){
      if(!r.ok || !r.j || r.j.ok !== true || !Array.isArray(r.j.carrito) || !r.j.carrito.length) throw new Error((r.j && r.j.error) || 'No se pudo abrir tu carrito.');
      const items = r.j.carrito.map(function(i){
        let photo = i.photo || '';
        try { if(photo) photo = new URL(photo, location.origin + '/').href; } catch(e){}
        return { name: i.name, brand: i.brand || '', photo: photo, variant: i.variant || '', unitPrice: Number(i.unitPrice), quantity: Math.min(CART_LINE_QTY_MAX, Number(i.quantity) || 1), family: i.family || null, tiers: i.tiers || null, kit: !!i.kit, fixedPrice: !!i.fixedPrice };
      }).filter(function(i){ return i.name && i.unitPrice > 0 && !isComingSoonItem(i) && !isOutOfStockItem(i); });
      if(!items.length) throw new Error('Los productos de tu pedido anterior no están disponibles por ahora.');
      saveCart(items);
      try { sessionStorage.setItem('apex_rep_datos', JSON.stringify(r.j.cliente || {})); sessionStorage.setItem('apex_rep_total', String(r.j.carrito.length)); } catch(e){}
      location.replace(location.pathname);
    })
    .catch(function(err){
      document.documentElement.classList.remove('rep-cargando');
      history.replaceState(null, '', location.pathname);
      mostrarAvisoReposicion((err && err.message ? err.message : 'No se pudo abrir tu carrito.') + ' Puedes armar tu pedido aquí normalmente.', true);
    });
}
function rellenarDesdeReposicion(){
  let datos = null, total = 0;
  try { datos = JSON.parse(sessionStorage.getItem('apex_rep_datos') || 'null'); total = Number(sessionStorage.getItem('apex_rep_total')) || 0; sessionStorage.removeItem('apex_rep_datos'); sessionStorage.removeItem('apex_rep_total'); } catch(e){}
  if(!datos) return;
  const $ = function(id){ return document.getElementById(id); };
  const poner = function(id, v){ const el = $(id); if(el && v){ el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } };
  poner('checkout-name', datos.nombre);
  poner('checkout-phone', datos.telefono);
  const pickup = String(datos.zona || '').toLowerCase() === 'pickup';
  const btn = document.querySelector('.delivery-toggle-btn[data-delivery-type="' + (pickup ? 'pickup' : 'delivery') + '"]');
  if(btn) btn.click();
  if(!pickup){
    const sel = $('checkout-state');
    if(sel && datos.estado && Array.from(sel.options).some(function(o){ return o.value === datos.estado; })){ sel.value = datos.estado; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    poner('checkout-zone', datos.zona);
    if(datos.ci || datos.agencia){
      const m = /^\[(MRW|Zoom)\]\s*(.*)$/.exec(String(datos.agencia || ''));
      const carrier = m ? m[1] : 'MRW';
      const cb = document.querySelector('.carrier-btn[data-carrier="' + carrier + '"]');
      if(cb) cb.click();
      poner('checkout-ci', datos.ci);
      poner('checkout-mrw-address', m ? m[2] : datos.agencia);
    }
  }
  mostrarAvisoReposicion('Tu reposición está lista: armamos tu carrito con tu pedido anterior' + (total ? ' (' + total + (total === 1 ? ' producto' : ' productos') + ')' : '') + ' y llenamos tus datos. Revisa todo, cámbialo si quieres o agrega más productos, y toca Comprar para enviarlo.');
}

/* ---------- Newsletter: lo que mira un suscriptor ----------
   Solo si esta persona se suscribió en este navegador (clave guardada al suscribirse) y solo en páginas de producto, categoría o marca: se avisa a
   /api/suscripcion/vista cuál miró (dirección, nombre y foto). Con eso el newsletter le manda por correo el producto que vio. De quien no se
   suscribió no se manda ni se guarda nada. */
function initSeguimientoSuscriptor(){
  let clave = null;
  try { clave = localStorage.getItem('apex_sub'); } catch(e){}
  if(!clave || !/^[0-9a-f]{32}$/.test(clave)) return;
  if(!/^\/(producto|kit-|caja-|bolsa-|categoria|marca)/.test(location.pathname)) return;
  setTimeout(function(){
    if(document.visibilityState !== 'visible') return;
    const q = new URLSearchParams(location.search);
    Array.from(q.keys()).forEach(function(k){ if(!/^(flavor|pack|cat|marca)$/.test(k)) q.delete(k); });
    const ruta = location.pathname + (q.toString() ? '?' + q.toString() : '');
    const h1 = document.querySelector('h1');
    const titulo = ((h1 && h1.textContent) || document.title.split('|')[0] || '').replace(/\s+/g, ' ').trim();
    // La foto es la principal de la ficha (la del sabor que se está viendo); en categorías y marcas no hay una sola foto, y ahí no se manda.
    const foto = document.getElementById('pdp-main-photo');
    let imagen = foto && foto.getAttribute('src') || '';
    try { const u = new URL(imagen, location.href); imagen = u.origin === location.origin ? u.href : ''; } catch(e){ imagen = ''; }
    try { fetch('/api/suscripcion/vista', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true, body: JSON.stringify({ c: clave, ruta: ruta, titulo: titulo, imagen: imagen }) }).catch(function(){}); } catch(e){}
  }, 4000);
}

/* ---------- Botón "Agregar al carrito" del producto destacado del home ---------- */
function initFeatureAddToCart(){
  document.querySelectorAll('[data-add-to-cart-feature]').forEach(function(btn){
    btn.addEventListener('click', function(){
      const grid = btn.closest('.feature-grid');
      if(!grid) return;
      const nameEl = grid.querySelector('.feature-copy h2');
      const photoEl = grid.querySelector('.feature-media img');
      addItemToCart({
        name: nameEl ? nameEl.textContent.trim() : '',
        brand: btn.getAttribute('data-brand') || '',
        photo: photoEl ? photoEl.src : '',
        variant: '',
        unitPrice: parseFloat(btn.getAttribute('data-price')) || 0,
        quantity: 1
      });
      btn.classList.add('added');
      const label = btn.textContent;
      btn.textContent = 'Agregado ✓';
      setTimeout(function(){ btn.textContent = label; btn.classList.remove('added'); }, 1400);
    });
  });
}

/* ---------- Botón "Agregar al carrito" ---------- */
function initAddToCartButtons(){
  document.querySelectorAll('[data-add-to-cart]').forEach(function(btn){
    btn.addEventListener('click', function(){
      addProductToCart(1);
    });
  });
}

/* ---------- Filtros y orden de categoría ---------- */
function initFiltersToggle(){
  const toggle = document.querySelector('.filters-toggle');
  const panel = document.getElementById('filters-panel');
  if(!toggle || !panel) return;

  toggle.addEventListener('click', function(){
    const isOpen = panel.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(isOpen));
  });
}

function parseRange(value){
  const parts = value.split('-').map(Number);
  const min = parts[0];
  const max = parts.length > 1 ? parts[1] : parts[0];
  return { min: min, max: max };
}

const CATEGORY_META = {
  hidratacion: {
    title: 'Hidratación',
    subtitle: 'Electrolitos en polvo, masticables y cápsulas para reponer lo que pierdes por el sudor.',
  },
  proteina: {
    title: 'Proteína',
    subtitle: 'Polvos de proteína para la ventana de recuperación después de entrenar.',
  },
  recuperacion: {
    title: 'Recuperación',
    subtitle: 'Barras energéticas para reponer después del esfuerzo.',
  },
  'geles-energia': {
    title: 'Geles y energía',
    subtitle: 'Geles, waffles y gomas para sostener el ritmo antes, durante y después del entrenamiento. Filtra por cafeína, carbohidratos y sodio por porción para comparar de verdad.',
  },
};

function initCategoryFilters(){
  const grid = document.getElementById('product-grid');
  if(!grid) return;

  const cards = Array.from(grid.querySelectorAll('.product-card'));
  const countEl = document.getElementById('result-count');
  const scopeEl = document.getElementById('result-scope');
  const emptyEl = document.getElementById('cat-empty');
  const sortSelect = document.getElementById('sort-select');
  const clearBtn = document.getElementById('clear-filters');
  const checkboxes = Array.from(document.querySelectorAll('.filters input[type="checkbox"]'));
  const numericGroups = ['caffeine', 'carbs', 'sodium', 'price'];

  const params = new URLSearchParams(window.location.search);
  const activeCategory = params.get('cat');
  const activeSub = params.get('sub');
  const meta = activeCategory && CATEGORY_META[activeCategory];

  const titleEl = document.getElementById('cat-title');
  const subtitleEl = document.getElementById('cat-subtitle');
  const breadcrumbEl = document.getElementById('cat-breadcrumb');
  if(meta){
    if(titleEl) titleEl.textContent = meta.title;
    if(subtitleEl) subtitleEl.textContent = meta.subtitle;
    if(breadcrumbEl) breadcrumbEl.textContent = meta.title;
    document.title = meta.title + ' | Apex Nutrición';
  } else if(activeCategory === null && document.getElementById('cat-title')){
    if(titleEl) titleEl.textContent = 'Catálogo completo';
    if(subtitleEl) subtitleEl.textContent = 'Todo lo que tenemos disponible: geles, hidratación, proteína y barras de las cinco marcas.';
    if(breadcrumbEl) breadcrumbEl.textContent = 'Catálogo completo';
  }

  /* Página de búsqueda (busqueda.html?q=...): solo las tarjetas cuyo nombre, marca, sabor o categoría
     contienen todas las palabras buscadas (sin acentos; "geles" encuentra "gel", "proteinas" encuentra "proteína"). */
  const searchInput = document.getElementById('search-hero-input');
  const query = searchInput ? (params.get('q') || '').trim() : '';
  if(searchInput){
    searchInput.value = query;
    const headerInput = document.getElementById('search-input');
    if(headerInput) headerInput.value = query;
    document.title = (query ? 'Búsqueda: ' + query : 'Todos los productos') + ' | Apex Nutrición';
  }
  const queryWords = normalizeText(query).split(/\s+/).filter(Boolean).map(function(w){
    return w.length > 4 ? w.replace(/(es|s)$/, '') : w;
  });
  function cardWords(card){
    const cat = CATEGORY_META[card.dataset.category];
    return normalizeText(card.textContent + ' ' + (cat ? cat.title : '') + ' ' + (card.dataset.format || '')).split(/[^a-z0-9]+/);
  }
  // Estricto: cada palabra buscada es el comienzo de una palabra de la tarjeta, sobrando a lo más 2 letras
  // ("cafe" encuentra "café" pero no "cafeína"). Si así no hay nada, basta con que aparezca en cualquier parte ("choco").
  function wordsMatch(card, loose){
    const words = cardWords(card);
    return queryWords.every(function(w){
      return words.some(function(t){ return loose ? t.indexOf(w) !== -1 : t.indexOf(w) === 0 && t.length - w.length <= 2; });
    });
  }
  const looseSearch = queryWords.length > 0 && !cards.some(function(c){ return wordsMatch(c, false); });
  function queryOk(card){
    return !queryWords.length || wordsMatch(card, looseSearch);
  }

  /* La marca manda sobre la categoría (pedido del dueño, 2026-12-22): cada marca muestra el total de productos que tiene en
     la tienda y, al marcarla, salen todos, aunque sean de otra categoría. Sin marca elegida solo se ve la categoría abierta. */
  function inCategory(card){
    return !meta || card.dataset.category === activeCategory;
  }
  function inScope(card, selected){
    return queryOk(card) && ((selected.brand || []).length > 0 || inCategory(card));
  }

  function matchesGroup(card, group, selectedValues){
    if(selectedValues.length === 0) return true;
    if(numericGroups.indexOf(group) !== -1){
      const raw = parseFloat(card.dataset[group]);
      return selectedValues.some(function(v){
        const range = parseRange(v);
        return raw >= range.min && raw <= range.max;
      });
    }
    if(group === 'sport'){
      const sports = (card.dataset.sport || '').split(' ');
      return selectedValues.some(function(v){ return sports.indexOf(v) !== -1; });
    }
    return selectedValues.indexOf(card.dataset[group]) !== -1;
  }

  const groups = ['brand', 'format', 'caffeine', 'carbs', 'sodium', 'sport', 'price'];

  function matchesAll(card, selected, except){
    return groups.every(function(g){ return g === except || matchesGroup(card, g, selected[g] || []); });
  }

  /* Números del filtro. Marca: total de la marca. Los demás: cuántos productos saldrían con esa opción y lo que ya está marcado.
     Se esconden las opciones que no existen en lo que se está viendo y los grupos donde no queda nada que elegir. */
  function updateFacetCounts(selected){
    const scoped = cards.filter(function(card){ return inScope(card, selected) && matchesGroup(card, 'brand', selected.brand || []); });
    const searchable = cards.filter(queryOk);
    document.querySelectorAll('.filter-group').forEach(function(groupEl){
      let shown = 0, anyChecked = false;
      groupEl.querySelectorAll('[data-count-for]').forEach(function(span){
        const parts = span.dataset.countFor.split(':');
        const group = parts[0];
        const value = parts.slice(1).join(':');
        const row = span.closest('li');
        const box = row.querySelector('input');
        const base = group === 'brand' ? searchable : scoped;
        const total = base.filter(function(card){ return matchesGroup(card, group, [value]); });
        const results = total.filter(function(card){ return matchesAll(card, selected, group); }).length;
        span.textContent = group === 'brand' ? total.length : results;
        row.hidden = total.length === 0 && !box.checked;
        box.disabled = results === 0 && !box.checked;
        row.classList.toggle('is-off', box.disabled);
        if(!row.hidden) shown++;
        if(box.checked) anyChecked = true;
      });
      groupEl.hidden = shown < 2 && !anyChecked;
    });
  }

  function applyFilters(){
    const selected = {};
    checkboxes.forEach(function(cb){
      if(cb.checked){
        const g = cb.dataset.filterGroup;
        selected[g] = selected[g] || [];
        selected[g].push(cb.value);
      }
    });

    let visibleCount = 0;
    cards.forEach(function(card){
      const match = inScope(card, selected) && matchesAll(card, selected);
      card.style.display = match ? '' : 'none';
      if(match) visibleCount++;
    });

    updateFacetCounts(selected);
    if(countEl) countEl.textContent = visibleCount;
    if(scopeEl) scopeEl.textContent = meta && selected.brand ? ' · toda la tienda' : '';
    if(emptyEl) emptyEl.hidden = visibleCount !== 0;
    grid.hidden = visibleCount === 0;
    const searchTitle = document.getElementById('search-title');
    if(searchTitle) searchTitle.textContent = query
      ? visibleCount + (visibleCount === 1 ? ' resultado' : ' resultados') + ' para «' + query + '»'
      : 'Todos los productos';
  }

  /* En Hidratación, mientras dure el 10% de las bolsas, esas tarjetas van primero. */
  function promoBagFirst(){
    return activeCategory === 'hidratacion' && bagPromoActive();
  }
  function isPromoBagCard(card){
    return !!card.querySelector('[data-bag-promo]');
  }

  // "Destacados": el orden de la página (por marca, o la subcategoría primero), con la categoría abierta antes que el resto.
  let featuredOrder = cards.slice();
  function applySort(){
    const value = sortSelect ? sortSelect.value : 'featured';
    if(value === 'featured'){
      featuredOrder.filter(inCategory).concat(featuredOrder.filter(function(c){ return !inCategory(c); }))
        .forEach(function(card){ grid.appendChild(card); });
      return;
    }
    const sorted = cards.slice().sort(function(a, b){
      switch(value){
        case 'price-asc': return parseFloat(a.dataset.price) - parseFloat(b.dataset.price);
        case 'price-desc': return parseFloat(b.dataset.price) - parseFloat(a.dataset.price);
        case 'rating': return parseFloat(b.dataset.rating) - parseFloat(a.dataset.rating);
        case 'carbs': return parseFloat(b.dataset.carbs) - parseFloat(a.dataset.carbs);
        case 'sodium': return (parseFloat(b.dataset.sodium) || 0) - (parseFloat(a.dataset.sodium) || 0);
        default:
          return (promoBagFirst() ? (isPromoBagCard(b) ? 1 : 0) - (isPromoBagCard(a) ? 1 : 0) : 0)
            || (b.dataset.bestseller === 'true' ? 1 : 0) - (a.dataset.bestseller === 'true' ? 1 : 0)
            || parseFloat(b.dataset.rating) - parseFloat(a.dataset.rating);
      }
    });
    sorted.forEach(function(card){ grid.appendChild(card); });
  }

  checkboxes.forEach(function(cb){ cb.addEventListener('change', applyFilters); });
  if(sortSelect) sortSelect.addEventListener('change', applySort);
  if(clearBtn){
    clearBtn.addEventListener('click', function(){
      checkboxes.forEach(function(cb){ cb.checked = false; });
      applyFilters();
    });
  }

  applyFilters();
  // La regla html[data-cat] de categoria.html solo evita el parpadeo al cargar; desde aquí manda el filtro (una marca puede traer otras categorías).
  document.documentElement.removeAttribute('data-cat');

  // Si el cliente entró desde un enlace de subcategoría (ej. "Geles" dentro de Geles y energía),
  // esos productos se muestran primero —intercalados por marca (Going, Honey, Going, Honey…)—
  // y el resto de la categoría queda debajo.
  if(activeSub){
    const matching = [];
    const rest = [];
    cards.forEach(function(card){
      (card.dataset.format === activeSub ? matching : rest).push(card);
    });

    const byBrand = {};
    const brandOrder = [];
    matching.forEach(function(card){
      const b = card.dataset.brand || '';
      if(!byBrand[b]){ byBrand[b] = []; brandOrder.push(b); }
      byBrand[b].push(card);
    });

    const interleaved = [];
    let pulled = true;
    while(pulled){
      pulled = false;
      brandOrder.forEach(function(b){
        if(byBrand[b].length){ interleaved.push(byBrand[b].shift()); pulled = true; }
      });
    }

    featuredOrder = interleaved.concat(rest);
  }

  if(promoBagFirst()){
    featuredOrder = featuredOrder.filter(isPromoBagCard).concat(featuredOrder.filter(function(c){ return !isPromoBagCard(c); }));
  }
  applySort();
}

/* ---------- Tabla nutricional dinámica por sabor ---------- */
function applyNutrition(el){
  if(!el || !el.dataset.nutrition) return;
  const tbody = document.querySelector('.nutrition-table tbody');
  if(!tbody) return;
  let rows;
  try{ rows = JSON.parse(el.dataset.nutrition); } catch(e){ return; }
  tbody.innerHTML = rows.map(function(r){
    return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>';
  }).join('');
}

/* ---------- Kit Recharge: 1 proteína 600 g + 1 hidratante bolsa 300 g, cualquier sabor, 10% menos ----------
   Página kit-recharge.html: la persona elige el sabor de cada producto; entra al carrito como un solo kit con
   precio propio y el detalle (sabores) viaja en "variant", igual que los kits de Hot Deals. */
const KIT_RECHARGE_PRICE = 52.19;     // (32,00 + 25,99) menos 10%
const KIT_RECHARGE_PHOTO = 'assets/kits/kit-recharge-v2.webp';
function initKitRecharge(){
  const root = document.querySelector('[data-kit-recharge]');
  if(!root) return;
  const state = {};
  root.querySelectorAll('[data-kr-group]').forEach(function(group){
    const key = group.dataset.krGroup;
    const img = root.querySelector('[data-kr-photo="' + key + '"]');
    const label = root.querySelector('[data-kr-label="' + key + '"]');
    const options = Array.from(group.querySelectorAll('.flavor-card'));
    function pick(opt){
      options.forEach(function(o){
        const on = o === opt;
        o.classList.toggle('pill--active', on);
        o.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      state[key] = opt.dataset.flavorName;
      if(label) label.textContent = opt.dataset.flavorName;
      if(img){ img.src = opt.dataset.flavorImg; img.alt = (img.dataset.altPrefix || '') + opt.dataset.flavorName; }
    }
    options.forEach(function(o){ if(!o.disabled) o.addEventListener('click', function(){ pick(o); }); });
    pick(options.find(function(o){ return o.classList.contains('pill--active') && !o.disabled; }) || options.find(function(o){ return !o.disabled; }) || options[0]);
  });
  const add = root.querySelector('[data-kr-add]');
  if(add) add.addEventListener('click', function(){
    addItemToCart({
      name: 'Kit Recharge',
      brand: 'Going Nutrición',
      photo: new URL(KIT_RECHARGE_PHOTO, location.href).href,
      variant: 'Proteína ' + state.proteina + ' 600 g + Hidratante ' + state.hidratante + ' 300 g',
      unitPrice: KIT_RECHARGE_PRICE,
      quantity: parseInt((root.querySelector('.qty-stepper output') || {}).textContent, 10) || 1,   // el selector de cantidad es el de siempre (initQuantitySteppers)
      kit: true
    });
  });
}
function injectKitRechargeBs(){
  const bsEl = document.querySelector('[data-kr-bs]');
  if(!bsEl || bcvRate == null) return;
  const bs = formatBsNumber(KIT_RECHARGE_PRICE);
  if(bs != null) bsEl.textContent = '≈ Bs ' + bs + ' · Tasa BCV: Bs ' + formatBsNumber(1);
}

/* ---------- Oferta "con 3 sachets de regalo" (bolsa de hidratante 300 g o caja x24) ----------
   Una línea de kit del carrito (kit:true): el precio es el de la bolsa o la caja; los 3 sachets de regalo van
   en el detalle (variant), que viaja en el pedido. No entra en el 2x$47,50 ni en los tramos por volumen. */
function initGiftOffer(){
  const root = document.querySelector('[data-gift-offer]');
  if(!root) return;
  const GIFT_QTY = 3;
  const main = root.querySelector('[data-gift-main]');
  const mainOptions = Array.from(main.querySelectorAll('.flavor-card'));
  const rows = Array.from(root.querySelectorAll('[data-gift-row]'));
  const add = root.querySelector('[data-gift-add]');
  const hint = root.querySelector('[data-gift-hint]');
  const countEl = root.querySelector('[data-gift-count]');
  const mainLabel = root.querySelector('[data-gift-label]');
  const counts = {};
  rows.forEach(function(r){ counts[r.dataset.giftRow] = parseInt(r.querySelector('output').textContent, 10) || 0; });
  let mainFlavor = (mainOptions.find(function(o){ return o.classList.contains('pill--active'); }) || mainOptions[0]).dataset.flavorName;

  function total(){ return rows.reduce(function(n, r){ return n + counts[r.dataset.giftRow]; }, 0); }
  function giftText(){
    return rows.filter(function(r){ return counts[r.dataset.giftRow] > 0; })
      .map(function(r){ return counts[r.dataset.giftRow] + ' ' + r.dataset.giftRow; }).join(' + ');
  }
  function refresh(){
    const t = total();
    rows.forEach(function(r){
      r.querySelector('output').textContent = String(counts[r.dataset.giftRow]);
      r.querySelector('[data-gift-minus]').disabled = counts[r.dataset.giftRow] <= 0;
      r.querySelector('[data-gift-plus]').disabled = t >= GIFT_QTY;
    });
    countEl.textContent = t + ' de ' + GIFT_QTY;
    hint.textContent = t === GIFT_QTY ? 'Listo: ' + giftText() + '.' : 'Elige ' + (GIFT_QTY - t) + (GIFT_QTY - t === 1 ? ' sachet más.' : ' sachets más.');
    add.disabled = t !== GIFT_QTY;
  }
  mainOptions.forEach(function(o){
    o.addEventListener('click', function(){
      mainOptions.forEach(function(x){ x.classList.toggle('pill--active', x === o); x.setAttribute('aria-pressed', x === o ? 'true' : 'false'); });
      mainFlavor = o.dataset.flavorName;
      mainLabel.textContent = mainFlavor;
    });
  });
  rows.forEach(function(r){
    const flavor = r.dataset.giftRow;
    r.querySelector('[data-gift-minus]').addEventListener('click', function(){ if(counts[flavor] > 0){ counts[flavor]--; refresh(); } });
    r.querySelector('[data-gift-plus]').addEventListener('click', function(){ if(total() < GIFT_QTY){ counts[flavor]++; refresh(); } });
  });
  add.addEventListener('click', function(){
    if(total() !== GIFT_QTY) return;
    const isBox = root.dataset.giftKind === 'caja';
    addItemToCart({
      name: root.dataset.giftName,
      brand: 'Going Nutrición',
      photo: new URL(root.dataset.giftPhoto, location.href).href,
      variant: (isBox ? 'Caja x24 sabor ' : 'Sabor ') + mainFlavor + ' · 3 sachets de regalo: ' + giftText(),
      unitPrice: parseFloat(root.dataset.giftPrice),
      quantity: parseInt((root.querySelector('.qty-stepper output') || {}).textContent, 10) || 1,
      kit: true
    });
  });
  refresh();
}
function injectGiftBs(){
  const root = document.querySelector('[data-gift-offer]');
  const bsEl = root && root.querySelector('[data-gift-bs]');
  if(!bsEl || bcvRate == null) return;
  const bs = formatBsNumber(parseFloat(root.dataset.giftPrice));
  if(bs != null) bsEl.textContent = '≈ Bs ' + bs + ' · Tasa BCV: Bs ' + formatBsNumber(1);
}

/* ---------- Selector de sabor de la ficha de producto (miniaturas + píldoras + foto principal) ---------- */
/* Sabor no disponible ([data-out-of-stock] en su tarjeta de sabor): la ficha dice "No disponible" y, en lugar de
   "Agregar al carrito", muestra "Te avisamos", que abre WhatsApp con el producto ya escrito. */
function applyPdpStock(opt){
  const row = document.querySelector('.pdp-buy-row');
  const out = !!(opt && opt.hasAttribute('data-out-of-stock')) || !!(row && row.hasAttribute('data-avisar-todo'));   // data-avisar-todo: no hay ningún sabor (Honey Stinger)
  const avail = document.getElementById('pdp-availability');
  const availText = avail && avail.querySelector('[data-availability-text]');
  const btn = document.querySelector('[data-add-to-cart-qty]');
  if(avail && availText){
    if(!availText.dataset.inStock) availText.dataset.inStock = availText.textContent;
    availText.textContent = out ? 'No disponible por ahora' : availText.dataset.inStock;
    avail.classList.toggle('pdp-availability--soon', out);
  }
  if(btn){
    if(!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.disabled = out;
    btn.textContent = out ? 'No disponible' : btn.dataset.label;
    btn.classList.toggle('btn--soon', out);
  }
  let link = document.querySelector('.pdp-avisar');
  if(out && row){
    if(!link){
      link = document.createElement('a');
      link.className = 'btn btn--primary pdp-avisar';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Te avisamos por WhatsApp';
      row.appendChild(link);
    }
    const title = document.getElementById('pdp-main-title');
    link.href = 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent('Hola, avísenme cuando vuelva a estar disponible ' + ((opt && opt.dataset.avisarNombre) || (title ? title.textContent.trim() : 'este producto')));
  }
  if(link) link.hidden = !out;
  if(row) row.classList.toggle('is-avisar', out);   // en lugar de cantidad y carrito, solo "Te avisamos"
}

function initPdpFlavorSelector(){
  const groups = Array.from(document.querySelectorAll('[data-flavor-group]'));
  if(groups.length === 0) return;

  const mainPhoto = document.getElementById('pdp-main-photo');
  const mainTitle = document.getElementById('pdp-main-title');
  const label = document.querySelector('[data-pill-label]');
  const allOptions = groups.reduce(function(acc, g){ return acc.concat(Array.from(g.children)); }, []);
  // El nombre del producto siempre termina en la marca (p. ej. "... Honey
  // Stinger") — se toma una sola vez de <p class="pdp-brand"> y se reaplica
  // cada vez que se reconstruye el título al cambiar de sabor, para no
  // perderlo.
  const brandEl = document.querySelector('.pdp-brand');
  const brandSuffix = brandEl && brandEl.textContent.trim() ? ' ' + shortBrandName(brandEl.textContent.trim()) : '';

  function selectFlavor(name, img){
    let matchedOpt = null;
    allOptions.forEach(function(opt){
      const match = opt.dataset.flavorName === name;
      if(match) matchedOpt = opt;
      opt.classList.toggle('pill--active', match && opt.classList.contains('pill'));
      opt.classList.toggle('active', match && opt.classList.contains('pdp-thumb'));
      opt.setAttribute('aria-pressed', String(match));
    });
    if(mainPhoto && img) mainPhoto.src = img;
    if(mainPhoto && img) mainPhoto.alt = (mainPhoto.dataset.altPrefix || '') + name;
    if(mainTitle) mainTitle.textContent = (mainTitle.dataset.titlePrefix || '') + name + brandSuffix;
    if(label) label.textContent = name;
    const migaActual = document.querySelector('.breadcrumbs .current');
    if(migaActual && mainTitle) migaActual.textContent = mainTitle.textContent;
    applyNutrition(matchedOpt);
    applyPdpStock(matchedOpt);
    /* Muestra la galería de fotos extra solo del sabor activo, y la reinicia en la primera foto */
    document.querySelectorAll('[data-photo-gallery-for]').forEach(function(g){
      const show = g.dataset.photoGalleryFor === name;
      g.hidden = !show;
      if(show){
        Array.from(g.querySelectorAll('.pdp-thumb')).forEach(function(t, i){
          t.classList.toggle('active', i === 0);
          t.setAttribute('aria-pressed', String(i === 0));
        });
      }
    });
  }

  allOptions.forEach(function(opt){
    opt.addEventListener('click', function(){
      selectFlavor(opt.dataset.flavorName, opt.dataset.flavorImg);
    });
  });

  const urlFlavor = new URLSearchParams(window.location.search).get('flavor');
  if(urlFlavor){
    const match = allOptions.find(function(opt){ return opt.dataset.flavorName === urlFlavor; });
    if(match){
      selectFlavor(match.dataset.flavorName, match.dataset.flavorImg);
      // En celular el sabor elegido puede quedar fuera del carrusel: se corre hasta verlo.
      const track = match.closest('.flavor-slider-track');
      if(track) track.scrollLeft += match.getBoundingClientRect().right - track.getBoundingClientRect().right;
    }
  }
}

/* ---------- Galería de fotos extra (varias fotos del mismo sabor, sin afectar el selector de sabor) ---------- */
function initPdpPhotoGallery(){
  const containers = Array.from(document.querySelectorAll('[data-photo-gallery]'));
  if(containers.length === 0) return;
  const mainPhoto = document.getElementById('pdp-main-photo');
  containers.forEach(function(container){
    const thumbs = Array.from(container.querySelectorAll('.pdp-thumb'));
    thumbs.forEach(function(thumb){
      thumb.addEventListener('click', function(){
        thumbs.forEach(function(t){
          t.classList.toggle('active', t === thumb);
          t.setAttribute('aria-pressed', String(t === thumb));
        });
        if(mainPhoto && thumb.dataset.photoImg) mainPhoto.src = thumb.dataset.photoImg;
      });
    });
  });
}

/* ---------- Selector de presentación (precio dinámico en la ficha de producto) ---------- */
function initPdpPresentationSelector(){
  const group = document.querySelector('[data-pill-group="presentation"]');
  if(!group) return;

  const priceEl = document.getElementById('pdp-price');
  const unitEl = document.querySelector('.pdp-price-unit');
  const options = Array.from(group.querySelectorAll('.pill'));

  function select(pill){
    const price = parseFloat(pill.dataset.price);
    if(priceEl && !isNaN(price)) priceEl.textContent = formatPrice(price);
    if(unitEl && pill.dataset.unitLabel) unitEl.textContent = pill.dataset.unitLabel;
    if(pill.dataset.packageType && window.__pdpGallerySetPackageType){
      window.__pdpGallerySetPackageType(pill.dataset.packageType);
    }
    applyBfPdp();
    injectPdpBsPrice();
  }

  options.forEach(function(opt){
    opt.addEventListener('click', function(){ select(opt); });
  });

  // ?pack=24 (desde Hot Deals): abre la ficha con esa caja ya elegida.
  const pack = parseInt(new URLSearchParams(window.location.search).get('pack'), 10);
  if(pack > 1){
    const match = options.find(function(opt){ return pillUnits(opt) === pack; });
    if(match) match.click();
  }
}

/* ---------- Elegir mezcla de sabores al comprar una caja (x6/x12/x24) ----------
   Cuando el cliente selecciona una presentación de caja, en vez del stepper
   normal se muestra un panel para repartir las unidades entre los sabores
   disponibles. Cada sabor se agrega como una línea de carrito aparte, con la
   misma "family" — así el descuento por volumen (applyFamilyPricing) se
   aplica automáticamente sobre el total combinado, igual que si el cliente
   hubiera agregado cada sabor por separado. */
function initBoxFlavorBuilder(){
  const presentationGroup = document.querySelector('[data-pill-group="presentation"]');
  const flavorTrack = document.querySelector('.flavor-slider-track');
  if(!presentationGroup || !flavorTrack) return;
  if(document.querySelector('[data-avisar-todo]')) return;   // no hay ningún sabor: no hay caja que armar

  if(flavorTrack.querySelectorAll('.flavor-card').length < 2) return;   // un solo sabor: no hay nada que mezclar
  const flavors = Array.from(flavorTrack.querySelectorAll('.flavor-card')).map(function(card){
    const img = card.querySelector('img');
    return {
      name: card.dataset.flavorName || card.dataset.galleryFlavor || '',
      img: img ? img.src : '',
      out: card.hasAttribute('data-out-of-stock')
    };
  }).filter(function(f){ return f.name && !f.out; });   // lo que no hay no se ofrece en la caja
  if(!flavors.length) return;

  const buyRow = document.querySelector('.pdp-buy-row');
  if(!buyRow) return;

  const panel = document.createElement('div');
  panel.className = 'box-builder';
  panel.hidden = true;
  panel.innerHTML =
    '<div class="box-builder-head">' +
      '<div>' +
        '<p class="box-builder-title">Elige tus <span data-box-target>6</span> unidades</p>' +
        '<p class="box-builder-subtitle">Puedes mezclar sabores</p>' +
      '</div>' +
      '<p class="box-builder-total"><span data-box-count>0</span> / <span data-box-target-2>6</span> seleccionados</p>' +
    '</div>' +
    '<div class="box-builder-grid">' +
    flavors.map(function(f){
      return '<div class="box-builder-card" data-box-flavor="' + escapeHtml(f.name) + '">' +
        '<img src="' + escapeHtml(f.img) + '" alt="">' +
        '<span class="box-builder-name">' + escapeHtml(f.name) + '</span>' +
        '<div class="box-qty-stepper" role="group" aria-label="Cantidad de ' + escapeHtml(f.name) + '">' +
          '<button type="button" data-box-decrease aria-label="Reducir">−</button>' +
          '<output>0</output>' +
          '<button type="button" data-box-increase aria-label="Aumentar">+</button>' +
        '</div>' +
      '</div>';
    }).join('') +
    '</div>' +
    '<button type="button" class="btn btn--primary" data-box-add disabled>Agregar caja al carrito</button>';

  buyRow.parentNode.insertBefore(panel, buyRow);

  let target = 6;
  const rows = Array.from(panel.querySelectorAll('.box-builder-card'));
  const countEl = panel.querySelector('[data-box-count]');
  const totalEl = panel.querySelector('.box-builder-total');
  const addBtn = panel.querySelector('[data-box-add]');
  const targetEls = panel.querySelectorAll('[data-box-target], [data-box-target-2]');

  function currentTotal(){
    return rows.reduce(function(sum, row){
      return sum + (parseInt(row.querySelector('output').textContent, 10) || 0);
    }, 0);
  }

  function refresh(){
    const total = currentTotal();
    countEl.textContent = total;
    const complete = total === target;
    addBtn.disabled = !complete;
    totalEl.classList.toggle('is-complete', complete);
  }

  rows.forEach(function(row){
    const output = row.querySelector('output');
    row.querySelector('[data-box-decrease]').addEventListener('click', function(){
      const v = Math.max(0, (parseInt(output.textContent, 10) || 0) - 1);
      output.textContent = String(v);
      refresh();
    });
    row.querySelector('[data-box-increase]').addEventListener('click', function(){
      if(currentTotal() >= target) return;
      const v = (parseInt(output.textContent, 10) || 0) + 1;
      output.textContent = String(v);
      refresh();
    });
  });

  addBtn.addEventListener('click', function(){
    if(currentTotal() !== target) return;

    const titleEl = document.getElementById('pdp-main-title');
    const brandEl = document.querySelector('.pdp-brand');
    const activePill = presentationGroup.querySelector('.pill--active');
    const totalPrice = parseFloat(activePill.dataset.price) || 0;
    const unitPrice = target > 0 ? totalPrice / target : totalPrice;
    const family = window.location.pathname;
    const tiers = Array.from(presentationGroup.querySelectorAll('.pill')).map(function(pill){
      const n = pillUnits(pill);
      const t = parseFloat(pill.dataset.price) || 0;
      return { units: n, unitPrice: n > 0 ? t / n : t };
    });
    const brand = brandEl ? brandEl.textContent.trim() : '';
    const namePrefix = titleEl ? (titleEl.dataset.titlePrefix || '') : '';
    const mix = [];

    rows.forEach(function(row){
      const qty = parseInt(row.querySelector('output').textContent, 10) || 0;
      if(qty <= 0) return;
      const flavorName = row.dataset.boxFlavor;
      mix.push(qty + ' ' + flavorName);
      const img = row.querySelector('img').src;
      const baseName = namePrefix ? (namePrefix + flavorName) : flavorName;
      addItemToCart({
        name: brand ? (baseName + ' ' + shortBrandName(brand)) : baseName,
        brand: brand,
        photo: img,
        variant: qty + ' unidad' + (qty === 1 ? '' : 'es'),
        unitPrice: unitPrice,
        quantity: qty,
        family: family,
        tiers: tiers
      });
    });

    rows.forEach(function(row){ row.querySelector('output').textContent = '0'; });
    refresh();
    // Cada sabor se agregó como línea aparte (y cada una anunció su nombre);
    // este aviso reemplaza a esos y describe la caja completa.
    announce('Caja de ' + target + ' agregada al carrito: ' + mix.join(', ') + '.');

    const label = addBtn.textContent;
    addBtn.textContent = 'Agregado ✓';
    setTimeout(function(){ addBtn.textContent = label; }, 1400);
  });

  function syncVisibility(){
    const activePill = presentationGroup.querySelector('.pill--active');
    const units = pillUnits(activePill);
    const isBox = units > 1;
    panel.hidden = !isBox;
    buyRow.hidden = isBox;
    if(isBox){
      target = units;
      targetEls.forEach(function(el){ el.textContent = String(units); });
      rows.forEach(function(row){ row.querySelector('output').textContent = '0'; });
      refresh();
    }
  }

  presentationGroup.querySelectorAll('.pill').forEach(function(pill){
    pill.addEventListener('click', syncVisibility);
  });
  syncVisibility();
}

/* ---------- Galería de producto (varias fotos por sabor, sincronizada con sabor y presentación) ---------- */
function initPdpGallery(){
  const root = document.querySelector('[data-gallery]');
  if(!root) return;

  const mainPhoto = document.getElementById('pdp-main-photo');
  const mainTitle = document.getElementById('pdp-main-title');
  const label = document.querySelector('[data-pill-label]');
  const thumbs = Array.from(root.querySelectorAll('[data-gallery-flavor]'));
  const flavorPills = Array.from(document.querySelectorAll('[data-gallery-flavor-group] [data-gallery-flavor]'));
  // Igual que en initPdpFlavorSelector: el nombre del producto siempre
  // termina en la marca, tomada una sola vez de <p class="pdp-brand">.
  const brandEl = document.querySelector('.pdp-brand');
  const brandSuffix = brandEl && brandEl.textContent.trim() ? ' ' + shortBrandName(brandEl.textContent.trim()) : '';

  const activePresentationPill = document.querySelector('[data-pill-group="presentation"] .pill--active');
  const urlFlavor = new URLSearchParams(window.location.search).get('flavor');
  const urlFlavorValid = urlFlavor && thumbs.some(function(t){ return t.dataset.galleryFlavor === urlFlavor; });

  let currentFlavor = urlFlavorValid ? urlFlavor : (flavorPills.length ? flavorPills[0].dataset.galleryFlavor : (thumbs[0] && thumbs[0].dataset.galleryFlavor));
  let currentType = (activePresentationPill && activePresentationPill.dataset.packageType) || null;

  function selectThumb(thumb){
    thumbs.forEach(function(t){
      const match = t === thumb;
      t.classList.toggle('active', match);
      t.setAttribute('aria-pressed', String(match));
    });
    if(thumb.dataset.galleryType) currentType = thumb.dataset.galleryType;
    if(mainPhoto){
      mainPhoto.src = thumb.dataset.galleryImg;
      mainPhoto.alt = thumb.getAttribute('aria-label') || mainPhoto.alt;
    }
  }

  function showFlavor(flavor){
    currentFlavor = flavor;
    let firstVisible = null;
    let matched = null;
    thumbs.forEach(function(t){
      const isFlavor = t.dataset.galleryFlavor === flavor;
      t.hidden = !isFlavor;
      if(isFlavor && !firstVisible) firstVisible = t;
      if(isFlavor && currentType && !matched && t.dataset.galleryType === currentType) matched = t;
    });
    const target = matched || firstVisible;
    if(target) selectThumb(target);
    applyNutrition(firstVisible);
    flavorPills.forEach(function(p){
      const on = p.dataset.galleryFlavor === flavor;
      p.classList.toggle('pill--active', on);
      p.setAttribute('aria-pressed', String(on));
    });
    if(label) label.textContent = flavor;
    if(mainTitle) mainTitle.textContent = (mainTitle.dataset.titlePrefix || '') + flavor + brandSuffix;
    applyPdpStock(flavorPills.find(function(p){ return p.dataset.galleryFlavor === flavor; }));
  }

  thumbs.forEach(function(t){
    t.addEventListener('click', function(){ selectThumb(t); });
  });
  flavorPills.forEach(function(p){
    p.addEventListener('click', function(){ showFlavor(p.dataset.galleryFlavor); });
  });

  window.__pdpGallerySetPackageType = function(type){
    currentType = type;
    const match = thumbs.find(function(t){ return !t.hidden && t.dataset.galleryType === type; });
    if(match) selectThumb(match);
  };

  if(currentFlavor) showFlavor(currentFlavor);
}

/* ---------- Selectores tipo píldora (sabor, presentación, miniaturas) ---------- */
/* ---------- Flechas del carrusel de sabor (foto/nombre/precio) ----------
   Solo maneja el scroll horizontal con las flechas — de cuál sabor queda
   seleccionado se encarga initPdpFlavorSelector o initPdpGallery, según
   qué atributos (data-flavor-group o data-gallery-flavor-group) tenga la
   ficha; esta función no necesita saber cuál de los dos es. */
function initFlavorSliders(){
  document.querySelectorAll('.flavor-slider').forEach(function(slider){
    const track = slider.querySelector('.flavor-slider-track');
    const prev = slider.querySelector('.flavor-slider-prev');
    const next = slider.querySelector('.flavor-slider-next');
    if(!track) return;

    function scrollByCard(direction){
      const card = track.querySelector('.flavor-card');
      const amount = (card ? card.offsetWidth + 12 : 100) * direction;
      track.scrollBy({ left: amount, behavior: 'smooth' });
    }

    if(prev) prev.addEventListener('click', function(){ scrollByCard(-1); });
    if(next) next.addEventListener('click', function(){ scrollByCard(1); });
  });
}

function initPillGroups(){
  document.querySelectorAll('[data-pill-group]').forEach(function(group){
    const options = Array.from(group.querySelectorAll('.pill, .pdp-thumb'));
    const label = group.parentElement && group.parentElement.querySelector('[data-pill-label]');
    options.forEach(function(opt){
      opt.addEventListener('click', function(){
        options.forEach(function(o){
          o.classList.remove('pill--active', 'active');
          o.setAttribute('aria-pressed', 'false');
        });
        opt.classList.add(opt.classList.contains('pdp-thumb') ? 'active' : 'pill--active');
        opt.setAttribute('aria-pressed', 'true');
        if(label) label.textContent = opt.textContent.trim();
      });
    });
  });
}

/* ---------- Selector de cantidad ---------- */
function initQuantitySteppers(){
  document.querySelectorAll('.qty-stepper').forEach(function(stepper){
    if(stepper.closest('.cart-line')) return;
    const output = stepper.querySelector('output');
    const decrease = stepper.querySelector('[data-qty-decrease]');
    const increase = stepper.querySelector('[data-qty-increase]');
    const min = 1;
    const max = 10;

    function getQty(){ return parseInt(output.textContent, 10) || min; }
    function setQty(value){ output.textContent = String(Math.min(max, Math.max(min, value))); }

    if(decrease) decrease.addEventListener('click', function(){ setQty(getQty() - 1); });
    if(increase) increase.addEventListener('click', function(){ setQty(getQty() + 1); });

    const addBtn = document.querySelector('[data-add-to-cart-qty]');
    if(addBtn){
      addBtn.addEventListener('click', function(){ addProductToCart(getQty()); });
    }
  });
}

/* ---------- Filtro de categoría de guías ---------- */
function initArticleFilter(){
  const filter = document.querySelector('[data-article-filter]');
  const grid = document.getElementById('article-grid');
  if(!filter || !grid) return;

  const pills = Array.from(filter.querySelectorAll('.pill'));
  const cards = Array.from(grid.querySelectorAll('.article-card'));

  pills.forEach(function(pill){
    pill.addEventListener('click', function(){
      pills.forEach(function(p){ p.classList.remove('pill--active'); p.setAttribute('aria-pressed', 'false'); });
      pill.classList.add('pill--active');
      pill.setAttribute('aria-pressed', 'true');

      const category = pill.dataset.category;
      cards.forEach(function(card){
        const match = category === 'all' || card.dataset.category === category;
        card.style.display = match ? '' : 'none';
      });
    });
  });
}

/* ---------- Índice de contenidos del artículo ---------- */
function initArticleToc(){
  const toc = document.querySelector('.article-toc');
  if(!toc || !('IntersectionObserver' in window)) return;

  const links = Array.from(toc.querySelectorAll('a'));
  const sections = links
    .map(function(link){ return document.querySelector(link.getAttribute('href')); })
    .filter(Boolean);
  if(sections.length === 0) return;

  const observer = new IntersectionObserver(function(entries){
    entries.forEach(function(entry){
      const link = toc.querySelector('a[href="#' + entry.target.id + '"]');
      if(!link) return;
      if(entry.isIntersecting){
        links.forEach(function(l){ l.classList.remove('active'); });
        link.classList.add('active');
      }
    });
  }, { rootMargin: '-96px 0px -70% 0px' });

  sections.forEach(function(section){ observer.observe(section); });
}

/* ---------- Página de carrito ---------- */
function formatPrice(amount){
  return '$' + USD_FORMAT.format(amount);
}

const WHATSAPP_NUMBER = '584143695233';
const FREE_SHIPPING_AT = 30;
const SHIPPING_COST = 6;
const CARACAS_STATES = ['Distrito Capital'];
// Miranda cuenta como "envío estándar $6" si la zona escrita cae dentro del
// área metropolitana de Caracas (lista de zonas de abajo).
// Cubre los 4 municipios de Miranda que forman la Gran Caracas junto con
// Libertador/Distrito Capital (que ya cuenta aparte, por estado, arriba).
const CARACAS_ZONE_KEYWORDS = [
  // Genérico
  'caracas', 'distrito capital', 'libertador',
  // Chacao
  'chacao', 'altamira', 'bello campo', 'campo alegre', 'chuao', 'country club',
  'el bosque', 'el pedregal', 'el rosal', 'estado leal',
  'la castellana', 'la floresta', 'los palos grandes', 'san marino', 'sans souci', 'chacaito',
  // Baruta
  'baruta', 'las mercedes', 'la trinidad', 'el cafetal', 'santa marta', 'santa sofia',
  'san luis', 'santa paula', 'cerro verde', 'las minas', 'colinas de bello monte',
  'valle arriba', 'cumbres de curumo', 'caurimare', 'lomas del sol',
  'cafetal', 'santa fe', 'bello monte', 'prados del este', 'los samanes', 'el placer',
  'santa rosa de lima', 'la tahona', 'sorocaima', 'la guairita', 'el penon', 'club hipico',
  'alto prado', 'manzanares',
  // El Hatillo
  'hatillo', 'oripoto', 'la lagunita', 'lagunita', 'la boyera', 'boyera', 'loma alta',
  'los naranjos', 'la union', 'la unión', 'alto hatillo',
  // Sucre (Petare y alrededores)
  'petare', 'caucagüita', 'filas de mariche', 'la dolorita', 'leoncio martinez',
  'las brisas de petare', 'campo claro', 'colinas de la california',
  'la california', 'el llanito', 'la carlota', 'urbina', 'los chorros',
  'los dos caminos', 'los ruices', 'macaracuay', 'monseñor lebrun', 'montecristo',
  'parque miranda', 'parque francisco de miranda', 'santa cecilia',
  'santa eduvigis', 'sebucan', 'boleita', 'los cortijos', 'palo verde', 'el marques', 'mariche'
];

function normalizeText(s){
  return (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function isCaracasZoneText(zoneText){
  const t = normalizeText(zoneText);
  if(!t) return false;
  return CARACAS_ZONE_KEYWORDS.some(function(kw){ return t.indexOf(normalizeText(kw)) !== -1; });
}

/* ---------- Tipo de entrega (Pickup / Delivery) ---------- */
function getDeliveryContext(){
  const activeBtn = document.querySelector('.delivery-toggle-btn[data-delivery-type].active');
  const type = activeBtn ? activeBtn.dataset.deliveryType : 'delivery';
  const stateSelect = document.getElementById('checkout-state');
  const state = stateSelect ? stateSelect.value : '';
  const zoneInput = document.getElementById('checkout-zone');
  const zoneText = zoneInput ? zoneInput.value : '';
  const isCaracas = CARACAS_STATES.indexOf(state) !== -1 || (state === 'Miranda' && isCaracasZoneText(zoneText));
  const carrierBtn = document.querySelector('.carrier-btn.active');
  return { type: type, state: state, isCaracas: isCaracas, zoneText: zoneText, carrier: carrierBtn ? carrierBtn.dataset.carrier : 'MRW' };
}

function initDeliveryType(){
  const toggleBtns = Array.from(document.querySelectorAll('.delivery-toggle-btn[data-delivery-type]'));
  if(toggleBtns.length === 0) return;

  const pickupInfo = document.getElementById('pickup-info');
  const deliveryFields = document.getElementById('delivery-fields');
  const stateSelect = document.getElementById('checkout-state');
  const caracasNote = document.getElementById('delivery-caracas-note');
  const mrwNote = document.getElementById('delivery-mrw-note');
  const zoneField = document.getElementById('checkout-zone-field');
  const zoneLabel = zoneField ? zoneField.querySelector('label') : null;
  const zoneInput = document.getElementById('checkout-zone');
  const mrwFields = document.getElementById('mrw-fields');

  function refresh(){
    const ctx = getDeliveryContext();
    if(pickupInfo) pickupInfo.hidden = ctx.type !== 'pickup';
    if(deliveryFields) deliveryFields.hidden = ctx.type !== 'delivery';

    if(ctx.type === 'delivery'){
      const hasState = ctx.state !== '';
      const isMiranda = ctx.state === 'Miranda';
      const isMrw = hasState && !ctx.isCaracas;
      if(caracasNote) caracasNote.hidden = !(hasState && ctx.isCaracas);
      if(mrwNote) mrwNote.hidden = !isMrw;
      if(mrwFields) mrwFields.hidden = !isMrw;
      const carrierField = document.getElementById('carrier-field');
      if(carrierField) carrierField.hidden = !isMrw;
      const agencyLabel = document.getElementById('checkout-agency-label');
      if(agencyLabel) agencyLabel.textContent = 'Dirección de la agencia ' + ctx.carrier;
      if(zoneField) zoneField.hidden = !hasState;
      if(zoneLabel){
        zoneLabel.textContent = (ctx.isCaracas || isMiranda) ? 'Zona de despacho' : 'Dirección de envío (' + ctx.carrier + ')';
      }
      if(zoneInput){
        zoneInput.placeholder = isMiranda ? 'Ej. El Hatillo - Oripoto' : (ctx.isCaracas ? 'Ej. Caracas - Chacao' : 'Dirección completa, punto de referencia');
      }
    }

    if(typeof window.__apexCartRerender === 'function') window.__apexCartRerender();
  }

  toggleBtns.forEach(function(btn){
    btn.addEventListener('click', function(){
      toggleBtns.forEach(function(b){
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      refresh();
    });
  });
  // Fuera de Caracas: el cliente escoge MRW o Zoom (envío con pago a destino).
  const carrierBtns = Array.from(document.querySelectorAll('.carrier-btn'));
  carrierBtns.forEach(function(btn){
    btn.addEventListener('click', function(){
      carrierBtns.forEach(function(b){
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      });
      refresh();
    });
  });
  if(stateSelect) stateSelect.addEventListener('change', refresh);
  if(zoneInput) zoneInput.addEventListener('input', function(){
    if(getDeliveryContext().state === 'Miranda') refresh();
  });

  refresh();
}

function cartSubtotal(cart){
  return cart.reduce(function(sum, item){ return sum + item.unitPrice * item.quantity; }, 0);
}

function initCartPage(){
  const list = document.getElementById('cart-list');
  if(!list) return;

  const emptyState = document.getElementById('cart-empty');
  const layout = document.getElementById('cart-layout');
  const subtotalEl = document.getElementById('cart-subtotal');
  const shippingEl = document.getElementById('cart-shipping');
  const shippingNoteEl = document.getElementById('cart-shipping-note');
  const totalEl = document.getElementById('cart-total');
  const discountRowEl = document.getElementById('cart-discount-row');
  const discountLabelEl = document.getElementById('cart-discount-label');
  const discountEl = document.getElementById('cart-discount');
  const discountBsEl = document.getElementById('cart-discount-bs');

  // Quita del carrito guardado lo que todavía no tiene inventario (clientes con un carrito viejo).
  const savedCart = getCart();
  const availableCart = savedCart.filter(function(i){ return !isComingSoonItem(i) && !isOutOfStockItem(i); });
  if(availableCart.length !== savedCart.length){
    saveCart(availableCart);
    const soonNote = document.getElementById('cart-soon-note');
    if(soonNote){
      const notes = [];
      if(savedCart.some(isComingSoonItem)) notes.push('Quitamos Honey Stinger de tu carrito: no está disponible por ahora.');
      const outNames = savedCart.filter(isOutOfStockItem).map(function(i){ return i.name; });
      if(outNames.length) notes.push('Quitamos de tu carrito lo que no está disponible por ahora: ' + outNames.join(', ') + '.');
      soonNote.textContent = notes.join(' ');
      soonNote.hidden = false;
    }
  }


  function render(){
    const cart = getCart();

    if(cart.length === 0){
      if(layout) layout.hidden = true;
      if(emptyState) emptyState.hidden = false;
      initCartCount();
      return;
    }
    if(layout) layout.hidden = false;
    if(emptyState) emptyState.hidden = true;

    // El precio por unidad de cada línea se recalcula según el total combinado
    // de esa "family" (sumando todos los sabores) — así se aplica el
    // descuento por caja aunque el cliente haya mezclado sabores.
    const pricedCart = applyFamilyPricing(cart);
    // Descuento de cada línea (10% del correo o promoción del producto): precio normal tachado con raya roja y el nuevo en rojo.
    const lineCoupon = couponForCart(pricedCart, appliedCoupon);

    list.innerHTML = pricedCart.map(function(item, index){
      const lineRate = discountRateForItem(lineCoupon, item);
      const lineOriginal = item.unitPrice * item.quantity;
      const priceHtml = lineRate > 0
        ? '<p class="cart-line-price cart-line-price--sale"><span class="visually-hidden">Precio normal </span><s class="cart-line-was">' + formatPrice(lineOriginal) + '</s> <span class="visually-hidden">Con descuento </span><span class="cart-line-now">' + formatPrice(lineOriginal * (1 - lineRate)) + '</span></p>'
        : '<p class="cart-line-price">' + formatPrice(lineOriginal) + '</p>';
      const tierNote = item.family && item.appliedTierUnits > 1
        ? '<p class="cart-line-tier-note">✓ Precio por volumen aplicado (caja x' + item.appliedTierUnits + ', combinando sabores)</p>'
        : '';
      // Para productos por familia, "variant" describe la cantidad ("N
      // unidades") — se recalcula con la cantidad actual de la línea en vez
      // de usar el texto fijo guardado al agregarlo, para que no quede
      // desactualizado cuando el cliente cambia la cantidad en el carrito.
      const variantText = item.family
        ? (item.quantity + ' unidad' + (item.quantity === 1 ? '' : 'es'))
        : item.variant;
      return (
        '<div class="cart-line" data-index="' + index + '">' +
          '<div class="cart-line-media">' +
            '<img class="product-photo" src="' + escapeHtml(item.photo) + '" alt="' + escapeHtml(item.name) + '">' +
          '</div>' +
          '<div class="cart-line-info">' +
            '<p class="cart-line-brand">' + escapeHtml(item.brand) + '</p>' +
            '<p class="cart-line-name">' + escapeHtml(item.name) + '</p>' +
            '<p class="cart-line-variant">' + escapeHtml(variantText) + '</p>' +
            tierNote +
          '</div>' +
          '<div class="cart-line-qty">' +
            '<div class="qty-stepper" role="group" aria-label="Cantidad">' +
              '<button type="button" data-qty-decrease aria-label="Reducir cantidad">−</button>' +
              '<output>' + item.quantity + '</output>' +
              '<button type="button" data-qty-increase aria-label="Aumentar cantidad">+</button>' +
            '</div>' +
          '</div>' +
          priceHtml +
          '<button type="button" class="cart-line-remove" data-cart-remove aria-label="Eliminar ' + escapeHtml(item.name) + ' del carrito">' +
            '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>'
      );
    }).join('');

    Array.from(list.querySelectorAll('.cart-line')).forEach(function(line){
      const index = parseInt(line.dataset.index, 10);
      const decrease = line.querySelector('[data-qty-decrease]');
      const increase = line.querySelector('[data-qty-increase]');
      const removeBtn = line.querySelector('[data-cart-remove]');

      if(decrease) decrease.addEventListener('click', function(){
        const c = getCart();
        c[index].quantity = Math.max(1, c[index].quantity - 1);
        saveCart(c);
        render();
        focusLineControl(index, '[data-qty-decrease]');
        announce('Cantidad: ' + c[index].quantity);
      });
      if(increase) increase.addEventListener('click', function(){
        const c = getCart();
        c[index].quantity = Math.min(CART_LINE_QTY_MAX, c[index].quantity + 1);
        saveCart(c);
        render();
        focusLineControl(index, '[data-qty-increase]');
        announce('Cantidad: ' + c[index].quantity);
      });
      if(removeBtn) removeBtn.addEventListener('click', function(){
        const c = getCart();
        const removed = c.splice(index, 1)[0];
        saveCart(c);
        render();
        showUndo(removed, index);
      });
    });

    const subtotal = cartSubtotal(pricedCart);
    const effCoupon = couponForCart(pricedCart, appliedCoupon);
    const discount = cartDiscount(pricedCart, effCoupon);
    // Regla del dueño (2026-11-28): el envío gratis va desde $30 de lo que el cliente PAGA,
    // ya con ofertas y el 10% del correo restados. Si el descuento lo baja de $30, paga envío.
    const paidSubtotal = subtotal - discount;
    if(discountLabelEl) discountLabelEl.textContent = 'Descuento (' + discountLabelFor(getCart(), effCoupon) + ')';
    const deliveryCtx = getDeliveryContext();
    // shipping: número = monto fijo | null = pago a destino (MRW o Zoom, no se suma al total) | undefined = todavía no elige estado/zona
    let shipping;
    if(deliveryCtx.type === 'pickup'){
      shipping = 0;
    } else if(deliveryCtx.state === '' || (deliveryCtx.state === 'Miranda' && deliveryCtx.zoneText.trim() === '')){
      shipping = undefined;
    } else if(deliveryCtx.isCaracas){
      shipping = paidSubtotal >= FREE_SHIPPING_AT - 0.005 ? 0 : SHIPPING_COST;
    } else {
      shipping = null; // MRW o Zoom, pago a destino
    }
    const pending = shipping === undefined;
    const total = (subtotal - discount) + (shipping || 0);

    if(subtotalEl) subtotalEl.textContent = formatPrice(subtotal);
    if(discountRowEl) discountRowEl.hidden = discount <= 0;
    if(discountEl) discountEl.textContent = '-' + formatPrice(discount);
    if(shippingEl) shippingEl.textContent = pending ? '—' : (shipping === null ? 'Pago a destino' : (shipping === 0 ? 'Gratis' : formatPrice(shipping)));
    if(totalEl) totalEl.textContent = pending ? formatPrice(subtotal - discount) + ' + envío' : (formatPrice(total) + (shipping === null ? ' + envío' : ''));
    if(shippingNoteEl){
      if(pending){
        shippingNoteEl.textContent = 'Selecciona tu estado para ver el costo de envío.';
        shippingNoteEl.classList.remove('ok');
      } else if(deliveryCtx.type === 'pickup'){
        shippingNoteEl.textContent = 'Retiro en tienda — sin costo de envío.';
        shippingNoteEl.classList.add('ok');
      } else if(shipping === null){
        shippingNoteEl.textContent = 'Envío por ' + deliveryCtx.carrier + ': pagas el envío cuando recibas tu pedido.';
        shippingNoteEl.classList.remove('ok');
      } else if(shipping === 0){
        shippingNoteEl.textContent = 'Tu pedido califica para envío gratis.';
        shippingNoteEl.classList.add('ok');
      } else {
        shippingNoteEl.textContent = 'Añade ' + formatPrice(FREE_SHIPPING_AT - paidSubtotal) + ' más y el envío es gratis.';
        shippingNoteEl.classList.remove('ok');
      }
    }

    const rateNoteEl = document.getElementById('bcv-rate-note');
    const subtotalBsEl = document.getElementById('cart-subtotal-bs');
    const shippingBsEl = document.getElementById('cart-shipping-bs');
    const totalBsEl = document.getElementById('cart-total-bs');
    if(bcvRate != null){
      if(rateNoteEl) rateNoteEl.textContent = 'Tasa BCV: Bs ' + formatBsNumber(1);
      if(subtotalBsEl) subtotalBsEl.textContent = 'Bs ' + formatBsNumber(subtotal);
      if(discountBsEl) discountBsEl.textContent = discount > 0 ? '-Bs ' + formatBsNumber(discount) : '';
      if(shippingBsEl) shippingBsEl.textContent = (pending || shipping === 0 || shipping === null) ? '' : 'Bs ' + formatBsNumber(shipping);
      if(totalBsEl) totalBsEl.textContent = pending ? 'Bs ' + formatBsNumber(subtotal - discount) : 'Bs ' + formatBsNumber(total);
    } else {
      if(rateNoteEl) rateNoteEl.textContent = 'Tasa BCV no disponible por ahora.';
      if(subtotalBsEl) subtotalBsEl.textContent = '';
      if(discountBsEl) discountBsEl.textContent = '';
      if(shippingBsEl) shippingBsEl.textContent = '';
      if(totalBsEl) totalBsEl.textContent = '';
    }

    initCartCount();
  }

  window.__apexCartRerender = render;

  /* render() reemplaza toda la lista, así que el botón que tenía el foco
     desaparece; se le devuelve el foco al mismo control de la misma línea. */
  function focusLineControl(index, selector){
    const el = list.querySelector('.cart-line[data-index="' + index + '"] ' + selector);
    if(el) el.focus();
  }

  /* Eliminar no es inmediato-sin-vuelta: se ofrece "Deshacer" hasta la
     siguiente eliminación. */
  const undoEl = document.getElementById('cart-undo');
  const undoTextEl = document.getElementById('cart-undo-text');
  const undoBtn = document.getElementById('cart-undo-btn');
  let lastRemoved = null;

  function showUndo(item, index){
    lastRemoved = { item: item, index: index };
    if(undoEl && undoTextEl){
      undoTextEl.textContent = 'Eliminaste ' + item.name + '.';
      undoEl.hidden = false;
    }
    announce('Eliminaste ' + item.name + ' del carrito. Puedes deshacerlo.');
    const lines = list.querySelectorAll('.cart-line');
    const next = lines[Math.min(index, lines.length - 1)];
    const target = (next && !layout.hidden) ? next.querySelector('[data-cart-remove]') : undoBtn;
    if(target) target.focus();
  }

  if(undoBtn) undoBtn.addEventListener('click', function(){
    if(!lastRemoved) return;
    const c = getCart();
    const index = Math.min(lastRemoved.index, c.length);
    c.splice(index, 0, lastRemoved.item);
    saveCart(c);
    announce(lastRemoved.item.name + ' volvió al carrito.');
    lastRemoved = null;
    if(undoEl) undoEl.hidden = true;
    render();
    focusLineControl(index, '[data-cart-remove]');
  });

  /* 10% por dejar el correo (ver arriba). Se revisa al escribir el correo, al marcar la casilla y al abrir el carrito si el navegador ya es de un suscriptor. */
  const descNote = document.getElementById('descuento-note');
  const emailEl = document.getElementById('checkout-email');
  const aceptaEl = document.getElementById('checkout-acepta');
  function showCouponNote(text, kind){
    if(!descNote) return;
    if(!text){ descNote.hidden = true; return; }
    descNote.textContent = text;
    descNote.className = 'coupon-note' + (kind ? ' ' + kind : '');
    descNote.hidden = false;
  }
  function claveSuscriptor(){
    try { const c = localStorage.getItem('apex_sub'); return c && /^[0-9a-f]{32}$/.test(c) ? c : null; } catch(e){ return null; }
  }
  function identidadDescuento(){
    const clave = claveSuscriptor();
    const correo = emailEl ? emailEl.value.trim().toLowerCase() : '';
    const valido = correo.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(correo);
    if(valido && aceptaEl && aceptaEl.checked) return { email: correo, clave: clave };
    if(clave) return { email: null, clave: clave };
    return null;
  }
  let chequeoDescuento = null; // { key, promesa }
  function revisarDescuento(){
    const id = identidadDescuento();
    if(!id){
      chequeoDescuento = null;
      if(appliedCoupon){ appliedCoupon = null; render(); }
      const correo = emailEl ? emailEl.value.trim() : '';
      showCouponNote(correo && aceptaEl && !aceptaEl.checked ? 'Marca la casilla para recibir tu 10% de descuento.' : '', '');
      return Promise.resolve();
    }
    const key = (id.email || '') + '|' + (id.clave || '');
    if(chequeoDescuento && chequeoDescuento.key === key) return chequeoDescuento.promesa;
    showCouponNote('Revisando tu descuento…', '');
    const mio = { key: key, promesa: null };
    mio.promesa = fetch('/api/descuento', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: id.email, clave: id.clave })
    })
      .then(function(res){ return res.json(); })
      .then(function(data){
        if(chequeoDescuento !== mio) return;   // el cliente cambió el correo mientras tanto
        if(data && data.ok && data.disponible){
          const tasa = Number(data.tasa);
          appliedCoupon = { code: 'newsletter', rate: tasa > 0 && tasa <= 0.5 ? tasa : NEWSLETTER_COUPON_RATE };
          const pricedNow = applyFamilyPricing(getCart());
          showCouponNote(pricedNow.some(isEventItem)
            ? 'Tu carrito tiene productos de ' + promoNamesFor(pricedNow).join(' y ') + ': aplica solo el ' + promoPctFor(pricedNow) + ' en esos productos. Los descuentos no se suman.'
            : '¡Listo! 10% de descuento aplicado a tu pedido.' + (pricedNow.some(function(i){ return i.fixedPrice; }) ? ' Los kits de precio fijo no llevan este descuento.' : '') + (pricedNow.some(itemPromoActive) ? ' Reemplaza el 10% de ' + promoLabelForCart(getCart()) + ': no se combinan.' : ''), 'ok');
        } else if(data && data.ok){
          appliedCoupon = null;
          showCouponNote('Este correo ya usó su descuento de 10%.', 'error');
        } else {
          appliedCoupon = null; chequeoDescuento = null;
          showCouponNote('No pudimos revisar tu descuento ahora. Intenta de nuevo.', 'error');
        }
        render();
      })
      .catch(function(){
        if(chequeoDescuento !== mio) return;
        appliedCoupon = null; chequeoDescuento = null;
        showCouponNote('No pudimos revisar tu descuento ahora. Intenta de nuevo.', 'error');
        render();
      });
    chequeoDescuento = mio;
    return mio.promesa;
  }
  window.__apexRevisarDescuento = revisarDescuento;
  if(emailEl) emailEl.addEventListener('change', revisarDescuento);
  if(aceptaEl) aceptaEl.addEventListener('change', revisarDescuento);

  initDeliveryType();
  initPhoneMask();
  initCheckoutButton();
  render();
  rellenarDesdeReposicion();
  if(claveSuscriptor()) revisarDescuento();   // suscriptor en este navegador: el 10% se aplica solo
}

/* ---------- Teléfono con formato +58 414 1234567 ----------
   Un número venezolano se muestra siempre como "+58 AAA NNNNNNN", sin importar
   cómo lo escriban o lo peguen (0414…, 414…, 58414…, +58414…). Un número de
   otro país (+1 305…) se deja solo con dígitos para no deformarlo. */
function formatPhone(raw){
  const text = String(raw || '').trim();
  const digits = text.replace(/\D/g, '');
  if(!digits) return text.charAt(0) === '+' ? '+' : '';

  let national;
  if(text.charAt(0) === '+'){
    if(digits.length === 1) return '+' + digits; // falta el 2.º dígito del código de país
    if(digits.slice(0, 2) !== '58') return '+' + digits.slice(0, 15);
    national = digits.slice(2);
  } else if(digits.charAt(0) === '0'){
    national = digits.slice(1);
  } else if(digits.charAt(0) === '5'){
    if(digits.length === 1) return digits;
    if(digits.slice(0, 2) !== '58') return digits.slice(0, 15);
    national = digits.slice(2);
  } else if(digits.charAt(0) === '2' || digits.charAt(0) === '4'){
    national = digits;
  } else {
    return digits.slice(0, 15);
  }

  if(national.charAt(0) === '0') national = national.slice(1); // "+58 0414…"
  national = national.slice(0, 10);
  let out = '+58';
  if(national) out += ' ' + national.slice(0, 3);
  if(national.length > 3) out += ' ' + national.slice(3);
  return out;
}

// Un número +58 está completo con 10 dígitos después del código de país
// (área de 3 + 7); otro país: entre 7 y 15 dígitos en total.
function isPhoneComplete(value){
  const digits = String(value || '').replace(/\D/g, '');
  if(String(value || '').indexOf('+58') === 0) return digits.length === 12;
  return digits.length >= 7 && digits.length <= 15;
}

function initPhoneMask(){
  const input = document.getElementById('checkout-phone');
  if(!input) return;
  let digitCountBeforeEdit = 0;

  function apply(event){
    let raw = input.value;
    const caret = input.selectionStart === null ? raw.length : input.selectionStart;
    const digitsAfterCaret = raw.slice(caret).replace(/\D/g, '').length;

    // Borrar un espacio no quita ningún dígito: el formato lo volvería a poner
    // y el cursor no avanzaría nunca. En ese caso se borra el dígito anterior.
    if(event && event.inputType === 'deleteContentBackward' && caret > 0 &&
       raw.replace(/\D/g, '').length === digitCountBeforeEdit){
      let i = caret - 1;
      while(i >= 0 && !/\d/.test(raw.charAt(i))) i--;
      if(i >= 0) raw = raw.slice(0, i) + raw.slice(i + 1);
    }

    const formatted = formatPhone(raw);
    if(formatted !== input.value) input.value = formatted;

    // Deja el cursor con los mismos dígitos a su derecha (sirve al editar a la mitad).
    if(document.activeElement === input && input.setSelectionRange){
      let pos = formatted.length;
      let seen = 0;
      while(pos > 0 && seen < digitsAfterCaret){
        pos--;
        if(/\d/.test(formatted.charAt(pos))) seen++;
      }
      input.setSelectionRange(pos, pos);
    }
  }

  input.addEventListener('beforeinput', function(){ digitCountBeforeEdit = input.value.replace(/\D/g, '').length; });
  input.addEventListener('input', apply);
  input.addEventListener('change', function(){ apply(); }); // autocompletar del navegador
  if(input.value) apply();
}

/* ---------- Identificadores de GA4 del visitante ----------
   Se mandan con el pedido para que, cuando se confirme la venta en el panel de pedidos, el
   Worker la atribuya a la sesión y a la fuente de tráfico de este visitante en GA4. Se leen de las
   cookies de GA4 (_ga y _ga_<ID>); si están bloqueadas, quedan vacíos y el pedido sigue igual. */
function readCookie(name){
  const parts = document.cookie ? document.cookie.split('; ') : [];
  for(let i = 0; i < parts.length; i++){
    const eq = parts[i].indexOf('=');
    if(parts[i].slice(0, eq) === name) return decodeURIComponent(parts[i].slice(eq + 1));
  }
  return '';
}

function getGaIds(){
  const ids = { gaClientId: '', gaSessionId: '' };
  try {
    // _ga = GA1.1.<número>.<marca de tiempo>  ->  client_id = "<número>.<marca de tiempo>"
    const ga = readCookie('_ga').split('.');
    if(ga.length >= 4) ids.gaClientId = ga.slice(2).join('.');
    // _ga_<ID> = GS2.1.s<sesión>$o1$g1...  (o el formato viejo GS1.1.<sesión>.1.1...)
    // La sesión que importa es la del flujo que recibe los datos (G-CKJ8VQSLLE); la otra etiqueta, de respaldo.
    const gs = readCookie('_ga_CKJ8VQSLLE') || readCookie('_ga_8QH40K8HJK');
    const match = gs.match(/\.s(\d+)/) || gs.match(/^GS1\.\d+\.(\d+)/);
    if(match) ids.gaSessionId = match[1];
  } catch(e){ /* sin cookies: no es crítico */ }
  return ids;
}

/* ---------- Botón "Continuar con el pago" -> WhatsApp ---------- */
function initCheckoutButton(){
  const btn = document.getElementById('checkout-whatsapp');
  const nameInput = document.getElementById('checkout-name');
  const phoneInput = document.getElementById('checkout-phone');
  const zoneInput = document.getElementById('checkout-zone');
  const stateSelect = document.getElementById('checkout-state');
  const ciInput = document.getElementById('checkout-ci');
  const mrwAddressInput = document.getElementById('checkout-mrw-address');
  const errorEl = document.getElementById('checkout-error');
  if(!btn) return;

  /* El mensaje de error se muestra debajo del campo que falta, y el campo
     queda marcado (aria-invalid) hasta que el cliente lo corrige. */
  function clearFieldError(){
    document.querySelectorAll('.checkout-fields [aria-invalid]').forEach(function(el){
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    });
  }
  const fieldsWrap = document.querySelector('.checkout-fields');
  if(fieldsWrap){
    ['input', 'change'].forEach(function(type){
      fieldsWrap.addEventListener(type, function(e){
        if(e.target.getAttribute && e.target.getAttribute('aria-invalid') === 'true'){
          clearFieldError();
          if(errorEl) errorEl.hidden = true;
        }
      });
    });
  }

  btn.addEventListener('click', function(){
    const cart = getCart();
    if(cart.length === 0) return;
    clearFieldError();

    const deliveryCtx = getDeliveryContext();
    const isMrw = deliveryCtx.type === 'delivery' && !deliveryCtx.isCaracas;
    const customerName = nameInput ? nameInput.value.trim() : '';
    const phone = phoneInput ? phoneInput.value.trim() : '';
    const location = zoneInput ? zoneInput.value.trim() : '';
    const ci = ciInput ? ciInput.value.trim() : '';
    const mrwAddress = mrwAddressInput ? mrwAddressInput.value.trim() : '';

    let missingMsg = '';
    let focusEl = null;
    if(!customerName){ missingMsg = 'Por favor completa tu nombre.'; focusEl = nameInput; }
    else if(!phone){ missingMsg = 'Por favor completa tu teléfono.'; focusEl = phoneInput; }
    else if(!isPhoneComplete(phone)){ missingMsg = 'Revisa tu teléfono: debe verse así +58 414 1234567.'; focusEl = phoneInput; }
    else if(deliveryCtx.type === 'delivery' && !deliveryCtx.state){ missingMsg = 'Por favor selecciona tu estado.'; focusEl = stateSelect; }
    else if(deliveryCtx.type === 'delivery' && !location){ missingMsg = deliveryCtx.isCaracas ? 'Por favor completa tu zona de despacho.' : 'Por favor completa tu dirección de envío.'; focusEl = zoneInput; }
    else if(isMrw && !ci){ missingMsg = 'Por favor completa tu cédula de identidad.'; focusEl = ciInput; }
    else if(isMrw && !mrwAddress){ missingMsg = 'Por favor completa la dirección de la agencia ' + deliveryCtx.carrier + '.'; focusEl = mrwAddressInput; }

    if(missingMsg){
      if(errorEl){
        const field = focusEl ? focusEl.closest('.checkout-field') : null;
        if(field) field.appendChild(errorEl);
        errorEl.textContent = missingMsg;
        errorEl.hidden = false;
      }
      if(focusEl){
        focusEl.setAttribute('aria-invalid', 'true');
        focusEl.setAttribute('aria-describedby', 'checkout-error');
        focusEl.focus();
      }
      return;
    }
    if(errorEl) errorEl.hidden = true;

    // Si el correo se acaba de escribir, se espera a que termine de revisarse el 10% (la misma consulta, sin repetirla).
    if(window.__apexRevisarDescuento){
      btn.disabled = true;
      Promise.resolve(window.__apexRevisarDescuento()).then(function(){ btn.disabled = false; placeOrder(); }, function(){ btn.disabled = false; placeOrder(); });
      return;
    }
    placeOrder();

    function placeOrder(){
    // Precio final por unidad ya con el descuento por volumen aplicado
    // (sumando sabores de la misma familia de producto) — esto es lo que
    // se cobra de verdad y lo que se registra en el pedido.
    const pricedCart = applyFamilyPricing(cart);

    const subtotal = cartSubtotal(pricedCart);
    const effCoupon = couponForCart(pricedCart, appliedCoupon);
    const discount = cartDiscount(pricedCart, effCoupon);
    const discountedSubtotal = subtotal - discount;
    // Regla del dueño (2026-11-28): envío gratis desde $30 de lo que se PAGA (ya con ofertas y el 10% restados).
    // La misma regla usa el panel al marcar quién paga el envío (tienda_panel_accion 'delivery').
    let shipping = 0;
    if(deliveryCtx.type === 'pickup') shipping = 0;
    else if(deliveryCtx.isCaracas) shipping = discountedSubtotal >= FREE_SHIPPING_AT - 0.005 ? 0 : SHIPPING_COST;
    else shipping = null; // MRW o Zoom, pago a destino
    const total = discountedSubtotal + (shipping || 0);

    // El descuento se reparte proporcionalmente en el precio unitario de
    // cada línea, para que el total que se guarda en el pedido
    // sea exactamente lo que el cliente debe pagar.
    const items = pricedCart.map(function(item){
      return { brand: item.brand, product: item.name + (item.kit && item.variant ? ' (' + item.variant + ')' : ''), unitPrice: item.unitPrice * (1 - discountRateForItem(effCoupon, item)), quantity: item.quantity };
    });

    const orderPayload = {
      customerName: customerName,
      phone: phone,
      location: deliveryCtx.type === 'pickup' ? 'Pickup' : location,
      deliveryType: deliveryCtx.type,
      state: deliveryCtx.state,
      total: total,
      items: items
    };
    if(isMrw){
      orderPayload.ci = ci;
      orderPayload.mrwAddress = '[' + deliveryCtx.carrier + '] ' + mrwAddress;   // el panel lee la empresa de este prefijo
    }
    // Para la reposición: el carrito base, la clave del suscriptor (si este navegador se suscribió) y el correo (solo si marcó la casilla de aceptar correos).
    try {
      const extra = {};
      const emailEl = document.getElementById('checkout-email'), aceptaEl = document.getElementById('checkout-acepta');
      const correo = emailEl ? emailEl.value.trim() : '';
      if(correo && aceptaEl && aceptaEl.checked){ extra.correo = correo; extra.acepta = true; }
      let clave = null;
      try { clave = localStorage.getItem('apex_sub'); } catch(e){}
      if(clave && /^[0-9a-f]{32}$/.test(clave)) extra.clave = clave;
      extra.carrito = getCart().map(function(i){ return { name: i.name, brand: i.brand, variant: i.variant || '', photo: i.photo || '', unitPrice: i.unitPrice, quantity: i.quantity, family: i.family || null, tiers: i.tiers || null, kit: !!i.kit, fixedPrice: !!i.fixedPrice }; });
      if(effCoupon) extra.descuento = true;   // el pedido lleva el 10% por dejar el correo: el Worker lo marca como usado
      orderPayload.extra = extra;
      // El pedido manda: si con el carrito guardado el envío fuera demasiado grande, se manda sin él.
      if(JSON.stringify(orderPayload).length > 26000) delete orderPayload.extra.carrito;
    } catch(e){ delete orderPayload.extra; }
    const gaIds = getGaIds();
    if(gaIds.gaClientId) orderPayload.gaClientId = gaIds.gaClientId;
    if(gaIds.gaSessionId) orderPayload.gaSessionId = gaIds.gaSessionId;

    // 1) Registrar el pedido en segundo plano — sendBeacon sigue funcionando aunque la página navegue a WhatsApp.
    try {
      navigator.sendBeacon('/api/submit-order', JSON.stringify(orderPayload));
    } catch(e){
      console.error('No se pudo registrar el pedido en segundo plano: ' + e);
    }

    // 2) Abrir WhatsApp de inmediato, sin esperar la respuesta del registro.
    // Cada producto con descuento muestra su precio original tachado y el nuevo al lado. El tachado es el de WhatsApp (~texto~):
    // una línea real sobre el precio una vez enviado el mensaje (se prueba con el carácter Unicode U+0336 y se ve mal en los teléfonos).
    const strike = function(txt){ return '~' + txt + '~'; };
    const lines = pricedCart.map(function(item){
      const original = item.unitPrice * item.quantity;
      const rate = discountRateForItem(effCoupon, item);
      const base = '• ' + item.name + ' x' + item.quantity + ' — ';
      return rate > 0 ? base + strike(formatPrice(original)) + ' ' + formatPrice(original * (1 - rate)) : base + formatPrice(original);
    });
    const bsSuffix = function(usd){
      const bs = formatBsNumber(usd);
      return bs ? ' (Bs ' + bs + ')' : '';
    };
    const shippingLine = deliveryCtx.type === 'pickup'
      ? 'Retiro en tienda (sin costo de envío)'
      : (shipping === null ? 'Pago a destino (' + deliveryCtx.carrier + ')' : (shipping === 0 ? 'Gratis' : formatPrice(shipping) + bsSuffix(shipping)));
    const deliveryLine = deliveryCtx.type === 'pickup'
      ? '\n\nTipo de entrega: Pickup\nUbicación: https://maps.app.goo.gl/TbLsaqxRNXJYe4zb9'
      : '\n\nTipo de entrega: Delivery' +
        '\nEstado: ' + deliveryCtx.state +
        '\n' + (deliveryCtx.isCaracas ? 'Zona' : 'Dirección') + ': ' + location +
        (isMrw ? '\nEmpresa de envío: ' + deliveryCtx.carrier + '\nC.I.: ' + ci + '\nAgencia ' + deliveryCtx.carrier + ': ' + mrwAddress : '');

    const paymentLine = '\n\nDatos para pago móvil:' +
      '\nBanco: Banesco' +
      '\nTeléfono: 0414-2333620' +
      '\nC.I.: 9879375';

    const message = 'Hola, quiero hacer este pedido:\n\n' +
      lines.join('\n') +
      '\n\nEnvío: ' + shippingLine +
      '\nTotal: ' + formatPrice(total) + bsSuffix(total) + (shipping === null ? ' + envío (pago a destino)' : '') +
      (bcvRate != null ? '\n\nTasa BCV: Bs ' + formatBsNumber(1) : '') +
      '\n\nNombre: ' + customerName +
      '\nTeléfono: ' + phone +
      deliveryLine +
      paymentLine;

    // transport_type:'beacon' porque la página se va a WhatsApp en la línea siguiente; sin esto GA4 perdía el evento.
    trackEvent('begin_checkout', { currency: 'USD', value: total, coupon: effCoupon ? 'NEWSLETTER10' : undefined, transport_type: 'beacon' });

    const waUrl = 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(message);
    window.location.href = waUrl;

    appliedCoupon = null;

    // Vaciar el carrito ya que el pedido quedó "enviado" hacia WhatsApp.
    saveCart([]);
    }
  });
}

/* ---------- Carrusel del héroe ---------- */
function initHeroCarousel(){
  const root = document.querySelector('.hero-carousel');
  if(!root) return;

  const slides = Array.from(root.querySelectorAll('.hero-slide'));
  const dotsWrap = root.querySelector('.carousel-dots');
  const prevBtn = root.querySelector('.carousel-arrow--prev');
  const nextBtn = root.querySelector('.carousel-arrow--next');
  const pauseBtn = root.querySelector('.carousel-pause');

  /* Con una sola diapositiva no hay nada que recorrer: se ocultan flechas y puntos. */
  if(slides.length <= 1){
    if(dotsWrap) dotsWrap.hidden = true;
    if(prevBtn) prevBtn.hidden = true;
    if(nextBtn) nextBtn.hidden = true;
  }

  const AUTOPLAY_MS = 3500;
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let index = slides.findIndex(function(s){ return s.classList.contains('active'); });
  if(index < 0) index = 0;
  let timer = null;
  let userPaused = false;

  /* Sin autoplay (una sola diapositiva o movimiento reducido) no hay nada que pausar. */
  if(pauseBtn && (slides.length < 2 || reduceMotion)) pauseBtn.hidden = true;

  /* Medición de banners (GA4 ecommerce): view_promotion la primera vez que
     cada banner se muestra en esta visita a la página, select_promotion en
     cada clic dentro del banner. Los datos salen de data-promo-* del HTML. */
  const viewedPromos = {};
  function promoParams(slide, creative){
    const params = {
      promotion_id: slide.dataset.promoId,
      promotion_name: slide.dataset.promoName,
      creative_slot: slide.dataset.promoSlot,
      creative_name: creative || 'banner'
    };
    params.items = [{ item_name: params.promotion_name, promotion_id: params.promotion_id, promotion_name: params.promotion_name, creative_slot: params.creative_slot, creative_name: params.creative_name }];
    return params;
  }
  function trackPromoView(slide){
    if(!slide.dataset.promoId || viewedPromos[slide.dataset.promoId]) return;
    viewedPromos[slide.dataset.promoId] = true;
    trackEvent('view_promotion', promoParams(slide));
  }
  slides.forEach(function(slide){
    if(!slide.dataset.promoId) return;
    slide.addEventListener('click', function(e){
      const link = e.target.closest('a, [data-instalar-app]');
      if(!link) return;
      trackEvent('select_promotion', promoParams(slide, link.dataset.promoCreative));
    });
  });

  /* Reinicia la entrada animada de los productos (.is-entering en styles.css). */
  function playEntrance(slide){
    slide.classList.remove('is-entering');
    void slide.offsetWidth;
    slide.classList.add('is-entering');
  }

  // El banner que se ve al cargar la página NO se anima: su foto es el LCP del
  // inicio y ya está pintada antes de que corra este JS (animarla la haría
  // desaparecer y volver a caer). La entrada corre en cada cambio posterior.
  let firstRender = true;
  function render(){
    slides.forEach(function(s, i){ s.classList.toggle('active', i === index); });
    if(!firstRender) playEntrance(slides[index]);
    firstRender = false;
    trackPromoView(slides[index]);
    if(dotsWrap){
      Array.from(dotsWrap.children).forEach(function(d, i){
        d.classList.toggle('active', i === index);
        if(i === index) d.setAttribute('aria-current', 'true'); else d.removeAttribute('aria-current');
      });
    }
  }

  function go(i){
    index = (i + slides.length) % slides.length;
    render();
  }

  function stopAutoplay(){
    if(timer){ clearInterval(timer); timer = null; }
  }

  function startAutoplay(){
    if(reduceMotion || slides.length < 2 || userPaused) return;
    stopAutoplay();
    timer = setInterval(function(){ go(index + 1); }, AUTOPLAY_MS);
  }

  function goManual(i){
    go(i);
    startAutoplay();
  }

  if(dotsWrap){
    slides.forEach(function(_, i){
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'carousel-dot';
      dot.setAttribute('aria-label', 'Ir a la diapositiva ' + (i + 1));
      dot.addEventListener('click', function(){ goManual(i); });
      dotsWrap.appendChild(dot);
    });
  }
  if(pauseBtn) pauseBtn.addEventListener('click', function(){
    userPaused = !userPaused;
    if(userPaused) stopAutoplay(); else startAutoplay();
    pauseBtn.setAttribute('aria-label', userPaused ? 'Reanudar carrusel' : 'Pausar carrusel');
    const pauseIcon = pauseBtn.querySelector('.icon-pause');
    const playIcon = pauseBtn.querySelector('.icon-play');
    if(pauseIcon) pauseIcon.hidden = userPaused;
    if(playIcon) playIcon.hidden = !userPaused;
  });
  if(prevBtn) prevBtn.addEventListener('click', function(){ goManual(index - 1); });
  if(nextBtn) nextBtn.addEventListener('click', function(){ goManual(index + 1); });

  root.addEventListener('mouseenter', stopAutoplay);
  root.addEventListener('mouseleave', startAutoplay);
  root.addEventListener('focusin', stopAutoplay);
  root.addEventListener('focusout', startAutoplay);
  document.addEventListener('visibilitychange', function(){
    if(document.hidden) stopAutoplay(); else startAutoplay();
  });

  render();
  startAutoplay();
}

/* ---------- Formulario real de calificación y reseña de producto ----------
   Reemplaza los ratings/reseñas inventados. Cada envío se manda a /api/submit-review (el Worker),
   que lo guarda en Supabase — no se muestra en el sitio todavía. */
function initReviewForm(){
  document.querySelectorAll('[data-review-form]').forEach(function(form){
    const starButtons = Array.from(form.querySelectorAll('.star-btn'));
    const ratingInput = form.querySelector('[data-star-value-input]');
    const successEl = form.querySelector('[data-review-success]');
    const errorEl = form.querySelector('[data-review-error]');
    const submitBtn = form.querySelector('[data-review-submit]');

    /* role="radiogroup" en el HTML: cada estrella es un radio, con
       aria-checked y flechas del teclado como un grupo de radios nativo. */
    function setRating(value){
      ratingInput.value = value || '';
      starButtons.forEach(function(btn, i){
        const v = Number(btn.dataset.starValue);
        btn.classList.toggle('active', v <= value);
        btn.setAttribute('aria-checked', String(v === value));
        btn.tabIndex = (value ? v === value : i === 0) ? 0 : -1;
      });
    }

    starButtons.forEach(function(btn, i){
      btn.setAttribute('role', 'radio');
      btn.addEventListener('click', function(){ setRating(Number(btn.dataset.starValue)); });
      btn.addEventListener('keydown', function(e){
        let next;
        if(e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(starButtons.length - 1, i + 1);
        else if(e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, i - 1);
        else return;
        e.preventDefault();
        setRating(Number(starButtons[next].dataset.starValue));
        starButtons[next].focus();
      });
    });
    setRating(Number(ratingInput.value) || 0);

    form.addEventListener('submit', function(e){
      e.preventDefault();
      if(successEl) successEl.hidden = true;
      if(errorEl) errorEl.hidden = true;

      const rating = Number(ratingInput.value);
      const nameInput = form.querySelector('input[name="name"]');
      const nameValue = nameInput ? nameInput.value.trim() : '';

      if(!rating){
        if(errorEl){
          errorEl.textContent = 'Selecciona una calificación de estrellas.';
          errorEl.hidden = false;
        }
        return;
      }
      if(!nameValue){
        if(errorEl){
          errorEl.textContent = 'Escribe tu nombre para poder enviar la reseña.';
          errorEl.hidden = false;
        }
        if(nameInput) nameInput.focus();
        return;
      }

      const titleEl = document.getElementById('pdp-main-title');
      const brandEl = document.querySelector('.pdp-brand');
      const reviewInput = form.querySelector('textarea[name="review"]');

      const payload = {
        product: titleEl ? titleEl.textContent.trim() : document.title,
        brand: brandEl ? brandEl.textContent.trim() : '',
        rating: rating,
        review: reviewInput ? reviewInput.value.trim() : '',
        name: nameValue,
        url: window.location.href
      };

      if(submitBtn){ submitBtn.disabled = true; submitBtn.textContent = 'Enviando…'; }

      fetch('/api/submit-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })
        .then(function(res){
          return res.json().catch(function(){ return {}; }).then(function(data){ return { ok: res.ok, data: data }; });
        })
        .then(function(result){
          if(!result.ok || result.data.ok === false){ throw new Error((result.data && result.data.error) || 'Error de envío'); }
          if(successEl) successEl.hidden = false;
          form.reset();
          setRating(0);
        })
        .catch(function(err){
          console.error('[review-form] ' + err);
          if(errorEl) errorEl.hidden = false;
        })
        .finally(function(){
          if(submitBtn){ submitBtn.disabled = false; submitBtn.textContent = 'Enviar calificación'; }
        });
    });
  });
}

function trackPdpViewItem(){
  const titleEl = document.getElementById('pdp-main-title');
  const priceEl = document.getElementById('pdp-price');
  const brandEl = document.querySelector('.pdp-brand');
  if(!titleEl) return;
  trackEvent('view_item', {
    currency: 'USD',
    value: priceEl ? parsePriceText(priceEl.textContent) || undefined : undefined,
    items: [{ item_name: titleEl.textContent.trim(), item_brand: brandEl ? brandEl.textContent.trim() : '' }]
  });
}

/* ---------- Botón flotante de WhatsApp (ficha de producto) ----------
   Antes la única salida a WhatsApp era el botón de pedido del carrito:
   quien tenía una duda sobre el producto no tenía a quién preguntarle.
   El mensaje sale prellenado con el nombre del producto. */
function initPdpWhatsAppButton(){
  const titleEl = document.getElementById('pdp-main-title');
  if(!titleEl) return;
  const productName = titleEl.textContent.trim();
  const message = 'Hola, tengo una pregunta sobre ' + productName + ' (' + location.href.split('?')[0] + ')';

  const link = document.createElement('a');
  link.className = 'wa-float';
  link.href = 'https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(message);
  link.target = '_blank';
  link.rel = 'noopener';
  link.setAttribute('aria-label', 'Preguntar por WhatsApp');
  link.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3z"/></svg>' +
    '<span>¿Dudas? Escríbenos</span>';
  link.addEventListener('click', function(){
    trackEvent('whatsapp_click', { location: 'pdp_float', item_name: productName });
  });
  document.body.appendChild(link);
}

/* ---------- Reseñas ya publicadas (ficha de producto) ----------
   Antes solo se podían ESCRIBIR reseñas, nunca se mostraban las que ya
   existían — un cliente nuevo no veía ninguna prueba social. Si el producto
   todavía no tiene reseñas, esto no cambia nada visible (se queda igual que
   antes, sin bloque vacío). */
const STAR_PATH = '<polygon points="12 2 15 9 22 9.5 16.5 14 18.5 21 12 17 5.5 21 7.5 14 2 9.5 9 9"/>';
function renderStars(rating){
  const rounded = Math.round(rating);
  let out = '';
  for(let i = 1; i <= 5; i++){
    const filled = i <= rounded;
    out += '<svg viewBox="0 0 24 24" fill="' + (filled ? 'currentColor' : 'none') + '" stroke="currentColor" stroke-width="' + (filled ? '0' : '1.5') + '" class="' + (filled ? 'star-filled' : 'star-empty') + '">' + STAR_PATH + '</svg>';
  }
  return out;
}

function initProductReviews(){
  const titleEl = document.getElementById('pdp-main-title');
  const summaryEl = document.getElementById('pdp-rating-summary');
  const starsEl = document.getElementById('pdp-rating-stars');
  const textEl = document.getElementById('pdp-rating-text');
  const listEl = document.getElementById('reviews-list');
  if(!titleEl) return;

  fetch('/api/get-reviews', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ product: titleEl.textContent.trim() })
  })
    .then(function(res){ return res.json(); })
    .then(function(data){
      if(!data || !data.ok || !Array.isArray(data.reviews) || data.reviews.length === 0) return;
      const reviews = data.reviews;
      const avg = reviews.reduce(function(sum, r){ return sum + (r.rating || 0); }, 0) / reviews.length;

      if(summaryEl && starsEl && textEl){
        starsEl.innerHTML = renderStars(avg);
        textEl.textContent = RATING_FORMAT.format(avg) + ' · ' + reviews.length + (reviews.length === 1 ? ' reseña' : ' reseñas');
        summaryEl.hidden = false;
      }

      if(listEl){
        listEl.innerHTML = reviews.map(function(r){
          return '<div class="review-card">' +
            '<div class="review-card-head">' +
              '<span class="review-card-stars">' + renderStars(r.rating) + '</span>' +
              '<span class="review-card-name">' + escapeHtml(r.name || 'Cliente') + '</span>' +
              (r.date ? '<span class="review-card-date">' + escapeHtml(r.date) + '</span>' : '') +
            '</div>' +
            (r.review ? '<p class="review-card-text">' + escapeHtml(r.review) + '</p>' : '') +
          '</div>';
        }).join('');
        listEl.hidden = false;
      }
    })
    .catch(function(){ /* si falla, la ficha se ve igual que antes de este cambio */ });
}

document.addEventListener('DOMContentLoaded', function(){
  initLiveRegion();
  initAnnounceBar();
  initCartCount();
  initMegaMenu();
  initMobileMenu();
  initReposicion();
  crearAvisoFlotante();
  initNewsletterForms();
  initNewsletterFloat();
  initFranjaNewsletter();
  initAppInstalable();
  initKitsApex();
  initArmaTuKit();
  initSeguimientoSuscriptor();
  initEtiquetaNuevaImagen();
  initAddToCartButtons();
  initFeatureAddToCart();
  initCardAddToCartButtons();
  initFiltersToggle();
  initCategoryFilters();
  initPillGroups();
  initFlavorSliders();
  initBoxFlavorBuilder();
  initPdpFlavorSelector();
  initPdpGallery();
  initPdpPhotoGallery();
  initPdpPresentationSelector();
  trackPdpViewItem();
  initPdpWhatsAppButton();
  initProductReviews();
  initQuantitySteppers();
  initArticleFilter();
  initArticleToc();
  initCartPage();
  initBagPromoBadges();
  initBlackFridayPrices();
  initOffersPage();
  initKitRecharge();
  initGiftOffer();
  initHeroCarousel();
  initReviewForm();

  refreshPromos();
  fetchBcvRate().then(function(){
    injectProductCardBsPrices();
    injectPdpBsPrice();
    injectKitRechargeBs();
    injectGiftBs();
    if(typeof window.__apexCartRerender === 'function') window.__apexCartRerender();
  });
});
