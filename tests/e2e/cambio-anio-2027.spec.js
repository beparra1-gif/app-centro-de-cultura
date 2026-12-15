// Cambio de año: en 2027 lo adeudado de 2026 se paga primero; al quedar al
// día aparecen la matrícula 2027 (enero) y la mensualidad desde febrero.
// El navegador simula estar en marzo de 2027 (el servidor usa la fecha real).
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const pagar2026 = async (meses) => {
  for (const mes of meses) {
    await pool.query(
      `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, estado_pago)
       VALUES ($1, $2, 'Mensualidad', 1, $3, 30000, 'aprobado')`,
      [JUGADORES.pupilo.rut, CUENTAS.apoderado.rut, `${mes}-2026`]
    );
  }
};

test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => {
  await crearDatosPrueba(pool);
  await pool.query("DELETE FROM configuracion_sistema WHERE clave IN ('tarifas_mensualidad', 'matricula_anual')");
  await pool.query(`INSERT INTO configuracion_sistema (clave, valor) VALUES ('matricula_anual', '{"valores":{"2027":40000}}'::jsonb)`);
  // 2026: pagado de enero a octubre; quedan noviembre y diciembre.
  await pagar2026(MESES.slice(0, 10));
});
test.afterAll(async () => {
  await pool.query("DELETE FROM configuracion_sistema WHERE clave = 'matricula_anual'");
  await limpiarDatosPrueba(pool);
  await pool.end();
});

const enMarzo2027 = async (page) => page.clock.setFixedTime(new Date('2027-03-10T12:00:00'));

test('con deuda 2026, Mi Cuenta muestra Deuda 2026 y abajo 2027, y se puede pagar cualquiera', async ({ page }) => {
  await enMarzo2027(page);
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await abrirMiCuenta(page);
  await expect(page.getByRole('radio', { name: /Deuda 2026/ })).toHaveAttribute('aria-checked', 'true');
  // Pendiente 2027: febrero ($30.000) + matrícula vencida ($40.000).
  await expect(page.getByRole('radio', { name: /Año 2027/ })).toContainText('$70.000');
  await expect(page.getByRole('button', { name: /Panel contable 2026/ })).toBeVisible();
  await expect(page.locator('.mcd-lineas')).toContainText('Nov, Dic');
  await expect(page.locator('.mcd-total')).toContainText('$60.000');
  await expect(page.getByRole('button', { name: 'Noviembre: por pagar' })).toBeVisible();
  await expect(page.locator('.matricula-bloque')).toHaveCount(0);
  // Se puede pasar a pagar 2027 sin terminar 2026.
  await page.getByRole('radio', { name: /Año 2027/ }).click();
  await expect(page.getByRole('button', { name: /Panel contable 2027/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Febrero: por pagar' })).toBeVisible();
});

test('al pagar 2026 completo aparecen la matrícula 2027 y febrero; enero no se cobra', async ({ page }) => {
  await pagar2026(['nov', 'dic']);
  await enMarzo2027(page);
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await abrirMiCuenta(page);
  await expect(page.getByRole('button', { name: /Panel contable 2027/ })).toBeVisible();
  await expect(page.locator('.anios-deuda')).toHaveCount(0);
  await expect(page.locator('.mcd-lineas')).toContainText('Matrícula 2027');
  await expect(page.locator('.mcd-total')).toContainText('$70.000');
  await expect(page.getByRole('button', { name: /^Enero: anterior/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Febrero: por pagar' })).toBeVisible();

  await page.getByRole('button', { name: /Pagar todo lo adeudado/ }).click();
  await expect(page.locator('.matricula-bloque input[type="checkbox"]')).toBeChecked();
  await expect(page.locator('.barra-pago-fija')).toContainText('$70.000');
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText(/ha recibido tu comprobante/i)).toBeVisible({ timeout: 15000 });

  const { rows } = await pool.query(
    "SELECT concepto_pago, meses_correspondientes, monto_total_pagado FROM pagos_mensualidades WHERE rut_jugador = $1 AND estado_pago = 'pendiente' ORDER BY id",
    [JUGADORES.pupilo.rut]
  );
  expect(rows.map((r) => [r.concepto_pago, r.meses_correspondientes, Number(r.monto_total_pagado)]))
    .toEqual([['Matrícula', 'ene-2027', 40000], ['Mensualidad', 'feb-2027', 30000]]);
});

test('Tesorería fija el valor de la matrícula en Tarifas', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Tesorería' }).first().click();
  await page.getByRole('tab', { name: /Tarifas/ }).click();
  await page.getByLabel('Valor matrícula 2027').fill('45000');
  await page.locator('.tf-matricula').getByRole('button', { name: 'Guardar' }).first().click();
  await expect(page.getByText('Matrícula 2027 guardada')).toBeVisible({ timeout: 10000 });
  const { rows: [conf] } = await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'matricula_anual'");
  expect(conf.valor.valores['2027']).toBe(45000);
});
