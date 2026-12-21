// Solicitud de acceso desde la portada: una apoderada sin cuenta llega por el
// enlace ?acceso=solicitar, pide su código, el admin la aprueba (crea la
// cuenta y vincula a su hijo) y ella crea su contraseña con el código.
// Más los casos de seguridad: una pendiente por RUT, RUT de administrador,
// teléfono distinto al de la cuenta y familia unida con el otro apoderado.
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const API = process.env.E2E_API_URL || 'http://localhost:3000/api';
const BASE = Number(process.env.E2E_RUT_BASE) || 99700000;
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const rut = (n) => `${n}-${dv(n)}`;
const MADRE = { rut: rut(BASE + 60), nombre: 'E2E Madre Acceso Prueba', telefono: '9 8765 4321' };
const HIJO = { rut: rut(BASE + 61), nombres: 'E2E HijoAcceso', apellido: 'Prueba' };
const DESCONOCIDO = rut(BASE + 62);
const rutsSolicitudes = [MADRE.rut, CUENTAS.socio.rut, CUENTAS.super_admin.rut];

const pool = crearPool();
const limpiarExtra = async () => {
  const ids = (await pool.query('SELECT id FROM solicitudes_acceso WHERE rut = ANY($1)', [rutsSolicitudes])).rows.map((r) => r.id);
  await pool.query("DELETE FROM notificaciones_app WHERE referencia_tipo = 'solicitud_acceso' AND referencia_id = ANY($1)", [ids]);
  await pool.query('DELETE FROM solicitudes_acceso WHERE id = ANY($1)', [ids]);
  await pool.query('DELETE FROM codigos_acceso WHERE cuenta_id IN (SELECT id FROM cuentas WHERE rut = $1)', [MADRE.rut]);
  await pool.query('DELETE FROM jugadores WHERE rut_jugador = $1', [HIJO.rut]);
  await pool.query('DELETE FROM cuentas WHERE rut = $1', [MADRE.rut]);
};

test.describe.configure({ mode: 'serial' });
test.setTimeout(120000);
test.beforeAll(async () => {
  await limpiarExtra();
  await crearDatosPrueba(pool);
  // Hijo en el padrón, todavía sin apoderado (el caso de la mayoría del club).
  await pool.query(
    `INSERT INTO jugadores (rut_jugador, nombres, apellido_paterno, rama, categoria, fecha_nacimiento, estado, fecha_ingreso)
     VALUES ($1, $2, $3, 'MASCULINA', 'SUB-13', '2013-05-10', 'ACTIVO', '2025-12-15')`,
    [HIJO.rut, HIJO.nombres, HIJO.apellido]
  );
});
test.afterAll(async () => { await limpiarExtra(); await limpiarDatosPrueba(pool); await pool.end(); });

const tokenDe = async (request, rutCuenta) => (await (await request.post(`${API}/auth/login`, { data: { rut: rutCuenta, password: PASSWORD_PRUEBA } })).json()).token;

test('apoderada sin cuenta: pide acceso por el enlace, el admin aprueba y ella crea su clave', async ({ page, browser, request }) => {
  await page.goto('/?acceso=solicitar');
  await expect(page.getByRole('heading', { name: 'Solicita tu acceso' })).toBeVisible();
  // El enlace se limpia de la barra de direcciones.
  await expect(page).not.toHaveURL(/acceso=/);

  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('alert')).toHaveText(/Revisa tu RUT/);

  await page.getByLabel('Tu RUT').fill(MADRE.rut);
  await page.getByLabel('Nombre y apellidos').fill(MADRE.nombre);
  await page.getByLabel('Tu WhatsApp').fill(MADRE.telefono);
  await page.getByLabel('RUT del deportista 1').fill(HIJO.rut);
  await page.getByLabel('Nombre del deportista 1').fill('Hijo Acceso');
  await page.getByRole('button', { name: 'Agregar otro deportista' }).click();
  await page.getByLabel('RUT del deportista 2').fill(DESCONOCIDO);
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('alert')).toHaveText(/aviso de privacidad/);
  await page.getByLabel('Leí y acepto el aviso de privacidad del club').check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('heading', { name: 'Solicitud enviada' })).toBeVisible();
  await expect(page.getByText('•••• 4321')).toBeVisible();

  // El admin la ve cruzada con el padrón y la aprueba.
  const contexto = await browser.newContext();
  const admin = await contexto.newPage();
  await iniciarSesion(admin, CUENTAS.admin.rut);
  await admin.getByRole('button', { name: 'Usuarios y Cuentas' }).first().click();
  const solicitud = admin.getByTestId('solicitud-acceso').filter({ hasText: /E2E MADRE ACCESO PRUEBA/ });
  await expect(solicitud).toBeVisible();
  await expect(solicitud.getByText('Sin cuenta: se crea al aprobar con perfil Apoderado/a.')).toBeVisible();
  await expect(solicitud.getByText(/sin apoderado/)).toBeVisible();
  await expect(solicitud.getByText('No está en el padrón')).toBeVisible();
  await expect(solicitud.getByLabel(/Vincular a E2E HIJOACCESO PRUEBA/)).toBeChecked();
  await solicitud.getByRole('button', { name: 'Aprobar y generar código' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Aprobar' }).click();

  const aprobada = admin.getByTestId('accesos-aprobados');
  await expect(aprobada).toBeVisible();
  const codigo = (await aprobada.locator('.sa-codigo').first().textContent()).trim();
  expect(codigo).toMatch(/^\d{6}$/);
  await expect(aprobada.getByText(/Vinculado a: E2E HIJOACCESO PRUEBA/)).toBeVisible();
  const enlace = await aprobada.getByRole('link', { name: /Enviar por WhatsApp/ }).getAttribute('href');
  expect(enlace).toContain('https://wa.me/56987654321?text=');
  expect(decodeURIComponent(enlace)).toContain(codigo);
  await contexto.close();

  const cuenta = (await pool.query('SELECT rol, forzar_clave, telefono FROM cuentas WHERE rut = $1', [MADRE.rut])).rows[0];
  expect(cuenta).toMatchObject({ rol: 'apoderado', forzar_clave: true, telefono: '987654321' });
  expect((await pool.query('SELECT rut_apoderado FROM jugadores WHERE rut_jugador = $1', [HIJO.rut])).rows[0].rut_apoderado).toBe(MADRE.rut);

  // Ella sigue en la pantalla de confirmación: "Tengo un código del club".
  await page.getByRole('button', { name: 'Tengo un código del club' }).click();
  await expect(page.getByRole('heading', { name: 'Crea tu contraseña' })).toBeVisible();
  await page.getByPlaceholder('RUT').fill(MADRE.rut);
  await page.getByLabel('Código de 6 dígitos').fill(codigo);
  await page.getByPlaceholder('Nueva contraseña (mín. 5)').fill('MadreAcceso2026!');
  await page.getByPlaceholder('Repite la nueva contraseña').fill('MadreAcceso2026!');
  await page.getByRole('button', { name: 'Crear contraseña' }).click();
  await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  const login = await request.post(`${API}/auth/login`, { data: { rut: MADRE.rut, password: 'MadreAcceso2026!' } });
  expect(login.status()).toBe(200);
});

test('seguridad: una pendiente por RUT, RUT de admin, teléfono de la cuenta y familia unida', async ({ request }) => {
  const enviar = (datos) => request.post(`${API}/solicitudes-acceso`, { data: { telefono: '911112222', acepta_aviso: true, ...datos } });
  // Dos envíos del mismo RUT: queda una sola pendiente, con los datos nuevos.
  expect((await enviar({ tipo: 'apoderado', rut: CUENTAS.socio.rut, nombre: 'E2E Socio Prueba', deportistas: [{ rut: HIJO.rut }] })).status()).toBe(201);
  expect((await enviar({ tipo: 'apoderado', rut: CUENTAS.socio.rut, nombre: 'E2E Socio Prueba', deportistas: [{ rut: JUGADORES.pupilo.rut }] })).status()).toBe(201);
  const pendientes = (await pool.query("SELECT id, datos FROM solicitudes_acceso WHERE rut = $1 AND estado = 'pendiente'", [CUENTAS.socio.rut])).rows;
  expect(pendientes).toHaveLength(1);
  expect(pendientes[0].datos.deportistas[0].rut).toBe(JUGADORES.pupilo.rut);

  const tokenAdmin = await tokenDe(request, CUENTAS.admin.rut);
  const auth = { headers: { Authorization: `Bearer ${tokenAdmin}` } };

  // Con el RUT de un administrador, un admin que no es dueño no puede aprobar.
  expect((await enviar({ tipo: 'socio', rut: CUENTAS.super_admin.rut, nombre: 'Alguien Que Finge' })).status()).toBe(201);
  const idAdmin = (await pool.query("SELECT id FROM solicitudes_acceso WHERE rut = $1 AND estado = 'pendiente'", [CUENTAS.super_admin.rut])).rows[0].id;
  expect((await request.post(`${API}/solicitudes-acceso/${idAdmin}/resolver`, { ...auth, data: { aprobar: true } })).status()).toBe(403);

  // La bandeja avisa que el pupilo ya tiene apoderado con cuenta.
  const lista = await (await request.get(`${API}/solicitudes-acceso`, auth)).json();
  const delSocio = lista.find((s) => s.id === pendientes[0].id);
  expect(delSocio.cuenta).toMatchObject({ rol: 'socio', activa: true, privilegiada: false });
  expect(delSocio.deportistas[0]).toMatchObject({ apoderado: 'otro', apoderado_con_cuenta: true });

  // Cuenta existente: el código va a SU teléfono, no al de la solicitud; y al
  // marcar al pupilo, las dos cuentas quedan como familia.
  const r = await request.post(`${API}/solicitudes-acceso/${pendientes[0].id}/resolver`, { ...auth, data: { aprobar: true, vincular: [JUGADORES.pupilo.rut] } });
  expect(r.status()).toBe(200);
  const aprobada = await r.json();
  expect(aprobada).toMatchObject({ cuenta_creada: false, telefono_distinto: true });
  expect(aprobada.telefono.endsWith('900000000')).toBe(true);
  expect(aprobada.vinculados[0]).toMatch(/familia unida/);
  const grupos = (await pool.query('SELECT DISTINCT grupo_familiar FROM cuentas WHERE rut = ANY($1)', [[CUENTAS.socio.rut, CUENTAS.apoderado.rut]])).rows;
  expect(grupos).toHaveLength(1);
  expect(grupos[0].grupo_familiar).toBeTruthy();
  // Ya resuelta: no se puede volver a aprobar.
  expect((await request.post(`${API}/solicitudes-acceso/${pendientes[0].id}/resolver`, { ...auth, data: { aprobar: true } })).status()).toBe(409);
});
