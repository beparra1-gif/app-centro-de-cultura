// Seguridad por API: bloqueo a los 3 intentos y tipos de cuenta solo para
// las cuentas dueñas (en pruebas, el super admin E2E vía RUTS_DUENOS_PRUEBA;
// el admin E2E hace de "admin cualquiera").
import { test, expect } from '@playwright/test';
import { CUENTAS, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba } from './fixtures/cuentasPrueba.js';

const API = process.env.E2E_API_URL || 'http://localhost:3000/api';
const pool = crearPool();
const rutSql = (r) => r.replace(/\./g, '').replace(/-/g, '').toUpperCase();
const idDe = async (rut) => (await pool.query("SELECT id FROM cuentas WHERE UPPER(REPLACE(REPLACE(rut,'.',''),'-','')) = $1", [rutSql(rut)])).rows[0].id;
const login = (request, rut, password = PASSWORD_PRUEBA) => request.post(`${API}/auth/login`, { data: { rut, password } });
const token = async (request, rut) => (await (await login(request, rut)).json()).token;

test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => { await limpiarDatosPrueba(pool); await pool.end(); });

test('3 claves incorrectas bloquean la cuenta, aunque después se use la correcta', async ({ request }) => {
  const rut = CUENTAS.socio.rut;
  const r1 = await login(request, rut, 'mala-1');
  expect(r1.status()).toBe(401);
  expect((await r1.json()).intentos_restantes).toBe(2);
  expect((await login(request, rut, 'mala-2')).status()).toBe(401);
  const r3 = await login(request, rut, 'mala-3');
  expect(r3.status()).toBe(429);
  expect((await r3.json()).code).toBe('CUENTA_BLOQUEADA');
  expect((await login(request, rut)).status()).toBe(429);
  // El cambio de clave tampoco sirve para seguir probando claves mientras está bloqueada.
  expect((await request.post(`${API}/auth/change-password`, { data: { rut, currentPassword: PASSWORD_PRUEBA, newPassword: 'otra-clave' } })).status()).toBe(429);
  await pool.query('UPDATE cuentas SET bloqueado_hasta = NULL, intentos_fallidos = 0 WHERE id = $1', [await idDe(rut)]);
  expect((await login(request, rut)).status()).toBe(200);
});

test('un acierto reinicia el contador de intentos', async ({ request }) => {
  const rut = CUENTAS.apoderado.rut;
  await login(request, rut, 'mala');
  await login(request, rut, 'mala');
  expect((await login(request, rut)).status()).toBe(200);
  expect((await (await login(request, rut, 'mala')).json()).intentos_restantes).toBe(2);
  await login(request, rut);
});

test('cambiar clave con un RUT inexistente no revela si la cuenta existe', async ({ request }) => {
  const r = await request.post(`${API}/auth/change-password`, { data: { rut: '5126663-3', currentPassword: 'x', newPassword: 'yyyyyy' } });
  expect(r.status()).toBe(401);
});

test('solo las cuentas dueñas cambian tipos de cuenta y administran admins', async ({ request }) => {
  const tAdmin = await token(request, CUENTAS.admin.rut);
  const tDueno = await token(request, CUENTAS.super_admin.rut);
  const idApoderado = await idDe(CUENTAS.apoderado.rut);
  const idAdmin = await idDe(CUENTAS.admin.rut);
  const idSuper = await idDe(CUENTAS.super_admin.rut);
  const put = (t, id, data) => request.put(`${API}/cuentas/${id}`, { headers: { Authorization: `Bearer ${t}` }, data });

  // Admin: no cambia tipos (ni el propio), ni permisos, ni la clave de otro admin.
  expect((await put(tAdmin, idApoderado, { rol: 'admin', perfil_principal: 'admin' })).status()).toBe(403);
  expect((await put(tAdmin, idAdmin, { rol: 'super_admin' })).status()).toBe(403);
  expect((await put(tAdmin, idApoderado, { permisos_override: { admin_dashboard: true } })).status()).toBe(403);
  expect((await put(tAdmin, idSuper, { password: 'Tomada2026!' })).status()).toBe(403);
  expect((await request.post(`${API}/admin/cuentas/${idSuper}/codigo-activacion`, { headers: { Authorization: `Bearer ${tAdmin}` } })).status()).toBe(403);
  // Reenviar el mismo perfil (el formulario siempre lo manda) sí se permite.
  expect((await put(tAdmin, idApoderado, { rol: 'apoderado', perfil_principal: 'apoderado', telefono: '912345678' })).status()).toBe(200);

  // Dueño: puede cambiar el tipo y volverlo atrás.
  expect((await put(tDueno, idApoderado, { rol: 'socio', perfil_principal: 'socio' })).status()).toBe(200);
  expect((await put(tDueno, idApoderado, { rol: 'apoderado', perfil_principal: 'apoderado' })).status()).toBe(200);
  const final = (await pool.query('SELECT rol FROM cuentas WHERE id = $1', [idApoderado])).rows[0];
  expect(final.rol).toBe('apoderado');

  // El login informa a la app quién es dueño.
  expect((await (await login(request, CUENTAS.super_admin.rut)).json()).user.es_dueno_sistema).toBe(true);
  expect((await (await login(request, CUENTAS.admin.rut)).json()).user.es_dueno_sistema).toBe(false);
});
