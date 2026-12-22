// Muro: las familias solo ven un aviso pequeño de meses pendientes (debajo de
// los cumpleaños). Mi Cuenta muestra lo adeudado por socio y por deportista,
// con el total, y "Subir comprobante de pago" deja marcados los meses.
import { test, expect } from '@playwright/test';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

test('apoderado: el Muro solo avisa y lleva a Mi Cuenta con los meses marcados', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  const aviso = page.locator('.prm-aviso');
  await expect(aviso).toHaveText(/meses pendientes de registro y pago/);
  // Sin montos en el Muro, y los cumpleaños van antes del aviso.
  await expect(page.locator('main')).not.toContainText(/Tienes \$[\d.]+ pendiente/);
  const cumple = page.getByRole('region', { name: 'Cumpleaños del club' });
  if (await cumple.count()) {
    const [yCumple, yAviso] = await Promise.all([cumple.boundingBox(), aviso.boundingBox()]);
    expect(yCumple.y).toBeLessThan(yAviso.y);
  }
  await aviso.click();
  await expect(page.getByRole('button', { name: /Panel contable/ })).toHaveAttribute('aria-expanded', 'true', { timeout: 10000 });
  const total = (await page.locator('.mcd-total strong').textContent()).trim();
  // La barra de pago aparece sola, con el mismo total adeudado de arriba.
  await expect(page.locator('.barra-pago-fija')).toContainText(total);
});

test('socio y apoderado: Mi Cuenta detalla cuota de socio y deportista, y el botón marca todo', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.socio_apoderado.rut);
  await page.locator('.nav-item', { hasText: 'Mi Cuenta' }).click();
  const detalle = page.locator('.mcd-lineas');
  await expect(detalle.locator('li', { hasText: 'Cuota de socio' })).toBeVisible({ timeout: 10000 });
  await expect(detalle.locator('li', { hasText: 'E2E HijoSocio' })).toBeVisible();
  const total = (await page.locator('.mcd-total strong').textContent()).trim();
  await page.locator('.mcd-subir').getByRole('button', { name: 'Subir comprobante de pago' }).click();
  await expect(page.locator('.barra-pago-fija')).toContainText(total, { timeout: 10000 });
  // Abre directo la revisión: cuota de socio y mensualidad en cuentas separadas.
  const hoja = page.getByRole('dialog', { name: 'Revisa y envía tu pago' });
  await expect(hoja).toContainText(total);
  await expect(hoja.getByRole('region', { name: 'Cuenta Socios' })).toBeVisible();
});

test('al volver a abrir la app se entra al Muro, no a Mi Cuenta', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await page.locator('.nav-item', { hasText: 'Mi Cuenta' }).click();
  await expect(page.locator('.mcd-card')).toBeVisible({ timeout: 10000 });
  await page.reload();
  await expect(page.locator('.prm-aviso')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.mcd-card')).toHaveCount(0);
});

test('Modo Fácil: cumpleaños y aviso arriba; "Pagar" usa el mismo detalle y comprobante de Mi Cuenta', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('modoSimple', 'true'));
  await iniciarSesion(page, CUENTAS.socio_apoderado.rut).catch(() => {});
  await expect(page.getByRole('heading', { name: 'Modo Fácil' })).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.prm-aviso')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Total adeudado');
  await page.getByRole('button', { name: /^Pagar/ }).click();
  await expect(page.locator('.mcd-lineas li', { hasText: 'Cuota de socio' })).toBeVisible({ timeout: 10000 });
  const total = (await page.locator('.mcd-total strong').textContent()).trim();
  await page.locator('.mcd-subir').getByRole('button', { name: 'Subir comprobante de pago' }).click();
  await expect(page.locator('.barra-pago-fija')).toContainText(total, { timeout: 10000 });
  const hoja = page.getByRole('dialog', { name: 'Revisa y envía tu pago' });
  await expect(hoja).toContainText(total);
  await hoja.getByRole('button', { name: 'Corregir meses' }).click();
  await expect(hoja).toHaveCount(0);
  await page.getByRole('button', { name: 'Volver' }).click();
  await page.getByRole('button', { name: /Ver ficha/ }).click();
  await expect(page.getByRole('heading', { name: /E2E HijoSocio/i })).toBeVisible();
});

test('Mi Cuenta: descarga el certificado de pagos en PDF', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await abrirMiCuenta(page);
  const [descarga] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Certificado de pagos/ }).click(),
  ]);
  expect(descarga.suggestedFilename()).toMatch(/^certificado-pagos-\d+[0-9kK]?-\d{4}-\d{2}-\d{2}\.pdf$/);
});
