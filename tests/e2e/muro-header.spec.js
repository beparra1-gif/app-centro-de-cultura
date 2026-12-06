// Muro en el teléfono: las pestañas (Noticias/Partidos) van arriba y quedan
// fijas bajo el header; el header mantiene su tamaño al hacer scroll (sin
// animación de contraer, que se trababa en el iPhone).
import { test, expect } from '@playwright/test';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
test.setTimeout(90000);
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

test('pestañas fijas bajo el header y header de tamaño fijo', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await iniciarSesion(page, CUENTAS.apoderado.rut); // la familia entra directo al Muro
  const pestanas = page.getByRole('navigation', { name: 'Secciones del Muro' });
  await expect(pestanas).toBeVisible();
  // Solo dos pestañas (las encuestas van dentro de Noticias) y caben en una línea.
  await expect(pestanas.getByRole('button')).toHaveText([/Noticias/, /Partidos/]);
  const b1 = await pestanas.getByRole('button').nth(0).boundingBox();
  const b2 = await pestanas.getByRole('button').nth(1).boundingBox();
  expect(Math.abs(b1.y - b2.y)).toBeLessThan(2);
  expect(b2.x + b2.width).toBeLessThanOrEqual(390);
  const header = page.locator('header.ios-header');
  const altoNormal = (await header.boundingBox()).height;

  const main = page.locator('main.ios-main');
  for (let y = 100; y <= 900; y += 100) {
    await main.evaluate((el, v) => { el.scrollTop = v; }, y);
    await page.waitForTimeout(40);
  }
  expect((await header.boundingBox()).height).toBeCloseTo(altoNormal, 0);
  // Pegadas arriba de la zona de contenido (en local hay un aviso de "modo local" entre medio; en producción no).
  const m = await main.boundingBox();
  const p = await pestanas.boundingBox();
  expect(Math.abs(p.y - m.y)).toBeLessThan(3);
  await main.evaluate((el) => { el.scrollTop = 0; });

  // Partidos muestra solo partidos y resultados; cumpleaños, horario y staff quedan en Noticias.
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toBeVisible();
  await pestanas.getByRole('button', { name: 'Partidos' }).click();
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /STAFF TÉCNICO/ })).toHaveCount(0);
  await pestanas.getByRole('button', { name: 'Noticias' }).click();
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toBeVisible();
});
