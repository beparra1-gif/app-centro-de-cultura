// Resultados: se publica el próximo partido (fecha, hora, lugar) dirigido a una
// categoría; solo esas familias lo ven, y después se carga el resultado.
import { test, expect } from '@playwright/test';
import { CUENTAS, JUGADORES, PASSWORD_PRUEBA, crearPool, crearDatosPrueba, limpiarDatosPrueba, iniciarSesion } from './fixtures/cuentasPrueba.js';

const pool = crearPool();
const API = process.env.E2E_API_URL || 'http://localhost:3000/api';
const RIVAL = 'E2E Rival Próximo';
const LOCAL_RIVAL = 'E2E Local Rival';
test.describe.configure({ mode: 'serial' });
test.setTimeout(120000);
test.beforeAll(async () => { await crearDatosPrueba(pool); });
test.afterAll(async () => {
  await pool.query('DELETE FROM partidos_live WHERE equipo_visitante = $1 OR equipo_local = $2', [RIVAL, LOCAL_RIVAL]);
  await limpiarDatosPrueba(pool);
  await pool.end();
});

const token = async (request, rut) => (await (await request.post(`${API}/auth/login`, { data: { rut, password: PASSWORD_PRUEBA } })).json()).token;
const rivales = async (request, tk) => {
  const r = await request.get(`${API}/partidos-live`, tk ? { headers: { Authorization: `Bearer ${tk}` } } : {});
  return (await r.json()).filter((p) => p.equipo_visitante === RIVAL);
};

test('admin publica el próximo partido para su categoría y ve a quién llega', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Resultados' }).first().click();
  // El formulario se abre con el botón +; primero se ve lo publicado.
  await page.getByRole('button', { name: 'Agregar partido o resultado' }).click();
  await expect(page.getByRole('radio', { name: 'Próximo partido' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByLabel('Puntos local *')).toHaveCount(0);
  await page.getByPlaceholder('Nombre equipo visitante').fill(RIVAL);
  await page.locator('select').filter({ has: page.locator('option', { hasText: 'Femenina' }) }).first().selectOption('Masculina');
  await page.locator('select').filter({ has: page.locator('option', { hasText: 'SUB-13' }) }).first().selectOption('SUB-13');
  await page.getByPlaceholder('Ej: Gimnasio CCF').fill('Gimnasio CCF');
  await page.locator('input[type="date"]').first().fill('2099-11-29');
  await page.locator('input[type="time"]').fill('15:00');
  await page.getByLabel(/Transmisión en YouTube/).fill('youtube.com/live/e2eprueba');
  const resumen = page.locator('.ap-resumen');
  await expect(resumen).toContainText('Para: Masculina SUB-13');
  await page.locator('.ap-audiencia').screenshot({ path: 'test-results/audiencia-partido.png' });
  await page.getByRole('button', { name: 'Publicar próximo partido' }).click();
  await expect(page.getByText(/Próximo partido publicado\. Para: Masculina SUB-13/)).toBeVisible({ timeout: 10000 });
});

test('solo lo ven las familias de esa categoría (ni otras ni la portada)', async ({ request }) => {
  expect(await rivales(request, await token(request, CUENTAS.apoderado.rut))).toHaveLength(1); // pupilo MASCULINA SUB-13
  expect(await rivales(request, await token(request, CUENTAS.socio_apoderado.rut))).toHaveLength(0); // hijo SUB-15
  expect(await rivales(request, null)).toHaveLength(0);
  expect(await rivales(request, await token(request, CUENTAS.staff.rut))).toHaveLength(1);
  const [p] = await rivales(request, await token(request, CUENTAS.admin.rut));
  expect(p).toMatchObject({ estado_juego: 'pendiente', hora_partido: '15:00', audiencia: { tipo: 'categoria' } });
});

test('se puede dirigir a toda la rama o a varias categorías', async ({ request, page }) => {
  // En el formulario: elegir categorías muestra las de la rama.
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Resultados' }).first().click();
  await page.getByRole('button', { name: 'Agregar partido o resultado' }).click();
  await page.getByRole('radio', { name: /Categorías que yo elija/ }).check();
  const grupo = page.getByRole('group', { name: 'Categorías que verán el aviso' });
  await grupo.getByLabel('SUB-15').check();
  await expect(page.locator('.ap-resumen')).toContainText('SUB-13, SUB-15');

  const tk = await token(request, CUENTAS.admin.rut);
  const crear = (audiencia) => request.post(`${API}/partidos-live`, { headers: { Authorization: `Bearer ${tk}` }, data: { equipo_local: 'Centro de Cultura Física', equipo_visitante: RIVAL, rama: 'Masculina', categoria: 'SUB-17', fecha_hora: '2099-12-01', estado_juego: 'finalizado', pts_local: 1, pts_visitante: 0, audiencia } });
  const ve = async (rut) => (await rivales(request, await token(request, rut))).filter((p) => p.categoria === 'SUB-17').map((p) => p.audiencia.tipo).sort();
  await crear({ tipo: 'rama' });
  await crear({ tipo: 'categorias', categorias: ['SUB-15'] });
  expect(await ve(CUENTAS.apoderado.rut)).toEqual(['rama']); // pupilo Masculina SUB-13
  expect(await ve(CUENTAS.socio_apoderado.rut)).toEqual(['categorias', 'rama']); // hijo Masculina SUB-15
  await pool.query("DELETE FROM partidos_live WHERE equipo_visitante = $1 AND categoria = 'SUB-17'", [RIVAL]);
});

test('la familia ve la tarjeta de próximo partido en el Muro', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await page.getByRole('navigation', { name: 'Secciones del Muro' }).getByRole('button', { name: 'Partidos' }).click();
  const tarjeta = page.getByRole('article', { name: `Próximo partido contra ${RIVAL}` });
  await expect(tarjeta).toContainText('15:00 hrs');
  await expect(tarjeta).toContainText('Gimnasio CCF');
  await expect(tarjeta).toContainText('29 de noviembre');
  // El enlace abre la transmisión (en el teléfono, la app de YouTube).
  await expect(tarjeta.getByRole('link', { name: /Ver transmisión en YouTube/ })).toHaveAttribute('href', 'https://youtube.com/live/e2eprueba');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: '.bottom-nav, nav { display: none !important; }' });
  await tarjeta.screenshot({ path: 'test-results/proximo-partido.png' });
});

test('después se carga el resultado por cuartos y la familia ve quién ganó cada cuarto', async ({ page: admin, browser }) => {
  let page = admin;
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Resultados' }).first().click();
  await expect(page.getByPlaceholder('Nombre equipo visitante')).toHaveCount(0);
  const tarjeta = page.getByRole('article', { name: `Próximo partido contra ${RIVAL}` });
  // Botones separados: "Editar partido" abre el formulario completo, "Cargar resultado" solo el marcador.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: '.bottom-nav, nav { display: none !important; }' });
  await tarjeta.locator('.pp-admin').screenshot({ path: 'test-results/botones-partido.png' });
  await tarjeta.getByRole('button', { name: 'Editar partido' }).click();
  await expect(page.getByPlaceholder('Ej: Gimnasio CCF')).toHaveValue('Gimnasio CCF');
  await page.locator('.rf-vista').screenshot({ path: 'test-results/vista-previa-partido.png' });
  await page.getByRole('button', { name: 'Cerrar formulario' }).click();
  await tarjeta.getByRole('button', { name: 'Cargar resultado' }).click();
  const ventana = page.getByRole('dialog', { name: 'Cargar resultado' });
  await expect(ventana.getByPlaceholder('Ej: Gimnasio CCF')).toHaveCount(0);
  const cuartos = [[15, 10], [20, 12], [10, 14], [16, 12]];
  for (const [i, [l, v]] of cuartos.entries()) {
    await ventana.getByLabel(`Centro de Cultura Física cuarto ${i + 1}`).fill(String(l));
    await ventana.getByLabel(`${RIVAL} cuarto ${i + 1}`).fill(String(v));
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await ventana.screenshot({ path: 'test-results/cargar-resultado.png' });
  // Un total que no calza con los cuartos no se guarda.
  await ventana.getByLabel(RIVAL, { exact: true }).fill('50');
  await ventana.getByLabel('Centro de Cultura Física', { exact: true }).fill('61');
  await ventana.getByRole('button', { name: 'Guardar resultado' }).click();
  await expect(page.getByText(/Los cuartos suman 61 – 48/)).toBeVisible();
  // Sin total escrito: se usa la suma de los cuartos.
  await ventana.getByLabel(RIVAL, { exact: true }).fill('');
  await ventana.getByLabel('Centro de Cultura Física', { exact: true }).fill('');
  await ventana.getByRole('button', { name: 'Guardar resultado' }).click();
  await expect(page.getByText(/Resultado cargado: Centro de Cultura Física 61 – 48/)).toBeVisible({ timeout: 10000 });
  await expect(ventana).toHaveCount(0);
  await expect(page.locator('.rc-cuartos').filter({ hasText: RIVAL })).toContainText('Ganamos 3 cuartos');
  const { rows: [p] } = await pool.query('SELECT estado_juego, pts_local, pts_visitante, cuartos FROM partidos_live WHERE equipo_visitante = $1', [RIVAL]);
  expect(p).toMatchObject({ estado_juego: 'finalizado', pts_local: 61, pts_visitante: 48 });
  expect(p.cuartos).toEqual(cuartos.map(([l, v]) => ({ l, v })));

  page = await (await browser.newContext()).newPage(); // sesión aparte para la familia
  await iniciarSesion(page, CUENTAS.apoderado.rut);
  await page.getByRole('navigation', { name: 'Secciones del Muro' }).getByRole('button', { name: 'Partidos' }).click();
  const caja = page.locator('.rc-cuartos').filter({ hasText: RIVAL });
  await expect(caja).toContainText('Ganamos 3 cuartos');
  await expect(caja.locator('td.rc-gana')).toHaveCount(3);
  await expect(caja.locator('td.rc-gana-rival')).toHaveText(['14']);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addStyleTag({ content: '.bottom-nav, nav { display: none !important; }' });
  await caja.locator('xpath=..').screenshot({ path: 'test-results/resultado-cuartos.png' });
  expect(JUGADORES.pupilo.categoria).toBe('SUB-13');
});

test('el club puede jugar de visita: intercambiar deja nuestro logo del lado visita', async ({ page }) => {
  await iniciarSesion(page, CUENTAS.super_admin.rut);
  await page.getByRole('button', { name: 'Resultados' }).first().click();
  // El formulario se abre con el botón +; primero se ve lo publicado.
  await page.getByRole('button', { name: 'Agregar partido o resultado' }).click();
  await page.getByPlaceholder('Nombre equipo visitante').fill(LOCAL_RIVAL);
  await page.getByRole('button', { name: /Intercambiar local \/ visita/ }).click();
  await expect(page.getByPlaceholder('Nombre equipo local')).toHaveValue(LOCAL_RIVAL);
  await expect(page.getByPlaceholder('Nombre equipo visitante')).toHaveValue('Centro de Cultura Física');
  await page.locator('input[type="date"]').first().fill('2099-11-28');
  await page.getByRole('radio', { name: /Todo el club/ }).check();
  await page.getByRole('button', { name: 'Publicar próximo partido' }).click();
  await expect(page.getByText(/Próximo partido publicado/)).toBeVisible({ timeout: 10000 });
  const { rows } = await pool.query('SELECT equipo_visitante, logo_visitante_url FROM partidos_live WHERE equipo_local = $1', [LOCAL_RIVAL]);
  expect(rows[0]).toMatchObject({ equipo_visitante: 'Centro de Cultura Física' });
  expect(rows[0].logo_visitante_url).toContain('club-logo.png');
});

test('un partido entre otros clubes se publica igual según la audiencia elegida', async ({ page }) => {
  const OTRO = 'E2E Otro Club';
  const base = { equipo_visitante: OTRO, rama: 'Masculina', categoria: 'SUB-13', fecha_hora: '2099-12-02', estado_juego: 'finalizado', pts_local: 50, pts_visitante: 41 };
  // Publicado desde el formulario (con audiencia) y uno del fixture de un torneo (sin audiencia).
  await pool.query(
    `INSERT INTO partidos_live (equipo_local, equipo_visitante, rama, categoria, fecha_hora, estado_juego, pts_local, pts_visitante, audiencia, cuartos)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'{"tipo":"todos"}', '[{"l":20,"v":10},{"l":30,"v":31}]'), ($9,$2,$3,$4,$5,$6,$7,$8,NULL,NULL)`,
    [LOCAL_RIVAL, ...Object.values(base), `${LOCAL_RIVAL} Fixture`]
  );
  try {
    await iniciarSesion(page, CUENTAS.apoderado.rut);
    await page.getByRole('navigation', { name: 'Secciones del Muro' }).getByRole('button', { name: 'Partidos' }).click();
    await expect(page.getByText(`GANA ${LOCAL_RIVAL.toUpperCase()} POR 9`)).toBeVisible();
    await expect(page.locator('.rc-cuartos').filter({ hasText: OTRO })).toContainText(`${LOCAL_RIVAL} 1 · ${OTRO} 1`);
    await expect(page.getByText(/GANAMOS POR 9|PERDIMOS POR 9/)).toHaveCount(0);
    await expect(page.getByText(`${LOCAL_RIVAL} Fixture`)).toHaveCount(0);
  } finally {
    await pool.query('DELETE FROM partidos_live WHERE equipo_visitante = $1', [OTRO]);
  }
});
