// Recorrido completo del torneo: el admin lo crea con "Mostrar en la portada",
// una visita entra con club + RUT, ve su muro, pronostica y mira su plantel;
// el staff vota el quinteto ideal y agrega a alguien a su planilla.
// Equipos, planillas y el partido se cargan directo en la BD local.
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
// Así lo guarda el servidor (normalizarRut): sin puntos ni guion.
const limpio = (r) => r.replace(/[.-]/g, '');
const NOMBRE = 'Copa E2E Recorrido';
const JUGADORA = { rut: rut(99700031), nombre: 'Ana Leona' };
const STAFF = { rut: rut(99700032), nombre: 'Carla Entrenadora' };
const RIVAL = { rut: rut(99700033), nombre: 'Bea Puma' };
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
  // La portada muestra un solo torneo: se apagan los demás mientras corre la prueba.
  portadaPrevia = (await pool.query('UPDATE torneos SET mostrar_en_portada = false WHERE mostrar_en_portada RETURNING id_torneo')).rows.map((r) => r.id_torneo);
});
test.afterAll(async () => {
  await borrarTorneoPrueba();
  if (portadaPrevia.length) await pool.query('UPDATE torneos SET mostrar_en_portada = true WHERE id_torneo = ANY($1)', [portadaPrevia]);
  await limpiarDatosPrueba(pool);
  await pool.end();
});

test('el admin crea el torneo y lo deja en la portada', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: /Torneos/ }).first().click();
  await page.getByRole('button', { name: 'Crear torneo' }).click();
  await page.getByPlaceholder('Ej: Copa Verano 2026').fill(NOMBRE);
  await page.getByPlaceholder(/Ej: U-13, U-15/).fill('U-15');
  await page.getByLabel(/Mostrar en la portada/).check();
  await page.getByRole('button', { name: 'Guardar torneo' }).click();
  await expect(page.getByText(NOMBRE).first()).toBeVisible({ timeout: 15000 });

  const { rows: [t] } = await pool.query('SELECT id_torneo, mostrar_en_portada FROM torneos WHERE nombre_torneo = $1', [NOMBRE]);
  expect(t.mostrar_en_portada).toBe(true);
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

const entrarAlTorneo = async (page, rutPersona) => {
  await page.goto('/');
  await page.getByRole('button', { name: NOMBRE }).click();
  await page.getByRole('radio', { name: /E2E Leonas/ }).click();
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
