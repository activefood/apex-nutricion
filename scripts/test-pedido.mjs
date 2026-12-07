// Prueba de validateOrder: precios absurdos y totales falsos se rechazan; un pedido normal pasa.
import assert from 'node:assert/strict';
import { validateOrder } from '../worker/index.js';

const base = () => ({ customerName: 'Prueba', phone: '04141234567', location: 'Caracas', total: 3.22,
  items: [{ brand: 'GOING', product: 'Hidratante Uva Going', unitPrice: 1.61, quantity: 2 }] });

assert.equal(validateOrder(base()), null);
const barato = base(); barato.items[0].unitPrice = 0.01;
assert.match(validateOrder(barato), /mínimo/);
const marcaOtra = base(); marcaOtra.items[0].brand = 'SKRATCH'; marcaOtra.items[0].unitPrice = 1.0;
assert.match(validateOrder(marcaOtra), /mínimo/);
const negativo = base(); negativo.items[0].quantity = -1;
assert.match(validateOrder(negativo), /quantity/);
const totalFalso = base(); totalFalso.total = 0.5;
assert.match(validateOrder(totalFalso), /total/);
const cyber = base(); cyber.items[0].unitPrice = 0.805; cyber.total = 1.61;   // 24 u − 50% Cyber Monday
assert.equal(validateOrder(cyber), null);
console.log('OK test-pedido');
