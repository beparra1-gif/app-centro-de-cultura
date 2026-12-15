// Abonos a la mensualidad: se suman por mes hasta completar la cuota, la
// grilla muestra cuánto falta, un abono completa los meses en orden y la
// deuda descuenta lo ya abonado.
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta, MESES_VENCIDOS, pesosCL, textoMesesAdeudados } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => {
  await crearDatosPrueba(pool);
  // Abono aprobado de $10.000 sobre la cuota de enero ($30.000).
  await pool.query(
    `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, estado_pago)
     VALUES ($1, $2, 'Mensualidad', 1, 'ene-2026', 10000, 'aprobado')`,
    [JUGADORES.pupilo.rut, CUENTAS.apoderado.rut]
  );
});
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

const grilla = (page) => page.locator('div.mb-15', { has: page.getByText(/Mensualidad Deportista/) });
const mes = (page, nombre) => grilla(page).locator('button.mes-box', { hasText: nombre });

const irAMiCuenta = async (page) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await abrirMiCuenta(page);
};

test('un abono parcial no completa el mes: muestra cuánto falta y descuenta la deuda', async ({ page }) => {
  await irAMiCuenta(page);
  await expect(mes(page, 'Ene')).toHaveClass(/mes-parcial/);
  await expect(mes(page, 'Ene')).toContainText('$20.000');
  // Ene .. mes anterior adeudados, pero enero solo debe $20.000: (n-1)×30.000 + 20.000.
  await expect(page.getByText(textoMesesAdeudados(MESES_VENCIDOS))).toBeVisible();
  await expect(page.getByText(`Debes ${pesosCL((MESES_VENCIDOS - 1) * 30000 + 20000)}`)).toBeVisible();
  // Resumen del mes en curso.
  await expect(grilla(page).locator('.resumen-mes-actual')).toContainText(/abonado \$0 de \$30\.000/);
  await expect(grilla(page).locator('.resumen-mes-actual')).toContainText('Faltan $30.000');
});

test('un abono sin marcar meses completa lo adeudado en orden (primero el saldo de enero)', async ({ page }) => {
  await irAMiCuenta(page);
  await page.getByLabel(/Agregar un abono/).fill('40000');
  await expect(page.locator('.abono-reparto')).toContainText('Ene $20.000 (completo)');
  await expect(page.locator('.abono-reparto')).toContainText('Feb $20.000 (faltan $10.000)');
  await expect(page.locator('.barra-pago-fija')).toContainText('$40.000');
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText(/ha recibido tu comprobante/i)).toBeVisible({ timeout: 15000 });

  const filas = (await pool.query(
    "SELECT meses_correspondientes, monto_total_pagado FROM pagos_mensualidades WHERE rut_jugador = $1 AND estado_pago = 'pendiente' ORDER BY id",
    [JUGADORES.pupilo.rut]
  )).rows.map((r) => [r.meses_correspondientes, Number(r.monto_total_pagado)]);
  expect(filas).toEqual([['ene-2026', 20000], ['feb-2026', 20000]]);
});

test('aprobado el abono: enero pagado y febrero con saldo de $10.000', async ({ page }) => {
  await pool.query("UPDATE pagos_mensualidades SET estado_pago = 'aprobado' WHERE rut_jugador = $1", [JUGADORES.pupilo.rut]);
  await irAMiCuenta(page);
  await expect(mes(page, 'Ene')).toHaveClass(/mes-pagado/);
  await expect(mes(page, 'Feb')).toHaveClass(/mes-parcial/);
  await expect(mes(page, 'Feb')).toContainText('$10.000');
  // Deuda: feb $10.000 + marzo .. mes anterior a $30.000.
  await expect(page.getByText(`Debes ${pesosCL(10000 + (MESES_VENCIDOS - 2) * 30000)}`)).toBeVisible();
});

test('mes completo + abono a los próximos meses, con un solo comprobante', async ({ page }) => {
  await irAMiCuenta(page);
  await mes(page, 'Mar').click();
  await page.getByLabel(/Agregar un abono/).fill('10000');
  await page.getByRole('radio', { name: 'Próximos meses' }).click();
  // El abono adelanta desde el mes en curso y se suma al mes marcado.
  const mesActual = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'][new Date().getMonth()];
  await expect(page.locator('.abono-reparto')).toContainText(`${mesActual} $10.000 (faltan $20.000)`);
  await expect(page.locator('.barra-pago-fija')).toContainText('$40.000');
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText(/ha recibido tu comprobante/i)).toBeVisible({ timeout: 15000 });

  const filas = (await pool.query(
    "SELECT meses_correspondientes, monto_total_pagado FROM pagos_mensualidades WHERE rut_jugador = $1 AND estado_pago = 'pendiente' ORDER BY id",
    [JUGADORES.pupilo.rut]
  )).rows.map((r) => [r.meses_correspondientes, Number(r.monto_total_pagado)]);
  expect(filas).toEqual([['mar-2026', 30000], [`${mesActual.toLowerCase()}-2026`, 10000]]);
});

test('lo que sobra después de diciembre pasa como abono al año siguiente', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00'));
  const { rows: [{ max }] } = await pool.query('SELECT COALESCE(MAX(id), 0) AS max FROM pagos_mensualidades');
  await irAMiCuenta(page);
  await page.getByLabel(/Agregar un abono/).fill('50000');
  await page.getByRole('radio', { name: 'Próximos meses' }).click();
  // Después de diciembre sigue en 2027, desde febrero (enero = matrícula).
  await expect(page.locator('.abono-reparto')).toContainText('Feb 2027 $');
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText(/ha recibido tu comprobante/i)).toBeVisible({ timeout: 15000 });

  const filas = (await pool.query(
    'SELECT meses_correspondientes, monto_total_pagado FROM pagos_mensualidades WHERE rut_jugador = $1 AND id > $2 ORDER BY id',
    [JUGADORES.pupilo.rut, max]
  )).rows.map((r) => [r.meses_correspondientes, Number(r.monto_total_pagado)]);
  expect(filas.map(([m]) => m)).toContain('feb-2027');
  expect(filas.every(([m]) => /-(2026|2027)$/.test(m))).toBe(true);
  expect(filas.reduce((suma, [, m]) => suma + m, 0)).toBe(50000);
});
