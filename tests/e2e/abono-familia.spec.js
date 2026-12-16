// Abono a una familia completa: apoderada socia con dos hijos. En el pago
// manual se marca al hermano y la cuota de socio, y "Registrar monto pagado"
// reparte el monto entre los tres (mes más antiguo primero), sin marcar meses.
// Antes el monto solo abonaba al deportista elegido.
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta } from './fixtures/cuentasPrueba.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const pool = crearPool();
const BASE = Number(process.env.E2E_RUT_BASE) || 99700000;
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const HERMANO = { rut: `${BASE + 30}-${dv(BASE + 30)}`, nombres: 'E2E Hermano' };

const limpiarHermano = async () => {
  await pool.query('DELETE FROM pagos_mensualidades WHERE rut_jugador = $1', [HERMANO.rut]);
  await pool.query('DELETE FROM jugadores WHERE rut_jugador = $1', [HERMANO.rut]);
};

test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => {
  await limpiarHermano();
  await crearDatosPrueba(pool);
  await pool.query(
    `INSERT INTO jugadores (rut_jugador, nombres, apellido_paterno, rama, categoria, fecha_nacimiento, estado, rut_apoderado, correo_apoderado, fecha_ingreso)
     SELECT $1, $2, 'Prueba', 'MASCULINA', 'SUB-13', '2013-04-01', 'ACTIVO', rut, correo, '2025-12-15' FROM cuentas WHERE rut = $3`,
    [HERMANO.rut, HERMANO.nombres, CUENTAS.socio_apoderado.rut]
  );
});
test.afterAll(async () => { await limpiarHermano(); await limpiarDatosPrueba(pool); await pool.end(); });

test('monto pagado se reparte entre los dos hijos y la cuota de socio', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Tesorería' }).first().click();
  await page.getByLabel('Buscar en Tesorería').fill('E2E HijoSocio');
  await page.locator('.tc-linea', { hasText: 'E2E HijoSocio' }).first().getByRole('button', { name: /Pago/ }).click();

  await page.getByRole('checkbox', { name: /Mensualidad de E2E Hermano/i }).check();
  await page.getByRole('checkbox', { name: /Cuota de socio de E2E SocioApoderado/i }).check();
  await page.getByRole('radio', { name: 'Registrar monto pagado' }).click();
  await page.getByRole('spinbutton', { name: 'Monto pagado', exact: true }).fill('60000');
  const reparto = page.locator('.pf-reparto');
  await expect(reparto).toContainText('Enero 2026 · Mensualidad de E2E Hermano', { ignoreCase: true });
  await expect(reparto).toContainText('Enero 2026 · Cuota de socio de E2E SocioApoderado', { ignoreCase: true });
  await expect(page.locator('.pf-reparto-total')).toContainText('$60.000');

  await page.getByRole('button', { name: 'Registrar y Confirmar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Registrar y confirmar' }).click();
  await expect(page.getByText(/meses registrados y confirmados/).first()).toBeVisible({ timeout: 15000 });

  const { rows } = await pool.query(
    `SELECT COALESCE(rut_jugador, 'socio') AS quien, concepto_pago, meses_correspondientes, monto_total_pagado::int AS monto, estado_pago, rut_pagos
     FROM pagos_mensualidades WHERE rut_pagos = $1 ORDER BY id`,
    [CUENTAS.socio_apoderado.rut]
  );
  const enero = rows.filter((r) => r.meses_correspondientes === 'Enero 2026');
  expect(enero.map((r) => r.quien).sort()).toEqual([HERMANO.rut, JUGADORES.hijoSocio.rut, 'socio'].sort());
  expect(enero.find((r) => r.quien === 'socio').concepto_pago).toBe('Mensualidad Socio');
  expect(rows.every((r) => r.estado_pago === 'aprobado')).toBe(true);
  expect(rows.reduce((s, r) => s + r.monto, 0)).toBe(60000);
});

test('Mi Cuenta: la familia reparte un abono entre las cuotas que marque', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.socio_apoderado.rut);
  await abrirMiCuenta(page);
  await page.getByLabel(/Agregar un abono/).fill('20000');
  const destinos = page.getByRole('group', { name: /Abonar a/ });
  // Por defecto van todas: los dos hijos y la cuota de socio.
  await expect(destinos.getByRole('checkbox')).toHaveCount(3);
  await expect(page.locator('.abono-reparto')).toContainText('Cuota de socio');
  // Solo a los hijos: se desmarca la cuota de socio.
  await destinos.getByRole('checkbox', { name: 'Cuota de socio' }).uncheck();
  await expect(page.locator('.abono-reparto')).not.toContainText('Cuota de socio');
  await expect(page.locator('.barra-pago-fija')).toContainText('$20.000');
  await page.locator('input[type="file"]').last().setInputFiles({ name: 'comprobante.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByText(/ha recibido tu comprobante/i)).toBeVisible({ timeout: 15000 });

  const { rows } = await pool.query(
    "SELECT rut_jugador, concepto_pago, monto_total_pagado::int AS monto FROM pagos_mensualidades WHERE rut_pagos = $1 AND estado_pago = 'pendiente'",
    [CUENTAS.socio_apoderado.rut]
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((r) => r.concepto_pago === 'Mensualidad' && [HERMANO.rut, JUGADORES.hijoSocio.rut].includes(r.rut_jugador))).toBe(true);
  expect(rows.reduce((s, r) => s + r.monto, 0)).toBe(20000);
});
