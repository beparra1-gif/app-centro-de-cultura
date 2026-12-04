// Staff que además es apoderado: ve "Mi Cuenta" solo con su hijo; el informe
// de pagos del staff llega sin montos y solo con sus categorías; y los avisos
// de un deportista llegan a ambos padres (familia vinculada).
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion, abrirMiCuenta, PASSWORD_PRUEBA } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const API = process.env.E2E_API_URL || 'http://localhost:3000/api';
const GRUPO = 'E2E-FAMILIA-STAFF';

test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => {
  await crearDatosPrueba(pool);
  // El staff tiene SUB-13 a cargo y su hijo (hijoSocio) está en SUB-15.
  await pool.query(`UPDATE cuentas SET categorias_asignadas = '["MASCULINA|SUB-13"]'::jsonb WHERE rut = $1`, [CUENTAS.staff.rut]);
  await pool.query('UPDATE jugadores SET rut_apoderado = $1 WHERE rut_jugador = $2', [CUENTAS.staff.rut, JUGADORES.hijoSocio.rut]);
});
test.afterAll(async () => {
  await pool.query(`UPDATE cuentas SET grupo_familiar = NULL, categorias_asignadas = '[]'::jsonb WHERE rut = ANY($1)`, [[CUENTAS.staff.rut, CUENTAS.apoderado.rut]]);
  await pool.query("DELETE FROM configuracion_sistema WHERE clave = 'informe_estados_pagos'");
  await limpiarDatosPrueba(pool);
  await pool.end();
});

const tokenDe = async (request, rut) => (await (await request.post(`${API}/auth/login`, { data: { rut, password: PASSWORD_PRUEBA } })).json()).token;

test('staff apoderado: su hijo de otra categoría le llega marcado como propio', async ({ request }) => {
  const token = await tokenDe(request, CUENTAS.staff.rut);
  const jugadores = await (await request.get(`${API}/jugadores`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const hijo = jugadores.find((j) => j.rut_jugador === JUGADORES.hijoSocio.rut);
  expect(hijo?.es_pupilo_propio).toBe(true);
  expect(jugadores.find((j) => j.rut_jugador === JUGADORES.pupilo.rut)?.es_pupilo_propio).toBe(false);
});

test('staff apoderado ve Mi Cuenta solo con su hijo', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.staff.rut);
  await abrirMiCuenta(page);
  await expect(page.getByText(/Mensualidad Deportista/).first()).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('E2E HijoSocio', { exact: false }).first()).toBeVisible();
  await expect(page.getByText('E2E Pupilo Prueba')).toHaveCount(0);
});

test('informe de pagos del staff: sin montos y solo sus categorías', async ({ request }) => {
  const admin = await tokenDe(request, CUENTAS.super_admin.rut);
  const estados = Array(12).fill('pagado');
  const fila = (j) => ({ rut: j.rut, nombre: j.nombres, rama: j.rama, categoria: j.categoria, estados, mesesDeuda: 2, montoDeuda: 60000 });
  const put = await request.put(`${API}/informe-pagos/estados`, {
    headers: { Authorization: `Bearer ${admin}` },
    data: { anio: 2026, filas: [fila(JUGADORES.pupilo), fila(JUGADORES.hijoSocio)] },
  });
  expect(put.ok()).toBeTruthy();

  const staff = await tokenDe(request, CUENTAS.staff.rut);
  const r = await (await request.get(`${API}/informe-pagos/estados`, { headers: { Authorization: `Bearer ${staff}` } })).json();
  expect(r.filas.map((f) => f.rut)).toEqual([JUGADORES.pupilo.rut]);
  expect(JSON.stringify(r)).not.toContain('60000');
  expect(r.filas[0].montoDeuda).toBeUndefined();

  // Una familia no ve el informe; el staff no puede publicarlo.
  const familia = await tokenDe(request, CUENTAS.apoderado.rut);
  expect((await request.get(`${API}/informe-pagos/estados`, { headers: { Authorization: `Bearer ${familia}` } })).status()).toBe(403);
  expect((await request.put(`${API}/informe-pagos/estados`, { headers: { Authorization: `Bearer ${staff}` }, data: { filas: [] } })).status()).toBe(403);
});

test('el aviso de pago aprobado llega a ambos padres de la familia vinculada', async ({ request }) => {
  await pool.query('UPDATE cuentas SET grupo_familiar = $1 WHERE rut = ANY($2)', [GRUPO, [CUENTAS.staff.rut, CUENTAS.apoderado.rut]]);
  const { rows: [pago] } = await pool.query(
    `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, estado_pago)
     VALUES ($1, $2, 'Mensualidad', 1, 'marzo-2026', 15000, 'pendiente') RETURNING id`,
    [JUGADORES.hijoSocio.rut, CUENTAS.staff.rut]
  );
  const admin = await tokenDe(request, CUENTAS.super_admin.rut);
  const r = await request.put(`${API}/pagos-mensualidades/${pago.id}/validar`, { headers: { Authorization: `Bearer ${admin}` }, data: { estado_pago: 'aprobado' } });
  expect(r.ok()).toBeTruthy();
  const sinFormato = (rut) => rut.replace(/[.-]/g, '').toUpperCase();
  await expect.poll(async () => (await pool.query(
    "SELECT DISTINCT rut_destinatario FROM notificaciones_app WHERE tipo = 'pago' AND titulo = 'Pago aprobado' AND rut_destinatario = ANY($1)",
    [[sinFormato(CUENTAS.staff.rut), sinFormato(CUENTAS.apoderado.rut)]]
  )).rows.length).toBe(2);
});
