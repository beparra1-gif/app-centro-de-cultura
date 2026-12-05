// Muro en el teléfono: las pestañas (Comunicaciones/Resultados/Encuestas) van
// arriba y quedan fijas bajo el header; el header se achica al bajar y vuelve
// a su tamaño al subir.
import { test, expect } from '@playwright/test';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
test.setTimeout(90000);
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

test('pestañas fijas bajo el header y header que se contrae al bajar', async ({ page }) => {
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
  // Bajar en pasos (como el dedo) para que cada scroll dispare el evento.
  for (let y = 100; y <= 900; y += 100) {
    await main.evaluate((el, v) => { el.scrollTop = v; }, y);
    await page.waitForTimeout(40);
  }
  await expect(header).toHaveClass(/ios-header-compacto/);
  await page.waitForTimeout(400); // fin de la transición
  const altoCompacto = (await header.boundingBox()).height;
  expect(altoCompacto).toBeLessThan(altoNormal - 30);
  // Pegadas arriba de la zona de contenido (en local hay un aviso de "modo local" entre medio; en producción no).
  const m = await main.boundingBox();
  const p = await pestanas.boundingBox();
  expect(Math.abs(p.y - m.y)).toBeLessThan(3);
  await page.addStyleTag({ content: '.local-preview-banner { display: none !important; }' });
  await page.screenshot({ path: 'test-results/muro-header-compacto.png' });

  await main.evaluate((el) => { el.scrollTop -= 150; });
  await expect(header).not.toHaveClass(/ios-header-compacto/);
  await main.evaluate((el) => { el.scrollTop = 0; });
  await page.waitForTimeout(400);
  expect((await header.boundingBox()).height).toBeCloseTo(altoNormal, 0);
  await page.screenshot({ path: 'test-results/muro-header-normal.png' });

  // Partidos muestra solo partidos y resultados; cumpleaños, horario y staff quedan en Noticias.
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toBeVisible();
  await pestanas.getByRole('button', { name: 'Partidos' }).click();
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /STAFF TÉCNICO/ })).toHaveCount(0);
  await pestanas.getByRole('button', { name: 'Noticias' }).click();
  await expect(page.getByRole('region', { name: 'Cumpleaños del club' })).toBeVisible();
});
