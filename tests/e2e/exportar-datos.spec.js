// Panel → Exportar datos: se elige qué exportar, con filtros, y el formato.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, elegirFiltro } from './fixtures/cuentasPrueba.js';

let pool;
test.beforeAll(async () => { pool = crearPool(); await crearDatosPrueba(pool); });
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

test('exportar cuentas de socios en PDF y deportistas en Excel', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.locator('.pn-item', { hasText: 'Exportar datos' }).click();
  await expect(page.getByRole('heading', { name: 'Exportar datos' })).toBeVisible();

  await page.getByRole('radio', { name: /Cuentas/ }).click();
  await elegirFiltro(page, 'Perfil', 'Socio');
  await page.getByRole('radio', { name: /PDF/ }).click();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar PDF' }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/^cuentas-socio-activos-.*\.pdf$/);
  expect(fs.readFileSync(await pdf.path()).subarray(0, 4).toString()).toBe('%PDF');

  await page.getByRole('radio', { name: /Deportistas/ }).click();
  await page.getByRole('radio', { name: /Excel/ }).click();
  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Descargar Excel' }).click()]);
  expect(xlsx.suggestedFilename()).toMatch(/^deportistas-activos-.*\.xlsx$/);
});
