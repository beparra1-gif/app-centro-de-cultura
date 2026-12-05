// Carga masiva (Usuarios y Cuentas → Vincular apoderados, super admin): sube
// un CSV con Nombre, RUT, Nacimiento del deportista y Nombre, RUT, Correo del
// apoderado; revisa el plan, aplica y quedan fichas + cuenta del apoderado.
import { test, expect } from '@playwright/test';
import { CUENTAS, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const rut = (n) => `${n}-${dv(n)}`;
const [H1, H2, APO] = [99700041, 99700042, 99700141].map(rut);
const CORREO = 'e2e.carga.masiva@test.local';

const limpiar = async () => {
  await pool.query('DELETE FROM jugadores WHERE rut_jugador = ANY($1)', [[H1, H2]]);
  await pool.query('DELETE FROM cuentas WHERE rut = $1', [APO]);
};

test.setTimeout(90000);
test.beforeAll(async () => { await crearDatosPrueba(pool); await limpiar(); });
test.afterAll(async () => { await limpiar(); await limpiarDatosPrueba(pool); await pool.end(); });

test('sube el CSV, revisa y crea deportistas con su apoderado y correo', async ({ page }) => {
  const csv = [
    'Nombre jugador;RUT jugador;Fecha nacimiento;Nombre apoderado;RUT apoderado;Correo apoderado',
    `E2E Carga Uno;${H1};10/03/2014;E2E Mamá Carga;${APO};${CORREO}`,
    `E2E Carga Dos;${H2};01/08/2016;E2E Mamá Carga;${APO};`,
  ].join('\n');

  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Usuarios y Cuentas' }).first().click();
  await page.getByRole('button', { name: /Vincular apoderados/ }).click();
  await page.getByRole('button', { name: /Carga masiva de deportistas/ }).click();
  await page.getByLabel('Subir planilla de deportistas').setInputFiles({ name: 'carga.csv', mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`) });
  await page.getByRole('button', { name: 'Revisar' }).click();

  await expect(page.getByText(`E2E Mamá Carga · ${APO} · ${CORREO} · cuenta nueva · 2 hijos`)).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Aplicar' }).click();
  await page.getByRole('dialog', { name: 'Importar deportistas' }).getByRole('button', { name: 'Aplicar' }).click();
  await expect(page.getByText(/Listo: 2 deportistas creados/)).toBeVisible({ timeout: 15000 });

  const { rows: hijos } = await pool.query(
    'SELECT rut_jugador, fecha_nacimiento::text AS nac, rut_apoderado, correo_apoderado FROM jugadores WHERE rut_jugador = ANY($1) ORDER BY rut_jugador',
    [[H1, H2]]
  );
  expect(hijos).toEqual([
    { rut_jugador: H1, nac: '2014-03-10', rut_apoderado: APO, correo_apoderado: CORREO },
    { rut_jugador: H2, nac: '2016-08-01', rut_apoderado: APO, correo_apoderado: CORREO },
  ]);
  const { rows: [cuenta] } = await pool.query('SELECT correo, rol FROM cuentas WHERE rut = $1', [APO]);
  expect(cuenta).toEqual({ correo: CORREO, rol: 'apoderado' });
});
