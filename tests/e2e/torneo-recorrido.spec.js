// Recorrido completo del torneo: el admin lo crea con "Mostrar en la portada",
// una visita entra con club + RUT, ve su muro, pronostica y mira su plantel;
// el staff vota el quinteto ideal y agrega a alguien a su planilla.
// Equipos, planillas y el partido se cargan directo en la BD local.
import { test, expect } from '@playwright/test';
import { CUENTAS, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const dv = (cuerpo) => {
  let suma = 0;
  let mul = 2;
  for (const d of String(cuerpo).split('').reverse()) { suma += Number(d) * mul; mul = mul === 7 ? 2 : mul + 1; }
  const r = 11 - (suma % 11);
  return r === 11 ? '0' : r === 10 ? 'K' : String(r);
};
const rut = (n) => `${n}-${dv(n)}`;
// Así lo guarda el servidor (normalizarRut): sin puntos ni guion.
const limpio = (r) => r.replace(/[.-]/g, '');
const NOMBRE = 'Copa E2E Recorrido';
const JUGADORA = { rut: rut(99700031), nombre: 'Ana Leona' };
const STAFF = { rut: rut(99700032), nombre: 'Carla Entrenadora' };
const RIVAL = { rut: rut(99700033), nombre: 'Bea Puma' };
const CLUB_NUEVO = 'E2E Halcones Club';
const NUEVA = { rut: rut(99700034), nombre: 'Dani Nueva' };

let idTorneo = null;
let portadaPrevia = [];

const borrarTorneoPrueba = async () => {
  const { rows } = await pool.query('SELECT id_torneo FROM torneos WHERE nombre_torneo = $1', [NOMBRE]);
  const ids = rows.map((r) => r.id_torneo);
  if (!ids.length) return;
  await pool.query('DELETE FROM partidos_live WHERE id_torneo = ANY($1)', [ids]);
  await pool.query('DELETE FROM torneos WHERE id_torneo = ANY($1)', [ids]);
};

test.describe.configure({ mode: 'serial' });
test.setTimeout(90000);
test.beforeAll(async () => {
  await crearDatosPrueba(pool);
  await borrarTorneoPrueba();
  await pool.query('DELETE FROM clubes WHERE nombre_club = $1', [CLUB_NUEVO]);
  // La portada muestra un solo torneo: se apagan los demás mientras corre la prueba.
  portadaPrevia = (await pool.query('UPDATE torneos SET mostrar_en_portada = false WHERE mostrar_en_portada RETURNING id_torneo')).rows.map((r) => r.id_torneo);
});
test.afterAll(async () => {
  await borrarTorneoPrueba();
  await pool.query('DELETE FROM clubes WHERE nombre_club = $1', [CLUB_NUEVO]);
  if (portadaPrevia.length) await pool.query('UPDATE torneos SET mostrar_en_portada = true WHERE id_torneo = ANY($1)', [portadaPrevia]);
  await limpiarDatosPrueba(pool);
  await pool.end();
});

test('el admin crea el torneo y lo deja en la portada', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: /Torneos/ }).first().click();
  await page.getByRole('button', { name: 'Crear torneo' }).click();
  await page.getByPlaceholder('Ej: Copa Verano 2026').fill(NOMBRE);
  // Ramas y categorías con casillas; U-15 es una categoría nueva con 2 equipos esperados.
  await page.getByRole('checkbox', { name: 'Femenina' }).check();
  await page.getByRole('checkbox', { name: 'Mixta' }).uncheck();
  await page.getByLabel('Nueva categoría').fill('u-15');
  await page.getByRole('button', { name: 'Agregar categoría' }).click();
  await page.getByLabel('Equipos esperados en U-15').fill('2');
  await page.getByLabel(/Mostrar en la portada/).check();
  await page.getByRole('button', { name: 'Guardar torneo' }).click();
  await expect(page.getByText(NOMBRE).first()).toBeVisible({ timeout: 15000 });

  const { rows: [t] } = await pool.query('SELECT id_torneo, mostrar_en_portada, rama, categorias, equipos_esperados FROM torneos WHERE nombre_torneo = $1', [NOMBRE]);
  expect(t).toMatchObject({ mostrar_en_portada: true, rama: 'Femenina', categorias: 'U-15', equipos_esperados: { 'U-15': 2 } });
  idTorneo = t.id_torneo;

  // Equipos, planillas y un partido pendiente (lo que el admin sube por Excel).
  const equipo = async (nombre, color) => (await pool.query(
    `INSERT INTO torneo_equipos (id_torneo, nombre_equipo, categoria, color_primario) VALUES ($1, $2, 'U-15', $3) RETURNING id_equipo`,
    [idTorneo, nombre, color]
  )).rows[0].id_equipo;
  const leonas = await equipo('E2E Leonas', '#7c3aed');
  const pumas = await equipo('E2E Pumas', '#16a34a');
  const persona = (idEq, p, tipo, extra = {}) => pool.query(
    `INSERT INTO torneo_participantes (id_torneo, id_equipo, rut, nombre, tipo, numero, posicion, cargo) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [idTorneo, idEq, limpio(p.rut), p.nombre, tipo, extra.numero || null, extra.posicion || null, extra.cargo || null]
  );
  await persona(leonas, JUGADORA, 'jugador', { numero: '7', posicion: 'base' });
  await persona(leonas, STAFF, 'staff', { cargo: 'Entrenadora' });
  await persona(pumas, RIVAL, 'jugador', { numero: '10', posicion: 'base' });
  await pool.query(
    `INSERT INTO partidos_live (id_torneo, fecha_hora, equipo_local, equipo_visitante, estado_juego, categoria)
     VALUES ($1, NOW() + INTERVAL '3 days', 'E2E Leonas', 'E2E Pumas', 'pendiente', 'U-15')`,
    [idTorneo]
  );
});

test('el admin agrega un club nuevo desde la ventana de clubes, en su categoría', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: /Torneos/ }).first().click();
  await page.getByRole('button', { name: new RegExp(NOMBRE) }).first().click();
  await page.getByRole('tab', { name: 'Equipos' }).click();
  await expect(page.locator('.te-cupos')).toContainText('U-15 2 de 2 equipos');
  await page.getByRole('button', { name: 'Agregar equipos' }).click();
  const ventana = page.getByRole('dialog');
  await expect(ventana.getByRole('listitem', { name: /E2E Leonas/i }).or(ventana.getByText('Centro de Cultura Física'))).toBeVisible();
  await ventana.getByRole('button', { name: /Nuevo club con su logo/ }).click();
  await ventana.getByLabel('Nombre del club').fill(CLUB_NUEVO);
  await ventana.getByRole('button', { name: 'Guardar club' }).click();
  await expect(ventana.getByRole('checkbox', { name: /U-15/ })).toBeChecked();
  await ventana.getByRole('button', { name: 'Agregar en 1 categoría' }).click();
  await expect(page.locator('.te-cupos')).toContainText('U-15 3 de 2 equipos');
  const { rows } = await pool.query('SELECT categoria FROM torneo_equipos WHERE id_torneo = $1 AND nombre_equipo = $2', [idTorneo, CLUB_NUEVO]);
  expect(rows).toEqual([{ categoria: 'U-15' }]);
  expect((await pool.query('SELECT 1 FROM clubes WHERE nombre_club = $1', [CLUB_NUEVO])).rowCount).toBe(1);

  // Con logo, los colores se sugieren desde el logo (no quedan los de fábrica).
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Agregar equipos' }).click();
  await ventana.getByLabel('Buscar club').fill('Cultura');
  await ventana.getByRole('listitem').filter({ hasText: 'Centro de Cultura Física' }).first().click();
  await expect(ventana.getByLabel('Color principal')).not.toHaveValue('#0b2a5b', { timeout: 5000 });
  await ventana.screenshot({ path: 'test-results/ventana-clubes.png' });

  // En el teléfono, los botones de la planilla no se salen de la pantalla.
  await ventana.getByRole('button', { name: 'Cerrar' }).click();
  await page.getByRole('tab', { name: /Deportistas y staff/ }).click();
  for (const nombre of [/Descargar plantilla Excel/, /Subir planilla/]) {
    const caja = await page.getByText(nombre).first().boundingBox();
    expect(caja.x + caja.width).toBeLessThanOrEqual(390);
  }
  await page.addStyleTag({ content: '.bottom-nav, nav { display: none !important; }' });
  await page.locator('.tpm-acciones').screenshot({ path: 'test-results/planilla-botones.png' });

  // El afiche con QR se descarga como PDF sin salir de la app (en el iPhone,
  // la ventana de impresión dejaba al usuario sin cómo volver).
  await page.getByRole('tab', { name: 'Avisos y QR' }).click();
  // Sin menú de compartir (en el teléfono sí aparece): descarga directa.
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true }));
  const [descarga] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Descargar afiche PDF con QR/ }).click()]);
  expect(descarga.suggestedFilename()).toBe(`QR ${NOMBRE}.pdf`);
  const pdf = await descarga.path().then((r) => import('node:fs').then((fs) => fs.readFileSync(r)));
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(5000); // lleva la imagen del QR
  await descarga.saveAs('test-results/afiche-qr.pdf');
  await expect(page.getByRole('tab', { name: 'Avisos y QR' })).toBeVisible();
});

const entrarAlTorneo = async (page, rutPersona) => {
  await page.goto('/');
  await page.getByRole('button', { name: NOMBRE }).click();
  await page.getByRole('radio', { name: /E2E Leonas/i }).click();
  await page.getByLabel('Tu RUT').fill(rutPersona);
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/acceso') && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Entrar al torneo' }).click(),
  ]);
  return resp;
};

test('un RUT que no está en la planilla no entra', async ({ page }) => {
  await entrarAlTorneo(page, RIVAL.rut);
  await expect(page.getByText(/no está en el plantel de ese club/)).toBeVisible();
});

test('el super admin entra a cualquier club con su contraseña, y el logo de arriba es el del club', async ({ page }) => {
  await entrarAlTorneo(page, CUENTAS.super_admin.rut);
  await expect(page.getByText('Ingresa tu contraseña de la app del club.')).toBeVisible();
  await expect(page.locator('.home-brand-logo-only').getByAltText(/Cultura/i)).toHaveCount(0);
  await page.getByLabel('Contraseña de super admin').fill('mala-clave');
  await page.getByRole('button', { name: 'Entrar al torneo' }).click();
  await expect(page.getByText('Contraseña incorrecta.')).toBeVisible();
  await page.getByLabel('Contraseña de super admin').fill(PASSWORD_PRUEBA);
  await page.getByRole('button', { name: 'Entrar al torneo' }).click();
  const muro = page.locator('.tm-muro');
  await expect(muro.locator('.tm-cabecera-club')).toContainText('E2E Leonas');
  await muro.getByRole('tab', { name: /Mi equipo/ }).click();
  await expect(muro.getByText(STAFF.nombre)).toBeVisible();
});

test('la jugadora entra con club + RUT, ve su partido, pronostica y ve su plantel sin RUT', async ({ page }) => {
  await entrarAlTorneo(page, JUGADORA.rut);
  const muro = page.locator('.tm-muro');
  await expect(muro.locator('.tm-cabecera-club')).toContainText('E2E Leonas');
  await expect(muro.getByText(/Tu próximo partido/)).toBeVisible();

  await muro.locator('.tm-pronostico-btn').first().click();
  await expect(muro.locator('.tm-pronostico-btn[aria-pressed="true"]').first()).toBeVisible();
  const { rows } = await pool.query(
    'SELECT votante, lado FROM torneo_pronosticos WHERE id_partido IN (SELECT id_partido FROM partidos_live WHERE id_torneo = $1)',
    [idTorneo]
  );
  expect(rows).toEqual([{ votante: `rut:${limpio(JUGADORA.rut)}`, lado: 'local' }]);

  await expect(muro.getByRole('tab', { name: /Quinteto/ })).toHaveCount(0);
  await muro.getByRole('tab', { name: /Mi equipo/ }).click();
  await expect(muro.getByText(STAFF.nombre)).toBeVisible();
  await expect(muro.getByText(/99.?700.?03/)).toHaveCount(0);
  await expect(muro.getByRole('button', { name: /Agregar a la planilla/ })).toHaveCount(0);
});

test('Pase/Fixture: sin coleccionable, la jugadora sube su foto y abre su QR con RUT, nombre y club', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await entrarAlTorneo(page, JUGADORA.rut);
  await page.getByRole('button', { name: 'Pase/Fixture' }).click();
  const pase = page.getByRole('region', { name: 'Pase del torneo' });
  await expect(pase).toContainText(JUGADORA.nombre);
  await expect(pase).toContainText('E2E Leonas');
  await expect(page.getByText(/coleccionable/i)).toHaveCount(0);

  // PNG de 2x2 px: basta para recorrer achicar + subir.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64');
  await page.getByTestId('pase-foto-input').setInputFiles({ name: 'yo.png', mimeType: 'image/png', buffer: png });
  await expect(page.getByText('Foto actualizada.')).toBeVisible();
  await expect(pase.getByRole('img', { name: `Foto de ${JUGADORA.nombre}` })).toBeVisible();
  const { rows } = await pool.query('SELECT foto_url FROM torneo_participantes WHERE id_torneo = $1 AND rut = $2', [idTorneo, limpio(JUGADORA.rut)]);
  expect(rows[0].foto_url).toMatch(/^\/api\/logo-assets\/file\/foto-torneo-/);

  await page.screenshot({ path: 'test-results/pase-torneo.png' });
  await page.getByRole('button', { name: 'QR asistencia' }).click();
  const qr = page.getByRole('dialog', { name: 'QR de asistencia' });
  await expect(qr).toContainText(JUGADORA.nombre);
  await expect(qr).toContainText('E2E Leonas');
  await expect(qr).toContainText(/RUT 99\.700\.031-/);
  await expect(qr.locator('.attendance-qr-wrap svg')).toBeVisible();
  await page.screenshot({ path: 'test-results/pase-torneo-qr.png' });
  await qr.getByRole('button', { name: 'Cerrar' }).click();
  await expect(qr).toHaveCount(0);
});

test('el staff vota el quinteto (solo rivales) y agrega a alguien a su planilla', async ({ page }) => {
  await entrarAlTorneo(page, STAFF.rut);
  const muro = page.locator('.tm-muro');

  await muro.getByRole('tab', { name: /Quinteto/ }).click();
  const base = muro.locator('label.tm-voto', { hasText: 'Base' }).locator('select');
  await expect(base.locator('option', { hasText: JUGADORA.nombre })).toHaveCount(0);
  await base.selectOption({ label: `#10 ${RIVAL.nombre} · E2E Pumas` });
  await muro.getByRole('button', { name: 'Guardar voto U-15' }).click();
  await expect(page.getByText(/Voto U-15 guardado/)).toBeVisible();
  const { rows: [voto] } = await pool.query('SELECT rut_votante, votos FROM torneo_votos WHERE id_torneo = $1', [idTorneo]);
  expect(voto.rut_votante).toBe(limpio(STAFF.rut));
  expect(voto.votos.base).toBeTruthy();

  await muro.getByRole('tab', { name: /Mi equipo/ }).click();
  await muro.getByRole('button', { name: /Agregar a la planilla/ }).click();
  await muro.getByLabel('RUT').fill(NUEVA.rut);
  await muro.getByLabel('Nombre completo').fill(NUEVA.nombre);
  await muro.getByLabel('N° camiseta').fill('12');
  await muro.getByRole('button', { name: 'Guardar' }).click();
  await expect(muro.getByText(NUEVA.nombre)).toBeVisible({ timeout: 10000 });
  const { rows: [nueva] } = await pool.query('SELECT tipo, numero FROM torneo_participantes WHERE id_torneo = $1 AND rut = $2', [idTorneo, limpio(NUEVA.rut)]);
  expect(nueva).toEqual({ tipo: 'jugador', numero: '12' });
});
