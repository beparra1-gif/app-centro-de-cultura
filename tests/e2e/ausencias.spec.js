// Ausencias por tipo: el entrenador o la familia informan; una lesión queda
// bloqueada hasta que el staff confirma el alta subida; vacaciones y licencia
// vuelven solas. Los documentos son datos de salud: solo familia/staff/admin.
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const API = 'http://localhost:3000/api';
const pool = crearPool();
const RUT = JUGADORES.pupilo.rut;
// PNG válido de 1×1 para certificados y altas.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const archivo = (name, mimeType = 'image/png', buffer = PNG) => ({ name, mimeType, buffer });
// Fechas relativas a hoy (con un día de margen por la zona horaria de la BD).
const enDias = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const norm = (rut) => rut.replace(/[.-]/g, '').toUpperCase();

const token = async (request, quien) => (await (await request.post(`${API}/auth/login`, {
  data: { rut: CUENTAS[quien].rut, password: PASSWORD_PRUEBA },
})).json()).token;
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const titulosAvisos = async (quien) => (await pool.query(
  "SELECT titulo FROM notificaciones_app WHERE tipo = 'ausencia' AND REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $1 ORDER BY id",
  [norm(CUENTAS[quien].rut)]
)).rows.map((r) => r.titulo).join(' | ');
const vigentesDelPupilo = async (request, t) => (await (await request.get(`${API}/ausencias/activas`, { headers: auth(t) })).json())
  .filter((a) => a.rut_jugador === RUT);

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => {
  await limpiarDatosPrueba(pool);
  await pool.end();
});

test('lesión: la informa el entrenador, la familia sube el alta y solo el staff la confirma', async ({ request }) => {
  const [staff, apoderado, otraFamilia] = await Promise.all([token(request, 'staff'), token(request, 'apoderado'), token(request, 'socio_apoderado')]);

  // Reposo ya terminado y sin certificado: igual queda bloqueada hasta el alta.
  const r = await request.post(`${API}/jugadores/${RUT}/ausencias`, {
    headers: auth(staff),
    multipart: { tipo: 'lesion', fecha_inicio: enDias(-20), fecha_fin: enDias(-10), indicaciones: 'Sin saltos', comentario: 'Esguince' },
  });
  expect(r.status()).toBe(201);
  const lesion = await r.json();
  expect(lesion).toMatchObject({ tipo: 'lesion', motivo: 'Lesión deportiva: Esguince', indicaciones: 'Sin saltos' });
  // Queda el nombre de quien informó (el token solo trae el RUT).
  expect(lesion.reportado_por_nombre).toMatch(/e2e staff/i);
  await expect.poll(async () => (await pool.query("SELECT cuerpo FROM notificaciones_app WHERE tipo = 'ausencia' AND referencia_id = $1", [lesion.id]))
    .rows.map((r) => r.cuerpo).join(' | ')).toMatch(/e2e staff prueba informó: lesión deportiva/i);
  await expect.poll(() => titulosAvisos('apoderado')).toMatch(/ausencia informada: e2e pupilo/i);
  expect(await vigentesDelPupilo(request, staff)).toHaveLength(1);

  // Sin alta no se confirma, y la familia no puede confirmarla.
  expect((await request.post(`${API}/ausencias/${lesion.id}/confirmar-regreso`, { headers: auth(staff) })).status()).toBe(409);
  expect((await request.post(`${API}/ausencias/${lesion.id}/confirmar-regreso`, { headers: auth(apoderado) })).status()).toBe(403);

  // Solo foto o PDF.
  const html = await request.post(`${API}/jugadores/${RUT}/ausencias/${lesion.id}/documentos`, {
    headers: auth(apoderado), multipart: { clase: 'certificado', archivo: archivo('x.html', 'text/html', Buffer.from('<script>alert(1)</script>')) },
  });
  expect(html.status()).toBe(400);

  // La familia sube el alta: el staff recibe el aviso.
  const subida = await request.post(`${API}/jugadores/${RUT}/ausencias/${lesion.id}/documentos`, {
    headers: auth(apoderado), multipart: { clase: 'alta', archivo: archivo('alta.png') },
  });
  expect(subida.status()).toBe(201);
  const alta = await subida.json();
  await expect.poll(() => titulosAvisos('staff')).toMatch(/alta deportiva: e2e pupilo/i);

  // Datos de salud: la familia y el staff abren el documento; otra familia no ve nada.
  const url = `${API}/jugadores/${RUT}/ausencias/${lesion.id}/documentos/${alta.id}`;
  const abierto = await request.get(url, { headers: auth(apoderado) });
  expect(abierto.status()).toBe(200);
  expect(abierto.headers()['content-type']).toContain('image/png');
  expect(abierto.headers()['cache-control']).toContain('no-store');
  expect((await request.get(url, { headers: auth(staff) })).status()).toBe(200);
  expect((await request.get(url, { headers: auth(otraFamilia) })).status()).toBe(403);
  expect((await request.get(`${API}/jugadores/${RUT}/ausencias`, { headers: auth(otraFamilia) })).status()).toBe(403);
  expect((await request.post(`${API}/jugadores/${RUT}/ausencias`, {
    headers: auth(otraFamilia), multipart: { tipo: 'vacaciones', fecha_inicio: enDias(0), fecha_fin: enDias(3) },
  })).status()).toBe(403);

  // El staff confirma: vuelve a citaciones y lista, y la familia recibe el aviso.
  expect((await request.post(`${API}/ausencias/${lesion.id}/confirmar-regreso`, { headers: auth(staff) })).status()).toBe(200);
  expect(await vigentesDelPupilo(request, staff)).toHaveLength(0);
  await expect.poll(() => titulosAvisos('apoderado')).toMatch(/alta confirmada: e2e pupilo/i);
});

test('desde la app: la familia informa una lesión con certificado y el entrenador confirma el alta', async ({ page, browser }) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await page.locator('.nav-item', { hasText: 'Deportistas' }).click();
  await page.getByRole('button', { name: 'Informar ausencia', exact: true }).click();

  const dialogo = page.getByRole('dialog', { name: 'Informar ausencia' });
  await dialogo.getByRole('radio', { name: /Lesión deportiva/ }).click();
  await dialogo.getByLabel('Fecha de la lesión').fill(enDias(-2));
  await dialogo.getByLabel('Reposo hasta').fill(enDias(12));
  await dialogo.getByLabel('Certificado de reposo (foto o PDF)').setInputFiles(archivo('certificado.png'));
  await dialogo.getByLabel('Indicaciones deportivas y de recuperación').fill('Kinesiología 2 veces por semana');
  await dialogo.getByRole('button', { name: 'Informar ausencia' }).click();
  await expect(dialogo).toHaveCount(0);

  const activa = page.getByTestId('ausencia-activa');
  await expect(activa).toContainText('Lesión deportiva');
  const documentos = activa.getByRole('list', { name: 'Documentos de la lesión' }).getByRole('listitem');
  await expect(documentos.nth(0)).toHaveClass(/listo/);
  await expect(documentos.nth(0)).toContainText('certificado.png');
  await expect(documentos.nth(1)).toContainText('Kinesiología 2 veces por semana');
  await expect(documentos.nth(2)).toHaveClass(/falta/);
  await expect(activa.getByRole('button', { name: /Confirmar alta/ })).toHaveCount(0);

  await activa.getByLabel('Subir: Alta deportiva').setInputFiles(archivo('alta.png'));
  await expect(documentos.nth(2)).toHaveClass(/listo/);

  // El entrenador ve "Revisar alta" en Deportistas › Ausencias y la confirma en la ficha.
  const ctx = await browser.newContext();
  const entrenador = await ctx.newPage();
  await iniciarSesion(entrenador, CUENTAS.staff.rut);
  await entrenador.locator('.nav-item', { hasText: 'Deportistas' }).click();
  await entrenador.getByRole('tab', { name: 'Ausencias' }).click();
  const fila = entrenador.getByTestId('ausencia-staff').filter({ hasText: /e2e pupilo/i });
  await expect(fila).toContainText('alta subida, falta confirmarla');
  await fila.getByRole('button', { name: 'Revisar alta' }).click();
  await entrenador.getByTestId('ausencia-activa').getByRole('button', { name: /Confirmar alta/ }).click();
  await entrenador.getByRole('button', { name: 'Sí, confirmar alta' }).click();
  await expect(entrenador.getByText('Sin ausencias vigentes')).toBeVisible();
  await ctx.close();
});

test('vacaciones y licencia: período y tipo obligatorios; vuelven solas al terminar', async ({ request }) => {
  const [staff, apoderado] = await Promise.all([token(request, 'staff'), token(request, 'apoderado')]);
  const informar = (datos) => request.post(`${API}/jugadores/${RUT}/ausencias`, { headers: auth(apoderado), multipart: datos });

  // Un cliente antiguo (JSON con motivo libre) recibe el aviso de actualizar.
  const antiguo = await request.post(`${API}/jugadores/${RUT}/ausencias`, {
    headers: auth(apoderado), data: { motivo: 'Viaje', fecha_inicio: enDias(0), fecha_fin: enDias(3) },
  });
  expect(antiguo.status()).toBe(400);
  expect((await antiguo.json()).error).toMatch(/actualiza la app/);
  expect((await informar({ tipo: 'licencia', fecha_inicio: enDias(0), fecha_fin: enDias(3) })).status()).toBe(400);

  // Licencia ya terminada: queda en el historial con su tipo y su archivo, sin bloquear.
  const licencia = await informar({
    tipo: 'licencia', tipo_licencia: 'Enfermedad común', fecha_inicio: enDias(-30), fecha_fin: enDias(-25),
    licencia: archivo('licencia.pdf', 'application/pdf', Buffer.from('%PDF-1.4\n%%EOF')),
  });
  expect(licencia.status()).toBe(201);
  expect((await licencia.json()).documentos.map((d) => d.clase)).toEqual(['licencia']);

  // Vacaciones en curso: bloquea y avisa al staff.
  expect((await informar({ tipo: 'vacaciones', fecha_inicio: enDias(-1), fecha_fin: enDias(5), comentario: 'Viaje al sur' })).status()).toBe(201);
  const vigentes = await vigentesDelPupilo(request, staff);
  expect(vigentes.map((a) => a.motivo)).toEqual(['Vacaciones: Viaje al sur']);
  await expect.poll(() => titulosAvisos('staff')).toMatch(/vacaciones: e2e pupilo/i);

  const historial = await (await request.get(`${API}/jugadores/${RUT}/ausencias`, { headers: auth(apoderado) })).json();
  expect(historial.map((a) => a.motivo)).toEqual(expect.arrayContaining(['Licencia médica (Enfermedad común)', 'Vacaciones: Viaje al sur']));
});
