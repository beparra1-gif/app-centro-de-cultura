const express = require('express');
const { asignarCategoriaPorEdad, categoriaPorNacimiento, migrarAsignacionesStaff } = require('./lib/categoriaPorEdad');
const { normalizarTelefonoChile, normalizarTelefonosBody } = require('./lib/telefonoChile');
const { leerAlcance, sinRestriccion, enAlcance } = require('./lib/alcanceStaff');
const { partidoVisiblePara } = require('./lib/audienciaPartido');
const {
  TIPOS_CERTIFICADO, RECURSOS_CERTIFICADO, generarCodigoVerificacion, codigoValido, enmascararRut,
  folioCertificado, sumarDias, limpiarExtraCertificado, faltaParaEmitir,
} = require('./lib/certificados');
const { Pool } = require('pg');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');
const compression = require('compression');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { S3Client, PutObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } = require('@aws-sdk/client-s3');
const zlib = require('zlib');
const { clasificarBackupsPorRetencion } = require('./lib/retencionBackups');
const multer = require('multer');
require('dotenv').config();
const cron = require('node-cron');
const { runImportFromSheets, fetchSheetRows } = require('./import-google-sheets');
const { createSheetsSyncManager } = require('./google-sheets-sync');
const { createSheetsWebhookSyncManager } = require('./google-sheets-webhook-sync');
const { calcularEmparejamientos } = require('./torneoBracket');
const { calcularPosiciones, cuartosDelPartido, rankingPronosticos, maximasAnotadoras } = require('./torneoPosiciones');
const { POSICIONES: POSICIONES_QUINTETO, CAMPOS_VOTO, contarVotos } = require('./torneoVotos');
const jwt = require('jsonwebtoken');

// Sesión de participante de torneo (deportista/staff que entra con club + RUT).
// Firma con un secreto DERIVADO: así este token nunca pasa por authenticate()
// (que lo tomaría como una sesión normal del club).
const secretoTorneo = () => {
  const base = String(process.env.JWT_SECRET || '').trim();
  if (!base) throw new Error('Falta JWT_SECRET en variables de entorno.');
  return `${base}:torneo-participante`;
};
// sa: club que eligió el super admin (entra a cualquier club como staff).
const firmarTokenTorneo = (idTorneo, rut, clubSuperAdmin) => jwt.sign({ t: Number(idTorneo), rut, ...(clubSuperAdmin ? { sa: clubSuperAdmin } : {}) }, secretoTorneo(), { expiresIn: '10d' });

// Participaciones vigentes de ese RUT en el torneo (puede ser staff de varias categorías).
const participacionesDe = async (idTorneo, rut) => (await pool.query(
  `SELECT p.id, p.tipo, p.nombre, p.rut, p.numero, p.posicion, p.foto_url, p.id_equipo, e.nombre_equipo, e.categoria, e.logo_url,
          e.color_primario, e.color_secundario
   FROM torneo_participantes p JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
   WHERE p.id_torneo = $1 AND p.rut = $2 ORDER BY e.categoria`,
  [idTorneo, rut]
)).rows;

// El super admin no está en ningún plantel: se le da el rol de staff en todos
// los equipos (categorías) de ese club dentro del torneo.
const participacionesSuperAdmin = async (idTorneo, rut, club) => (await pool.query(
  `SELECT NULL::int AS id, 'staff' AS tipo, 'Super admin' AS nombre, $2::text AS rut, NULL AS numero, '' AS posicion, NULL AS foto_url,
          e.id_equipo, e.nombre_equipo, e.categoria, e.logo_url, e.color_primario, e.color_secundario
   FROM torneo_equipos e WHERE e.id_torneo = $1 AND LOWER(TRIM(e.nombre_equipo)) = $3 ORDER BY e.categoria`,
  [idTorneo, rut, String(club || '').trim().toLowerCase()]
)).rows;

const cuentaSuperAdminActiva = async (rut) => {
  const cuenta = await obtenerCuentaPorRutNormalizado(rut);
  const rol = String(cuenta?.rol || '').toLowerCase();
  const activa = !cuenta?.estado || String(cuenta.estado).toLowerCase() === 'activo';
  return cuenta && activa && (rol === 'super_admin' || rol === 'superadmin') ? cuenta : null;
};

const leerTokenTorneo = (req) => {
  const [scheme, token] = String(req.headers['x-torneo-token'] || req.headers.authorization || '').split(' ');
  if (scheme !== 'Bearer' || !token) return null;
  try { return jwt.verify(token, secretoTorneo()); } catch { return null; }
};

// Exige sesión de participante del MISMO torneo de la URL; lee de la BD si
// sigue inscrito (si el admin lo quita del plantel, pierde el acceso).
const authTorneo = async (req, res, next) => {
  const payload = leerTokenTorneo(req);
  if (!payload || String(payload.t) !== String(req.params.id)) {
    // 403 y no 401: un 401 cierra la sesión principal del club en el cliente.
    return res.status(403).json({ error: 'Ingresa al torneo con tu club y RUT.' });
  }
  try {
    const participaciones = payload.sa
      ? ((await cuentaSuperAdminActiva(payload.rut)) ? await participacionesSuperAdmin(req.params.id, payload.rut, payload.sa) : [])
      : await participacionesDe(req.params.id, payload.rut);
    if (participaciones.length === 0) return res.status(403).json({ error: 'Ya no estás inscrito en este torneo.' });
    req.participante = { rut: payload.rut, participaciones };
    return next();
  } catch (err) {
    console.error('[authTorneo]', err);
    return res.status(503).json({ error: 'No se pudo verificar la sesión.' });
  }
};


const TIPOS_PARTICIPANTE = new Set(['jugador', 'staff']);
const POSICIONES_JUGADOR = new Set(['', ...POSICIONES_QUINTETO]);

// Alta/edición de una persona del plantel de un equipo (admin o staff del equipo).
const guardarParticipante = async (db, idTorneo, idEquipo, datos) => {
  const rut = normalizarRut(datos.rut);
  if (!validarRutChileno(rut)) throw Object.assign(new Error(`RUT inválido: ${datos.rut || '(vacío)'}`), { status: 400 });
  const nombre = String(datos.nombre || '').trim();
  if (!nombre) throw Object.assign(new Error('Falta el nombre.'), { status: 400 });
  const tipo = String(datos.tipo || 'jugador').trim().toLowerCase();
  const posicion = String(datos.posicion || '').trim().toLowerCase().replace(/[\s-]+/g, '_').replace('í', 'i');
  return (await db.query(
    `INSERT INTO torneo_participantes (id_torneo, id_equipo, rut, nombre, tipo, numero, posicion, cargo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (id_torneo, id_equipo, rut) DO UPDATE SET nombre = EXCLUDED.nombre, tipo = EXCLUDED.tipo,
       numero = EXCLUDED.numero, posicion = EXCLUDED.posicion, cargo = EXCLUDED.cargo
     RETURNING *`,
    [
      idTorneo, idEquipo, rut, nombre.slice(0, 120),
      TIPOS_PARTICIPANTE.has(tipo) ? tipo : 'jugador',
      String(datos.numero ?? '').trim().slice(0, 4) || null,
      POSICIONES_JUGADOR.has(posicion) ? posicion || null : null,
      String(datos.cargo || '').trim().slice(0, 60) || null,
    ]
  )).rows[0];
};

// Gestiona torneos = mismos módulos que exigen las rutas de escritura.
const puedeGestionarTorneos = async (actor) => {
  if (!actor) return false;
  const permisos = await resolverPermisosDeActor(actor);
  return Boolean(permisos.torneos || permisos.scoreboard_live || permisos.admin_dashboard);
};
// Mismo criterio que esNuestroClub (src/utils/logoResolver.js), para marcar
// al importar qué equipos son del club (no pagan inscripción).
const esNuestroClubServidor = (nombre) => /cultura\s*f[ií]sica|\bccf\b/i.test(String(nombre || ''));
const rateLimit = require('express-rate-limit');
// Acceso al torneo por club + RUT y pronósticos (rutas más abajo).
// Límites por IP: las pruebas E2E salen todas de la misma IP (y fallan a
// propósito); LIMITE_IP_PRUEBAS los sube solo fuera de producción (.claude/launch.json).
const limiteIp = (n) => (process.env.NODE_ENV !== 'production' && Number(process.env.LIMITE_IP_PRUEBAS)) || n;
const accesoTorneoRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' },
});
const pronosticoRateLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const {
  hashPassword,
  verifyPassword,
  signToken,
  authenticate,
  authenticateOpcional,
  requireRole,
  requireModule,
  requireAnyModule,
  requireOwnerIdOrModule,
  requireApoderadoDeJugadorOModule,
  requireApoderadoDeJugador,
  stripFieldsUnlessModule,
  normalizarRutParaComparar,
  calcularEdad,
  setPool,
  resolverPermisosDeActor,
  sonMismaFamilia,
} = require('./security/auth');
const { normalizarRol, ROLES_BASE } = require('./security/accessControl');
const { esDuenoSistema, esRolPrivilegiado, revisarEdicionCuenta, revisarCreacionCuenta } = require('./security/duenos');
const { enviarCorreo, correoDisponible, enmascararCorreo, esCorreoReal } = require('./lib/correo');
const { planificarImportacion, parsearGidsPlanilla } = require('./lib/importarPagosPlanilla');
const { planificarImportacionJugadores } = require('./lib/importarJugadoresPlanilla');
const { prepararSolicitudAcceso } = require('./lib/solicitudAcceso');
const { TIPOS_AUSENCIA, DOCUMENTOS_AUSENCIA, prepararAusencia, documentosPermitidos } = require('./lib/ausencias');
const { prepararComprobantes, avisoValidacion, esPagoMigrado, conservarMarcaMigrado } = require('./lib/comprobantes');

const app = express();
let isSheetsSyncRunning = false;
let lastSheetsSyncStatus = null;
let isBackupRunning = false;
let lastBackupRunStatus = null;
let backupCronTask = null;
const execFileAsync = promisify(execFile);

const normalizeEnvValue = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const unquoted = raw.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1').trim();
  return unquoted;
};

const serializeError = (error) => {
  const e = error || {};
  const meta = e.$metadata || {};
  return {
    name: e.name || null,
    message: e.message || String(e),
    code: e.code || e.Code || null,
    statusCode: e.statusCode || meta.httpStatusCode || null,
    requestId: e.requestId || meta.requestId || null,
    extendedRequestId: meta.extendedRequestId || null,
  };
};

const resolveRuntimePath = (rawPath = '') => {
  const cleaned = String(rawPath || '').trim();
  if (!cleaned) return '';
  if (path.isAbsolute(cleaned)) return cleaned;

  const fromCwd = path.resolve(cleaned);
  if (fs.existsSync(fromCwd)) return fromCwd;

  return path.resolve(__dirname, cleaned);
};

const getBackupConfig = () => {
  const backupDir = resolveRuntimePath(String(process.env.BACKUP_DIR || 'backups'));
  const manifestPath = resolveRuntimePath(String(process.env.BACKUP_MANIFEST_PATH || path.join(backupDir, 'backup-manifest.json')));
  // Costos (2026-11): antes cada 6 h + uno en CADA arranque (cada deploy
  // reinicia el servidor) → cientos de copias en Spaces. Ahora uno diario
  // (04:00 UTC ≈ 01:00 en Chile) y sin backup al arrancar, salvo que se
  // configure BACKUP_CRON / BACKUP_RUN_ON_START.
  const cronExpr = String(process.env.BACKUP_CRON || '0 4 * * *').trim();
  const keepDays = Number(process.env.BACKUP_KEEP_DAYS || 7);
  const keepMaxFiles = Number(process.env.BACKUP_KEEP_MAX_FILES || 48);
  const runOnStart = String(process.env.BACKUP_RUN_ON_START || 'false').toLowerCase() === 'true';
  const enabled = String(process.env.BACKUP_ENABLED || 'true').toLowerCase() === 'true';
  const allowJsonFallback = String(process.env.BACKUP_ALLOW_JSON_FALLBACK || 'true').toLowerCase() === 'true';

  return {
    enabled,
    backupDir,
    manifestPath,
    cronExpr,
    keepDays: Number.isFinite(keepDays) && keepDays > 0 ? keepDays : 7,
    keepMaxFiles: Number.isFinite(keepMaxFiles) && keepMaxFiles > 0 ? keepMaxFiles : 48,
    runOnStart,
    allowJsonFallback,
  };
};

const getBackupStorageConfig = () => {
  const uploadEnabled = String(process.env.BACKUP_UPLOAD_ENABLED || 'false').toLowerCase() === 'true';
  const uploadRequired = String(process.env.BACKUP_UPLOAD_REQUIRED || 'false').toLowerCase() === 'true';
  const endpoint = normalizeEnvValue(process.env.BACKUP_S3_ENDPOINT || '');
  const region = normalizeEnvValue(process.env.BACKUP_S3_REGION || 'us-east-1');
  const bucket = normalizeEnvValue(process.env.BACKUP_S3_BUCKET || '');
  const accessKeyId = normalizeEnvValue(process.env.BACKUP_S3_ACCESS_KEY_ID || '');
  const secretAccessKey = normalizeEnvValue(process.env.BACKUP_S3_SECRET_ACCESS_KEY || '');
  const prefixRaw = normalizeEnvValue(process.env.BACKUP_S3_PREFIX || 'ccf-db-backups');
  const prefix = prefixRaw.replace(/^\/+/, '').replace(/\/+$/, '');

  const hasCredentials = Boolean(accessKeyId && secretAccessKey);
  const hasCoreConfig = Boolean(endpoint && bucket && hasCredentials);
  const missingFields = [];
  if (!endpoint) missingFields.push('BACKUP_S3_ENDPOINT');
  if (!bucket) missingFields.push('BACKUP_S3_BUCKET');
  if (!accessKeyId) missingFields.push('BACKUP_S3_ACCESS_KEY_ID');
  if (!secretAccessKey) missingFields.push('BACKUP_S3_SECRET_ACCESS_KEY');

  const accessKeyFingerprint = accessKeyId
    ? `${accessKeyId.slice(0, 4)}...${accessKeyId.slice(-4)}`
    : null;

  return {
    uploadEnabled,
    uploadRequired,
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    prefix,
    hasCoreConfig,
    missingFields,
    accessKeyFingerprint,
  };
};

// Retención de backups en Spaces. Antes nunca se borraba nada del bucket
// (la limpieza solo actuaba dentro del contenedor, que igual se descarta en
// cada deploy). Política: todos los de los últimos BACKUP_S3_KEEP_DAILY días,
// el más reciente de cada semana por BACKUP_S3_KEEP_WEEKLY semanas y el más
// reciente de cada mes por BACKUP_S3_KEEP_MONTHLY meses. Borrar es
// irreversible: solo se aplica con BACKUP_S3_RETENCION_APLICAR=true; si no,
// se calcula y se informa (simulación) en el manifiesto y en los logs.
const configRetencionSpaces = () => {
  const num = (valor, porDefecto) => {
    const n = Number(valor);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : porDefecto;
  };
  return {
    aplicar: String(process.env.BACKUP_S3_RETENCION_APLICAR || 'false').toLowerCase() === 'true',
    diarios: num(process.env.BACKUP_S3_KEEP_DAILY, 7),
    semanales: num(process.env.BACKUP_S3_KEEP_WEEKLY, 8),
    mensuales: num(process.env.BACKUP_S3_KEEP_MONTHLY, 12),
  };
};

const leerConfigRespaldos = async () => {
  try {
    await asegurarTablaConfiguracion();
    const r = await pool.query("SELECT valor, actualizado_por, updated_at FROM configuracion_sistema WHERE clave = 'respaldos'");
    return r.rows[0] ? { ...r.rows[0].valor, actualizadoPor: r.rows[0].actualizado_por, actualizado: r.rows[0].updated_at } : {};
  } catch {
    return {};
  }
};

const crearClienteS3 = (storage) => new S3Client({
  region: storage.region,
  endpoint: storage.endpoint,
  credentials: { accessKeyId: storage.accessKeyId, secretAccessKey: storage.secretAccessKey },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

// soloSimular: calcula qué se borraría sin borrar nada (panel Respaldos).
const aplicarRetencionSpaces = async ({ s3, storage, soloSimular = false }) => {
  const cfgBase = configRetencionSpaces();
  const desdePanel = (await leerConfigRespaldos()).retencionAplicar === true;
  const cfg = { ...cfgBase, aplicar: !soloSimular && (cfgBase.aplicar || desdePanel) };
  const objetos = [];
  let token;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: storage.bucket, Prefix: `${storage.prefix}/`, ContinuationToken: token }));
    (r.Contents || []).forEach((o) => objetos.push({ Key: o.Key, LastModified: o.LastModified, Size: o.Size || 0 }));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);

  const { conservar, borrar } = clasificarBackupsPorRetencion(objetos, cfg);
  const bytes = (lista) => lista.reduce((suma, o) => suma + (o.Size || 0), 0);
  const resumen = {
    modo: cfg.aplicar ? 'aplicada' : 'simulacion',
    politica: { diarios: cfg.diarios, semanales: cfg.semanales, mensuales: cfg.mensuales },
    totalObjetos: objetos.length,
    totalMB: Math.round(bytes(objetos) / 1048576),
    conservar: conservar.length,
    conservarMB: Math.round(bytes(conservar) / 1048576),
    borrar: borrar.length,
    borrarMB: Math.round(bytes(borrar) / 1048576),
    borrados: 0,
  };
  if (cfg.aplicar && borrar.length > 0) {
    for (let i = 0; i < borrar.length; i += 1000) {
      const lote = borrar.slice(i, i + 1000);
      await s3.send(new DeleteObjectsCommand({
        Bucket: storage.bucket,
        Delete: { Objects: lote.map((o) => ({ Key: o.Key })), Quiet: true },
      }));
      resumen.borrados += lote.length;
    }
  }
  console.log(`[BACKUP] Retención Spaces (${resumen.modo}): ${resumen.totalObjetos} objetos / ${resumen.totalMB} MB → conservar ${resumen.conservar} (${resumen.conservarMB} MB), ${cfg.aplicar ? 'borrados' : 'se borrarían'} ${resumen.borrar} (${resumen.borrarMB} MB).`);
  return resumen;
};

const uploadBackupToObjectStorage = async ({ localFilePath, trigger, strategy }) => {
  const storage = getBackupStorageConfig();
  if (!storage.uploadEnabled) {
    return { attempted: false, uploaded: false, skipped: true, reason: 'BACKUP_UPLOAD_ENABLED=false' };
  }

  if (!storage.hasCoreConfig) {
    const reason = `Configuración S3 incompleta (${storage.missingFields.join(', ') || 'endpoint/bucket/credenciales'}).`;
    if (storage.uploadRequired) {
      throw new Error(reason);
    }
    return { attempted: true, uploaded: false, skipped: true, reason };
  }

  const s3 = new S3Client({
    region: storage.region,
    endpoint: storage.endpoint,
    credentials: {
      accessKeyId: storage.accessKeyId,
      secretAccessKey: storage.secretAccessKey,
    },
    forcePathStyle: true,
    // Desde ~3.7xx, el SDK v3 por defecto manda/exige checksums flexibles
    // (x-amz-checksum-*) en cada request. DigitalOcean Spaces (como la
    // mayoría de proveedores S3-compatibles) no los soporta bien, y la
    // respuesta de error que devuelve no calza con lo que el SDK espera
    // parsear — el resultado es un "UnknownError" genérico sin ningún
    // detalle real. Forzar 'WHEN_REQUIRED' vuelve al comportamiento
    // clásico (solo cuando el propio SDK lo requiere, no por defecto).
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });

  const fileName = path.basename(localFilePath);
  const objectKey = `${storage.prefix}/${new Date().toISOString().slice(0, 10)}/${fileName}`;
  const fileBuffer = fs.readFileSync(localFilePath);
  const contentType = fileName.endsWith('.gz') ? 'application/gzip' : (strategy === 'json_fallback' ? 'application/json' : 'application/sql');

  await s3.send(new PutObjectCommand({
    Bucket: storage.bucket,
    Key: objectKey,
    Body: fileBuffer,
    ContentType: contentType,
    Metadata: {
      trigger,
      strategy,
      generated_at: new Date().toISOString(),
    },
  }));

  const headRes = await s3.send(new HeadObjectCommand({
    Bucket: storage.bucket,
    Key: objectKey,
  }));

  let retencion;
  try {
    retencion = await aplicarRetencionSpaces({ s3, storage });
  } catch (error) {
    console.error('[BACKUP] Retención Spaces falló (el backup sí se subió):', error.message);
    retencion = { error: error.message };
  }

  return {
    attempted: true,
    uploaded: true,
    bucket: storage.bucket,
    endpoint: storage.endpoint,
    region: storage.region,
    objectKey,
    retencion,
    etag: headRes.ETag || null,
    remoteSizeBytes: Number(headRes.ContentLength || 0),
    verifiedAt: new Date().toISOString(),
  };
};

const writeBackupManifest = ({ manifestPath, payload }) => {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
};

const cleanupOldBackups = ({ backupDir, manifestPath, keepDays, keepMaxFiles }) => {
  if (!fs.existsSync(backupDir)) {
    return { totalRemoved: 0, removedByAge: 0, removedByCount: 0 };
  }

  const thresholdMs = Date.now() - keepDays * 24 * 60 * 60 * 1000;
  const manifestName = path.basename(manifestPath || '');
  let removedByAge = 0;
  let removedByCount = 0;
  const retainedFiles = [];

  for (const name of fs.readdirSync(backupDir)) {
    const fullPath = path.join(backupDir, name);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      if (!/\.(sql|dump|backup|bak|gz|json)$/i.test(name)) continue;
      if (manifestName && name === manifestName) continue;
      if (stat.mtimeMs < thresholdMs) {
        fs.unlinkSync(fullPath);
        removedByAge += 1;
        continue;
      }

      retainedFiles.push({ fullPath, stat });
    } catch {
      // Ignorar archivos bloqueados o removidos concurrentemente.
    }
  }

  if (keepMaxFiles > 0 && retainedFiles.length > keepMaxFiles) {
    retainedFiles
      .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
      .slice(keepMaxFiles)
      .forEach(({ fullPath }) => {
        try {
          fs.unlinkSync(fullPath);
          removedByCount += 1;
        } catch {
          // Ignorar archivos bloqueados o removidos concurrentemente.
        }
      });
  }

  return {
    totalRemoved: removedByAge + removedByCount,
    removedByAge,
    removedByCount,
  };
};

const runPgDumpBackup = async ({ databaseUrl, outputFile }) => {
  const args = [
    '--no-owner',
    '--no-privileges',
    '--format=plain',
    '--file',
    outputFile,
    databaseUrl,
  ];

  await execFileAsync('pg_dump', args, {
    env: {
      ...process.env,
      PGSSLMODE: process.env.PGSSLMODE || 'prefer',
    },
    windowsHide: true,
  });
};

const runJsonBackupFallback = async ({ outputFile }) => {
  const tablesRes = await pool.query(
    `SELECT table_name
     FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_type = 'BASE TABLE'
     ORDER BY table_name ASC`
  );

  const backupPayload = {
    generatedAt: new Date().toISOString(),
    strategy: 'json_fallback',
    tables: {},
  };

  for (const row of tablesRes.rows) {
    const tableName = row.table_name;
    if (!/^[a-zA-Z0-9_]+$/.test(tableName)) continue;
    const tableData = await pool.query(`SELECT * FROM ${tableName}`);
    backupPayload.tables[tableName] = tableData.rows;
  }

  // Columnas bytea (logos, fotos, videos, pizarras) llegan como Buffer y
  // JSON.stringify las escribía como {"type":"Buffer","data":[1,2,…]}: ~3,5×
  // el tamaño real. Se guardan en base64 y el archivo completo va en gzip.
  const json = JSON.stringify(backupPayload, (_clave, valor) => (
    valor && valor.type === 'Buffer' && Array.isArray(valor.data)
      ? { $base64: Buffer.from(valor.data).toString('base64') }
      : valor
  ));
  fs.writeFileSync(outputFile, zlib.gzipSync(Buffer.from(`${json}\n`, 'utf8'), { level: 9 }));
};

const runDatabaseBackup = async ({ trigger = 'manual' } = {}) => {
  const cfg = getBackupConfig();
  if (!cfg.enabled) {
    return { ok: false, skipped: true, reason: 'BACKUP_ENABLED=false' };
  }

  if (isBackupRunning) {
    return { ok: false, skipped: true, reason: 'Ya hay un backup en ejecución' };
  }

  const databaseUrl = String(process.env.DATABASE_URL || '').trim();
  if (!databaseUrl) {
    return { ok: false, skipped: true, reason: 'DATABASE_URL no configurada' };
  }

  isBackupRunning = true;
  const startedAt = new Date().toISOString();

  try {
    fs.mkdirSync(cfg.backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '_');
    const sqlFileName = `ccf_backup_${stamp}.sql`;
    const jsonFileName = `ccf_backup_${stamp}.json.gz`;
    const sqlOutput = path.join(cfg.backupDir, sqlFileName);
    const jsonOutput = path.join(cfg.backupDir, jsonFileName);

    let strategy = 'pg_dump';
    let outputPath = sqlOutput;

    try {
      await runPgDumpBackup({ databaseUrl, outputFile: sqlOutput });
      // Comprimir el .sql (texto: suele quedar en ~10-15%).
      const sqlComprimido = `${sqlOutput}.gz`;
      fs.writeFileSync(sqlComprimido, zlib.gzipSync(fs.readFileSync(sqlOutput), { level: 9 }));
      fs.unlinkSync(sqlOutput);
      outputPath = sqlComprimido;
    } catch (error) {
      const msg = String(error.message || '').toLowerCase();
      const isCommandMissing = String(error.code || '').toUpperCase() === 'ENOENT' || msg.includes('not recognized');
      const isVersionMismatch = msg.includes('server version mismatch') || msg.includes('pg_dump version');
      if (!cfg.allowJsonFallback || (!isCommandMissing && !isVersionMismatch)) {
        throw error;
      }

      strategy = 'json_fallback';
      outputPath = jsonOutput;
      await runJsonBackupFallback({ outputFile: jsonOutput });
    }

    const stat = fs.statSync(outputPath);
    const removedFiles = cleanupOldBackups({
      backupDir: cfg.backupDir,
      manifestPath: cfg.manifestPath,
      keepDays: cfg.keepDays,
      keepMaxFiles: cfg.keepMaxFiles,
    });
    let upload = null;

    try {
      upload = await uploadBackupToObjectStorage({
        localFilePath: outputPath,
        trigger,
        strategy,
      });
    } catch (uploadError) {
      const storageCfg = getBackupStorageConfig();
      if (storageCfg.uploadRequired) {
        throw uploadError;
      }
      // El SDK de S3 a veces solo da ".message" genérico (ej. "UnknownError")
      // sin decir por qué — se registra también en logs del servidor el resto
      // del objeto de error (nombre, código HTTP, request id) para poder
      // diagnosticar sin adivinar.
      console.error('[backup upload]', {
        message: uploadError.message,
        name: uploadError.name,
        code: uploadError.Code || uploadError.code,
        httpStatusCode: uploadError.$metadata?.httpStatusCode,
        requestId: uploadError.$metadata?.requestId,
        stack: uploadError.stack,
      });
      upload = {
        attempted: true,
        uploaded: false,
        skipped: true,
        reason: `${uploadError.message} | name=${uploadError.name || '?'} code=${uploadError.Code || uploadError.code || '?'} http=${uploadError.$metadata?.httpStatusCode || '?'}`,
      };
    }

    const manifestPayload = {
      lastSuccessAt: new Date().toISOString(),
      latestBackupAt: new Date().toISOString(),
      filePath: outputPath,
      strategy,
      trigger,
      sizeBytes: stat.size,
      keepDays: cfg.keepDays,
      keepMaxFiles: cfg.keepMaxFiles,
      cleanedOldFiles: removedFiles.totalRemoved,
      cleanedOldFilesByAge: removedFiles.removedByAge,
      cleanedOldFilesByCount: removedFiles.removedByCount,
      upload,
      status: 'ok',
    };

    writeBackupManifest({ manifestPath: cfg.manifestPath, payload: manifestPayload });
    lastBackupRunStatus = {
      status: 'success',
      startedAt,
      finishedAt: new Date().toISOString(),
      detail: manifestPayload,
    };

    return { ok: true, ...manifestPayload };
  } catch (error) {
    const errorDetail = serializeError(error);
    const storageCfg = getBackupStorageConfig();
    const failurePayload = {
      status: 'error',
      failedAt: new Date().toISOString(),
      trigger,
      message: errorDetail.message,
      detail: errorDetail,
      storage: {
        uploadEnabled: storageCfg.uploadEnabled,
        endpoint: storageCfg.endpoint || null,
        bucket: storageCfg.bucket || null,
        region: storageCfg.region || null,
        accessKeyFingerprint: storageCfg.accessKeyFingerprint,
        missingFields: storageCfg.missingFields,
      },
    };
    try {
      writeBackupManifest({ manifestPath: cfg.manifestPath, payload: failurePayload });
    } catch {
      // Si no puede escribir manifest, de todas formas devolvemos error.
    }

    lastBackupRunStatus = {
      status: 'error',
      startedAt,
      finishedAt: new Date().toISOString(),
      error: errorDetail.message,
      detail: errorDetail,
    };

    return {
      ok: false,
      error: errorDetail.message,
      detail: errorDetail,
      storage: failurePayload.storage,
    };
  } finally {
    isBackupRunning = false;
  }
};

const scheduleAutomaticBackups = () => {
  const cfg = getBackupConfig();
  if (!cfg.enabled) {
    console.log('[BACKUP] Automatización deshabilitada (BACKUP_ENABLED=false).');
    return;
  }

  if (!cron.validate(cfg.cronExpr)) {
    console.error(`[BACKUP] Expresión cron inválida: ${cfg.cronExpr}`);
    return;
  }

  if (backupCronTask) {
    try {
      backupCronTask.stop();
      backupCronTask.destroy();
    } catch {
      // Ignorar reinicios de task.
    }
  }

  backupCronTask = cron.schedule(cfg.cronExpr, async () => {
    const result = await runDatabaseBackup({ trigger: 'cron' });
    if (result.ok) {
      console.log(`[BACKUP] OK (${result.strategy}) -> ${result.filePath}`);
    } else if (!result.skipped) {
      console.error(`[BACKUP] ERROR: ${result.error || result.reason || 'fallo desconocido'}`);
    }
  });

  console.log(`[BACKUP] Programado con cron '${cfg.cronExpr}' (retención ${cfg.keepDays} días, máximo ${cfg.keepMaxFiles} archivos).`);

  if (cfg.runOnStart) {
    runDatabaseBackup({ trigger: 'startup' })
      .then((result) => {
        if (result.ok) {
          console.log(`[BACKUP] Inicio OK (${result.strategy}) -> ${result.filePath}`);
          return;
        }
        if (!result.skipped) {
          console.error(`[BACKUP] Inicio con error: ${result.error || result.reason || 'fallo desconocido'}`);
        }
      })
      .catch((error) => {
        console.error(`[BACKUP] Inicio con excepción: ${error.message}`);
      });
  }
};

const getSyncTokenFromRequest = (req) => {
  const headerToken = req.headers['x-sync-token'];
  if (headerToken) return String(headerToken).trim();

  const authHeader = String(req.headers.authorization || '');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    return authHeader.slice(7).trim();
  }

  return '';
};

const RESOURCE_TABLE_MAP = {
  cuentas: 'cuentas',
  jugadores: 'jugadores',
  'jugadores-visita': 'jugadores_visita',
  usuarios: 'cuentas',
  encuestas: 'encuestas',
  comunicaciones: 'comunicaciones',
  comentarios: 'comentarios',
  convocatorias: 'convocatorias',
  eventos: 'eventos',
  asistencia: 'asistencia',
  pagos: 'pagos',
  'pagos-mensualidades': 'pagos_mensualidades',
  alertas: 'alertas',
  estadisticas: 'estadisticas',
  marcas: 'marcas_tiempo',
  evaluaciones: 'evaluaciones',
  gamificacion: 'gamificacion_puntos',
  quiz: 'quiz_preguntas',
  pizarra: 'pizarra_tactica',
  resultados: 'resultados',
  'partidos-live': 'partidos_live',
  'asistencia-eventos': 'asistencia_eventos',
  staff: 'staff',
  torneos: 'torneos',
  kiosco: 'caja_evento_kiosco',
  'caja-evento': 'caja_evento_kiosco',
  inventario: 'catalogo_inventario',
  egresos: 'egresos',
  'kiosco-productos': 'kiosco_productos',
  'kiosco-turnos': 'kiosco_turnos',
  'kiosco-ventas': 'kiosco_ventas',
  'kiosco-fiados': 'kiosco_fiados',
  'kiosco-egresos': 'kiosco_egresos',
  clubes: 'clubes',
  lesiones: 'lesiones',
  disciplina: 'disciplina',
  entrenamientos: 'entrenamientos',
  'arriendos-cancha': 'arriendos_cancha',
  'horarios-entrenamiento': 'horarios_entrenamiento',
  // POST /api/becas actualiza jugadores Y beca_historial en la misma
  // transacción — esta entrada cubre jugadores (la más visible/consultada);
  // beca_historial se encola a mano dentro del propio endpoint porque este
  // mapa solo soporta una tabla por recurso.
  becas: 'jugadores',
};

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const normalizarRolSistema = (rol = '') => {
  const raw = String(rol || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'superadmin') return 'super_admin';
  return raw;
};

// Preferir el actor verificado por JWT (req.actor, seteado por el middleware
// authenticate); los headers x-user-* solo quedan como respaldo informativo
// para trazabilidad en rutas sin sesión (no deben usarse para autorizar).
const obtenerActorRequest = (req) => {
  if (req.actor) {
    return {
      id: req.actor.id == null ? null : String(req.actor.id).trim(),
      rut: normalizarRut(String(req.actor.rut || '')),
      rol: req.actor.rol,
    };
  }

  const idHeader = req.headers['x-user-id'];
  const rutHeader = req.headers['x-user-rut'];
  const rolHeader = req.headers['x-user-role'];

  return {
    id: idHeader == null ? null : String(idHeader).trim(),
    rut: normalizarRut(String(rutHeader || '')),
    rol: normalizarRolSistema(rolHeader),
  };
};

const quoteIdent = (ident = '') => `"${String(ident || '').replace(/"/g, '""')}"`;

const getTableFromApiRequest = (req) => {
  const pathParts = String(req.path || '')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);

  if (pathParts[0] !== 'api') return '';
  const resource = String(pathParts[1] || '').toLowerCase();
  if (!resource || resource === 'admin' || resource === 'auth') return '';

  // /api/encuestas/:encuestaId/respuesta writes to encuestas_respuestas.
  if (resource === 'encuestas' && String(pathParts[3] || '').toLowerCase() === 'respuesta') {
    return 'encuestas_respuestas';
  }

  // /api/torneos/:id/equipos writes to torneo_equipos, no a torneos.
  if (resource === 'torneos' && String(pathParts[3] || '').toLowerCase() === 'equipos') {
    return 'torneo_equipos';
  }

  return RESOURCE_TABLE_MAP[resource] || '';
};

// El body de cada request mutante se copia a auditoria.valores_nuevos (que a
// su vez se sincroniza al Google Sheet) y al webhook de Apps Script. Antes se
// copiaba tal cual: un reseteo de clave desde el panel admin dejaba la
// contraseña en texto plano en la auditoría y en el Sheet, y un comprobante
// en base64 (varios MB) se duplicaba en cada fila. Se omiten claves
// sensibles y se recortan strings enormes / data URLs.
const CLAVES_SENSIBLES_REGEX = /(password|contrasena|contraseña|clave|token|secret|codigo)/i;
const LARGO_MAXIMO_VALOR_REGISTRO = 2000;

const sanitizarValorParaRegistro = (valor, profundidad = 0) => {
  if (valor == null) return valor;
  if (typeof valor === 'string') {
    if (valor.startsWith('data:')) return `[archivo omitido: ${valor.length} caracteres]`;
    if (valor.length > LARGO_MAXIMO_VALOR_REGISTRO) {
      return `${valor.slice(0, LARGO_MAXIMO_VALOR_REGISTRO)}… [recortado: ${valor.length} caracteres]`;
    }
    return valor;
  }
  if (typeof valor !== 'object') return valor;
  if (profundidad >= 4) return '[objeto anidado omitido]';
  if (Array.isArray(valor)) {
    return valor.slice(0, 200).map((item) => sanitizarValorParaRegistro(item, profundidad + 1));
  }
  return Object.fromEntries(
    Object.entries(valor)
      .slice(0, 60)
      .map(([clave, v]) => [
        clave,
        CLAVES_SENSIBLES_REGEX.test(clave) ? '[omitido]' : sanitizarValorParaRegistro(v, profundidad + 1),
      ])
  );
};

const sanitizarBodyParaRegistro = (body) => (
  body && typeof body === 'object' && !Array.isArray(body) ? sanitizarValorParaRegistro(body) : {}
);

const registrarAuditoriaCambio = async (poolRef, req, tableName) => {
  if (!tableName) return;

  try {
    const actor = obtenerActorRequest(req);
    const registroRaw = req.params?.id || req.params?.rut || req.params?.id_partido || null;
    const registroNumerico = Number.parseInt(String(registroRaw || ''), 10);
    const cambios = Object.fromEntries(Object.entries(sanitizarBodyParaRegistro(req.body)).slice(0, 40));

    await poolRef.query(
      `INSERT INTO auditoria (
        usuario_id,
        tabla_afectada,
        tipo_accion,
        registro_id,
        valores_nuevos,
        descripcion,
        ip_usuario
      ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        Number.isFinite(Number(actor.id)) ? Number(actor.id) : null,
        tableName,
        String(req.method || '').toUpperCase(),
        Number.isFinite(registroNumerico) ? registroNumerico : null,
        JSON.stringify({
          params: req.params || {},
          changes: cambios,
          actor: {
            id: actor.id || null,
            rut: actor.rut || null,
            rol: actor.rol || null,
          },
        }),
        `Cambio ${String(req.method || '').toUpperCase()} en ${tableName}`,
        req.ip || null,
      ]
    );
  } catch (error) {
    console.error(`[AUDITORIA] No se pudo registrar cambio en ${tableName}: ${error.message}`);
  }
};

// Mismo criterio que src/utils/estadoActivo.js.
const ESTADOS_PERSONA_INACTIVOS = new Set(['inactivo', 'inactiva', 'baja', 'retirado', 'retirada', 'suspendido', 'suspendida', 'eliminado']);
const personaActiva = (fila) => !ESTADOS_PERSONA_INACTIVOS.has(String(fila?.estado || '').trim().toLowerCase());

// Después de un PUT de jugador/cuenta: guarda motivo_baja si vino y, si la
// persona pasó de activa a inactiva (o al revés), deja una fila en
// historial_estado_personas para el informe de altas y bajas. Nunca hace
// fallar el guardado principal.
const registrarCambioEstado = async (req, tipo, previo, actual) => {
  try {
    const tabla = tipo === 'jugador' ? 'jugadores' : 'cuentas';
    const clave = tipo === 'jugador' ? 'rut_jugador' : 'id';
    const motivo = typeof req.body?.motivo_baja === 'string' ? req.body.motivo_baja.trim().slice(0, 300) : null;
    if (motivo !== null) {
      await pool.query(`UPDATE ${tabla} SET motivo_baja = NULLIF($1, '') WHERE ${clave} = $2`, [motivo, actual[clave]]);
    }
    if (!previo || personaActiva(previo) === personaActiva(actual)) return;
    await pool.query(
      `INSERT INTO historial_estado_personas (tipo, identificador, nombre, rama, categoria, estado_anterior, estado_nuevo, motivo, actor_rut)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        tipo, String(actual[clave]), `${actual.nombres || ''} ${actual.apellido_paterno || ''}`.trim(),
        actual.rama || null, actual.categoria || null, previo.estado || null, actual.estado || null,
        personaActiva(actual) ? null : (motivo || null), obtenerActorRequest(req).rut || null,
      ]
    );
  } catch (error) {
    console.error(`[HISTORIAL ESTADO] ${tipo}: ${error.message}`);
  }
};

const normalizarEstadoPagoMensualidad = (estado) => {
  const raw = String(estado || '').trim().toLowerCase();
  if (['aprobado', 'aprobada', 'pagado', 'pagada', 'ok', 'completado', 'completada'].includes(raw)) {
    return 'aprobado';
  }
  if (['rechazado', 'rechazada', 'fallido', 'fallida', 'anulado', 'anulada'].includes(raw)) {
    return 'rechazado';
  }
  return 'pendiente';
};

// ========== MIDDLEWARE ==========
// DigitalOcean App Platform pone un proxy delante: sin esto req.ip es la IP
// del proxy para TODOS los usuarios y el rate limit de login (por IP) se
// volvía global para el club entero. 1 = confiar solo en el salto inmediato
// (el balanceador), no en cadenas X-Forwarded-For arbitrarias del cliente.
// Configurable con TRUST_PROXY (ej. 0 para desactivarlo en local).
const trustProxyEnv = String(process.env.TRUST_PROXY ?? '').trim();
app.set('trust proxy', trustProxyEnv === '' ? 1 : (Number.isFinite(Number(trustProxyEnv)) ? Number(trustProxyEnv) : trustProxyEnv));

const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];
const configuredFrontendUrl = normalizeEnvValue(process.env.FRONTEND_URL || '');
const allowedOrigins = new Set([...DEV_ORIGINS, ...(configuredFrontendUrl ? [configuredFrontendUrl] : [])]);

app.use(cors({
  origin: (origin, callback) => {
    // Sin header Origin (curl, health checks del propio server) o allowlisted: permitir.
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origen no permitido por CORS.'));
  },
  credentials: false,
  // Lo lee src/api/client.js para cerrar sesión cuando la cuenta debe
  // cambiar su clave (ver authenticate en security/auth.js).
  exposedHeaders: ['X-Requiere-Cambio-Clave'],
}));
// gzip de todas las respuestas (JSON sobre todo): el arranque de un admin
// bajaba ~765 KB sin comprimir (pagos 412 KB, jugadores 143 KB) y se repetía
// en el poll de 20 s. Con gzip el JSON queda en ~10-15% del tamaño.
app.use(compression());
app.disable('x-powered-by');
// Muchas rutas responden 500 con err.message (nombres de tablas/columnas,
// detalles de PostgreSQL). En producción el detalle queda solo en el log.
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    const jsonOriginal = res.json.bind(res);
    res.json = (cuerpo) => {
      if (res.statusCode >= 500 && cuerpo && typeof cuerpo === 'object' && !Array.isArray(cuerpo)) {
        return jsonOriginal({ ...cuerpo, error: 'Ocurrió un error en el servidor. Intenta de nuevo.', detail: undefined });
      }
      return jsonOriginal(cuerpo);
    };
    next();
  });
}

// 15mb: /api/pagos* acepta comprobantes de pago como base64 en el body JSON
// (PagoForm.jsx no comprime ni limita el archivo antes de enviarlo).
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ limit: '15mb', extended: true }));
// Teléfonos con la regla del club (+56 aparte, número de 9 dígitos) en toda
// alta o edición de cuentas, deportistas y staff. Ver lib/telefonoChile.js.
app.use(['/api/cuentas', '/api/jugadores', '/api/staff'], (req, res, next) => (
  ['POST', 'PUT', 'PATCH'].includes(req.method) ? normalizarTelefonosBody(req, res, next) : next()
));

app.use((req, res, next) => {
  const shouldTrack = MUTATING_METHODS.has(String(req.method || '').toUpperCase());
  if (!shouldTrack) {
    next();
    return;
  }

  const tableName = getTableFromApiRequest(req);
  if (!tableName) {
    next();
    return;
  }

  res.on('finish', () => {
    if (res.statusCode >= 400) return;

    void (async () => {
      const actor = obtenerActorRequest(req);
      await registrarAuditoriaCambio(pool, req, tableName);
      sheetsSyncManager.enqueueTable(tableName);
      sheetsSyncManager.enqueueTable('auditoria');
      sheetsWebhookSyncManager.enqueueEvent({
        table: tableName,
        action: String(req.method || '').toUpperCase(),
        path: req.path,
        params: req.params || {},
        body: sanitizarBodyParaRegistro(req.body),
        actor: {
          id: actor.id || null,
          rut: actor.rut || null,
          rol: actor.rol || null,
        },
        statusCode: res.statusCode,
        occurredAt: new Date().toISOString(),
      });
    })();
  });

  next();
});

const normalizarSlugLogo = (texto = '') => {
  return String(texto)
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
};

const logosPublicDir = path.join(__dirname, '..', 'public', 'logos');
fs.mkdirSync(logosPublicDir, { recursive: true });

app.use('/logos', express.static(logosPublicDir, {
  fallthrough: true,
  maxAge: '7d',
  setHeaders: (res, filePath) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    aplicarCabecerasArchivoSubido(res, path.extname(filePath).toLowerCase() === '.svg' ? 'image/svg+xml' : '');
  },
}));

const storageLogo = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, logosPublicDir),
  filename: (req, file, cb) => {
    const nombreBase = normalizarSlugLogo(`${req.body.tipo || 'logo'}-${req.body.nombre || 'sin-nombre'}`) || 'logo-sin-nombre';
    const extension = path.extname(file.originalname).toLowerCase() || '.png';
    cb(null, `${nombreBase}${extension}`);
  },
});

const uploadLogo = multer({
  storage: storageLogo,
  fileFilter: (_req, file, cb) => {
    const permitido = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/svg+xml'];
    if (!permitido.includes(file.mimetype)) {
      cb(new Error('Formato de logo no permitido. Usa PNG, JPG, WEBP o SVG.'));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});

// Archivos subidos por usuarios se sirven desde el mismo origen que la app:
// un SVG puede traer <script>, y abrirlo directo ejecutaba ese JS con acceso
// al localStorage (donde vive el token de sesión). nosniff evita que el
// navegador reinterprete el tipo, y el CSP sandbox desactiva scripts en SVG.
// (No se aplica sandbox a PDFs: rompe el visor de PDF de Chrome.)
const aplicarCabecerasArchivoSubido = (res, mimeType = '') => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (String(mimeType).toLowerCase().includes('svg')) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  }
};

// SVG solo para logos que sube un admin por /api/logo-assets (esa ruta exige
// admin_dashboard después de multer para cualquier tipo que no sea de
// autoservicio). Foto de perfil, comprobante y fotos de jugador las sube
// cualquier familia: ahí solo imágenes rasterizadas, y PDF para comprobantes.
const MIMES_RASTER = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const uploadLogoMemoria = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    const tipo = String(req.body?.tipo || 'logo').trim() || 'logo';
    const esRutaLogosAdmin = req.path === '/api/logo-assets' && !TIPOS_LOGO_ASSET_AUTOSERVICIO.includes(tipo) && tipo !== 'torneo';
    const permitido = [
      ...MIMES_RASTER,
      ...(esRutaLogosAdmin ? ['image/svg+xml'] : []),
      ...(req.path === '/api/logo-assets' && tipo === 'comprobante' ? ['application/pdf'] : []),
    ];
    if (!permitido.includes(file.mimetype)) {
      cb(new Error(tipo === 'comprobante'
        ? 'Formato no permitido. Usa una imagen (PNG, JPG, WEBP) o un PDF.'
        : `Formato no permitido. Usa PNG, JPG o WEBP${esRutaLogosAdmin ? ' o SVG' : ''}.`));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});

// Videos "cortos" subidos directo por el profesor (sin depender de un link de
// YouTube). Límite bajo a propósito — el pedido explícito fue que esto no
// recargue la app, así que no se acepta cualquier tamaño de archivo.
const uploadVideoMemoria = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    const permitido = ['video/mp4', 'video/webm', 'video/quicktime'];
    if (!permitido.includes(file.mimetype)) {
      cb(new Error('Formato de video no permitido. Usa MP4, WEBM o MOV.'));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 25 * 1024 * 1024 },
});

app.post('/api/assets/logos', authenticate, requireModule('admin_dashboard'), uploadLogo.single('archivo'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Debes seleccionar un archivo de logo.' });
    return;
  }

  res.json({
    nombre: req.body.nombre || '',
    tipo: req.body.tipo || 'logo',
    archivo: req.file.filename,
    url: `/logos/${req.file.filename}`,
  });
});

app.get('/api/assets/logos/list', (req, res) => {
  try {
    if (!fs.existsSync(logosPublicDir)) {
      return res.json({ logos: [] });
    }
    const files = fs.readdirSync(logosPublicDir)
      .filter((name) => /\.(png|jpg|jpeg|webp|svg)$/i.test(name))
      .map((name) => ({
        filename: name,
        url: `/logos/${name}`,
        nombre: name.replace(/\.[^.]+$/, '').replace(/-/g, ' '),
      }));
    return res.json({ logos: files });
  } catch (error) {
    console.error('[GET /api/assets/logos/list]', error);
    return res.status(500).json({ error: error.message });
  }
});

app.delete('/api/assets/logos/:filename', authenticate, requireModule('admin_dashboard'), (req, res) => {
  try {
    const rawFilename = decodeURIComponent(String(req.params.filename || '')).trim();
    const safeFilename = path.basename(rawFilename);

    if (!safeFilename || safeFilename !== rawFilename || !/\.(png|jpg|jpeg|webp|svg)$/i.test(safeFilename)) {
      res.status(400).json({ error: 'Nombre de archivo inválido para borrar logo.' });
      return;
    }

    const filePath = path.join(logosPublicDir, safeFilename);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'El logo indicado no existe en la carpeta de activos.' });
      return;
    }

    fs.unlinkSync(filePath);
    res.json({ ok: true, filename: safeFilename });
  } catch (error) {
    console.error('[DELETE /api/assets/logos/:filename]', error);
    res.status(500).json({ error: error.message || 'No se pudo borrar el logo.' });
  }
});

// ========== DATABASE POOL ==========
const rawDatabaseUrl = String(process.env.DATABASE_URL || '');
const safeDatabaseUrl = rawDatabaseUrl.includes('sslmode=require')
  ? rawDatabaseUrl.replace('sslmode=require', 'sslmode=no-verify')
  : rawDatabaseUrl;

const shouldUseSsl =
  String(process.env.NODE_ENV || '').toLowerCase() === 'production' ||
  rawDatabaseUrl.includes('ondigitalocean.com') ||
  rawDatabaseUrl.includes('sslmode=require') ||
  rawDatabaseUrl.includes('sslmode=no-verify');

const pool = new Pool({
  connectionString: safeDatabaseUrl,
  ssl: shouldUseSsl ? { rejectUnauthorized: false } : false
});

pool.on('error', (err) => {
  console.error('Error en pool:', err);
});

setPool(pool);

const sheetsSyncManager = createSheetsSyncManager({
  pool,
  logger: console,
});

const sheetsWebhookSyncManager = createSheetsWebhookSyncManager({
  logger: console,
});

const normalizarRut = (rut = '') => {
  return String(rut).replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
};

const validarRutChileno = (rut = '') => {
  const limpio = normalizarRut(rut);
  if (!/^\d{7,8}[0-9K]$/.test(limpio)) return false;

  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);

  let suma = 0;
  let multiplo = 2;

  for (let i = cuerpo.length - 1; i >= 0; i -= 1) {
    suma += Number(cuerpo[i]) * multiplo;
    multiplo = multiplo === 7 ? 2 : multiplo + 1;
  }

  const resto = 11 - (suma % 11);
  const dvEsperado = resto === 11 ? '0' : resto === 10 ? 'K' : String(resto);

  return dv === dvEsperado;
};

const formatearRut = (rut = '') => {
  const limpio = normalizarRut(rut);
  if (limpio.length < 2) return limpio;
  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);
  return `${cuerpo}-${dv}`;
};

const omitPassword = (cuenta = {}) => {
  const resto = { ...cuenta };
  delete resto.password;
  return resto;
};

const construirCorreoPlaceholderDesdeRut = (rutNormalizado = '') => {
  const limpio = String(rutNormalizado || '').trim().toLowerCase();
  return `${limpio || 'sin-rut'}@actualizar.local`;
};

const obtenerCuentaPorRutNormalizado = async (rutNormalizado) => {
  const columnasCuentas = await obtenerColumnasTabla('cuentas');
  const col = (nombre, castSql = 'text') => (
    columnasCuentas.has(nombre)
      ? nombre
      : `NULL::${castSql} AS ${nombre}`
  );

  const result = await pool.query(
    `SELECT
      ${col('id', 'int')},
      ${col('correo')},
      ${col('rut')},
      ${col('password')},
      ${col('nombres')},
      ${col('apellido_paterno')},
      ${col('rol')},
      ${col('perfil_principal')},
      ${col('estado')},
      ${col('forzar_clave', 'boolean')},
      ${col('foto_perfil_url')},
      ${col('requiere_foto_perfil', 'boolean')},
      ${col('consentimiento_version')}
     FROM cuentas
     WHERE UPPER(REPLACE(REPLACE(COALESCE(rut, ''), '.', ''), '-', '')) = $1
     LIMIT 1`,
    [rutNormalizado]
  );

  return result.rows[0] || null;
};

const provisionarCuentaJugadorSiCorresponde = async ({ rutNormalizado, password }) => {
  if (String(password || '') !== '12345') return null;
  const passwordHashDefault = await hashPassword('12345');

  const jugadorRes = await pool.query(
    `SELECT rut_jugador, nombres, apellido_paterno, estado
     FROM jugadores
     WHERE UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1
     LIMIT 1`,
    [rutNormalizado]
  );

  if (jugadorRes.rows.length === 0) return null;

  const jugador = jugadorRes.rows[0];
  const estadoJugador = String(jugador.estado || 'ACTIVO').toUpperCase();
  if (estadoJugador === 'BAJA') return null;

  const rutFormateado = formatearRut(jugador.rut_jugador || rutNormalizado);
  const correoPlaceholder = construirCorreoPlaceholderDesdeRut(rutNormalizado);

  const columnasCuentas = await obtenerColumnasTabla('cuentas');
  const requiereFotoExiste = columnasCuentas.has('requiere_foto_perfil');

  const existente = await obtenerCuentaPorRutNormalizado(rutNormalizado);
  if (existente?.id) {
    await pool.query(
      `UPDATE cuentas
       SET nombres = COALESCE(NULLIF(nombres, ''), $1),
           apellido_paterno = COALESCE(NULLIF(apellido_paterno, ''), $2),
           rol = COALESCE(rol, 'jugador'),
           perfil_principal = COALESCE(perfil_principal, 'jugador'),
           estado = COALESCE(estado, 'activo'),
           password = CASE WHEN COALESCE(NULLIF(password, ''), '') = '' THEN $4 ELSE password END,
           forzar_clave = CASE WHEN COALESCE(NULLIF(password, ''), '') = '' THEN true ELSE COALESCE(forzar_clave, false) END,
           updated_at = NOW()
       WHERE id = $3`,
      [jugador.nombres || null, jugador.apellido_paterno || null, existente.id, passwordHashDefault]
    );
    return await obtenerCuentaPorRutNormalizado(rutNormalizado);
  }

  if (requiereFotoExiste) {
    await pool.query(
      `INSERT INTO cuentas (
        correo, rut, password, nombres, apellido_paterno, rol, perfil_principal, estado, forzar_clave, requiere_foto_perfil
      ) VALUES (
        $1, $2, $3, $4, $5, 'jugador', 'jugador', 'activo', true, false
      )`,
      [correoPlaceholder, rutFormateado, passwordHashDefault, jugador.nombres || null, jugador.apellido_paterno || null]
    );
  } else {
    await pool.query(
      `INSERT INTO cuentas (
        correo, rut, password, nombres, apellido_paterno, rol, perfil_principal, estado, forzar_clave
      ) VALUES (
        $1, $2, $3, $4, $5, 'jugador', 'jugador', 'activo', true
      )`,
      [correoPlaceholder, rutFormateado, passwordHashDefault, jugador.nombres || null, jugador.apellido_paterno || null]
    );
  }

  return await obtenerCuentaPorRutNormalizado(rutNormalizado);
};

const columnasTablaCache = new Map();

const obtenerColumnasTabla = async (tabla) => {
  if (columnasTablaCache.has(tabla)) {
    return columnasTablaCache.get(tabla);
  }

  const resultado = await pool.query(
    `SELECT column_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [tabla]
  );

  const columnas = new Set(resultado.rows.map((fila) => fila.column_name));
  columnasTablaCache.set(tabla, columnas);
  return columnas;
};

const camposObligatoriosCuenta = [
  'correo',
  'rut',
  'nombres',
  'apellido_paterno',
  'telefono',
  'direccion',
  'comuna',
  'rol'
];

const detectarCamposFaltantesCuenta = (cuenta) => {
  const faltantes = [];
  for (const campo of camposObligatoriosCuenta) {
    const valor = cuenta[campo];
    if (valor == null || String(valor).trim() === '') {
      faltantes.push(campo);
    }
  }

  const correo = String(cuenta.correo || '').toLowerCase();
  if (correo.endsWith('@actualizar.local')) {
    faltantes.push('correo');
  }

  const rut = String(cuenta.rut || '').toUpperCase();
  if (rut.startsWith('PENDIENTE-RUT-')) {
    faltantes.push('rut');
  }

  if (cuenta.rut && !validarRutChileno(cuenta.rut)) {
    faltantes.push('rut_valido');
  }

  return faltantes;
};

const extractSheetId = (input = '') => {
  const trimmed = String(input || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return match ? match[1] : trimmed;
};

const normalizarRutComparacion = (rut = '') => {
  return String(rut || '').replace(/\./g, '').replace(/-/g, '').trim().toUpperCase();
};

const obtenerConflictosRutJugadoresSheet = async () => {
  const sheetId = extractSheetId(process.env.GOOGLE_SHEET_ID || '');
  if (!sheetId) {
    throw new Error('Falta GOOGLE_SHEET_ID para auditar conflictos de RUT en jugadores.');
  }

  // Misma lectura que la importación: cuenta de servicio si está configurada
  // (Sheet privado), CSV público solo como respaldo.
  const rows = await fetchSheetRows(sheetId, 'JUGADORES');

  const grupos = new Map();
  rows.forEach((row, index) => {
    const rutRaw = row.rut_jugador || row.RUT_JUGADOR || '';
    const rutNormalizado = normalizarRutComparacion(rutRaw);
    if (!rutNormalizado) return;

    if (!grupos.has(rutNormalizado)) {
      grupos.set(rutNormalizado, {
        rut: String(rutRaw || '').trim(),
        rutNormalizado,
        totalFilas: 0,
        filas: [],
      });
    }

    const grupo = grupos.get(rutNormalizado);
    grupo.totalFilas += 1;
    grupo.filas.push({
      filaSheet: index + 2,
      rut_jugador: String(rutRaw || '').trim(),
      nombres: String(row.nombres || row.NOMBRES || '').trim(),
      apellido_paterno: String(row.apellido_paterno || row.APELLIDO_PATERNO || '').trim(),
      apellido_materno: String(row.apellido_materno || row.APELLIDO_MATERNO || '').trim(),
      correo_apoderado: String(row.correo_apoderado || row.CORREO_APODERADO || '').trim(),
      rama: String(row.rama || row.RAMA || '').trim(),
      categoria: String(row.categoria || row.CATEGORIA || '').trim(),
      estado: String(row.estado || row.ESTADO || '').trim(),
    });
  });

  const conflictos = [];
  const rutsConflicto = [...grupos.entries()]
    .filter(([, grupo]) => grupo.totalFilas > 1)
    .map(([rut]) => rut);

  for (const rutNormalizado of rutsConflicto) {
    const grupo = grupos.get(rutNormalizado);
    const jugadorDbRes = await pool.query(
      `SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria, correo_apoderado, estado, updated_at
       FROM jugadores
       WHERE UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1
       LIMIT 1`,
      [rutNormalizado]
    );

    const jugadorActual = jugadorDbRes.rows[0] || null;
    conflictos.push({
      rut: grupo.rut,
      rutNormalizado: grupo.rutNormalizado,
      totalFilas: grupo.totalFilas,
      jugadorActual,
      filas: grupo.filas,
    });
  }

  return {
    sheetId,
    totalFilas: rows.length,
    totalConflictos: conflictos.length,
    conflictos,
  };
};

const obtenerResumenCalidadDatos = async () => {
  const jugadoresMissingRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM jugadores
     WHERE COALESCE(TRIM(nombres), '') = ''
        OR COALESCE(TRIM(rut_jugador), '') = ''
        OR COALESCE(TRIM(rama), '') = ''
        OR COALESCE(TRIM(categoria), '') = ''`
  );

  const jugadoresRutFormatoRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM jugadores
     WHERE COALESCE(rut_jugador, '') <> ''
       AND NOT (UPPER(REPLACE(REPLACE(rut_jugador, '.', ''), '-', '')) ~ '^[0-9]{7,8}[0-9K]$')`
  );

  const jugadoresSinCuentaRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM jugadores j
     LEFT JOIN cuentas c ON LOWER(COALESCE(j.correo_apoderado, '')) = LOWER(COALESCE(c.correo, ''))
     WHERE COALESCE(TRIM(j.correo_apoderado), '') <> ''
       AND c.id IS NULL`
  );

  const pagosSinRutRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM pagos_mensualidades
     WHERE COALESCE(TRIM(rut_jugador), '') = ''
       AND COALESCE(TRIM(rut_pagos), '') = ''`
  );

  const pagosSinMesesRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM pagos_mensualidades
     WHERE COALESCE(TRIM(meses_correspondientes), '') = ''`
  );

  return {
    jugadores: {
      faltantesClave: jugadoresMissingRes.rows[0]?.total || 0,
      rutFormatoInvalido: jugadoresRutFormatoRes.rows[0]?.total || 0,
      correoApoderadoSinCuenta: jugadoresSinCuentaRes.rows[0]?.total || 0,
    },
    pagosMensualidades: {
      sinRutJugador: pagosSinRutRes.rows[0]?.total || 0,
      sinMeses: pagosSinMesesRes.rows[0]?.total || 0,
    },
  };
};

const obtenerDetalleCalidadDatos = async () => {
  const cuentasRes = await pool.query(
    `SELECT *
     FROM cuentas
     ORDER BY updated_at DESC`
  );

  const cuentasIncompletas = cuentasRes.rows
    .map((cuenta) => {
      const camposFaltantes = detectarCamposFaltantesCuenta(cuenta);
      return {
        id: cuenta.id,
        correo: cuenta.correo || '',
        rut: cuenta.rut ? formatearRut(cuenta.rut) : '',
        nombres: cuenta.nombres || '',
        apellido_paterno: cuenta.apellido_paterno || '',
        rol: cuenta.rol || '',
        campos_faltantes: camposFaltantes,
        updated_at: cuenta.updated_at,
      };
    })
    .filter((cuenta) => cuenta.campos_faltantes.length > 0);

  const jugadoresIncompletosCountRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM jugadores
     WHERE COALESCE(TRIM(nombres), '') = ''
        OR COALESCE(TRIM(rut_jugador), '') = ''
        OR COALESCE(TRIM(rama), '') = ''
        OR COALESCE(TRIM(categoria), '') = ''
        OR NOT (UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) ~ '^[0-9]{7,8}[0-9K]$')`
  );

  const jugadoresIncompletosRes = await pool.query(
    `SELECT
       rut_jugador,
       nombres,
       apellido_paterno,
       rama,
       categoria,
       correo_apoderado,
       updated_at,
       CASE
         WHEN COALESCE(rut_jugador, '') = '' THEN TRUE
         WHEN NOT (UPPER(REPLACE(REPLACE(rut_jugador, '.', ''), '-', '')) ~ '^[0-9]{7,8}[0-9K]$') THEN TRUE
         ELSE FALSE
       END AS rut_invalido
     FROM jugadores
     WHERE COALESCE(TRIM(nombres), '') = ''
        OR COALESCE(TRIM(rut_jugador), '') = ''
        OR COALESCE(TRIM(rama), '') = ''
        OR COALESCE(TRIM(categoria), '') = ''
        OR NOT (UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) ~ '^[0-9]{7,8}[0-9K]$')
     ORDER BY updated_at DESC NULLS LAST
     LIMIT 200`
  );

  const jugadoresIncompletos = jugadoresIncompletosRes.rows.map((jugador) => {
    const campos = [];
    if (!String(jugador.nombres || '').trim()) campos.push('nombres');
    if (!String(jugador.rut_jugador || '').trim()) campos.push('rut_jugador');
    if (jugador.rut_invalido) campos.push('rut_valido');
    if (!String(jugador.rama || '').trim()) campos.push('rama');
    if (!String(jugador.categoria || '').trim()) campos.push('categoria');

    return {
      rut_jugador: jugador.rut_jugador || '',
      nombres: jugador.nombres || '',
      apellido_paterno: jugador.apellido_paterno || '',
      rama: jugador.rama || '',
      categoria: jugador.categoria || '',
      correo_apoderado: jugador.correo_apoderado || '',
      campos_faltantes: campos,
      updated_at: jugador.updated_at,
    };
  });

  const pagosConCorreccionRes = await pool.query(
    `SELECT COUNT(*)::INT AS total
     FROM pagos_mensualidades
     WHERE LOWER(COALESCE(estado_pago, '')) = 'pendiente'
       AND (
         LOWER(COALESCE(notas_tesoreria, '')) LIKE '%correccion requerida%'
         OR (COALESCE(TRIM(rut_jugador), '') = '' AND COALESCE(TRIM(rut_pagos), '') = '')
         OR COALESCE(TRIM(meses_correspondientes), '') = ''
       )`
  );

  const pagosConCorreccionListRes = await pool.query(
    `SELECT
       id,
       rut_jugador,
       correo_apoderado,
       meses_correspondientes,
       monto_total_pagado,
       estado_pago,
       notas_tesoreria,
       fecha_registro,
       updated_at
     FROM pagos_mensualidades
     WHERE LOWER(COALESCE(estado_pago, '')) = 'pendiente'
       AND (
         LOWER(COALESCE(notas_tesoreria, '')) LIKE '%correccion requerida%'
         OR (COALESCE(TRIM(rut_jugador), '') = '' AND COALESCE(TRIM(rut_pagos), '') = '')
         OR COALESCE(TRIM(meses_correspondientes), '') = ''
       )
     ORDER BY fecha_registro DESC NULLS LAST, id DESC
     LIMIT 300`
  );

    const pagosConCorreccion = pagosConCorreccionListRes.rows.map((pago) => ({
    id: pago.id,
    rut_jugador: pago.rut_jugador || '',
    correo_apoderado: pago.correo_apoderado || '',
    meses_correspondientes: pago.meses_correspondientes || '',
    monto_total_pagado: Number(pago.monto_total_pagado || 0),
    estado_pago: pago.estado_pago || 'pendiente',
    notas_tesoreria: pago.notas_tesoreria || '',
    fecha_registro: pago.fecha_registro,
    updated_at: pago.updated_at,
  }));

  return {
    totals: {
      cuentasIncompletas: cuentasIncompletas.length,
      jugadoresIncompletos: jugadoresIncompletosCountRes.rows[0]?.total || 0,
      pagosConCorreccion: pagosConCorreccionRes.rows[0]?.total || 0,
    },
    cuentasIncompletas: cuentasIncompletas.slice(0, 200),
    jugadoresIncompletos,
    pagosConCorreccion,
  };
};

const ensureSuperAdminAccount = async () => {
  const enabled = String(process.env.AUTO_BOOTSTRAP_SUPER_ADMIN || '').toLowerCase() === 'true';
  if (!enabled) return;

  const email = process.env.SUPER_ADMIN_EMAIL;
  const rut = process.env.SUPER_ADMIN_RUT;
  const password = process.env.SUPER_ADMIN_PASSWORD;
  const nombres = process.env.SUPER_ADMIN_NOMBRES || 'Super';
  const apellido = process.env.SUPER_ADMIN_APELLIDO || 'Admin';

  if (!email || !rut || !password) {
    console.warn('⚠️ AUTO_BOOTSTRAP_SUPER_ADMIN activo pero faltan variables SUPER_ADMIN_EMAIL/RUT/PASSWORD');
    return;
  }

  if (!validarRutChileno(rut)) {
    console.warn('⚠️ SUPER_ADMIN_RUT inválido, no se creó cuenta super admin');
    return;
  }

  const rutFmt = formatearRut(rut);
  const passwordHash = await hashPassword(password);

  await pool.query(
    `INSERT INTO cuentas (
      correo, rut, password, nombres, apellido_paterno, rol, estado,
      es_socio, forzar_clave, autorizacion_imagen
    ) VALUES ($1,$2,$3,$4,$5,'super_admin','activo',false,false,true)
    ON CONFLICT (correo)
    DO UPDATE SET
      rut = EXCLUDED.rut,
      password = EXCLUDED.password,
      nombres = EXCLUDED.nombres,
      apellido_paterno = EXCLUDED.apellido_paterno,
      rol = 'super_admin',
      estado = 'activo',
      updated_at = NOW()`,
    [email, rutFmt, passwordHash, nombres, apellido]
  );

  console.log(`🔐 Super admin asegurado: ${email} (${rutFmt})`);
};

// Diseño de marco cosmético de la tarjeta coleccionable, elegido libremente
// por el jugador/apoderado — independiente de la rareza por nivel (que sigue
// reflejando progresión). No es un campo administrativo: no va en
// CAMPOS_JUGADOR_SOLO_ADMIN, así que el apoderado dueño ya puede guardarlo
// a través del PUT /api/jugadores/:rut existente.
const ensureJugadoresExtendedColumns = async () => {
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS diseno_marco VARCHAR(20) DEFAULT 'clasico'`);
  console.log('🎴 Columna diseno_marco de jugadores verificada');

  // Distinto de beca: beca es un % de rebaja, exento_mensualidad es "no paga
  // nada" (ej. hijo de staff) sin necesidad de usar el mecanismo de beca.
  // Igual que valor_mensualidad vacío no significa $0 (ver
  // calcularCuotaDeportistas en el frontend), esto da una forma explícita de
  // marcarlo en vez de dejar la celda de mensualidad en blanco.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS exento_mensualidad BOOLEAN DEFAULT false`);
  console.log('🎓 Columna exento_mensualidad de jugadores verificada');

  // Hijo/pupilo de socio: tarifa rebajada ($15.000; 2 hijos $12.000 c/u)
  // aunque la ficha no esté vinculada a la cuenta del apoderado (la mayoría
  // de las fichas no lo están). Viene de "¿Es Socio Activo?" de la planilla.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS apoderado_socio BOOLEAN DEFAULT false`);
  console.log('🤝 Columna apoderado_socio de jugadores verificada');

  // Hermanos sin apoderado todavía: el admin los agrupa desde la ficha
  // (Apoderado y hermanos) y la tarifa de hermanos los cuenta juntos.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS grupo_familiar TEXT`);

  // Motivo de baja (interno) e historial de activaciones/desactivaciones
  // (Usuarios y Cuentas → Altas y bajas). Ver registrarCambioEstado.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS motivo_baja TEXT`);
  await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS motivo_baja TEXT`);
  // Teléfonos ya guardados: misma regla que las escrituras nuevas (había
  // fichas con el +56 duplicado). Idempotente: solo toca lo que cambia.
  try {
    let corregidos = 0;
    const TABLAS_TELEFONO = [
      ['cuentas', 'id', ['telefono', 'num_segundo_contacto']],
      ['jugadores', 'rut_jugador', ['num_emergencia']],
      ['staff', 'id_staff', ['telefono']],
    ];
    for (const [tabla, clave, campos] of TABLAS_TELEFONO) {
      // Consulta directa (no obtenerColumnasTabla): su caché quedaría fija antes de otros ALTER del arranque.
      const existentes = new Set((await pool.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [tabla]
      )).rows.map((r) => r.column_name));
      const cols = campos.filter((c) => existentes.has(c));
      if (!cols.length || !existentes.has(clave)) continue;
      const { rows } = await pool.query(`SELECT ${clave}, ${cols.join(', ')} FROM ${tabla}`);
      for (const fila of rows) {
        const cambios = cols.filter((c) => typeof fila[c] === 'string' && fila[c] !== normalizarTelefonoChile(fila[c]));
        if (!cambios.length) continue;
        await pool.query(
          `UPDATE ${tabla} SET ${cambios.map((c, i) => `${c} = $${i + 1}`).join(', ')} WHERE ${clave} = $${cambios.length + 1}`,
          [...cambios.map((c) => normalizarTelefonoChile(fila[c])), fila[clave]]
        );
        corregidos += 1;
      }
    }
    const prefijos = await pool.query(`UPDATE cuentas SET prefijo_tel = '+56' WHERE COALESCE(TRIM(prefijo_tel), '') <> '+56'`);
    console.log(`📞 Teléfonos normalizados: ${corregidos} fichas, ${prefijos.rowCount} prefijos`);
  } catch (error) {
    console.error('[TELEFONOS] No se pudieron normalizar:', error.message);
  }

  // Rama en una sola forma (MASCULINA/FEMENINA/MIXTA): el Sheet y los
  // formularios la traían en mayúsculas y minúsculas mezcladas, y algunos
  // filtros las trataban como ramas distintas. Las escrituras nuevas ya
  // llegan normalizadas (lib/categoriaPorEdad.js).
  await pool.query(`UPDATE jugadores SET rama = UPPER(TRIM(rama)) WHERE rama IS NOT NULL AND rama <> UPPER(TRIM(rama))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS historial_estado_personas (
      id SERIAL PRIMARY KEY,
      fecha TIMESTAMPTZ DEFAULT NOW(),
      tipo TEXT NOT NULL,
      identificador TEXT NOT NULL,
      nombre TEXT,
      rama TEXT,
      categoria TEXT,
      estado_anterior TEXT,
      estado_nuevo TEXT,
      motivo TEXT,
      actor_rut TEXT
    )`);

  // Errores de la app reportados por los navegadores (pantalla "Algo salió
  // mal" y errores no controlados): Panel → Sistema → Errores recientes.
  await pool.query(`CREATE TABLE IF NOT EXISTS errores_app (
      id SERIAL PRIMARY KEY,
      creado_en TIMESTAMPTZ DEFAULT NOW(),
      ultimo_en TIMESTAMPTZ DEFAULT NOW(),
      veces INTEGER DEFAULT 1,
      rut TEXT,
      rol TEXT,
      pantalla TEXT,
      mensaje TEXT,
      detalle TEXT,
      url TEXT,
      navegador TEXT
    )`);

  // foto_jugador es la foto de perfil "oficial" del deportista, usada en
  // varias pantallas (avatar del header, Tesoreria, Tarjeta Oficial CCF).
  // foto_tarjeta_coleccion es una foto DISTINTA, solo para la tarjeta
  // coleccionable con marco metalico — el jugador pidio explicitamente que
  // subir una no cambiara la otra.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS foto_tarjeta_coleccion TEXT`);
  console.log('🃏 Columna foto_tarjeta_coleccion de jugadores verificada');

  // Vigencia de la beca actual (espejo rápido de la última fila de
  // beca_historial, ver ensureBecaHistorialTable) — sin esto no había forma
  // de saber desde cuándo corre una beca ni de alertar que está por vencer,
  // solo existía el % pelado en jugadores.beca.
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS beca_fecha_inicio DATE`);
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS beca_fecha_fin DATE`);
  await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS beca_motivo VARCHAR(100)`);
  console.log('🎓 Columnas de vigencia de beca (beca_fecha_inicio/fin/motivo) verificadas');
};

// Historial completo de cada ajuste de beca (no solo la revisión mensual de
// beca_revisiones): cada vez que se otorga/cambia una beca queda una fila
// permanente acá con quién, cuándo, y el período que cubre — "para tener
// siempre la claridad" de qué pasó con la beca de un jugador en el tiempo.
const ensureBecaHistorialTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS beca_historial (
      id SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) NOT NULL,
      porcentaje NUMERIC(5,2) NOT NULL,
      motivo VARCHAR(100),
      fecha_inicio DATE NOT NULL,
      fecha_fin DATE,
      creado_por VARCHAR(20),
      creado_en TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_beca_historial_rut ON beca_historial(rut_jugador)`);
  console.log('🎓 Tabla beca_historial verificada');
};

// beca empezó como BOOLEAN (sí/no) pero el club maneja porcentajes de rebaja
// (hasta 100%) — se migra una sola vez a NUMERIC. El USING solo tiene sentido
// mientras la columna sigue siendo boolean, así que se guarda contra
// information_schema para no re-ejecutarlo (y romper) en bootes siguientes.
const ensureJugadoresBecaNumerica = async () => {
  const tipoActual = await pool.query(
    `SELECT data_type FROM information_schema.columns WHERE table_name = 'jugadores' AND column_name = 'beca'`
  );
  if (tipoActual.rows[0]?.data_type === 'boolean') {
    // El DEFAULT false debe sacarse antes del cambio de tipo: Postgres intenta
    // convertir el default existente al tipo nuevo automáticamente y "false"
    // no es un literal numeric válido.
    await pool.query(`ALTER TABLE jugadores ALTER COLUMN beca DROP DEFAULT`);
    await pool.query(
      `ALTER TABLE jugadores ALTER COLUMN beca TYPE NUMERIC(5,2)
       USING (CASE WHEN beca = true THEN 100 WHEN beca = false THEN 0 ELSE NULL END)`
    );
    console.log('🎓 Columna beca migrada de booleano a porcentaje (NUMERIC)');
  }
  await pool.query(`ALTER TABLE jugadores ALTER COLUMN beca SET DEFAULT 0`);
};

// Trazabilidad mensual de revisión de becas: una fila por jugador becado por
// mes confirma que el admin/superadmin designado validó que la beca sigue
// vigente ese mes. Ausencia de fila para el mes actual = pendiente de revisar.
// Limpieza idempotente de filas de auditoría escritas antes de
// sanitizarBodyParaRegistro: quita contraseñas en texto plano y comprobantes
// en base64 de valores_nuevos.changes. Corre en cada arranque pero solo toca
// filas que todavía tienen esos datos (el WHERE las filtra), así que tras la
// primera vez no modifica nada. El Sheet se reescribe completo en el
// siguiente sync, así que también queda limpio.
const limpiarAuditoriaSensible = async () => {
  const clavesSensibles = ['password', 'password_jugador', 'currentPassword', 'newPassword'];
  const conClaves = await pool.query(
    `UPDATE auditoria
     SET valores_nuevos = jsonb_set(
       valores_nuevos::jsonb,
       '{changes}',
       (valores_nuevos::jsonb -> 'changes') - $1::text[]
     )::json
     WHERE jsonb_typeof(valores_nuevos::jsonb -> 'changes') = 'object'
       AND (valores_nuevos::jsonb -> 'changes') ?| $1::text[]`,
    [clavesSensibles]
  );
  const conArchivos = await pool.query(
    `UPDATE auditoria
     SET valores_nuevos = jsonb_set(
       valores_nuevos::jsonb,
       '{changes,comprobante_url}',
       '"[archivo omitido]"'::jsonb
     )::json
     WHERE jsonb_typeof(valores_nuevos::jsonb -> 'changes') = 'object'
       AND (valores_nuevos::jsonb -> 'changes' ->> 'comprobante_url') LIKE 'data:%'`
  );
  const total = (conClaves.rowCount || 0) + (conArchivos.rowCount || 0);
  if (total > 0) {
    console.log(`🧹 Auditoría: ${conClaves.rowCount} filas sin contraseñas, ${conArchivos.rowCount} sin comprobantes base64.`);
    sheetsSyncManager.enqueueTable('auditoria');
  }
};

// Cuentas legadas guardaban la contraseña en texto plano; verifyPassword solo
// la re-hasheaba cuando la persona volvía a iniciar sesión, así que las que no
// entraban hace tiempo seguían en claro en la BD (y en la pestaña CUENTAS del
// Sheet, que llegó a estar compartido públicamente). Se hashean todas al
// arrancar y se activa forzar_clave: esa clave ya estuvo expuesta, así que en
// el próximo ingreso deben elegir una nueva. Idempotente: tras la primera
// vez ninguna fila cumple el WHERE.
const hashearClavesEnTextoPlano = async () => {
  const pendientes = await pool.query(
    `SELECT id, password FROM cuentas
     WHERE COALESCE(password, '') <> '' AND password !~ '^\\$2[aby]\\$'`
  );
  for (const fila of pendientes.rows) {
    const hash = await hashPassword(fila.password);
    await pool.query(
      `UPDATE cuentas SET password = $1, forzar_clave = true, updated_at = NOW()
       WHERE id = $2 AND password = $3`,
      [hash, fila.id, fila.password]
    );
  }
  if (pendientes.rows.length > 0) {
    console.log(`🔐 ${pendientes.rows.length} contraseñas en texto plano convertidas a hash (forzar_clave activado).`);
    sheetsSyncManager.enqueueTable('cuentas');
  }
};

const ensureBecaRevisionesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS beca_revisiones (
      id SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) NOT NULL,
      mes VARCHAR(7) NOT NULL,
      porcentaje NUMERIC(5,2) NOT NULL,
      revisado_por VARCHAR(20),
      revisado_en TIMESTAMP DEFAULT NOW(),
      UNIQUE(rut_jugador, mes)
    )
  `);
  console.log('🎓 Tabla beca_revisiones verificada');
};

const ensureCuentasExtendedColumns = async () => {
  const ddl = [
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS perfil_principal VARCHAR(50) DEFAULT 'apoderado'`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS cargo_directiva VARCHAR(50)`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS socio_admin BOOLEAN DEFAULT false`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS aprobado_superadmin BOOLEAN DEFAULT false`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS acceso_nivel VARCHAR(30) DEFAULT 'estandar'`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS utm_valor_referencia DECIMAL(12,2)`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS monto_mensual_base DECIMAL(12,2)`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS monto_mensual_override DECIMAL(12,2)`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS condiciones_pago TEXT`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS fecha_corte_utm DATE`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS permisos_override JSONB DEFAULT '{}'::jsonb`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS requiere_foto_perfil BOOLEAN DEFAULT false`,
    // Categorías a cargo de un staff ([] = todas). Solo las asigna un admin.
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS categorias_asignadas JSONB DEFAULT '[]'::jsonb`,
    // Ramas a cargo del staff ([] = todas): se combina con categorias_asignadas.
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS ramas_asignadas JSONB DEFAULT '[]'::jsonb`,
    // Cuota personalizada por mes de un deportista: {"2026-03": 10000, ...};
    // los meses que no están usan la cuota normal (ver src/utils/beca.js).
    `ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS cuotas_por_mes JSONB DEFAULT '{}'::jsonb`,
    // Nivel de entrenador oficial (texto libre, ej. "Nivel 2 FEB"): ficha del Muro.
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS nivel_entrenador TEXT`,
    // Cuentas de una misma familia (ej. ambos padres): ven y pagan a los
    // pupilos de la otra y Tesorería las muestra en una sola fila.
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS grupo_familiar TEXT`,
    // Bloqueo por cuenta tras 3 claves incorrectas (ver registrarFalloClave).
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS intentos_fallidos INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS ultimo_fallo_clave TIMESTAMPTZ`,
    `ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS bloqueado_hasta TIMESTAMPTZ`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }
  console.log('🧩 Columnas extendidas de cuentas verificadas');

  // Una cuenta nueva sin perfil indicado es de un apoderado: el default
  // 'jugador' de rol (con perfil_principal 'apoderado') dejaba las dos columnas
  // distintas y el servidor le negaba los pagos de sus pupilos.
  await pool.query(`ALTER TABLE cuentas ALTER COLUMN rol SET DEFAULT 'apoderado'`);
  // Cuentas que ya quedaron así y no son de un deportista: rol = su perfil.
  const alineadas = await pool.query(
    `UPDATE cuentas c SET rol = LOWER(TRIM(c.perfil_principal)), updated_at = NOW()
     WHERE (c.rol IS NULL OR LOWER(TRIM(c.rol)) IN ('', 'jugador', 'deportista'))
       AND LOWER(TRIM(COALESCE(c.perfil_principal, ''))) IN ('apoderado', 'socio', 'socio_apoderado', 'directiva')
       AND NOT EXISTS (
         SELECT 1 FROM jugadores j
         WHERE REPLACE(REPLACE(UPPER(j.rut_jugador), '.', ''), '-', '') = REPLACE(REPLACE(UPPER(c.rut), '.', ''), '-', '')
       )
     RETURNING c.id`
  );
  if (alineadas.rowCount) console.log(`🧩 Cuentas con rol "jugador" y perfil de familia alineadas: ${alineadas.rowCount}`);
};

// El post que anuncia una citación en el Muro (comunicaciones) solo vivía en
// el estado local del navegador que la creaba: un apoderado en otra sesión
// nunca llegaba a ver la tarjeta de confirmar/rechazar. Estas columnas le dan
// persistencia real al vínculo comunicación ↔ citación.
const ensureComunicacionesExtendedColumns = async () => {
  const ddl = [
    // Sin FK: ensureCitacionesTables/ensureComunicacionesExtendedColumns corren
    // en paralelo en el arranque (no están encadenadas), así que una referencia
    // a citaciones(id) podría fallar por orden de ejecución.
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS citacion_id INTEGER`,
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS convocatoria_ruts JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS convocatoria_alertas_morosidad JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS responsable_nombre VARCHAR(255)`,
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS responsable_rol VARCHAR(50)`,
    // Material de Academia llegaba a todos sin distinción de rama/categoría.
    // Este arreglo guarda a qué categoría(s) específicas va dirigido un
    // material (independiente del campo "categoria" singular ya usado por
    // otras comunicaciones); vacío = visible para todas (comportamiento igual al anterior).
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS categorias_objetivo JSONB DEFAULT '[]'::jsonb`,
    // creado_por: RUT de quien publicó, seteado por el servidor (nunca por el
    // cliente) — habilita el panel "Mis Publicaciones" de Academia y el
    // chequeo de dueño en PUT/DELETE.
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS creado_por VARCHAR(255)`,
    // academia_video_id: enlaza la comunicación autogenerada al subir un
    // video con su fila real en academia_videos (sin FK, mismo estilo que
    // citacion_id de arriba), para poder editar/borrar ambas juntas y para
    // que el frontend distinga "video subido" de "link externo" sin adivinar por tipo.
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS academia_video_id INTEGER`,
    // publica: el admin elige qué posts salen en Noticias de la portada; sin
    // sesión solo se ven estos (antes salía todo el muro).
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS publica BOOLEAN NOT NULL DEFAULT false`,
    // activo: publicado/despublicado. Todo lo existente queda publicado (true).
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true`,
    // torneo_id: mismo criterio sin FK que citacion_id/academia_video_id —
    // enlaza el post automático de "campeón" con el torneo que lo generó.
    `ALTER TABLE comunicaciones ADD COLUMN IF NOT EXISTS torneo_id INTEGER`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }
  console.log('🧩 Columnas extendidas de comunicaciones verificadas');
};

// El módulo de Lista (StaffAsistenciaPanel) no guardaba nada realmente: el
// botón "Confirmar y Guardar" solo mostraba un toast. sesion_id agrupa todas
// las filas de una misma pasada de lista (una fecha/rama/categoría/entrenador)
// para poder listarla, editarla o borrarla como unidad en el historial.
const ensureAsistenciaExtendedColumns = async () => {
  const ddl = [
    `CREATE TABLE IF NOT EXISTS asistencia (
      id_asistencia SERIAL PRIMARY KEY,
      fecha DATE,
      rama VARCHAR(50),
      categoria VARCHAR(50),
      rut_jugador VARCHAR(20),
      estado_asistencia VARCHAR(50),
      observacion TEXT,
      entrenador_cargo VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS sesion_id VARCHAR(50)`,
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS hora_inicio VARCHAR(5)`,
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS hora_fin VARCHAR(5)`,
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS nombre_jugador VARCHAR(255)`,
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP`,
    // Lo que se trabajó en la sesión (plan de entrenamiento); se repite en cada fila de la sesión.
    `ALTER TABLE asistencia ADD COLUMN IF NOT EXISTS trabajo_sesion TEXT`,
    `CREATE INDEX IF NOT EXISTS idx_asistencia_sesion ON asistencia (sesion_id)`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }
  console.log('🧩 Columnas extendidas de asistencia verificadas');
};

const ensurePartidosLiveLogos = async () => {
  const ddl = [
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS logo_local_url VARCHAR(255)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS logo_visitante_url VARCHAR(255)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS torneo_nombre VARCHAR(255)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS torneo_logo_url VARCHAR(255)`,
  ];
  for (const statement of ddl) {
    await pool.query(statement);
  }
  console.log('🏆 Columnas de logos en partidos_live verificadas');
};

const ensurePartidosLiveCoreColumns = async () => {
  const ddl = [
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS rama VARCHAR(50) DEFAULT 'Mixta'`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS categoria VARCHAR(50) DEFAULT 'SUB-13'`,
    // Próximo partido (antes del resultado) y a quién va dirigido: ver lib/audienciaPartido.js.
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS hora_partido VARCHAR(5)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS afiche_url TEXT`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS audiencia JSONB`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }

  console.log('🏀 Columnas base rama/categoria en partidos_live verificadas');
};

const ensurePartidosLiveMesaColumns = async () => {
  const ddl = [
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS competencia_nombre VARCHAR(255)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS competencia_logo_url VARCHAR(255)`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS mesa_payload JSONB DEFAULT '{}'::jsonb`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS play_by_play_json JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS eventos_json JSONB DEFAULT '[]'::jsonb`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS operadores_json JSONB DEFAULT '{}'::jsonb`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS analisis_json JSONB DEFAULT '{}'::jsonb`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS iniciado_at TIMESTAMP`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS finalizado_at TIMESTAMP`,
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS id_torneo INT`,
    // Permite cargar un partido (para que cuente en la tabla de posiciones)
    // sin que aparezca en el muro público de "Últimos Resultados" — pensado
    // para partidos de terceros de un torneo externo que se cargan solo por
    // completitud de la tabla, no como noticia del club.
    `ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS publicado BOOLEAN DEFAULT true`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }

  console.log('📋 Columnas avanzadas de mesa en partidos_live verificadas');
};

// torneos solo vivía en el script de migración suelto (backend/migrations/init.js)
// — si un despliegue nunca lo corrió, la tabla no existía y la tabla de
// posiciones/el selector de torneo fallaban con "relation torneos does not exist".
const ensureTorneosTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneos (
      id_torneo SERIAL PRIMARY KEY,
      nombre_torneo VARCHAR(255),
      rama VARCHAR(50),
      categoria VARCHAR(50),
      fecha_inicio DATE,
      fecha_fin DATE,
      ubicacion VARCHAR(255),
      organizador VARCHAR(255),
      cantidad_equipos INT,
      formato VARCHAR(50),
      estado VARCHAR(50),
      ganador VARCHAR(255),
      subcampeón VARCHAR(255),
      premios TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS tipo VARCHAR(20) DEFAULT 'interno'`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS tipo_formato VARCHAR(20) NOT NULL DEFAULT 'liga'`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS bracket_generado BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS publicar_resultado_en_muro BOOLEAN NOT NULL DEFAULT true`);
  console.log('🏆 Tabla torneos verificada');
};

// Equipos reales (nombre + logo) de un torneo — antes los "equipos" eran
// solo texto libre tipeado en Mesa de Control al armar un partido, sin
// registro propio ni logo persistente. id_club es opcional: se llena cuando
// el equipo corresponde a un club ya existente en el directorio (tabla
// clubes), para heredar su logo_url; si es un equipo nuevo, queda NULL y el
// logo se guarda directo en logo_url.
const ensureTorneoEquiposTable = async () => {
  await ensureTorneosTable();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_equipos (
      id_equipo SERIAL PRIMARY KEY,
      id_torneo INT NOT NULL REFERENCES torneos(id_torneo) ON DELETE CASCADE,
      nombre_equipo VARCHAR(255) NOT NULL,
      logo_url VARCHAR(255),
      id_club INT REFERENCES clubes(id_club),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(id_torneo, nombre_equipo)
    )
  `);
  // Torneo multi-categoría (U-13/U-15/U-18 en un mismo evento): el mismo
  // nombre de equipo puede repetirse en cada categoría.
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS categoria VARCHAR(50) NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE torneo_equipos DROP CONSTRAINT IF EXISTS torneo_equipos_id_torneo_nombre_equipo_key`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS torneo_equipos_nombre_categoria_uq ON torneo_equipos (id_torneo, nombre_equipo, categoria)`);
  // Inscripción: los equipos del club no pagan (es_del_club); el resto se
  // sigue con monto acordado vs. monto pagado.
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS es_del_club BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS monto_inscripcion INT`);
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS monto_pagado INT NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS fecha_pago DATE`);
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS nota_pago TEXT`);
  // Colores del club (se aplican a todas sus categorías en el torneo).
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS color_primario VARCHAR(7)`);
  await pool.query(`ALTER TABLE torneo_equipos ADD COLUMN IF NOT EXISTS color_secundario VARCHAR(7)`);
  // Puntos por cuarto cargados a mano: [{ l, v }, ...] (si el partido no se anotó en la mesa en vivo).
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS cuartos JSONB`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS logo_url TEXT`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS categorias TEXT`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS mostrar_en_portada BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS costos JSONB`);
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS jornada VARCHAR(60)`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS quinteto_publicado BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS equipos_esperados JSONB`);
  // Plantel por equipo: con su RUT entran al torneo; rut normalizado sin puntos ni guion.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_participantes (
      id SERIAL PRIMARY KEY,
      id_torneo INT NOT NULL REFERENCES torneos(id_torneo) ON DELETE CASCADE,
      id_equipo INT NOT NULL REFERENCES torneo_equipos(id_equipo) ON DELETE CASCADE,
      rut VARCHAR(12) NOT NULL,
      nombre VARCHAR(120) NOT NULL,
      tipo VARCHAR(10) NOT NULL DEFAULT 'jugador',
      numero VARCHAR(4),
      posicion VARCHAR(20),
      cargo VARCHAR(60),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (id_torneo, id_equipo, rut)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS torneo_participantes_rut_idx ON torneo_participantes (id_torneo, rut)`);
  // Foto del pase del torneo: la sube el mismo participante.
  await pool.query(`ALTER TABLE torneo_participantes ADD COLUMN IF NOT EXISTS foto_url TEXT`);
  // Pronóstico "¿quién gana?": uno por persona/dispositivo y partido, editable hasta que empiece.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_pronosticos (
      id_partido INT NOT NULL,
      votante VARCHAR(80) NOT NULL,
      lado VARCHAR(10) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id_partido, votante)
    )
  `);
  // Avisos del torneo (cambio de horario, de cancha...) que se ven arriba del muro.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_avisos (
      id SERIAL PRIMARY KEY,
      id_torneo INT NOT NULL REFERENCES torneos(id_torneo) ON DELETE CASCADE,
      texto TEXT NOT NULL,
      importante BOOLEAN NOT NULL DEFAULT false,
      autor VARCHAR(12),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // "Jugadora del partido": un voto por participante (RUT) y partido.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_mvp_partido (
      id_partido INT NOT NULL REFERENCES partidos_live(id_partido) ON DELETE CASCADE,
      rut_votante VARCHAR(12) NOT NULL,
      id_participante INT NOT NULL REFERENCES torneo_participantes(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id_partido, rut_votante)
    )
  `);
  // Votación de quinteto ideal + MVP: una papeleta por staff y categoría.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_votos (
      id SERIAL PRIMARY KEY,
      id_torneo INT NOT NULL REFERENCES torneos(id_torneo) ON DELETE CASCADE,
      categoria VARCHAR(50) NOT NULL,
      rut_votante VARCHAR(12) NOT NULL,
      votos JSONB NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (id_torneo, categoria, rut_votante)
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS torneo_fotos (
      id SERIAL PRIMARY KEY,
      id_torneo INT NOT NULL REFERENCES torneos(id_torneo) ON DELETE CASCADE,
      jornada VARCHAR(60),
      titulo VARCHAR(255),
      url TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('👥 Tabla torneo_equipos verificada');
};

// Vínculo débil (sin FK dura) entre un partido y los equipos reales del
// torneo — mismo criterio que ya usa id_torneo hoy. equipo_local/
// equipo_visitante (texto) siguen siendo la fuente de verdad para el nombre
// mostrado y para la agregación de la tabla de posiciones; estas columnas
// solo permiten recuperar el equipo real (y su logo) al editar un partido.
const ensurePartidosLiveTorneoEquiposColumns = async () => {
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS id_equipo_local INT`);
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS id_equipo_visitante INT`);
  // ronda_bracket/posicion_bracket: NULL en partidos normales (liga o fuera
  // de torneo). Para un torneo de eliminación directa marcan a qué ronda y
  // qué cruce dentro de esa ronda pertenece el partido, así el backend sabe
  // qué dos partidos de la ronda N alimentan a cuál partido de la ronda N+1.
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS ronda_bracket INT`);
  await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS posicion_bracket INT`);
  console.log('🏆 Columnas id_equipo_local/id_equipo_visitante/ronda_bracket/posicion_bracket de partidos_live verificadas');
};

// clubes nunca tuvo columna de logo (LogoPicker ya leía c.logo_url ||
// c.club_logo_url esperando que existiera, pero ninguna de las dos existía
// — por eso un club creado desde la app nunca aportaba su logo al
// autocompletado). Se agrega la real y se deja de lado el fallback muerto.
const ensureClubesLogoColumn = async () => {
  await pool.query(`ALTER TABLE clubes ADD COLUMN IF NOT EXISTS logo_url VARCHAR(255)`);
  await pool.query(`ALTER TABLE clubes ADD COLUMN IF NOT EXISTS color_hex VARCHAR(7)`);
  console.log('🛡️ Columnas logo_url/color_hex de clubes verificadas');
};

// jugadores ya tiene mes_inicio_cobro (texto libre, ej. "marzo") para saber
// desde cuándo se le cobra mensualidad — cuentas solo tenía fecha_ingreso_socio
// (fecha de ingreso al club), que no siempre coincide con el mes real desde el
// que se debe cobrar la cuota de socio. Se agrega la misma columna acá para
// que el admin pueda fijarlo explícito y construirSociosMorosos (App.jsx) no
// tenga que adivinarlo solo desde la fecha de ingreso.
const ensureCuentasMesInicioCobroColumn = async () => {
  await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS mes_inicio_cobro VARCHAR(50)`);
  console.log('🛡️ Columna mes_inicio_cobro de cuentas verificada');
};

const ensurePagosMensualidadesColumns = async () => {
  const ddl = [
    `ALTER TABLE pagos_mensualidades ADD COLUMN IF NOT EXISTS rut_pagos VARCHAR(20)`,
    // Una transferencia hecha en varias partes: el resto de los comprobantes (el primero va en comprobante_url).
    `ALTER TABLE pagos_mensualidades ADD COLUMN IF NOT EXISTS comprobantes_adicionales JSONB NOT NULL DEFAULT '[]'::jsonb`,
  ];

  for (const statement of ddl) {
    await pool.query(statement);
  }

  console.log('💳 Columnas de pagos_mensualidades verificadas');
};

const ensureLogoAssetsTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS logo_assets (
      id SERIAL PRIMARY KEY,
      nombre VARCHAR(255),
      tipo VARCHAR(50) DEFAULT 'logo',
      filename VARCHAR(255) UNIQUE NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      file_data BYTEA NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('🖼️ Tabla logo_assets verificada');
};

const ensureAcademiaVideosTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS academia_videos (
      id SERIAL PRIMARY KEY,
      titulo VARCHAR(255) NOT NULL,
      filename VARCHAR(255) UNIQUE NOT NULL,
      mime_type VARCHAR(100) NOT NULL,
      file_data BYTEA NOT NULL,
      tamano_bytes INTEGER,
      subido_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE academia_videos ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true`);
  console.log('🎬 Tabla academia_videos verificada');
};

// pizarra_tactica ya existía pero atada a id_partido (anotaciones de un
// partido en vivo, módulo scoreboard_live) — no servía para material
// docente general. academia_pizarras es la versión desacoplada: una
// captura de la pizarra (cancha + fichas + trazos) más metadata, dirigida
// a una rama/categoría como el resto del material de Academia.
const ensureAcademiaPizarrasTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS academia_pizarras (
      id SERIAL PRIMARY KEY,
      nombre_tactica VARCHAR(255) NOT NULL,
      descripcion TEXT,
      imagen_filename VARCHAR(255) UNIQUE,
      imagen_mime_type VARCHAR(100),
      imagen_data BYTEA,
      rama VARCHAR(50),
      categorias_objetivo JSONB DEFAULT '[]'::jsonb,
      creado_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE academia_pizarras ADD COLUMN IF NOT EXISTS activo BOOLEAN NOT NULL DEFAULT true`);
  console.log('🏀 Tabla academia_pizarras verificada');
};

// quiz_preguntas se creó en migrations/init.js sin dueño ni targeting
// multi-categoría (solo una "categoria" singular, nunca usada por el
// formulario de creación). Se deja esa columna vieja intacta y se agrega
// categorias_objetivo (mismo criterio que materiales/pizarras) + creado_por.
const ensureQuizExtendedColumns = async () => {
  await pool.query(`ALTER TABLE quiz_preguntas ADD COLUMN IF NOT EXISTS creado_por VARCHAR(255)`);
  await pool.query(`ALTER TABLE quiz_preguntas ADD COLUMN IF NOT EXISTS categorias_objetivo JSONB DEFAULT '[]'::jsonb`);
  console.log('🧠 Columnas extendidas de quiz_preguntas verificadas');
};

// gamificacion_puntos solo existía en migrations/init.js (script suelto, no se
// corre solo al arrancar) — el dashboard de Academia y el ranking dependen de
// que esta tabla exista siempre, así que se agrega acá con el mismo DDL.
// Igual que gamificacion_puntos, esta tabla solo vivía en el script de
// migración suelto (backend/migrations/init.js) — si un despliegue nunca lo
// corrió, quedaba inexistente. La copiamos acá para que el boot la garantice.
const ensureEvaluacionesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS evaluaciones (
      id_evaluacion SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
      evaluador_rut VARCHAR(20),
      fecha_evaluacion DATE,
      tipo_evaluacion VARCHAR(50),
      puntaje_tecnica INT,
      puntaje_actitud INT,
      puntaje_condicion INT,
      puntaje_mental INT,
      puntaje_coordinacion INT,
      puntaje_coordinacion_ocular INT,
      puntaje_equilibrio INT,
      puntaje_orientacion INT,
      lateralidad VARCHAR(20),
      comentarios TEXT,
      recomendaciones TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // La tabla ya existía en producción antes de sumar la evaluación
  // psicomotriz — CREATE TABLE IF NOT EXISTS no le agrega columnas nuevas.
  await pool.query(`ALTER TABLE evaluaciones ADD COLUMN IF NOT EXISTS puntaje_coordinacion INT`);
  await pool.query(`ALTER TABLE evaluaciones ADD COLUMN IF NOT EXISTS puntaje_coordinacion_ocular INT`);
  await pool.query(`ALTER TABLE evaluaciones ADD COLUMN IF NOT EXISTS puntaje_equilibrio INT`);
  await pool.query(`ALTER TABLE evaluaciones ADD COLUMN IF NOT EXISTS puntaje_orientacion INT`);
  await pool.query(`ALTER TABLE evaluaciones ADD COLUMN IF NOT EXISTS lateralidad VARCHAR(20)`);
  console.log('📋 Tabla evaluaciones verificada');
};

// Álbum de tarjetas coleccionables: cada fila es "rut_coleccionista ya tiene
// la tarjeta de rut_coleccionado en su álbum", agregada al escanear el QR de
// colección de la tarjeta ajena. UNIQUE evita duplicados si vuelve a escanear.
const ensureTarjetasColeccionadasTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tarjetas_coleccionadas (
      id SERIAL PRIMARY KEY,
      rut_coleccionista VARCHAR(20) NOT NULL REFERENCES jugadores(rut_jugador),
      rut_coleccionado VARCHAR(20) NOT NULL REFERENCES jugadores(rut_jugador),
      fecha_coleccion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(rut_coleccionista, rut_coleccionado)
    )
  `);
  console.log('🃏 Tabla tarjetas_coleccionadas verificada');
};

// Ausencia de un deportista (vacaciones, lesión deportiva o licencia médica):
// la informa la familia, el propio deportista adulto, el staff o admin, con un
// período obligatorio. Vacaciones y licencia bloquean citaciones y Pasar Lista
// solo dentro del período; la lesión sigue bloqueando hasta que el staff
// confirma el alta (confirmada_vuelta), con el documento del alta ya subido.
// Las ausencias antiguas (tipo NULL) siguen venciendo solas por fecha.
// Los documentos (certificado, indicaciones, alta, licencia) van en
// ausencias_documentos: son datos de salud y solo se sirven con sesión.
const ensureAusenciasJugadorTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ausencias_jugador (
      id SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) NOT NULL REFERENCES jugadores(rut_jugador),
      motivo TEXT NOT NULL,
      fecha_inicio DATE NOT NULL,
      fecha_fin DATE NOT NULL,
      reportado_por_rut VARCHAR(20),
      reportado_por_nombre VARCHAR(255),
      confirmada_vuelta BOOLEAN NOT NULL DEFAULT false,
      fecha_confirmacion TIMESTAMP,
      confirmada_por_nombre VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ausencias_jugador_rut ON ausencias_jugador(rut_jugador)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ausencias_jugador_vigencia ON ausencias_jugador(fecha_inicio, fecha_fin)`);
  await pool.query('ALTER TABLE ausencias_jugador ADD COLUMN IF NOT EXISTS tipo VARCHAR(20)');
  await pool.query('ALTER TABLE ausencias_jugador ADD COLUMN IF NOT EXISTS tipo_licencia VARCHAR(60)');
  await pool.query('ALTER TABLE ausencias_jugador ADD COLUMN IF NOT EXISTS indicaciones TEXT');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ausencias_documentos (
      id SERIAL PRIMARY KEY,
      ausencia_id INTEGER NOT NULL REFERENCES ausencias_jugador(id) ON DELETE CASCADE,
      clase VARCHAR(20) NOT NULL,
      nombre VARCHAR(160),
      mime VARCHAR(60) NOT NULL,
      archivo BYTEA NOT NULL,
      subido_por_rut VARCHAR(20),
      subido_por_nombre VARCHAR(255),
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_ausencias_documentos_ausencia ON ausencias_documentos(ausencia_id)');
  console.log('🚑 Tabla ausencias_jugador verificada');
};

const ensureGamificacionPuntosTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gamificacion_puntos (
      id_logro SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
      tipo_logro VARCHAR(100),
      puntos_obtenidos INT,
      descripcion TEXT,
      fecha_logro TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      validado BOOLEAN DEFAULT false,
      validador_rut VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('🏆 Tabla gamificacion_puntos verificada');
};

// Registro real de respuestas de quiz (antes solo se guardaba un punto de
// gamificación cuando la respuesta era correcta, sin decir a qué pregunta
// correspondía, y nada impedía "re-responder" tras refrescar la página).
// UNIQUE(id_pregunta, rut_jugador) hace todo upsert-seguro vía ON CONFLICT.
const ensureQuizRespuestasTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS quiz_respuestas (
      id SERIAL PRIMARY KEY,
      id_pregunta INTEGER NOT NULL REFERENCES quiz_preguntas(id_pregunta) ON DELETE CASCADE,
      rut_jugador VARCHAR(20) NOT NULL REFERENCES jugadores(rut_jugador),
      opcion_seleccionada VARCHAR(10) NOT NULL,
      es_correcta BOOLEAN NOT NULL,
      puntos_obtenidos INT NOT NULL DEFAULT 0,
      respondido_por VARCHAR(20),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(id_pregunta, rut_jugador)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_quiz_respuestas_pregunta ON quiz_respuestas (id_pregunta)`);
  console.log('📝 Tabla quiz_respuestas verificada');
};

// Registro de qué deportista abrió/reprodujo cada material de Academia, para
// medir alcance real (quién interactuó vs. quién nunca lo vio).
const ensureAcademiaInteraccionesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS academia_material_interacciones (
      id SERIAL PRIMARY KEY,
      comunicacion_id INTEGER NOT NULL REFERENCES comunicaciones(id) ON DELETE CASCADE,
      rut_jugador VARCHAR(20) NOT NULL REFERENCES jugadores(rut_jugador),
      primera_apertura TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(comunicacion_id, rut_jugador)
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_academia_material_interacciones_com ON academia_material_interacciones (comunicacion_id)`);
  console.log('👁️ Tabla academia_material_interacciones verificada');
};

// Kiosco POS: el módulo vivía 100% en memoria del navegador (sin backend detrás),
// por lo que turnos, fiados y ventas se perdían al recargar o cerrar sesión.
// Estas tablas le dan persistencia real: catálogo de productos, turnos de caja
// (apertura/cierre con firma), ventas línea a línea (base real de la analítica,
// sin los números de muestra que traía el mock del frontend), cuentas pendientes
// con su historial de cargos/pagos, y egresos ligados a cada turno.
const ensureKioscoTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_productos (
      id SERIAL PRIMARY KEY,
      nombre VARCHAR(255) NOT NULL,
      emoji VARCHAR(10) DEFAULT '📦',
      categoria VARCHAR(100) DEFAULT 'General',
      costo NUMERIC(10,2) DEFAULT 0,
      precio NUMERIC(10,2) NOT NULL DEFAULT 0,
      stock INTEGER NOT NULL DEFAULT 0,
      activo BOOLEAN DEFAULT true,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE kiosco_productos ADD COLUMN IF NOT EXISTS talla VARCHAR(10)`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_turnos (
      id SERIAL PRIMARY KEY,
      responsable VARCHAR(255) NOT NULL,
      dia DATE NOT NULL,
      monto_inicial NUMERIC(10,2) NOT NULL DEFAULT 0,
      estado VARCHAR(20) NOT NULL DEFAULT 'abierto',
      fecha_apertura TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      fecha_cierre TIMESTAMP,
      ticket_final INTEGER DEFAULT 0,
      total_efectivo_ventas NUMERIC(10,2) DEFAULT 0,
      total_transferencia_ventas NUMERIC(10,2) DEFAULT 0,
      total_egresos NUMERIC(10,2) DEFAULT 0,
      total_pendientes NUMERIC(10,2) DEFAULT 0,
      caja_neta_final NUMERIC(10,2) DEFAULT 0,
      firma_base64 TEXT,
      cerrado_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_ventas (
      id SERIAL PRIMARY KEY,
      turno_id INTEGER REFERENCES kiosco_turnos(id) ON DELETE SET NULL,
      ticket_numero INTEGER,
      producto_id INTEGER,
      producto_nombre VARCHAR(255) NOT NULL,
      cantidad INTEGER NOT NULL,
      precio_unitario NUMERIC(10,2) NOT NULL,
      subtotal NUMERIC(10,2) NOT NULL,
      metodo_pago VARCHAR(20) NOT NULL,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_fiados (
      id SERIAL PRIMARY KEY,
      nombre VARCHAR(255) NOT NULL,
      detalle TEXT,
      monto_total NUMERIC(10,2) NOT NULL DEFAULT 0,
      estado VARCHAR(20) NOT NULL DEFAULT 'abierto',
      fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      fecha_ultimo_movimiento TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_fiados_movimientos (
      id SERIAL PRIMARY KEY,
      fiado_id INTEGER NOT NULL REFERENCES kiosco_fiados(id) ON DELETE CASCADE,
      tipo VARCHAR(20) NOT NULL,
      monto NUMERIC(10,2) NOT NULL,
      metodo_pago VARCHAR(20),
      turno_id INTEGER REFERENCES kiosco_turnos(id) ON DELETE SET NULL,
      ticket_numero INTEGER,
      detalle TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS kiosco_egresos (
      id SERIAL PRIMARY KEY,
      turno_id INTEGER REFERENCES kiosco_turnos(id) ON DELETE SET NULL,
      descripcion VARCHAR(255) NOT NULL,
      monto NUMERIC(10,2) NOT NULL,
      nombre_receptor VARCHAR(120),
      apellido_receptor VARCHAR(120),
      rut_receptor VARCHAR(20),
      firma_receptor TEXT,
      fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE kiosco_egresos ADD COLUMN IF NOT EXISTS nombre_receptor VARCHAR(120)`);
  await pool.query(`ALTER TABLE kiosco_egresos ADD COLUMN IF NOT EXISTS apellido_receptor VARCHAR(120)`);
  await pool.query(`ALTER TABLE kiosco_egresos ADD COLUMN IF NOT EXISTS rut_receptor VARCHAR(20)`);
  await pool.query(`ALTER TABLE kiosco_egresos ADD COLUMN IF NOT EXISTS firma_receptor TEXT`);

  console.log('🛒 Tablas de kiosco POS verificadas');
};

// Arriendo de cancha: una sola tabla (reserva + cobro en la misma fila,
// mismo criterio simple que kiosco_ventas) porque el club administra un
// único recurso físico — no hace falta modelar un catálogo de canchas.
// serie_id agrupa las filas generadas juntas por una serie recurrente
// (diaria/semanal/mensual); NULL significa reserva única.
const ensureArriendosCanchaTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS arriendos_cancha (
      id_arriendo SERIAL PRIMARY KEY,
      nombre_arrendatario VARCHAR(255) NOT NULL,
      telefono_contacto VARCHAR(50),
      email_contacto VARCHAR(255),
      fecha DATE NOT NULL,
      hora_inicio TIME NOT NULL,
      hora_fin TIME NOT NULL,
      valor_arriendo NUMERIC(10,2) NOT NULL DEFAULT 0,
      estado_pago VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      metodo_pago VARCHAR(50),
      observaciones TEXT,
      serie_id VARCHAR(40),
      serie_tipo VARCHAR(20),
      registrado_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE arriendos_cancha ADD COLUMN IF NOT EXISTS monto_pagado NUMERIC(10,2) NOT NULL DEFAULT 0`);
  console.log('📅 Tabla arriendos_cancha verificada');
};

// Horario recurrente de entrenamientos: una fila = un patrón de recurrencia
// (rama + categoría + hora) que puede repetirse en uno o varios días de la
// semana ('semanal', dias_semana ej. [2,4] = martes y jueves) o en uno o
// varios días fijos del mes ('mensual', dias_mes ej. [1,15] = dos veces al
// mes). fecha_inicio/fecha_fin acotan opcionalmente la vigencia (temporada);
// NULL = indefinido. dia_semana (columna vieja, escalar) se deja en la tabla
// sin usar por compatibilidad de datos históricos, no se lee más.
// No es la tabla vieja "entrenamientos" (esa es puntual, una fila por sesión
// con fecha exacta, y quedó huérfana — no se toca ni se reutiliza).
const ensureHorariosEntrenamientoTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS horarios_entrenamiento (
      id_horario SERIAL PRIMARY KEY,
      rama VARCHAR(50) NOT NULL,
      categoria VARCHAR(50) NOT NULL,
      dia_semana SMALLINT,
      hora_inicio TIME NOT NULL,
      hora_fin TIME NOT NULL,
      lugar VARCHAR(255),
      entrenador_a_cargo VARCHAR(255),
      activo BOOLEAN NOT NULL DEFAULT true,
      registrado_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`ALTER TABLE horarios_entrenamiento ALTER COLUMN dia_semana DROP NOT NULL`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS tipo_recurrencia VARCHAR(20) NOT NULL DEFAULT 'semanal'`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS dias_semana SMALLINT[]`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS dias_mes SMALLINT[]`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS fecha_inicio DATE`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS fecha_fin DATE`);
  // Migra filas viejas (dia_semana escalar, previas a este cambio) al nuevo arreglo dias_semana.
  await pool.query(`UPDATE horarios_entrenamiento SET dias_semana = ARRAY[dia_semana]::SMALLINT[] WHERE dias_semana IS NULL AND dia_semana IS NOT NULL`);

  // categoria/entrenador_a_cargo (escalares) → categorias/entrenadores (arreglos):
  // un horario puede aplicar a varias categorías a la vez (ej. SUB-13 y SUB-15
  // entrenan juntas) y puede tener uno o varios entrenadores a cargo. Las
  // columnas viejas quedan en la tabla sin usar (igual que dia_semana) por
  // compatibilidad de datos históricos — no se leen más tras este cambio.
  await pool.query(`ALTER TABLE horarios_entrenamiento ALTER COLUMN categoria DROP NOT NULL`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS categorias VARCHAR(50)[]`);
  await pool.query(`ALTER TABLE horarios_entrenamiento ADD COLUMN IF NOT EXISTS entrenadores VARCHAR(255)[]`);
  await pool.query(`UPDATE horarios_entrenamiento SET categorias = ARRAY[categoria] WHERE categorias IS NULL AND categoria IS NOT NULL`);
  await pool.query(`UPDATE horarios_entrenamiento SET entrenadores = ARRAY[entrenador_a_cargo] WHERE entrenadores IS NULL AND entrenador_a_cargo IS NOT NULL AND entrenador_a_cargo != ''`);
  console.log('🗓️ Tabla horarios_entrenamiento verificada');
};

// Personal del club (entrenadores, kinesiólogos, etc.) — se usa para el
// selector de "entrenador a cargo" en horarios de entrenamiento. La tabla ya
// existía solo en backend/migrations/init.js (script de un solo uso); se
// agrega acá con el patrón idempotente estándar para que /api/staff no falle
// en un entorno donde ese script nunca se corrió.
const ensureStaffTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS staff (
      id_staff SERIAL PRIMARY KEY,
      rut_staff VARCHAR(20) UNIQUE,
      nombres VARCHAR(255),
      apellido_paterno VARCHAR(255),
      apellido_materno VARCHAR(255),
      cargo VARCHAR(100),
      rama VARCHAR(50),
      especialidad VARCHAR(100),
      email VARCHAR(255),
      telefono VARCHAR(20),
      fecha_ingreso DATE,
      activo BOOLEAN DEFAULT true,
      salario DECIMAL(10,2),
      contrato_url VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  console.log('👥 Tabla staff verificada');
};

// Excepción puntual a un horario base, para UNA fecha específica: cancelar
// esa sesión (tipo='cancelado') o reprogramarla (tipo='reprogramado', con
// override de hora/lugar solo esa fecha — el horario base no cambia).
const ensureHorariosEntrenamientoExcepcionesTable = async () => {
  await ensureHorariosEntrenamientoTable();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS horarios_entrenamiento_excepciones (
      id_excepcion SERIAL PRIMARY KEY,
      id_horario INT NOT NULL REFERENCES horarios_entrenamiento(id_horario) ON DELETE CASCADE,
      fecha DATE NOT NULL,
      tipo VARCHAR(20) NOT NULL DEFAULT 'cancelado',
      hora_inicio_nueva TIME,
      hora_fin_nueva TIME,
      lugar_nuevo VARCHAR(255),
      motivo TEXT,
      registrado_por VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(id_horario, fecha)
    )
  `);
  console.log('🚫 Tabla horarios_entrenamiento_excepciones verificada');
};

// Citaciones: el flujo vivía 100% en memoria del navegador (nominaCita en
// App.jsx), por lo que las convocatorias y las respuestas de los apoderados
// se perdían al recargar. Estas tablas le dan persistencia real: la citación
// en sí y, por cada convocado, su fila propia con el estado de respuesta.
const ensureCitacionesTables = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS citaciones (
      id SERIAL PRIMARY KEY,
      tipo_competencia VARCHAR(50),
      competencia_nombre VARCHAR(255) NOT NULL,
      competencia_logo_url VARCHAR(255),
      dia_citacion DATE,
      hora_citacion TIME,
      hora_presentacion TIME,
      rival_nombre VARCHAR(255) NOT NULL,
      rival_logo_url VARCHAR(255),
      rama VARCHAR(50),
      categoria_base VARCHAR(50),
      categorias_apoyo JSONB DEFAULT '[]'::jsonb,
      responsable_nombre VARCHAR(255),
      responsable_rut VARCHAR(20),
      responsable_correo VARCHAR(255),
      responsable_rol VARCHAR(50),
      estado VARCHAR(20) NOT NULL DEFAULT 'activa',
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS citacion_convocados (
      id SERIAL PRIMARY KEY,
      citacion_id INTEGER NOT NULL REFERENCES citaciones(id) ON DELETE CASCADE,
      rut_jugador VARCHAR(20) NOT NULL,
      nombre VARCHAR(255),
      rama VARCHAR(50),
      categoria VARCHAR(50),
      correo_apoderado VARCHAR(255),
      respuesta VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      justificacion TEXT,
      mensaje_profesor TEXT,
      requiere_excepcion_morosidad BOOLEAN DEFAULT false,
      excepcion_solicitada BOOLEAN DEFAULT false,
      estado_excepcion VARCHAR(20) DEFAULT 'no_requiere',
      actualizado_en TIMESTAMP,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(citacion_id, rut_jugador)
    )
  `);

  // hora_maxima_confirmacion: fecha+hora libre (no necesariamente el mismo
  // dia_citacion, ej. "10pm del día anterior") a partir de la cual un
  // convocado 'pendiente' se marca 'no' automáticamente (ver barrerCitacionesVencidas).
  await pool.query(`ALTER TABLE citaciones ADD COLUMN IF NOT EXISTS hora_maxima_confirmacion TIMESTAMP`);
  // Distingue un rechazo real del apoderado (siempre con justificación) de
  // uno generado por el barrido de vencimiento (sin justificación), para el
  // desglose "confirmó / rechazó justificando / rechazó por no responder".
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS respondido_automaticamente BOOLEAN NOT NULL DEFAULT false`);
  // Asistencia real el día del torneo (vía escaneo de QR), independiente del
  // RSVP previo en "respuesta" — alguien puede confirmar y no llegar, o
  // llegar sin haber confirmado.
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS asistio_evento BOOLEAN`);
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS hora_asistencia_marcada TIMESTAMP`);
  // Banca: reservas que no cuentan en el tope de 12 titulares y reemplazan a
  // quien se baja (POST .../promover).
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS rol_convocatoria VARCHAR(10) NOT NULL DEFAULT 'titular'`);
  // Enlace directo de respuesta (va por WhatsApp al apoderado): permite
  // confirmar o rechazar ESA convocatoria sin iniciar sesión. Expresión sin
  // extensiones para que funcione en cualquier versión de PostgreSQL.
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS token_respuesta VARCHAR(40) DEFAULT md5(random()::text || clock_timestamp()::text || random()::text)`);
  await pool.query(`UPDATE citacion_convocados SET token_respuesta = md5(random()::text || clock_timestamp()::text || random()::text || id::text) WHERE token_respuesta IS NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_citacion_convocados_token ON citacion_convocados (token_respuesta)`);
  // 'app' o 'enlace': por dónde llegó la respuesta (para el control).
  await pool.query(`ALTER TABLE citacion_convocados ADD COLUMN IF NOT EXISTS respondido_por VARCHAR(10)`);
  // Dónde se juega (con enlaces a Google Maps / Waze) y un mensaje del
  // responsable para las familias (qué llevar, uniforme, etc.).
  await pool.query(`ALTER TABLE citaciones ADD COLUMN IF NOT EXISTS lugar_nombre VARCHAR(255)`);
  await pool.query(`ALTER TABLE citaciones ADD COLUMN IF NOT EXISTS lugar_direccion VARCHAR(255)`);
  await pool.query(`ALTER TABLE citaciones ADD COLUMN IF NOT EXISTS mensaje_adicional TEXT`);
  // Enlace único de la citación (va en el mensaje de WhatsApp del grupo):
  // cada citado entra, ingresa el RUT del deportista y responde.
  await pool.query(`ALTER TABLE citaciones ADD COLUMN IF NOT EXISTS token_publico VARCHAR(40) DEFAULT md5(random()::text || clock_timestamp()::text || random()::text)`);
  await pool.query(`UPDATE citaciones SET token_publico = md5(random()::text || clock_timestamp()::text || random()::text || id::text) WHERE token_publico IS NULL`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_citaciones_token_publico ON citaciones (token_publico)`);

  console.log('📋 Tablas de citaciones verificadas');
};

// Notificaciones in-app reales, dirigidas por RUT (cuentas y jugadores comparten
// el mismo espacio de RUT), para reemplazar el aviso puramente en memoria que
// solo se veía en la pestaña donde se creó la citación.
const ensureNotificacionesAppTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notificaciones_app (
      id SERIAL PRIMARY KEY,
      rut_destinatario VARCHAR(20) NOT NULL,
      tipo VARCHAR(50) NOT NULL,
      titulo VARCHAR(255),
      cuerpo TEXT,
      referencia_tipo VARCHAR(50),
      referencia_id INTEGER,
      leida BOOLEAN DEFAULT false,
      creado_en TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_notificaciones_app_rut ON notificaciones_app (rut_destinatario, creado_en DESC)`);

  console.log('🔔 Tabla notificaciones_app verificada');
};

// Endpoint genérico de subida de imágenes, reutilizado por flujos que NO son
// de administración: foto de perfil en onboarding (tipo 'perfil') y
// comprobante de pago en Tesorería (tipo 'comprobante') — ambos los sube el
// propio apoderado/socio, no un admin. Antes exigía admin_dashboard siempre,
// lo que rompía la subida de comprobante para cualquier no-admin ("No tienes
// acceso a este módulo"). El resto de los tipos (logo de club, foto de
// jugador desde el panel admin, etc.) se mantienen exclusivos de admin.
// multer debe ir ANTES de leer req.body.tipo: en multipart/form-data el
// body recién queda poblado después de que multer lo parsea.
const TIPOS_LOGO_ASSET_AUTOSERVICIO = ['perfil', 'comprobante'];
app.post('/api/logo-assets', authenticate, uploadLogoMemoria.single('archivo'), (req, res, next) => {
  const tipo = String(req.body.tipo || 'logo').trim() || 'logo';
  if (TIPOS_LOGO_ASSET_AUTOSERVICIO.includes(tipo)) {
    // El nombre lo fija el servidor a partir del actor autenticado, no el
    // valor que mande el cliente — si no, cualquiera podría forjar el
    // "nombre" y pisar la foto de perfil o el comprobante de OTRA persona
    // (el filename final sale de nombre+tipo y el INSERT hace upsert por
    // filename). El comprobante además lleva timestamp: cada envío es un
    // archivo nuevo, para no pisar el comprobante de un pago anterior
    // todavía en revisión.
    // El sufijo aleatorio (antes Date.now()) hace la URL del comprobante
    // imposible de adivinar: el archivo se sirve sin sesión (se usa en <img>).
    const rutActor = String(req.actor?.rut || 'sin-rut').trim();
    req.body.nombre = tipo === 'comprobante' ? `${rutActor}-${crypto.randomUUID()}` : rutActor;
    return next();
  }
  // Logos y fotos de jornada: también quien administra torneos sin ser admin.
  if (tipo === 'torneo') return requireAnyModule('admin_dashboard', 'torneos', 'scoreboard_live')(req, res, next);
  return requireModule('admin_dashboard')(req, res, next);
}, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debes seleccionar un archivo de logo.' });
    }

    const nombre = String(req.body.nombre || '').trim();
    const tipo = String(req.body.tipo || 'logo').trim() || 'logo';
    const extension = path.extname(req.file.originalname).toLowerCase() || '.png';
    const nombreBase = normalizarSlugLogo(`${tipo}-${nombre || 'sin-nombre'}`) || 'logo-sin-nombre';
    const filename = `${nombreBase}${extension}`;

    await pool.query(
      `INSERT INTO logo_assets (nombre, tipo, filename, mime_type, file_data)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (filename)
       DO UPDATE SET
         nombre = EXCLUDED.nombre,
         tipo = EXCLUDED.tipo,
         mime_type = EXCLUDED.mime_type,
         file_data = EXCLUDED.file_data,
         updated_at = NOW()`,
      [nombre, tipo, filename, req.file.mimetype || 'application/octet-stream', req.file.buffer]
    );

    // El espejo en disco (/logos, estático y listable por nombre) no aplica
    // a comprobantes: quedan solo en la BD, detrás de su nombre aleatorio.
    if (tipo !== 'comprobante') {
      try {
        fs.writeFileSync(path.join(logosPublicDir, filename), req.file.buffer);
      } catch {
        // El espejo en disco es opcional; la fuente principal queda en DB.
      }
    }

    return res.json({
      nombre,
      tipo,
      archivo: filename,
      filename,
      url: `/api/logo-assets/file/${encodeURIComponent(filename)}`,
      legacyUrl: `/logos/${filename}`,
    });
  } catch (error) {
    console.error('[POST /api/logo-assets]', error);
    return res.status(500).json({ error: error.message || 'No se pudo subir el logo.' });
  }
});

// Tipos que NO son logos de equipo/torneo pero comparten esta misma tabla
// (foto de perfil de onboarding, comprobante de pago, foto de jugador desde
// el panel admin o desde /api/jugadores/:rut/foto, foto de la tarjeta
// coleccionable desde /api/jugadores/:rut/foto-tarjeta) — se excluyen del
// listado para no entorpecer la búsqueda de logos reales.
const TIPOS_LOGO_ASSET_NO_LISTABLES = ['perfil', 'comprobante', 'jugador-foto', 'foto-jugador', 'foto-tarjeta-coleccion'];

app.get('/api/logo-assets/list', async (_req, res) => {
  try {
    const result = await pool.query(
      `SELECT filename, nombre, tipo, created_at
       FROM logo_assets
       WHERE tipo IS NULL OR NOT (tipo = ANY($1::text[]))
       ORDER BY created_at DESC, filename ASC`,
      [TIPOS_LOGO_ASSET_NO_LISTABLES]
    );

    const logos = (result.rows || []).map((row) => ({
      filename: row.filename,
      nombre: row.nombre || String(row.filename || '').replace(/\.[^.]+$/, '').replace(/-/g, ' '),
      tipo: row.tipo || 'logo',
      url: `/api/logo-assets/file/${encodeURIComponent(row.filename)}`,
      legacyUrl: `/logos/${row.filename}`,
      created_at: row.created_at,
    }));

    return res.json({ logos });
  } catch (error) {
    console.error('[GET /api/logo-assets/list]', error);
    return res.status(500).json({ error: error.message || 'No se pudo listar los logos.' });
  }
});

app.get('/api/logo-assets/file/:filename', async (req, res) => {
  try {
    const rawFilename = decodeURIComponent(String(req.params.filename || '')).trim();
    const safeFilename = path.basename(rawFilename);
    if (!safeFilename || safeFilename !== rawFilename) {
      return res.status(400).json({ error: 'Nombre de archivo inválido.' });
    }

    const result = await pool.query(
      `SELECT mime_type, file_data FROM logo_assets WHERE filename = $1 LIMIT 1`,
      [safeFilename]
    );

    const row = result.rows?.[0];
    if (!row) {
      return res.status(404).json({ error: 'Logo no encontrado.' });
    }

    const esComprobante = safeFilename.startsWith('comprobante-');
    res.setHeader('Cache-Control', esComprobante ? 'private, max-age=86400' : 'public, max-age=604800');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Access-Control-Allow-Origin', '*');
    aplicarCabecerasArchivoSubido(res, row.mime_type);
    res.contentType(row.mime_type || 'application/octet-stream');
    return res.send(row.file_data);
  } catch (error) {
    console.error('[GET /api/logo-assets/file/:filename]', error);
    return res.status(500).json({ error: error.message || 'No se pudo obtener el logo.' });
  }
});

app.delete('/api/logo-assets/:filename', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const rawFilename = decodeURIComponent(String(req.params.filename || '')).trim();
    const safeFilename = path.basename(rawFilename);

    if (!safeFilename || safeFilename !== rawFilename || !/\.(png|jpg|jpeg|webp|svg)$/i.test(safeFilename)) {
      return res.status(400).json({ error: 'Nombre de archivo inválido para borrar logo.' });
    }

    const result = await pool.query(
      `DELETE FROM logo_assets WHERE filename = $1 RETURNING filename`,
      [safeFilename]
    );

    if ((result.rows || []).length === 0) {
      return res.status(404).json({ error: 'El logo indicado no existe.' });
    }

    try {
      const filePath = path.join(logosPublicDir, safeFilename);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Sin efecto crítico: la fuente de verdad es DB.
    }

    return res.json({ ok: true, filename: safeFilename });
  } catch (error) {
    console.error('[DELETE /api/logo-assets/:filename]', error);
    return res.status(500).json({ error: error.message || 'No se pudo borrar el logo.' });
  }
});

// Videos/pizarras de Academia se sirven directo desde <video>/<img src=...>,
// que el navegador no puede acompañar con header Authorization — por eso
// estas dos rutas de archivo no llevan "authenticate". Sin esto, sus IDs
// autoincrementales (1, 2, 3...) quedaban adivinables por cualquiera sin
// sesión. La firma no reemplaza el login: solo evita que alguien enumere
// contenido a ciegas sin haber pasado antes por un endpoint autenticado que
// la entregue (la subida del video, o el listado de pizarras). Sin fecha de
// expiración a propósito: la URL del video queda guardada tal cual en
// comunicaciones.cuerpo_texto al subirlo (no se reconstruye después), así
// que una firma que expirara rompería videos ya publicados sin forma de
// refrescarla.
const firmarArchivoAcademia = (tipo, id) => crypto
  .createHmac('sha256', String(process.env.JWT_SECRET || ''))
  .update(`${tipo}:${id}`)
  .digest('hex')
  .slice(0, 24);

// Corre una vez al arrancar: cualquier video subido ANTES de que
// firmarArchivoAcademia empezara a exigirse (cuerpo_texto guardado sin
// "?sig=") se re-firma en el momento, para no dejar videos ya publicados
// rotos por el nuevo candado. Idempotente — si ya tiene "?sig=" no la toca.
const refirmarUrlsAcademiaVideo = async () => {
  const filas = await pool.query(
    `SELECT id, academia_video_id, cuerpo_texto FROM comunicaciones
     WHERE cuerpo_texto LIKE 'academia-videos/file/%' AND cuerpo_texto NOT LIKE '%?sig=%'`
  );
  for (const fila of filas.rows) {
    const idVideo = fila.academia_video_id || fila.cuerpo_texto.replace('academia-videos/file/', '').split('?')[0];
    if (!idVideo) continue;
    const urlFirmada = `academia-videos/file/${idVideo}?sig=${firmarArchivoAcademia('video', idVideo)}`;
    await pool.query('UPDATE comunicaciones SET cuerpo_texto = $1 WHERE id = $2', [urlFirmada, fila.id]);
  }
  if (filas.rows.length > 0) {
    console.log(`🔏 Re-firmadas ${filas.rows.length} URL(s) de video de Academia ya publicadas.`);
  }
};

// POST: sube un video corto y de paso crea la comunicación "Academia-Video"
// que lo hace aparecer en el mismo listado que el material por enlace.
// Staff con categorías asignadas solo publica en Academia para ellas: sin
// selección ("todas") el contenido se dirige a sus categorías, y elegir otra
// categoría se rechaza. Acepta categorias_objetivo como arreglo o JSON (multipart).
const academiaParaCategoriasDelStaff = ({ soloSiAcademia = false } = {}) => async (req, res, next) => {
  try {
    if (normalizarRol(req.actor?.rol) !== 'staff') return next();
    if (soloSiAcademia) {
      let tipo = req.body?.tipo;
      if (tipo === undefined && req.params.id) {
        tipo = (await pool.query('SELECT tipo FROM comunicaciones WHERE id = $1', [req.params.id])).rows[0]?.tipo;
      }
      if (!ACADEMIA_TIPOS_LOWER.has(String(tipo || '').toLowerCase())) return next();
    }
    const original = req.body?.categorias_objetivo;
    // Una edición que no toca categorías (p. ej. publicar/despublicar) pasa tal cual.
    if (original === undefined && req.params.id) return next();
    const cuenta = (await pool.query('SELECT categorias_asignadas FROM cuentas WHERE id = $1', [req.actor.id])).rows[0];
    // Pares "RAMA|CATEGORÍA": Academia se dirige por categoría, así que se usa solo esa parte.
    const asignadas = [...new Set((Array.isArray(cuenta?.categorias_asignadas) ? cuenta.categorias_asignadas : [])
      .map((c) => String(c || '').trim().split('|').pop()).filter(Boolean))];
    if (!asignadas.length) return next();
    let lista = original;
    if (typeof lista === 'string') {
      try { lista = JSON.parse(lista || '[]'); } catch { lista = []; }
    }
    lista = (Array.isArray(lista) ? lista : []).map((c) => String(c || '').trim()).filter(Boolean);
    const fuera = lista.filter((c) => !asignadas.some((a) => a.toLowerCase() === c.toLowerCase()));
    if (fuera.length) {
      return res.status(403).json({ error: `Solo puedes publicar para tus categorías (${asignadas.join(', ')}).` });
    }
    const final = lista.length ? lista : asignadas;
    req.body.categorias_objetivo = typeof original === 'string' ? JSON.stringify(final) : final;
    return next();
  } catch (err) {
    console.error('[academiaParaCategoriasDelStaff]', err);
    return res.status(500).json({ error: 'No se pudieron verificar tus categorías.' });
  }
};

app.post('/api/academia-videos', authenticate, requireRole('staff', 'admin', 'super_admin'), uploadVideoMemoria.single('archivo'), academiaParaCategoriasDelStaff(), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debes seleccionar un archivo de video.' });
    }
    const titulo = String(req.body.titulo || '').trim();
    if (!titulo) {
      return res.status(400).json({ error: 'Falta el título del video.' });
    }

    const extension = path.extname(req.file.originalname).toLowerCase() || '.mp4';
    const slug = String(titulo).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'video';
    const filename = `${slug}-${Date.now()}${extension}`;

    const inserted = await pool.query(
      `INSERT INTO academia_videos (titulo, filename, mime_type, file_data, tamano_bytes, subido_por)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, titulo, filename, tamano_bytes, created_at`,
      [titulo, filename, req.file.mimetype, req.file.buffer, req.file.size, req.actor.rut]
    );
    const video = inserted.rows[0];
    // Ruta relativa a la raíz de la API (sin protocolo/host ni prefijo /api):
    // el frontend la resuelve contra su propio API_BASE_URL_CONFIG, que en dev
    // apunta a un puerto distinto (3000) del de Vite (5173).
    const urlVideo = `academia-videos/file/${video.id}?sig=${firmarArchivoAcademia('video', video.id)}`;

    const comunicacion = await pool.query(
      `INSERT INTO comunicaciones
        (titulo, cuerpo_texto, tipo, rama, categoria, urgencia, solicita_asistencia, reacciones, asistencias, categorias_objetivo, creado_por, academia_video_id)
       VALUES ($1,$2,'Academia-Video',$3,$4,'Baja',false,'{}','[]',$5,$6,$7)
       RETURNING *`,
      [
        titulo, urlVideo, req.body.rama || 'General', req.body.categoria || 'General',
        JSON.stringify(JSON.parse(req.body.categorias_objetivo || '[]')), req.actor.rut, video.id,
      ]
    );

    return res.status(201).json({ video, comunicacion: comunicacion.rows[0] });
  } catch (error) {
    console.error('[POST /api/academia-videos]', error);
    return res.status(500).json({ error: error.message || 'No se pudo subir el video.' });
  }
});

// GET: sirve el video con soporte de Range para que el <video> del navegador
// pueda buscar/adelantar sin descargar el archivo completo de una vez.
// Sin "authenticate": esta URL se usa directo en <video><source>, que el
// navegador no puede acompañar con header Authorization (ídem <img> de
// pizarras arriba) — en cambio exige la firma de firmarArchivoAcademia, que
// solo se entrega desde la subida (autenticada); ver comentario ahí arriba.
app.get('/api/academia-videos/file/:id', async (req, res) => {
  try {
    if (String(req.query.sig || '') !== firmarArchivoAcademia('video', req.params.id)) {
      return res.status(403).json({ error: 'Enlace de video inválido.' });
    }
    const result = await pool.query('SELECT mime_type, file_data, activo FROM academia_videos WHERE id = $1', [req.params.id]);
    const row = result.rows?.[0];
    if (!row || row.activo === false) {
      return res.status(404).json({ error: 'Video no encontrado.' });
    }

    const buffer = row.file_data;
    const total = buffer.length;
    const range = req.headers.range;

    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.setHeader('Accept-Ranges', 'bytes');
    res.contentType(row.mime_type || 'video/mp4');

    if (!range) {
      res.setHeader('Content-Length', total);
      return res.send(buffer);
    }

    const match = /bytes=(\d*)-(\d*)/.exec(range);
    const start = match && match[1] ? parseInt(match[1], 10) : 0;
    const end = match && match[2] ? parseInt(match[2], 10) : total - 1;
    const chunkEnd = Math.min(end, total - 1);

    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${chunkEnd}/${total}`);
    res.setHeader('Content-Length', chunkEnd - start + 1);
    return res.send(buffer.subarray(start, chunkEnd + 1));
  } catch (error) {
    console.error('[GET /api/academia-videos/file/:id]', error);
    return res.status(500).json({ error: error.message || 'No se pudo obtener el video.' });
  }
});

// PUT: actualiza metadata del video (título/publicado) y, si existe, sincroniza
// la comunicación enlazada (título/rama/categoría/categorías/publicado). Para
// reemplazar el archivo hay que borrar y volver a subir.
app.put('/api/academia-videos/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff(), async (req, res) => {
  const { titulo, rama, categoria, categorias_objetivo, activo } = req.body;
  try {
    const existente = await pool.query('SELECT subido_por FROM academia_videos WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Video no encontrado.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutSubio = normalizarRutParaComparar(existente.rows[0].subido_por || '');
      if (!rutSubio || rutSubio !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes editar contenido de otro profesor.' });
      }
    }

    const result = await pool.query(
      `UPDATE academia_videos SET titulo = COALESCE($1, titulo), activo = COALESCE($2, activo) WHERE id = $3
       RETURNING id, titulo, filename, tamano_bytes, activo, created_at`,
      [titulo ?? null, activo !== undefined ? Boolean(activo) : null, req.params.id]
    );

    const comunicacionVinculada = await pool.query('SELECT id FROM comunicaciones WHERE academia_video_id = $1', [req.params.id]);
    if (comunicacionVinculada.rows.length > 0) {
      await pool.query(
        `UPDATE comunicaciones SET
           titulo = COALESCE($1, titulo), rama = COALESCE($2, rama), categoria = COALESCE($3, categoria),
           categorias_objetivo = COALESCE($4::jsonb, categorias_objetivo), activo = COALESCE($5, activo), updated_at = NOW()
         WHERE id = $6`,
        [
          titulo ?? null, rama ?? null, categoria ?? null,
          categorias_objetivo !== undefined ? JSON.stringify(categorias_objetivo) : null,
          activo !== undefined ? Boolean(activo) : null,
          comunicacionVinculada.rows[0].id,
        ]
      );
    }

    res.json(result.rows[0]);
  } catch (error) {
    console.error('[PUT /api/academia-videos/:id]', error);
    res.status(500).json({ error: error.message || 'No se pudo actualizar el video.' });
  }
});

app.delete('/api/academia-videos/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  const client = await pool.connect();
  try {
    const existente = await client.query('SELECT subido_por FROM academia_videos WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Video no encontrado.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutSubio = normalizarRutParaComparar(existente.rows[0].subido_por || '');
      if (!rutSubio || rutSubio !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes eliminar contenido de otro profesor.' });
      }
    }

    await client.query('BEGIN');
    await client.query('DELETE FROM comunicaciones WHERE academia_video_id = $1', [req.params.id]);
    await client.query('DELETE FROM academia_videos WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[DELETE /api/academia-videos/:id]', error);
    res.status(500).json({ error: error.message || 'No se pudo borrar el video.' });
  } finally {
    client.release();
  }
});

const uploadPizarraMemoria = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    const permitido = ['image/png', 'image/jpeg', 'image/webp'];
    if (!permitido.includes(file.mimetype)) {
      cb(new Error('Formato de imagen no permitido para la pizarra. Usa PNG, JPG o WEBP.'));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});

// Staff/super_admin ven todo sin filtrar (incluye no publicado, para poder
// gestionarlo desde "Mis Publicaciones"). El resto solo ve lo publicado y
// dirigido a la rama/categoría de sus propios pupilos.
app.get('/api/academia-pizarras', authenticate, requireAnyModule('academia'), async (req, res) => {
  try {
    const esProfesor = ['staff', 'admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    const result = await pool.query(
      `SELECT id, nombre_tactica, descripcion, imagen_filename, rama, categorias_objetivo, creado_por, activo, created_at
       FROM academia_pizarras ORDER BY created_at DESC LIMIT 300`
    );
    // imagen_sig: la URL de la imagen (GET .../imagen/:id, sin authenticate
    // porque la sirve un <img src=...>) exige esta firma — así solo quien ya
    // pasó por este listado autenticado puede construir una URL válida, en
    // vez de poder adivinar IDs secuenciales sin sesión.
    const conFirma = result.rows.map((p) => ({ ...p, imagen_sig: firmarArchivoAcademia('pizarra', p.id) }));
    if (esProfesor) {
      return res.json(conFirma);
    }
    const pizarrasActivas = conFirma.filter((p) => p.activo !== false);
    const pupilos = await obtenerPupilosDeActor(req.actor);
    res.json(pizarrasActivas.filter((p) => academiaContenidoEsVisibleParaPupilos(p, pupilos)));
  } catch (error) {
    console.error('[GET /api/academia-pizarras]', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/academia-pizarras', authenticate, requireRole('staff', 'admin', 'super_admin'), uploadPizarraMemoria.single('archivo'), academiaParaCategoriasDelStaff(), async (req, res) => {
  try {
    const nombreTactica = String(req.body.nombre_tactica || '').trim();
    if (!nombreTactica) {
      return res.status(400).json({ error: 'Falta el nombre de la táctica.' });
    }

    let filename = null;
    let mimeType = null;
    let data = null;
    if (req.file) {
      const extension = path.extname(req.file.originalname).toLowerCase() || '.png';
      const slug = nombreTactica.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'pizarra';
      filename = `${slug}-${Date.now()}${extension}`;
      mimeType = req.file.mimetype;
      data = req.file.buffer;
    }

    const result = await pool.query(
      `INSERT INTO academia_pizarras (nombre_tactica, descripcion, imagen_filename, imagen_mime_type, imagen_data, rama, categorias_objetivo, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING id, nombre_tactica, descripcion, imagen_filename, rama, categorias_objetivo, creado_por, created_at`,
      [
        nombreTactica, req.body.descripcion || '', filename, mimeType, data,
        req.body.rama || 'General', JSON.stringify(JSON.parse(req.body.categorias_objetivo || '[]')), req.actor.rut,
      ]
    );
    res.status(201).json({ ...result.rows[0], imagen_sig: firmarArchivoAcademia('pizarra', result.rows[0].id) });
  } catch (error) {
    console.error('[POST /api/academia-pizarras]', error);
    res.status(500).json({ error: error.message || 'No se pudo guardar la pizarra.' });
  }
});

// Sin "authenticate": esta URL se usa directo en <img src>, que el navegador
// no puede acompañar con header Authorization — exigir token acá rompería la
// carga de imagen para cualquier usuario, logueado o no. En cambio exige la
// firma que entrega GET /api/academia-pizarras (ese sí autenticado y
// filtrado), que sigue siendo el control de acceso principal.
app.get('/api/academia-pizarras/imagen/:id', async (req, res) => {
  try {
    if (String(req.query.sig || '') !== firmarArchivoAcademia('pizarra', req.params.id)) {
      return res.status(403).json({ error: 'Enlace de imagen inválido.' });
    }
    const result = await pool.query('SELECT imagen_mime_type, imagen_data, activo FROM academia_pizarras WHERE id = $1', [req.params.id]);
    const row = result.rows?.[0];
    if (!row || !row.imagen_data || row.activo === false) {
      return res.status(404).json({ error: 'Imagen no encontrada.' });
    }
    res.setHeader('Cache-Control', 'private, max-age=604800');
    res.contentType(row.imagen_mime_type || 'image/png');
    return res.send(row.imagen_data);
  } catch (error) {
    console.error('[GET /api/academia-pizarras/imagen/:id]', error);
    return res.status(500).json({ error: error.message });
  }
});

// PUT: solo metadata (nombre/descripción/rama/categorías/publicado). Para
// cambiar la imagen capturada hay que borrar y crear de nuevo.
app.put('/api/academia-pizarras/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff(), async (req, res) => {
  const { nombre_tactica, descripcion, rama, categorias_objetivo, activo } = req.body;
  try {
    const existente = await pool.query('SELECT creado_por FROM academia_pizarras WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Pizarra no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutCreador = normalizarRutParaComparar(existente.rows[0].creado_por || '');
      if (!rutCreador || rutCreador !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes editar contenido de otro profesor.' });
      }
    }
    const result = await pool.query(
      `UPDATE academia_pizarras SET
         nombre_tactica = COALESCE($1, nombre_tactica), descripcion = COALESCE($2, descripcion),
         rama = COALESCE($3, rama), categorias_objetivo = COALESCE($4::jsonb, categorias_objetivo),
         activo = COALESCE($5, activo)
       WHERE id = $6
       RETURNING id, nombre_tactica, descripcion, imagen_filename, rama, categorias_objetivo, creado_por, activo, created_at`,
      [
        nombre_tactica ?? null, descripcion ?? null, rama ?? null,
        categorias_objetivo !== undefined ? JSON.stringify(categorias_objetivo) : null,
        activo !== undefined ? Boolean(activo) : null,
        req.params.id,
      ]
    );
    res.json(result.rows[0]);
  } catch (error) {
    console.error('[PUT /api/academia-pizarras/:id]', error);
    res.status(500).json({ error: error.message || 'No se pudo actualizar la pizarra.' });
  }
});

app.delete('/api/academia-pizarras/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const existente = await pool.query('SELECT creado_por FROM academia_pizarras WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Pizarra no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutCreador = normalizarRutParaComparar(existente.rows[0].creado_por || '');
      if (!rutCreador || rutCreador !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes eliminar contenido de otro profesor.' });
      }
    }
    await pool.query('DELETE FROM academia_pizarras WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (error) {
    console.error('[DELETE /api/academia-pizarras/:id]', error);
    res.status(500).json({ error: error.message || 'No se pudo borrar la pizarra.' });
  }
});

const getBackupStatus = () => {
  const maxAgeHours = Number(process.env.BACKUP_MAX_AGE_HOURS || 36);
  const nowMs = Date.now();
  const maxAgeMs = Number.isFinite(maxAgeHours) && maxAgeHours > 0
    ? maxAgeHours * 60 * 60 * 1000
    : 36 * 60 * 60 * 1000;

  const cfg = getBackupConfig();
  const backupDir = cfg.backupDir;
  const manifestPath = cfg.manifestPath;

  const response = {
    configured: Boolean(backupDir || manifestPath),
    source: null,
    latestBackupPath: null,
    latestBackupAt: null,
    ageHours: null,
    maxAgeHours: Math.round(maxAgeMs / (60 * 60 * 1000)),
    healthy: false,
    warning: null,
    upload: null,
  };

  try {
    if (manifestPath) {
      if (!fs.existsSync(manifestPath)) {
        response.warning = `No existe BACKUP_MANIFEST_PATH: ${manifestPath}`;
        return response;
      }

      const raw = fs.readFileSync(manifestPath, 'utf8');
      const manifest = JSON.parse(raw || '{}');
      const latestBackupAtRaw = manifest.lastSuccessAt || manifest.latestBackupAt || manifest.timestamp;
      const latestBackupAtMs = latestBackupAtRaw ? new Date(latestBackupAtRaw).getTime() : NaN;

      if (!Number.isFinite(latestBackupAtMs)) {
        response.source = 'manifest';
        response.warning = 'El manifest de backup no contiene una fecha válida (lastSuccessAt/latestBackupAt/timestamp).';
        response.latestBackupPath = manifest.filePath || manifest.latestBackupPath || null;
        return response;
      }

      const ageMs = Math.max(0, nowMs - latestBackupAtMs);
      response.source = 'manifest';
      response.latestBackupAt = new Date(latestBackupAtMs).toISOString();
      response.latestBackupPath = manifest.filePath || manifest.latestBackupPath || null;
      response.ageHours = Number((ageMs / (60 * 60 * 1000)).toFixed(2));
      response.healthy = ageMs <= maxAgeMs;
      if (manifest.upload) {
        response.upload = {
          attempted: Boolean(manifest.upload.attempted),
          uploaded: Boolean(manifest.upload.uploaded),
          bucket: manifest.upload.bucket || null,
          objectKey: manifest.upload.objectKey || null,
          endpoint: manifest.upload.endpoint || null,
          verifiedAt: manifest.upload.verifiedAt || null,
          reason: manifest.upload.reason || null,
        };
      }
      if (!response.healthy) {
        response.warning = `Último backup supera ventana máxima (${response.maxAgeHours}h).`;
      }
      return response;
    }

    if (!backupDir) {
      response.warning = 'No hay BACKUP_DIR ni BACKUP_MANIFEST_PATH configurados.';
      return response;
    }

    if (!fs.existsSync(backupDir)) {
      response.warning = `No existe BACKUP_DIR: ${backupDir}`;
      return response;
    }

    const files = fs.readdirSync(backupDir)
      .map((name) => {
        const fullPath = path.join(backupDir, name);
        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          return null;
        }
        if (!stat.isFile()) return null;
        if (!/\.(sql|dump|backup|bak|gz)$/i.test(name)) return null;
        return {
          fullPath,
          mtimeMs: stat.mtimeMs,
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    if (files.length === 0) {
      response.source = 'directory';
      response.warning = `No se encontraron archivos de backup en ${backupDir}`;
      return response;
    }

    const latest = files[0];
    const ageMs = Math.max(0, nowMs - latest.mtimeMs);
    response.source = 'directory';
    response.latestBackupPath = latest.fullPath;
    response.latestBackupAt = new Date(latest.mtimeMs).toISOString();
    response.ageHours = Number((ageMs / (60 * 60 * 1000)).toFixed(2));
    response.healthy = ageMs <= maxAgeMs;
    if (!response.healthy) {
      response.warning = `Último backup supera ventana máxima (${response.maxAgeHours}h).`;
    }

    return response;
  } catch (error) {
    response.warning = `Error evaluando backups: ${error.message}`;
    return response;
  }
};

// ========== HEALTH CHECK ==========
app.get('/api/health', (req, res) => {
  // codigosPorCorreo: la pantalla de acceso ofrece "enviar código al correo"
  // solo si hay SMTP; si no, el código se pide al club por WhatsApp.
  res.json({ status: 'OK', timestamp: new Date(), codigosPorCorreo: correoDisponible() });
});

app.get('/api/admin/sync-sheets/status', (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta de sincronizacion deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar sincronizacion.' });
  }

  return res.json({
    running: isSheetsSyncRunning,
    lastSync: lastSheetsSyncStatus,
  });
});

app.get('/api/admin/ops-status', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta operativa deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar estado operativo.' });
  }

  try {
    const dbPing = await pool.query('SELECT NOW() AS db_now');
    const backup = getBackupStatus();
    const pagosSummary = await pool.query(
      `SELECT
         COUNT(*)::INT AS total,
         COUNT(*) FILTER (WHERE COALESCE(TRIM(rut_pagos), '') <> '')::INT AS con_rut_pagos,
         MAX(updated_at) AS ultimo_update
       FROM pagos_mensualidades`
    );

    return res.json({
      ok: true,
      db: {
        reachable: true,
        now: dbPing.rows[0]?.db_now || null,
      },
      sync: {
        running: isSheetsSyncRunning,
        lastSync: lastSheetsSyncStatus,
      },
      backup,
      pagosMensualidades: pagosSummary.rows[0] || null,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      error: 'No se pudo obtener el estado operativo.',
      detail: error.message,
    });
  }
});

app.get('/api/admin/backup-status', (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta de backup deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar backup.' });
  }

  return res.json({
    ok: true,
    running: isBackupRunning,
    lastRun: lastBackupRunStatus,
    backup: getBackupStatus(),
    checkedAt: new Date().toISOString(),
  });
});

// ==========================================
// CUMPLEAÑOS DEL MES (widget del Muro)
// ==========================================
// Cualquier sesión del club lo ve. Solo datos mínimos: nombre, día,
// categoría y foto — nunca año de nacimiento, edad, RUT ni contacto. El mes
// lo manda el navegador (hora de Chile; el servidor corre en UTC).
// Muro -> "Conoce a nuestro staff técnico": cualquier sesión. Solo datos de
// presentación: nombre, foto y categorías a cargo (nunca RUT ni contacto).
app.get('/api/staff-tecnico', authenticate, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, nombres, apellido_paterno, NULLIF(TRIM(foto_perfil_url), '') AS foto,
              COALESCE(categorias_asignadas, '[]'::jsonb) AS categorias,
              COALESCE(ramas_asignadas, '[]'::jsonb) AS ramas,
              NULLIF(TRIM(nivel_entrenador), '') AS nivel
       FROM cuentas
       WHERE LOWER(TRIM(COALESCE(rol, ''))) IN ('staff', 'entrenador', 'profesor')
         AND LOWER(TRIM(COALESCE(estado, ''))) <> ALL($1)
       ORDER BY apellido_paterno, nombres`,
      [[...ESTADOS_PERSONA_INACTIVOS]]
    );
    res.json(rows.map((r) => ({
      id: r.id,
      nombre: `${String(r.nombres || '').trim().split(/\s+/)[0]} ${r.apellido_paterno || ''}`.trim(),
      foto: r.foto,
      categorias: Array.isArray(r.categorias) ? r.categorias : [],
      ramas: Array.isArray(r.ramas) ? r.ramas : [],
      nivel: r.nivel,
    })));
  } catch (err) {
    console.error('[GET /api/staff-tecnico]', err.message);
    res.status(500).json({ error: 'No se pudo leer el staff técnico.' });
  }
});

app.get('/api/cumpleanos', authenticate, async (req, res) => {
  const mes = Number(req.query.mes);
  if (!Number.isInteger(mes) || mes < 1 || mes > 12) return res.status(400).json({ error: 'Mes inválido.' });
  const INACTIVOS = ['inactivo', 'inactiva', 'baja', 'retirado', 'retirada', 'suspendido', 'suspendida', 'eliminado'];
  try {
    const { rows } = await pool.query(
      `SELECT 'jugador' AS tipo, REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') AS clave,
              -- Primer nombre + primer apellido (las fichas traen todos los nombres de pila).
              TRIM(CONCAT(SPLIT_PART(TRIM(nombres), ' ', 1), ' ', apellido_paterno)) AS nombre,
              EXTRACT(DAY FROM fecha_nacimiento)::int AS dia,
              categoria, NULLIF(TRIM(foto_jugador), '') AS foto
       FROM jugadores
       WHERE fecha_nacimiento IS NOT NULL AND EXTRACT(MONTH FROM fecha_nacimiento) = $1
         AND LOWER(TRIM(COALESCE(estado, ''))) <> ALL($2)
       UNION ALL
       SELECT 'cuenta', REPLACE(REPLACE(UPPER(c.rut), '.', ''), '-', ''),
              TRIM(CONCAT(SPLIT_PART(TRIM(c.nombres), ' ', 1), ' ', c.apellido_paterno)),
              EXTRACT(DAY FROM c.fecha_nacimiento)::int,
              'Staff técnico', NULLIF(TRIM(c.foto_perfil_url), '')
       FROM cuentas c
       WHERE c.fecha_nacimiento IS NOT NULL AND EXTRACT(MONTH FROM c.fecha_nacimiento) = $1
         AND LOWER(TRIM(COALESCE(c.estado, ''))) <> ALL($2)
         -- Se celebra a deportistas y staff técnico (no a apoderados ni socios).
         AND LOWER(TRIM(COALESCE(c.rol, ''))) IN ('staff', 'entrenador', 'profesor')`,
      [mes, INACTIVOS]
    );
    // Una persona con ficha de deportista y cuenta propia aparece una vez
    // (con la foto que tenga).
    const porClave = new Map();
    rows.forEach((r) => {
      if (!r.clave || !r.nombre) return;
      const previo = porClave.get(r.clave);
      if (!previo) porClave.set(r.clave, r);
      else if (!previo.foto && r.foto) previo.foto = r.foto;
    });
    const lista = [...porClave.values()]
      .map(({ clave: _clave, ...resto }, i) => ({ id: `${resto.tipo}-${resto.dia}-${i}`, ...resto }))
      .sort((a, b) => a.dia - b.dia || a.nombre.localeCompare(b.nombre, 'es'));
    res.json(lista);
  } catch (err) {
    console.error('[GET /api/cumpleanos]', err.message);
    res.status(500).json({ error: 'No se pudieron leer los cumpleaños.' });
  }
});

// ==========================================
// ERRORES DE LA APP (reportados por el navegador)
// ==========================================
// Antes un error en el celular de una familia solo se conocía si mandaban
// captura. El frontend (ErrorBoundary + window.onerror) los envía aquí; el
// mismo error (mensaje + pantalla) en la última hora suma "veces" en vez de
// crear otra fila. Se guardan como máximo los 500 más recientes.
const erroresAppRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados reportes.' },
});
const recortarTexto = (v, max) => String(v ?? '').replace(/Bearer\s+[\w.-]+/gi, 'Bearer ***').slice(0, max);

app.post('/api/errores-app', erroresAppRateLimiter, authenticateOpcional, async (req, res) => {
  try {
    const mensaje = recortarTexto(req.body?.mensaje, 500).trim();
    if (!mensaje) return res.status(400).json({ error: 'Falta el mensaje.' });
    const pantalla = recortarTexto(req.body?.pantalla, 120);
    const datos = [
      req.actor?.rut || null,
      req.actor?.rol || null,
      pantalla,
      mensaje,
      recortarTexto(req.body?.detalle, 4000),
      recortarTexto(req.body?.url, 300).replace(/[?#].*$/, ''),
      recortarTexto(req.headers['user-agent'], 300),
    ];
    const repetido = await pool.query(
      `UPDATE errores_app SET veces = veces + 1, ultimo_en = NOW(), rut = COALESCE($1, rut), rol = COALESCE($2, rol)
       WHERE id = (SELECT id FROM errores_app WHERE mensaje = $4 AND pantalla = $3 AND ultimo_en > NOW() - INTERVAL '1 hour' ORDER BY id DESC LIMIT 1)
       RETURNING id`,
      datos.slice(0, 4)
    );
    if (repetido.rowCount === 0) {
      await pool.query(
        'INSERT INTO errores_app (rut, rol, pantalla, mensaje, detalle, url, navegador) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        datos
      );
      await pool.query('DELETE FROM errores_app WHERE id <= (SELECT id FROM errores_app ORDER BY id DESC OFFSET 500 LIMIT 1)');
    }
    res.status(204).end();
  } catch (err) {
    console.error('[POST /api/errores-app]', err.message);
    res.status(500).json({ error: 'No se pudo registrar el error.' });
  }
});

app.get('/api/admin/errores-app', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT e.id, e.creado_en, e.ultimo_en, e.veces, e.rut, e.rol, e.pantalla, e.mensaje, e.detalle, e.url, e.navegador,
              NULLIF(TRIM(CONCAT(c.nombres, ' ', c.apellido_paterno)), '') AS nombre
       FROM errores_app e
       LEFT JOIN LATERAL (SELECT nombres, apellido_paterno FROM cuentas WHERE cuentas.rut = e.rut LIMIT 1) c ON true
       ORDER BY e.ultimo_en DESC LIMIT 100`
    );
    res.json(rows);
  } catch (err) {
    console.error('[GET /api/admin/errores-app]', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/admin/errores-app', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  try {
    await pool.query('DELETE FROM errores_app');
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// RESPALDOS (Panel → Sistema → Respaldos, solo super admin)
// ==========================================
// Muestra el último respaldo, una simulación EN VIVO de la limpieza (lee el
// bucket, no borra nada) y permite activar la limpieza o respaldar ahora,
// sin entrar a DigitalOcean.
// ---------- Página pública "Conócenos" (la edita el super admin) ----------
const CONOCENOS_POR_DEFECTO = {
  descripcion: 'Club deportivo de Viña del Mar, formando deportistas desde 1921.',
  historia: '',
  whatsapp: '+56 9 5329 7869',
  correo: 'cdculturafisica702@gmail.com',
  direccion: 'Calle José Francisco Vergara 702, Recreo, Viña del Mar',
  directorio: [{ cargo: 'Presidenta', nombre: 'Herna Erika Campos Castro' }, { cargo: 'Secretario', nombre: 'Bernardo Patricio Parra Gutiérrez' }],
  redes: {},
  fotos: [],
  secciones: [],
  portada: '',
  mostrar_donaciones: true,
  hitos: [],
  campeonatos: [],
  profesores: [],
};
const textoCorto = (v, max) => String(v ?? '').trim().slice(0, max);
const urlSegura = (v) => {
  const u = textoCorto(v, 500);
  return /^https:\/\/[^\s]+$/i.test(u) || /^\/(logos|api\/logo-assets\/file)\/[\w.%-]+$/.test(u) ? u : '';
};
const limpiarConocenos = (d = {}) => ({
  descripcion: textoCorto(d.descripcion, 1000),
  historia: textoCorto(d.historia, 8000),
  whatsapp: textoCorto(d.whatsapp, 30),
  correo: textoCorto(d.correo, 120),
  direccion: textoCorto(d.direccion, 200),
  directorio: (Array.isArray(d.directorio) ? d.directorio : []).slice(0, 25)
    .map((x) => ({ cargo: textoCorto(x?.cargo, 60), nombre: textoCorto(x?.nombre, 120) })).filter((x) => x.nombre),
  redes: Object.fromEntries(['instagram', 'facebook', 'tiktok', 'youtube', 'web']
    .map((k) => [k, urlSegura(d.redes?.[k])]).filter(([, v]) => v)),
  fotos: (Array.isArray(d.fotos) ? d.fotos : []).slice(0, 40)
    .map((f) => ({ url: urlSegura(f?.url), titulo: textoCorto(f?.titulo, 120) })).filter((f) => f.url),
  secciones: (Array.isArray(d.secciones) ? d.secciones : []).slice(0, 12)
    .map((x) => ({ titulo: textoCorto(x?.titulo, 80), texto: textoCorto(x?.texto, 4000) })).filter((x) => x.titulo && x.texto),
  portada: urlSegura(d.portada),
  // Apartado "Donaciones y auspicios": lo prende o apaga el admin o el super admin.
  mostrar_donaciones: d.mostrar_donaciones !== false,
  hitos: (Array.isArray(d.hitos) ? d.hitos : []).slice(0, 30)
    .map((x) => ({ anio: textoCorto(x?.anio, 12), texto: textoCorto(x?.texto, 300) })).filter((x) => x.texto),
  campeonatos: (Array.isArray(d.campeonatos) ? d.campeonatos : []).slice(0, 40)
    .map((x) => ({ nombre: textoCorto(x?.nombre, 120), anio: textoCorto(x?.anio, 12), resultado: textoCorto(x?.resultado, 80) })).filter((x) => x.nombre),
  // Profesores elegidos por el super admin desde el staff (solo nombre corto, foto y categorías).
  profesores: (Array.isArray(d.profesores) ? d.profesores : []).slice(0, 40)
    .map((x) => ({
      id: Number(x?.id) || null,
      nombre: textoCorto(x?.nombre, 120),
      foto: urlSegura(x?.foto),
      nivel: textoCorto(x?.nivel, 60),
      categorias: (Array.isArray(x?.categorias) ? x.categorias : []).slice(0, 20).map((c) => textoCorto(c, 30)).filter(Boolean),
      ramas: (Array.isArray(x?.ramas) ? x.ramas : []).slice(0, 5).map((r) => textoCorto(r, 30)).filter(Boolean),
    })).filter((x) => x.nombre),
});

app.get('/api/conocenos', async (_req, res) => {
  try {
    await asegurarTablaConfiguracion();
    const fila = (await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'conocenos'")).rows[0];
    res.json(fila ? limpiarConocenos(fila.valor) : CONOCENOS_POR_DEFECTO);
  } catch (err) {
    console.error('[GET /api/conocenos]', err);
    res.json(CONOCENOS_POR_DEFECTO);
  }
});

app.put('/api/conocenos', authenticate, requireRole('super_admin'), async (req, res) => {
  try {
    await asegurarTablaConfiguracion();
    const valor = limpiarConocenos(req.body);
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('conocenos', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [JSON.stringify(valor), req.actor?.rut || null]
    );
    res.json(valor);
  } catch (err) {
    console.error('[PUT /api/conocenos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/conocenos/donaciones', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  try {
    await asegurarTablaConfiguracion();
    const fila = (await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'conocenos'")).rows[0];
    const valor = limpiarConocenos({ ...(fila ? fila.valor : CONOCENOS_POR_DEFECTO), mostrar_donaciones: req.body?.mostrar === true });
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('conocenos', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [JSON.stringify(valor), req.actor?.rut || null]
    );
    res.json(valor);
  } catch (err) {
    console.error('[PUT /api/conocenos/donaciones]', err);
    res.status(500).json({ error: 'No se pudo guardar.' });
  }
});

// ==========================================
// DONACIONES Y AUSPICIOS (formulario público de Conócenos)
// ==========================================
// El comprobante queda en la misma fila (BYTEA) y solo lo descarga quien
// gestiona: no pasa por /api/logo-assets, que sirve archivos sin sesión.
let aportesTablaLista = null;
const asegurarTablaAportes = () => {
  if (!aportesTablaLista) {
    aportesTablaLista = pool.query(`
      CREATE TABLE IF NOT EXISTS aportes (
        id SERIAL PRIMARY KEY,
        tipo VARCHAR(12) NOT NULL,
        nombre VARCHAR(120) NOT NULL,
        empresa VARCHAR(120),
        correo VARCHAR(120),
        telefono VARCHAR(30),
        monto INTEGER,
        descripcion TEXT,
        anonimo BOOLEAN NOT NULL DEFAULT FALSE,
        comprobante BYTEA,
        comprobante_mime VARCHAR(40),
        estado VARCHAR(12) NOT NULL DEFAULT 'nuevo',
        nota TEXT,
        revisado_por VARCHAR(20),
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `).catch((err) => { aportesTablaLista = null; throw err; });
  }
  return aportesTablaLista;
};
const aporteRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, limit: limiteIp(8), standardHeaders: true, legacyHeaders: false,
  message: { error: 'Recibimos varios formularios desde esta conexión. Intenta de nuevo en un rato.' },
});
const uploadComprobanteAporte = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (![...MIMES_RASTER, 'application/pdf'].includes(file.mimetype)) {
      cb(new Error('Formato no permitido. Usa una imagen (PNG, JPG, WEBP) o un PDF.'));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 5 * 1024 * 1024 },
});
const textoAporte = (v, max) => String(v ?? '').trim().slice(0, max);
const CARGOS_GESTION_APORTES = ['presidente', 'presidenta', 'secretario', 'secretaria'];
// Quién gestiona: admin, super admin, y quien tenga cargo de presidente/a o secretario/a.
const requireGestorAportes = async (req, res, next) => {
  try {
    const rol = String(req.actor?.rol || '').toLowerCase();
    if (['admin', 'super_admin', 'superadmin'].includes(rol)) return next();
    const fila = (await pool.query('SELECT cargo_directiva FROM cuentas WHERE id = $1', [req.actor?.id])).rows[0];
    if (CARGOS_GESTION_APORTES.includes(String(fila?.cargo_directiva || '').toLowerCase())) return next();
    return res.status(403).json({ error: 'No tienes acceso a donaciones y auspicios.' });
  } catch (err) {
    console.error('[aportes] permiso', err);
    return res.status(500).json({ error: 'No se pudo verificar el acceso.' });
  }
};

app.post('/api/aportes', aporteRateLimiter, (req, res, next) => {
  uploadComprobanteAporte.single('comprobante')(req, res, (err) => (err ? res.status(400).json({ error: err.message }) : next()));
}, async (req, res) => {
  try {
    await asegurarTablaAportes();
    const b = req.body || {};
    const tipo = b.tipo === 'auspicio' ? 'auspicio' : 'donacion';
    const nombre = textoAporte(b.nombre, 120);
    const correo = textoAporte(b.correo, 120);
    const telefono = textoAporte(b.telefono, 30);
    const empresa = textoAporte(b.empresa, 120);
    const descripcion = textoAporte(b.descripcion, 2000);
    const monto = Math.min(1e9, Number(String(b.monto || '').replace(/\D/g, '')) || 0);
    if (!nombre) return res.status(400).json({ error: 'Escribe tu nombre.' });
    if (!correo && !telefono) return res.status(400).json({ error: 'Deja un correo o un teléfono para contactarte.' });
    if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) return res.status(400).json({ error: 'El correo no es válido.' });
    if (b.acepta !== 'true') return res.status(400).json({ error: 'Debes aceptar las condiciones.' });
    if (tipo === 'auspicio' && !descripcion) return res.status(400).json({ error: 'Cuéntanos qué te gustaría auspiciar.' });
    const anonimo = tipo === 'donacion' && b.anonimo === 'true';
    const { rows: [fila] } = await pool.query(
      `INSERT INTO aportes (tipo, nombre, empresa, correo, telefono, monto, descripcion, anonimo, comprobante, comprobante_mime)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [tipo, nombre, empresa || null, correo || null, telefono || null, monto || null, descripcion || null, anonimo,
        req.file?.buffer || null, req.file?.mimetype || null]
    );
    const destinatarios = await pool.query(
      `SELECT rut FROM cuentas WHERE COALESCE(LOWER(estado), 'activo') = 'activo'
         AND (LOWER(rol) IN ('admin', 'super_admin', 'superadmin') OR LOWER(COALESCE(cargo_directiva, '')) = ANY($1))`,
      [CARGOS_GESTION_APORTES]
    );
    const quien = empresa ? `${nombre} (${empresa})` : nombre;
    const titulo = tipo === 'auspicio' ? 'Nuevo interesado en auspiciar' : 'Nueva donación informada';
    const cuerpo = tipo === 'auspicio'
      ? `${quien} quiere auspiciar al club. Revisa los datos en Donaciones y auspicios.`
      : `${quien}${anonimo ? ' (pide que sea anónima)' : ''} informó una donación${monto ? ` de $${monto.toLocaleString('es-CL')}` : ''}${req.file ? ' con comprobante' : ''}.`;
    await Promise.all(destinatarios.rows.map((d) => crearNotificacionApp({
      rut: d.rut, tipo: 'aporte', titulo, cuerpo, referenciaTipo: 'aporte', referenciaId: fila.id,
    })));
    res.status(201).json({ ok: true });
  } catch (err) {
    console.error('[POST /api/aportes]', err);
    res.status(500).json({ error: 'No se pudo enviar el formulario. Intenta de nuevo.' });
  }
});

// Público: nombres para agradecer en Conócenos (solo confirmados y no anónimos).
app.get('/api/aportes/agradecimientos', async (_req, res) => {
  try {
    await asegurarTablaAportes();
    const { rows } = await pool.query(
      `SELECT tipo, COALESCE(NULLIF(empresa, ''), nombre) AS nombre FROM aportes
        WHERE estado = 'confirmado' AND anonimo = FALSE ORDER BY created_at DESC LIMIT 60`
    );
    res.json(rows);
  } catch (err) {
    console.error('[GET /api/aportes/agradecimientos]', err);
    res.json([]);
  }
});

app.get('/api/aportes', authenticate, requireGestorAportes, async (_req, res) => {
  try {
    await asegurarTablaAportes();
    const { rows } = await pool.query(
      `SELECT id, tipo, nombre, empresa, correo, telefono, monto, descripcion, anonimo, estado, nota, created_at,
              (comprobante IS NOT NULL) AS tiene_comprobante
         FROM aportes ORDER BY created_at DESC LIMIT 500`
    );
    res.json(rows);
  } catch (err) {
    console.error('[GET /api/aportes]', err);
    res.status(500).json({ error: 'No se pudieron cargar las donaciones y auspicios.' });
  }
});

app.get('/api/aportes/:id/comprobante', authenticate, requireGestorAportes, async (req, res) => {
  try {
    await asegurarTablaAportes();
    const fila = (await pool.query('SELECT comprobante, comprobante_mime FROM aportes WHERE id = $1', [Number(req.params.id) || 0])).rows[0];
    if (!fila?.comprobante) return res.status(404).json({ error: 'Sin comprobante.' });
    res.set('Content-Type', fila.comprobante_mime || 'application/octet-stream');
    res.set('Cache-Control', 'private, no-store');
    res.send(fila.comprobante);
  } catch (err) {
    console.error('[GET /api/aportes/:id/comprobante]', err);
    res.status(500).json({ error: 'No se pudo abrir el comprobante.' });
  }
});

app.put('/api/aportes/:id', authenticate, requireGestorAportes, async (req, res) => {
  try {
    await asegurarTablaAportes();
    const estado = ['nuevo', 'confirmado', 'descartado'].includes(req.body?.estado) ? req.body.estado : null;
    if (!estado) return res.status(400).json({ error: 'Estado no válido.' });
    // Al confirmar se puede corregir el monto con lo que realmente llegó a la cuenta.
    const monto = req.body?.monto === undefined ? null : Math.max(0, Math.round(Number(req.body.monto) || 0));
    const { rowCount } = await pool.query(
      `UPDATE aportes SET estado = $1, monto = COALESCE($2, monto), revisado_por = $3, updated_at = NOW() WHERE id = $4`,
      [estado, monto, req.actor?.rut || null, Number(req.params.id) || 0]
    );
    if (!rowCount) return res.status(404).json({ error: 'No encontrado.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[PUT /api/aportes/:id]', err);
    res.status(500).json({ error: 'No se pudo guardar.' });
  }
});

app.get('/api/admin/respaldos', authenticate, requireRole('super_admin'), async (req, res) => {
  const cfg = getBackupConfig();
  const storage = getBackupStorageConfig();
  const config = await leerConfigRespaldos();
  let simulacion = null;
  let errorSimulacion = null;
  if (storage.uploadEnabled && storage.hasCoreConfig) {
    try {
      simulacion = await aplicarRetencionSpaces({ s3: crearClienteS3(storage), storage, soloSimular: true });
    } catch (error) {
      errorSimulacion = error.message;
    }
  }
  res.json({
    habilitado: cfg.enabled,
    programacion: cfg.cronExpr,
    almacenamiento: { subeASpaces: storage.uploadEnabled, configurado: storage.hasCoreConfig, bucket: storage.bucket || null },
    retencion: {
      activa: String(process.env.BACKUP_S3_RETENCION_APLICAR || 'false').toLowerCase() === 'true' || config.retencionAplicar === true,
      desdePanel: config.retencionAplicar === true,
      politica: { diarios: configRetencionSpaces().diarios, semanales: configRetencionSpaces().semanales, mensuales: configRetencionSpaces().mensuales },
      actualizadoPor: config.actualizadoPor || null,
      actualizado: config.actualizado || null,
    },
    simulacion,
    errorSimulacion,
    enCurso: isBackupRunning,
    ultimo: lastBackupRunStatus,
  });
});

app.put('/api/admin/respaldos', authenticate, requireRole('super_admin'), async (req, res) => {
  if (typeof req.body?.retencionAplicar !== 'boolean') return res.status(400).json({ error: 'Falta retencionAplicar (true/false).' });
  try {
    await asegurarTablaConfiguracion();
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('respaldos', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [JSON.stringify({ retencionAplicar: req.body.retencionAplicar }), req.actor?.rut || null]
    );
    console.log(`[RESPALDOS] Limpieza automática ${req.body.retencionAplicar ? 'ACTIVADA' : 'desactivada'} por ${req.actor?.rut}`);
    res.json({ ok: true, retencionAplicar: req.body.retencionAplicar });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/admin/respaldos/ejecutar', authenticate, requireRole('super_admin'), async (req, res) => {
  const result = await runDatabaseBackup({ trigger: `panel:${req.actor?.rut || 'super_admin'}` });
  if (result.skipped) return res.status(409).json({ error: result.reason || 'No se pudo iniciar el respaldo.', ...result });
  if (!result.ok) return res.status(500).json({ error: result.error || 'El respaldo falló.', ...result });
  return res.json(result);
});

app.post('/api/admin/backup-run', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Ejecución de backup deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para ejecutar backup.' });
  }

  const result = await runDatabaseBackup({ trigger: 'manual_api' });
  if (!result.ok && !result.skipped) {
    return res.status(500).json(result);
  }
  if (result.skipped) {
    return res.status(409).json(result);
  }
  return res.json(result);
});

app.get('/api/admin/data-quality', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta de calidad deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar calidad.' });
  }

  try {
    const quality = await obtenerResumenCalidadDatos();
    return res.json({ ok: true, quality, generatedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(500).json({ error: 'No se pudo calcular calidad de datos.', detail: error.message });
  }
});

app.get('/api/admin/data-quality/details', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta de detalle deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar detalle de calidad.' });
  }

  try {
    const detail = await obtenerDetalleCalidadDatos();
    return res.json({ ok: true, detail, generatedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(500).json({ error: 'No se pudo calcular detalle de calidad.', detail: error.message });
  }
});

app.get('/api/admin/jugadores-rut-conflicts', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Consulta de conflictos deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para consultar conflictos de jugadores.' });
  }

  try {
    const detail = await obtenerConflictosRutJugadoresSheet();
    return res.json({ ok: true, detail, generatedAt: new Date().toISOString() });
  } catch (error) {
    return res.status(500).json({ error: 'No se pudo calcular conflictos de jugadores.', detail: error.message });
  }
});

app.post('/api/admin/jugadores-rut-conflicts/resolve', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Resolucion de conflictos deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para resolver conflictos de jugadores.' });
  }

  const {
    rut,
    filaSheet,
    accion = 'correccion_manual',
    observaciones = '',
    usuario = 'superadmin',
  } = req.body || {};

  if (!String(rut || '').trim()) {
    return res.status(400).json({ error: 'rut es obligatorio para registrar la resolucion.' });
  }

  try {
    await pool.query(
      `INSERT INTO auditoria (
         usuario_id,
         tabla_afectada,
         tipo_accion,
         registro_id,
         valores_anteriores,
         valores_nuevos,
         ip_usuario,
         descripcion
       ) VALUES (
         NULL,
         'jugadores',
         'resolver_conflicto_rut',
         NULL,
         $1::json,
         $2::json,
         $3,
         $4
       )`,
      [
        JSON.stringify({ rut, filaSheet: filaSheet || null, estado: 'pendiente_revision' }),
        JSON.stringify({ accion, observaciones, usuario }),
        req.ip || req.headers['x-forwarded-for'] || 'desconocida',
        `Conflicto de RUT resuelto por superadmin. RUT: ${rut}${filaSheet ? ` | Fila sheet: ${filaSheet}` : ''}`,
      ]
    );

    return res.json({ ok: true, message: 'Resolucion registrada en auditoria.' });
  } catch (error) {
    return res.status(500).json({ error: 'No se pudo registrar la resolucion del conflicto.', detail: error.message });
  }
});

app.post('/api/admin/sync-sheets', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Sincronizacion deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para sincronizar.' });
  }

  if (isSheetsSyncRunning) {
    return res.status(409).json({ error: 'Ya hay una sincronizacion en curso.' });
  }

  isSheetsSyncRunning = true;
  lastSheetsSyncStatus = {
    status: 'running',
    startedAt: new Date().toISOString(),
    syncedAt: lastSheetsSyncStatus?.syncedAt || null,
    totals: lastSheetsSyncStatus?.totals || null,
    mode: 'incremental',
  };

  try {
    const result = await runImportFromSheets({ logger: console, incrementalOnly: true });
    const totals = result.summary.reduce(
      (acc, item) => {
        acc.total += item.total;
        acc.importadas += item.imported;
        acc.omitidas += item.skipped;
        acc.errores += item.errors;
        return acc;
      },
      { total: 0, importadas: 0, omitidas: 0, errores: 0 }
    );

    lastSheetsSyncStatus = {
      status: 'success',
      sheetId: result.sheetId,
      totals,
      detail: result.summary,
      mode: 'incremental',
      startedAt: lastSheetsSyncStatus?.startedAt || new Date().toISOString(),
      syncedAt: new Date().toISOString(),
    };

    return res.json({
      ok: true,
      sheetId: result.sheetId,
      totals,
      detail: result.summary,
      mode: 'incremental',
      qualitySummary: result.qualitySummary || null,
      syncedAt: new Date().toISOString(),
    });
  } catch (error) {
    lastSheetsSyncStatus = {
      status: 'error',
      startedAt: lastSheetsSyncStatus?.startedAt || new Date().toISOString(),
      syncedAt: new Date().toISOString(),
      error: error.message,
    };
    return res.status(500).json({
      error: 'Fallo la sincronizacion desde Google Sheets.',
      detail: error.message,
    });
  } finally {
    isSheetsSyncRunning = false;
  }
});

app.post('/api/admin/sync-sheets/export', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Exportacion deshabilitada: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para exportar a Google Sheets.' });
  }

  try {
    const result = await sheetsSyncManager.syncAllMappedTables();
    if (!result.ok) {
      return res.status(400).json(result);
    }
    return res.json(result);
  } catch (error) {
    return res.status(500).json({
      error: 'No se pudo exportar la base de datos al Google Sheet.',
      detail: error.message,
    });
  }
});

// Repara el vinculo por RUT entre jugadores y su cuenta apoderada para
// asignaciones hechas ANTES del fix que hizo que "asignar pupilo" tambien
// escribiera rut_apoderado (antes solo quedaba correo_apoderado). Empareja
// por correo_apoderado <-> cuentas.correo y completa el RUT faltante, sin
// tocar ningun otro campo.
app.post('/api/admin/backfill-rut-apoderado', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Backfill deshabilitado: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para ejecutar el backfill.' });
  }

  try {
    const result = await pool.query(
      `UPDATE jugadores j
       SET rut_apoderado = c.rut, updated_at = NOW()
       FROM cuentas c
       WHERE COALESCE(TRIM(j.rut_apoderado), '') = ''
         AND COALESCE(TRIM(j.correo_apoderado), '') <> ''
         AND COALESCE(TRIM(c.rut), '') <> ''
         AND LOWER(TRIM(c.correo)) = LOWER(TRIM(j.correo_apoderado))
       RETURNING j.rut_jugador, j.nombres, j.correo_apoderado, j.rut_apoderado`
    );

    return res.json({
      ok: true,
      actualizados: result.rows.length,
      detalle: result.rows,
    });
  } catch (error) {
    return res.status(500).json({
      error: 'No se pudo ejecutar el backfill de rut_apoderado.',
      detail: error.message,
    });
  }
});

app.post('/api/admin/sync-sheets/webhook-ping', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Ping webhook deshabilitado: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para validar webhook.' });
  }

  const result = await sheetsWebhookSyncManager.sendPing();
  if (!result.ok) {
    return res.status(400).json(result);
  }

  return res.json({ ok: true, message: 'Webhook Google Sheets operativo.' });
});

app.post('/api/admin/sync-sheets/webhook-flush', async (req, res) => {
  const configuredToken = String(process.env.ADMIN_SYNC_TOKEN || '').trim();
  if (!configuredToken) {
    return res.status(503).json({
      error: 'Flush webhook deshabilitado: falta ADMIN_SYNC_TOKEN en variables de entorno.',
    });
  }

  const requestToken = getSyncTokenFromRequest(req);
  if (!requestToken || requestToken !== configuredToken) {
    return res.status(401).json({ error: 'Token invalido para forzar flush webhook.' });
  }

  try {
    await sheetsWebhookSyncManager.flush();
    return res.json({ ok: true, message: 'Flush webhook ejecutado.' });
  } catch (error) {
    console.error('[POST /api/admin/sync-sheets/webhook-flush]', error);
    return res.status(500).json({ ok: false, error: error.message });
  }
});

// ==========================================
// AUTH: LOGIN BÁSICO POR RUT/PASSWORD
// ==========================================
// skipSuccessfulRequests: solo cuentan los intentos fallidos — antes 10
// logins CORRECTOS seguidos también agotaban el cupo.
const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: limiteIp(10),
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' },
});

// Antes compartía authRateLimiter con /login: una familia equivocándose al
// escribir la clave nueva durante el cambio obligatorio de contraseña podía
// agotar el cupo y quedar bloqueada también para volver a iniciar sesión.
// Limiter propio, más holgado, porque acá no hay riesgo de fuerza bruta de
// credenciales (requiere ya conocer la contraseña actual).
const changePasswordRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.' },
});

// Bloqueo POR CUENTA (el limitador de arriba es por IP y no frena a quien
// cambia de red): 3 claves incorrectas seguidas bloquean la cuenta 15
// minutos. Los fallos más viejos que la ventana no cuentan. "Olvidé mi
// contraseña" (código) y un login correcto lo reinician.
const MAX_INTENTOS_CLAVE = 3;
const MINUTOS_BLOQUEO_CLAVE = 15;
const minutosBloqueoRestantes = async (idCuenta) => {
  const fila = (await pool.query(
    `SELECT CEIL(EXTRACT(EPOCH FROM (bloqueado_hasta - NOW())) / 60)::int AS min FROM cuentas WHERE id = $1 AND bloqueado_hasta > NOW()`,
    [idCuenta]
  )).rows[0];
  return fila ? Math.max(1, fila.min) : 0;
};
const registrarFalloClave = async (idCuenta) => {
  const fila = (await pool.query(
    `UPDATE cuentas SET
       intentos_fallidos = CASE WHEN ultimo_fallo_clave IS NULL OR ultimo_fallo_clave < NOW() - make_interval(mins => $2)
                                THEN 1 ELSE intentos_fallidos + 1 END,
       ultimo_fallo_clave = NOW()
     WHERE id = $1 RETURNING intentos_fallidos`,
    [idCuenta, MINUTOS_BLOQUEO_CLAVE]
  )).rows[0];
  const intentos = fila?.intentos_fallidos || 0;
  if (intentos >= MAX_INTENTOS_CLAVE) {
    await pool.query(
      `UPDATE cuentas SET bloqueado_hasta = NOW() + make_interval(mins => $2), intentos_fallidos = 0, ultimo_fallo_clave = NULL WHERE id = $1`,
      [idCuenta, MINUTOS_BLOQUEO_CLAVE]
    );
    return { bloqueada: true, restantes: 0 };
  }
  return { bloqueada: false, restantes: MAX_INTENTOS_CLAVE - intentos };
};
const reiniciarFallosClave = (idCuenta) => pool.query(
  `UPDATE cuentas SET intentos_fallidos = 0, ultimo_fallo_clave = NULL, bloqueado_hasta = NULL
   WHERE id = $1 AND (intentos_fallidos > 0 OR bloqueado_hasta IS NOT NULL)`,
  [idCuenta]
);
const mensajeBloqueo = (min) => `Por seguridad tu cuenta quedó bloqueada tras ${MAX_INTENTOS_CLAVE} intentos fallidos. Inténtalo en ${min} minuto${min === 1 ? '' : 's'} o usa "¿Primera vez u olvidaste tu contraseña?".`;
const respuestaFalloClave = async (res, idCuenta) => {
  const { bloqueada, restantes } = await registrarFalloClave(idCuenta);
  if (bloqueada) return res.status(429).json({ error: mensajeBloqueo(MINUTOS_BLOQUEO_CLAVE), code: 'CUENTA_BLOQUEADA' });
  return res.status(401).json({
    error: `Credenciales inválidas. Te queda${restantes === 1 ? '' : 'n'} ${restantes} intento${restantes === 1 ? '' : 's'} antes del bloqueo.`,
    intentos_restantes: restantes,
  });
};

app.post('/api/auth/login', authRateLimiter, async (req, res) => {
  const { rut, password } = req.body;

  if (!rut || !password) {
    return res.status(400).json({ error: 'rut y password son obligatorios' });
  }

  try {
    const rutNormalizado = normalizarRut(rut);
    let cuentaFinal = await obtenerCuentaPorRutNormalizado(rutNormalizado);

    if (!cuentaFinal && String(password) === CLAVE_INICIAL_LEGADA && !claveInicialPermitida()) {
      return res.status(403).json({ error: MENSAJE_CLAVE_INICIAL_CERRADA, code: 'CLAVE_INICIAL_CERRADA' });
    }

    if (!cuentaFinal) {
      const cuentaProvisionada = await provisionarCuentaJugadorSiCorresponde({ rutNormalizado, password });
      if (!cuentaProvisionada) {
        return res.status(401).json({ error: 'Credenciales inválidas' });
      }
      cuentaFinal = cuentaProvisionada;
    }

    const cuenta = cuentaFinal;
    if (cuenta.estado && String(cuenta.estado).toLowerCase() !== 'activo') {
      return res.status(403).json({ error: 'Cuenta inactiva' });
    }

    const rolDb = String(cuenta.rol || '').toLowerCase();
    const esJugador = rolDb === 'jugador';

    if (!String(cuenta.password || '').trim() && esJugador && String(password || '') === '12345') {
      const passwordHashDefault = await hashPassword('12345');
      await pool.query(
        `UPDATE cuentas
         SET password = $2,
             forzar_clave = true,
             updated_at = NOW()
         WHERE id = $1`,
        [cuenta.id, passwordHashDefault]
      );
      cuentaFinal = await obtenerCuentaPorRutNormalizado(rutNormalizado);
    }

    const minBloqueo = await minutosBloqueoRestantes(cuentaFinal.id);
    if (minBloqueo) return res.status(429).json({ error: mensajeBloqueo(minBloqueo), code: 'CUENTA_BLOQUEADA' });

    const { valid, needsRehash } = await verifyPassword(password, cuentaFinal.password);
    if (!valid) return respuestaFalloClave(res, cuentaFinal.id);
    await reiniciarFallosClave(cuentaFinal.id);

    // Con correo real cargado, la clave inicial "12345" o una clave marcada
    // para cambio (forzar_clave: reseteada por un admin o expuesta en la
    // planilla) ya no dan acceso: se envía un código al correo y la persona
    // crea su contraseña con él. Sin correo, sigue el flujo anterior.
    const debeUsarCodigo = esCorreoReal(cuentaFinal.correo)
      && correoDisponible()
      && (String(password) === CLAVE_INICIAL_LEGADA || Boolean(cuentaFinal.forzar_clave));
    if (debeUsarCodigo) {
      const envio = await generarYEnviarCodigoAcceso(cuentaFinal);
      return res.status(403).json({
        error: `Por seguridad, crea tu contraseña con el código que enviamos a ${envio.destino}.`,
        code: 'USAR_CODIGO_CORREO',
        destino: envio.destino,
      });
    }

    // Sin correo: la clave inicial y las claves marcadas para cambio (forzar_clave,
    // incluidas las que quedaron expuestas) ya no dan acceso pasada la fecha de
    // transición; la persona pide un código de activación al club (WhatsApp).
    if (!claveInicialPermitida() && (String(password) === CLAVE_INICIAL_LEGADA || Boolean(cuentaFinal.forzar_clave))) {
      return res.status(403).json({ error: MENSAJE_CLAVE_INICIAL_CERRADA, code: 'CLAVE_INICIAL_CERRADA' });
    }

    if (needsRehash) {
      const passwordHash = await hashPassword(password);
      await pool.query(
        `UPDATE cuentas SET password = $1, updated_at = NOW() WHERE id = $2`,
        [passwordHash, cuentaFinal.id]
      );
    }

    const rolSistema = rolDb === 'super_admin' || rolDb === 'superadmin' ? 'super_admin' : rolDb || 'jugador';
    const token = signToken({ id: cuentaFinal.id, rut: formatearRut(cuentaFinal.rut), rol: rolSistema });

    res.json({
      ok: true,
      token,
      user: {
        id: cuentaFinal.id,
        nombre: `${cuentaFinal.nombres || ''} ${cuentaFinal.apellido_paterno || ''}`.trim() || cuentaFinal.correo,
        correo: cuentaFinal.correo,
        rut: formatearRut(cuentaFinal.rut),
        rol: rolSistema,
        perfil_principal: cuentaFinal.perfil_principal || rolSistema,
        forzar_clave: Boolean(cuentaFinal.forzar_clave),
        // La app muestra el selector de perfil y Permisos solo a las cuentas dueñas.
        es_dueno_sistema: esDuenoSistema(cuentaFinal.rut),
        foto_perfil_url: cuentaFinal.foto_perfil_url || null,
        requiere_foto_perfil: Boolean(cuentaFinal.requiere_foto_perfil),
        // Pasos obligatorios del primer ingreso (aviso de datos y correo).
        consentimiento_version: cuentaFinal.consentimiento_version || null,
        correo_registrado: esCorreoReal(cuentaFinal.correo),
        correo_disponible: correoDisponible(),
        access_profiles: rolSistema === 'super_admin'
          ? ['super_admin', 'admin', 'staff', 'jugador', 'visita']
          : [rolSistema]
      }
    });
  } catch (err) {
    console.error('[POST /api/auth/login]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// AUTH: CÓDIGO DE ACCESO POR CORREO
// ==========================================
// Primer ingreso y "Olvidé mi contraseña": se envía un código de 6 dígitos al
// correo registrado de la cuenta. Reemplaza la clave inicial "12345" (que
// cualquiera con el RUT podía usar) y las claves que quedaron expuestas en la
// planilla pública, para toda cuenta que tenga un correo real cargado.
const CODIGO_MINUTOS_VIGENCIA = 15;
const CODIGO_MAX_INTENTOS = 5;
const CODIGO_SEGUNDOS_ENTRE_ENVIOS = 60;
const CLAVE_INICIAL_LEGADA = '12345';

// Cierre de la clave inicial "12345" (y de claves forzar_clave) para cuentas
// SIN correo. CLAVE_INICIAL_HASTA=AAAA-MM-DD mantiene el acceso anterior
// hasta ese día inclusive (transición anunciada); sin la variable queda
// cerrada. Las cuentas con correo ya usan el código por correo.
const claveInicialPermitida = () => {
  const hasta = String(process.env.CLAVE_INICIAL_HASTA || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(hasta)) return false;
  const hoyChile = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  return hoyChile <= hasta;
};
const MENSAJE_CLAVE_INICIAL_CERRADA = 'La clave inicial ya no está habilitada. Pide al club tu código de activación (te llega por WhatsApp) e ingrésalo en "¿Primera vez u olvidaste tu contraseña?" → "Tengo un código del club".';

const ensureCodigosAccesoTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS codigos_acceso (
      id SERIAL PRIMARY KEY,
      cuenta_id INTEGER NOT NULL,
      codigo_hash TEXT NOT NULL,
      expira_en TIMESTAMPTZ NOT NULL,
      intentos INTEGER NOT NULL DEFAULT 0,
      usado_en TIMESTAMPTZ,
      creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // proposito: 'acceso' (crear/restablecer clave) o 'verificar_correo'
  // (correo_destino = dirección que se está verificando). creado_por: id
  // del admin que generó un código de activación entregado por WhatsApp.
  await pool.query("ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS proposito VARCHAR(30) NOT NULL DEFAULT 'acceso'");
  await pool.query('ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS correo_destino TEXT');
  await pool.query('ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS creado_por INTEGER');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_codigos_acceso_cuenta ON codigos_acceso (cuenta_id, creado_en DESC)');
  // Limpieza: códigos vencidos hace más de un día ya no sirven para nada.
  await pool.query("DELETE FROM codigos_acceso WHERE expira_en < NOW() - INTERVAL '1 day'");
};

const codigoRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes de código. Espera unos minutos e inténtalo de nuevo.' },
});

// Crea un código de 6 dígitos (guardado con hash) e invalida los anteriores
// pendientes del mismo propósito. Devuelve el código en claro SOLO a quien
// lo va a entregar (correo o admin); nunca se vuelve a poder leer.
// db: el client de una transacción en curso (p. ej. con la cuenta recién creada).
const crearCodigo = async ({ cuentaId, proposito, minutos, correoDestino = null, creadoPor = null, db = pool }) => {
  const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const codigoHash = await hashPassword(codigo);
  await db.query(
    'UPDATE codigos_acceso SET usado_en = NOW() WHERE cuenta_id = $1 AND proposito = $2 AND usado_en IS NULL',
    [cuentaId, proposito]
  );
  const insertado = await db.query(
    `INSERT INTO codigos_acceso (cuenta_id, codigo_hash, expira_en, proposito, correo_destino, creado_por)
     VALUES ($1, $2, NOW() + ($3 || ' minutes')::interval, $4, $5, $6)
     RETURNING expira_en`,
    [cuentaId, codigoHash, String(minutos), proposito, correoDestino, creadoPor]
  );
  return { codigo, expiraEn: insertado.rows[0].expira_en };
};

// Devuelve { enviado, destino } — no lanza si la cuenta no tiene correo.
const generarYEnviarCodigoAcceso = async (cuenta) => {
  if (!cuenta?.id || !esCorreoReal(cuenta.correo)) return { enviado: false, destino: null };
  const destino = enmascararCorreo(cuenta.correo);

  const reciente = await pool.query(
    `SELECT 1 FROM codigos_acceso
     WHERE cuenta_id = $1 AND proposito = 'acceso' AND creado_por IS NULL AND usado_en IS NULL
       AND creado_en > NOW() - ($2 || ' seconds')::interval
     LIMIT 1`,
    [cuenta.id, String(CODIGO_SEGUNDOS_ENTRE_ENVIOS)]
  );
  if (reciente.rows.length > 0) return { enviado: true, destino, reenvioReciente: true };

  const { codigo } = await crearCodigo({ cuentaId: cuenta.id, proposito: 'acceso', minutos: CODIGO_MINUTOS_VIGENCIA });

  const nombre = String(cuenta.nombres || '').trim().split(' ')[0] || '';
  const saludo = nombre ? `Hola ${nombre}:` : 'Hola:';
  await enviarCorreo({
    para: cuenta.correo,
    asunto: `Tu código de acceso: ${codigo}`,
    texto: `${saludo}\n\nTu código para crear tu contraseña en la app del Club Centro de Cultura Física es: ${codigo}\n\nVence en ${CODIGO_MINUTOS_VIGENCIA} minutos. Si no lo pediste, ignora este correo: tu cuenta sigue segura.\n`,
    html: `<p>${saludo}</p><p>Tu código para crear tu contraseña en la app del Club Centro de Cultura Física es:</p><p style="font-size:28px;font-weight:800;letter-spacing:6px">${codigo}</p><p>Vence en ${CODIGO_MINUTOS_VIGENCIA} minutos. Si no lo pediste, ignora este correo: tu cuenta sigue segura.</p>`,
  });
  return { enviado: true, destino };
};

app.post('/api/auth/solicitar-codigo', codigoRateLimiter, async (req, res) => {
  const rut = String(req.body?.rut || '').trim();
  if (!rut) return res.status(400).json({ error: 'Ingresa tu RUT.' });
  // Sin SMTP: 200 con enviado=false (no 503: DigitalOcean reemplaza las
  // respuestas 503 por su propia página de error y el frontend no recibiría
  // este mensaje ni mostraría el botón de WhatsApp).
  if (!correoDisponible()) {
    return res.json({
      ok: false,
      enviado: false,
      code: 'CORREO_NO_CONFIGURADO',
      mensaje: 'Por ahora el club no envía códigos por correo. Pide tu código de activación al club por WhatsApp y úsalo en "Tengo un código del club".',
    });
  }
  try {
    const cuenta = await obtenerCuentaPorRutNormalizado(normalizarRut(rut));
    const activa = cuenta && (!cuenta.estado || String(cuenta.estado).toLowerCase() === 'activo');
    const resultado = activa ? await generarYEnviarCodigoAcceso(cuenta) : { enviado: false, destino: null };
    if (!resultado.enviado) {
      return res.json({
        ok: true,
        enviado: false,
        mensaje: 'No encontramos un correo registrado para ese RUT. Contacta al club para que lo agregue a tu cuenta.',
      });
    }
    return res.json({
      ok: true,
      enviado: true,
      destino: resultado.destino,
      mensaje: `Te enviamos un código de 6 dígitos a ${resultado.destino}. Revisa también la carpeta de spam.`,
    });
  } catch (err) {
    console.error('[POST /api/auth/solicitar-codigo]', err);
    return res.status(500).json({ error: 'No se pudo enviar el código. Inténtalo de nuevo en unos minutos.' });
  }
});

app.post('/api/auth/canjear-codigo', authRateLimiter, async (req, res) => {
  const rut = String(req.body?.rut || '').trim();
  const codigo = String(req.body?.codigo || '').replace(/\D/g, '');
  const nuevaClave = String(req.body?.nuevaClave || '').trim();
  if (!rut || codigo.length !== 6) return res.status(400).json({ error: 'Ingresa el código de 6 dígitos que llegó a tu correo.' });
  if (nuevaClave.length < 5) return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 5 caracteres.' });
  if (nuevaClave === CLAVE_INICIAL_LEGADA) return res.status(400).json({ error: 'Elige una contraseña distinta a la clave inicial.' });

  try {
    const cuenta = await obtenerCuentaPorRutNormalizado(normalizarRut(rut));
    const pendiente = cuenta?.id ? (await pool.query(
      `SELECT id, codigo_hash, intentos FROM codigos_acceso
       WHERE cuenta_id = $1 AND proposito = 'acceso' AND usado_en IS NULL AND expira_en > NOW()
       ORDER BY id DESC LIMIT 1`,
      [cuenta.id]
    )).rows[0] : null;
    if (!pendiente) {
      return res.status(400).json({ error: 'El código venció o ya se usó. Pide uno nuevo.' });
    }
    if (pendiente.intentos >= CODIGO_MAX_INTENTOS) {
      await pool.query('UPDATE codigos_acceso SET usado_en = NOW() WHERE id = $1', [pendiente.id]);
      return res.status(429).json({ error: 'Demasiados intentos con ese código. Pide uno nuevo.' });
    }
    const { valid } = await verifyPassword(codigo, pendiente.codigo_hash);
    if (!valid) {
      await pool.query('UPDATE codigos_acceso SET intentos = intentos + 1 WHERE id = $1', [pendiente.id]);
      const restantes = CODIGO_MAX_INTENTOS - pendiente.intentos - 1;
      return res.status(400).json({ error: `Código incorrecto. Te quedan ${Math.max(0, restantes)} intento${restantes === 1 ? '' : 's'}.` });
    }

    await pool.query(
      'UPDATE cuentas SET password = $1, forzar_clave = false, intentos_fallidos = 0, ultimo_fallo_clave = NULL, bloqueado_hasta = NULL, updated_at = NOW() WHERE id = $2',
      [await hashPassword(nuevaClave), cuenta.id]
    );
    await pool.query("UPDATE codigos_acceso SET usado_en = NOW() WHERE cuenta_id = $1 AND proposito = 'acceso' AND usado_en IS NULL", [cuenta.id]);
    return res.json({ ok: true, mensaje: 'Listo: tu nueva contraseña quedó guardada. Ya puedes ingresar.' });
  } catch (err) {
    console.error('[POST /api/auth/canjear-codigo]', err);
    return res.status(500).json({ error: 'No se pudo guardar la nueva contraseña. Inténtalo de nuevo.' });
  }
});

// ==========================================
// CONSENTIMIENTO DE DATOS PERSONALES (Ley 19.628 / Ley 21.719)
// ==========================================
// Cada cuenta debe aceptar el aviso de privacidad vigente (versión en
// src/legal/avisoPrivacidad.js). Se guarda la versión aceptada en cuentas
// y cada aceptación queda registrada con fecha, IP y navegador como
// respaldo (consentimientos_datos), sin borrarse.
const ensureConsentimientoDatos = async () => {
  await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS consentimiento_version VARCHAR(40)');
  await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS consentimiento_aceptado_en TIMESTAMPTZ');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS consentimientos_datos (
      id SERIAL PRIMARY KEY,
      cuenta_id INTEGER NOT NULL,
      version VARCHAR(40) NOT NULL,
      acepta_tratamiento BOOLEAN NOT NULL,
      acepta_datos_salud BOOLEAN NOT NULL,
      autoriza_imagen BOOLEAN NOT NULL DEFAULT false,
      ip VARCHAR(64),
      user_agent TEXT,
      aceptado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  // tipo_registro: 'consentimiento' | 'consentimiento_14_15' | 'lectura_menor_14'
  // (art. 16 quáter); edad_titular al momento de aceptar.
  await pool.query("ALTER TABLE consentimientos_datos ADD COLUMN IF NOT EXISTS tipo_registro VARCHAR(30) NOT NULL DEFAULT 'consentimiento'");
  await pool.query('ALTER TABLE consentimientos_datos ADD COLUMN IF NOT EXISTS edad_titular INTEGER');
  await pool.query('CREATE INDEX IF NOT EXISTS idx_consentimientos_cuenta ON consentimientos_datos (cuenta_id, aceptado_en DESC)');
  columnasTablaCache.delete('cuentas');
};

// Tramo de edad del titular (art. 16 quáter Ley 19.628 mod. por Ley 21.719):
// menores de 14 → consiente su madre/padre/apoderado; 14–15 → consiente sus
// datos pero no los sensibles (salud); 16–17 y adultos → todo. Solo aplica a
// la persona cuya ficha de deportista tiene el mismo RUT que la cuenta; un
// deportista sin fecha de nacimiento se trata con la regla más protectora.
const tramoConsentimientoDeActor = async (actor) => {
  const rut = normalizarRutParaComparar(actor?.rut || '');
  if (!rut) return { tramo: 'adulto', edad: null };
  const ficha = (await pool.query(
    "SELECT fecha_nacimiento FROM jugadores WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = $1 LIMIT 1",
    [rut]
  )).rows[0];
  if (!ficha) return { tramo: 'adulto', edad: null };
  const edad = calcularEdad(ficha.fecha_nacimiento);
  if (edad === null || edad < 14) return { tramo: 'nino', edad };
  if (edad < 16) return { tramo: 'adolescente14', edad };
  if (edad < 18) return { tramo: 'adolescente16', edad };
  return { tramo: 'adulto', edad };
};

app.get('/api/consentimiento/estado', authenticate, async (req, res) => {
  try {
    const idCuenta = Number.parseInt(String(req.actor?.id ?? ''), 10);
    const cuenta = Number.isFinite(idCuenta)
      ? (await pool.query('SELECT consentimiento_version, consentimiento_aceptado_en FROM cuentas WHERE id = $1', [idCuenta])).rows[0]
      : null;
    const { tramo, edad } = await tramoConsentimientoDeActor(req.actor);
    return res.json({
      tramo,
      edad,
      version_aceptada: cuenta?.consentimiento_version || null,
      aceptado_en: cuenta?.consentimiento_aceptado_en || null,
    });
  } catch (err) {
    console.error('[GET /api/consentimiento/estado]', err);
    return res.status(500).json({ error: 'No se pudo consultar el estado del aviso.' });
  }
});

app.post('/api/consentimiento', authenticate, async (req, res) => {
  const idCuenta = Number.parseInt(String(req.actor?.id ?? ''), 10);
  const version = String(req.body?.version || '').trim().slice(0, 40);
  if (!Number.isFinite(idCuenta)) return res.status(400).json({ error: 'Cuenta no válida.' });
  if (!version) return res.status(400).json({ error: 'Falta la versión del aviso.' });

  try {
    const { tramo, edad } = await tramoConsentimientoDeActor(req.actor);
    let aceptaTratamiento = req.body?.acepta_tratamiento === true;
    let aceptaSalud = req.body?.acepta_datos_salud === true;
    let autorizaImagen = req.body?.autoriza_imagen === true;
    let tipoRegistro = 'consentimiento';

    if (tramo === 'nino') {
      // Menor de 14: no consiente por sí mismo; solo deja constancia de que
      // fue informado. El consentimiento lo otorga su madre/padre/apoderado.
      if (req.body?.declara_lectura !== true) {
        return res.status(400).json({ error: 'Marca que leíste el aviso para continuar.' });
      }
      aceptaTratamiento = false;
      aceptaSalud = false;
      autorizaImagen = false;
      tipoRegistro = 'lectura_menor_14';
    } else if (tramo === 'adolescente14') {
      if (!aceptaTratamiento) return res.status(400).json({ error: 'Para usar la aplicación debes aceptar el tratamiento de tus datos.' });
      // Datos de salud de menores de 16: los autoriza su apoderado, no él.
      aceptaSalud = false;
      tipoRegistro = 'consentimiento_14_15';
    } else if (!aceptaTratamiento || !aceptaSalud) {
      return res.status(400).json({ error: 'Para usar la aplicación debes aceptar el tratamiento de datos y de datos de salud.' });
    }

    await pool.query(
      `INSERT INTO consentimientos_datos (cuenta_id, version, acepta_tratamiento, acepta_datos_salud, autoriza_imagen, ip, user_agent, tipo_registro, edad_titular)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [idCuenta, version, aceptaTratamiento, aceptaSalud, autorizaImagen, req.ip || null,
        String(req.headers['user-agent'] || '').slice(0, 400), tipoRegistro, edad]
    );
    await pool.query(
      `UPDATE cuentas SET consentimiento_version = $1, consentimiento_aceptado_en = NOW(),
         autorizacion_imagen = CASE WHEN $4 THEN autorizacion_imagen ELSE $2 END, updated_at = NOW()
       WHERE id = $3`,
      [version, autorizaImagen, idCuenta, tramo === 'nino']
    );
    return res.json({ ok: true, version, tramo });
  } catch (err) {
    console.error('[POST /api/consentimiento]', err);
    return res.status(500).json({ error: 'No se pudo registrar la aceptación. Inténtalo de nuevo.' });
  }
});

// ==========================================
// CORREO PROPIO: registrar y verificar (primer ingreso)
// ==========================================
// El dueño de la cuenta no puede cambiar su correo con PUT /api/cuentas/:id
// (sería "adoptar" pupilos ajenos vía correo_apoderado). Aquí sí puede, pero
// solo después de demostrar que recibe correo en esa dirección (código).
app.post('/api/cuentas/propia/correo/solicitar', codigoRateLimiter, authenticate, async (req, res) => {
  const idCuenta = Number.parseInt(String(req.actor?.id ?? ''), 10);
  const correo = String(req.body?.correo || '').trim().toLowerCase();
  if (!Number.isFinite(idCuenta)) return res.status(400).json({ error: 'Cuenta no válida.' });
  if (!esCorreoReal(correo)) return res.status(400).json({ error: 'Ingresa un correo válido.' });
  if (!correoDisponible()) return res.status(409).json({ error: 'El envío de correos no está disponible por ahora.', code: 'CORREO_NO_CONFIGURADO' });
  try {
    const ocupado = await pool.query('SELECT 1 FROM cuentas WHERE LOWER(correo) = $1 AND id <> $2 LIMIT 1', [correo, idCuenta]);
    if (ocupado.rows.length > 0) {
      return res.status(409).json({ error: 'Ese correo ya está registrado en otra cuenta. Si es tuyo, contacta al club.' });
    }
    const { codigo } = await crearCodigo({ cuentaId: idCuenta, proposito: 'verificar_correo', minutos: CODIGO_MINUTOS_VIGENCIA, correoDestino: correo });
    await enviarCorreo({
      para: correo,
      asunto: `Confirma tu correo: ${codigo}`,
      texto: `Tu código para confirmar este correo en la app del Club Centro de Cultura Física es: ${codigo}\n\nVence en ${CODIGO_MINUTOS_VIGENCIA} minutos. Si no lo pediste, ignora este mensaje.\n`,
      html: `<p>Tu código para confirmar este correo en la app del Club Centro de Cultura Física es:</p><p style="font-size:28px;font-weight:800;letter-spacing:6px">${codigo}</p><p>Vence en ${CODIGO_MINUTOS_VIGENCIA} minutos. Si no lo pediste, ignora este mensaje.</p>`,
    });
    return res.json({ ok: true, destino: enmascararCorreo(correo) });
  } catch (err) {
    console.error('[POST /api/cuentas/propia/correo/solicitar]', err);
    return res.status(500).json({ error: 'No se pudo enviar el código. Inténtalo de nuevo.' });
  }
});

app.post('/api/cuentas/propia/correo/confirmar', authRateLimiter, authenticate, async (req, res) => {
  const idCuenta = Number.parseInt(String(req.actor?.id ?? ''), 10);
  const codigo = String(req.body?.codigo || '').replace(/\D/g, '');
  if (!Number.isFinite(idCuenta) || codigo.length !== 6) return res.status(400).json({ error: 'Ingresa el código de 6 dígitos.' });
  try {
    const pendiente = (await pool.query(
      `SELECT id, codigo_hash, intentos, correo_destino FROM codigos_acceso
       WHERE cuenta_id = $1 AND proposito = 'verificar_correo' AND usado_en IS NULL AND expira_en > NOW()
       ORDER BY id DESC LIMIT 1`,
      [idCuenta]
    )).rows[0];
    if (!pendiente) return res.status(400).json({ error: 'El código venció. Pide uno nuevo.' });
    if (pendiente.intentos >= CODIGO_MAX_INTENTOS) {
      await pool.query('UPDATE codigos_acceso SET usado_en = NOW() WHERE id = $1', [pendiente.id]);
      return res.status(429).json({ error: 'Demasiados intentos con ese código. Pide uno nuevo.' });
    }
    const { valid } = await verifyPassword(codigo, pendiente.codigo_hash);
    if (!valid) {
      await pool.query('UPDATE codigos_acceso SET intentos = intentos + 1 WHERE id = $1', [pendiente.id]);
      return res.status(400).json({ error: 'Código incorrecto.' });
    }
    await pool.query('UPDATE cuentas SET correo = $1, updated_at = NOW() WHERE id = $2', [pendiente.correo_destino, idCuenta]);
    await pool.query('UPDATE codigos_acceso SET usado_en = NOW() WHERE id = $1', [pendiente.id]);
    sheetsSyncManager.enqueueTable('cuentas');
    return res.json({ ok: true, correo: pendiente.correo_destino });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Ese correo ya está registrado en otra cuenta.' });
    console.error('[POST /api/cuentas/propia/correo/confirmar]', err);
    return res.status(500).json({ error: 'No se pudo confirmar el correo.' });
  }
});

// ==========================================
// CÓDIGO DE ACTIVACIÓN ENTREGADO POR EL CLUB (WhatsApp / en persona)
// ==========================================
// Para cuentas sin correo: un admin genera un código (48 h, un solo uso) y
// lo entrega por WhatsApp o en persona. Se canjea igual que el del correo
// (POST /api/auth/canjear-codigo). El código en claro se devuelve solo en
// esta respuesta; en la BD queda con hash.
const CODIGO_ACTIVACION_HORAS = 48;

// Altas y bajas -> "Cuentas sin activar": activas que todavía no tienen clave
// propia (sin clave, o con la inicial pendiente de cambio). Desde
// CLAVE_INICIAL_HASTA solo pueden entrar con un código del club.
app.get('/api/admin/cuentas/sin-activar', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.id, (COALESCE(c.password, '') = '') AS sin_clave,
              (SELECT MAX(ca.expira_en) FROM codigos_acceso ca
                WHERE ca.cuenta_id = c.id AND ca.proposito = 'acceso' AND ca.usado_en IS NULL AND ca.expira_en > NOW()) AS codigo_vigente_hasta
       FROM cuentas c
       WHERE LOWER(TRIM(COALESCE(c.estado, ''))) <> ALL($1)
         AND (COALESCE(c.password, '') = '' OR c.forzar_clave = true)`,
      [[...ESTADOS_PERSONA_INACTIVOS]]
    );
    res.json({ clave_inicial_hasta: process.env.CLAVE_INICIAL_HASTA || null, cuentas: rows });
  } catch (err) {
    console.error('[GET /api/admin/cuentas/sin-activar]', err);
    res.status(500).json({ error: 'No se pudo listar las cuentas sin activar.' });
  }
});

app.post('/api/admin/cuentas/:id/codigo-activacion', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const idCuenta = Number.parseInt(String(req.params.id || ''), 10);
  if (!Number.isFinite(idCuenta)) return res.status(400).json({ error: 'Cuenta no válida.' });
  try {
    const cuenta = (await pool.query(
      'SELECT id, rut, nombres, apellido_paterno, correo, prefijo_tel, telefono, estado FROM cuentas WHERE id = $1',
      [idCuenta]
    )).rows[0];
    if (!cuenta) return res.status(404).json({ error: 'Cuenta no encontrada.' });
    // Con el código se crea una clave nueva: para una cuenta admin ajena equivale a tomarla.
    const objetivoRol = (await pool.query('SELECT rol FROM cuentas WHERE id = $1', [idCuenta])).rows[0]?.rol;
    if (esRolPrivilegiado(objetivoRol) && !esDuenoSistema(req.actor) && String(req.actor.id) !== String(idCuenta)) {
      return res.status(403).json({ error: 'Solo las cuentas dueñas del sistema generan códigos para administradores.' });
    }
    const { codigo, expiraEn } = await crearCodigo({
      cuentaId: idCuenta,
      proposito: 'acceso',
      minutos: CODIGO_ACTIVACION_HORAS * 60,
      creadoPor: Number.parseInt(String(req.actor?.id ?? ''), 10) || null,
    });
    // Trazabilidad (sin el código): quién generó un acceso para quién.
    await pool.query(
      `INSERT INTO auditoria (usuario_id, tabla_afectada, tipo_accion, registro_id, valores_nuevos, descripcion, ip_usuario)
       VALUES ($1, 'cuentas', 'POST', $2, $3::jsonb, $4, $5)`,
      [
        Number.parseInt(String(req.actor?.id ?? ''), 10) || null,
        idCuenta,
        JSON.stringify({ accion: 'codigo_activacion', vigencia_horas: CODIGO_ACTIVACION_HORAS }),
        'Código de activación generado para entregar por WhatsApp/en persona',
        req.ip || null,
      ]
    ).catch((error) => console.error('[AUDITORIA] codigo_activacion:', error.message));

    const digitos = `${String(cuenta.prefijo_tel || '').replace(/\D/g, '')}${String(cuenta.telefono || '').replace(/\D/g, '')}`;
    return res.json({
      ok: true,
      codigo,
      expira_en: expiraEn,
      vigencia_horas: CODIGO_ACTIVACION_HORAS,
      rut: cuenta.rut,
      nombre: `${cuenta.nombres || ''} ${cuenta.apellido_paterno || ''}`.trim(),
      telefono: digitos,
      correo_registrado: esCorreoReal(cuenta.correo),
      cuenta_activa: !cuenta.estado || String(cuenta.estado).toLowerCase() === 'activo',
    });
  } catch (err) {
    console.error('[POST /api/admin/cuentas/:id/codigo-activacion]', err);
    return res.status(500).json({ error: 'No se pudo generar el código.' });
  }
});

app.post('/api/auth/change-password', changePasswordRateLimiter, async (req, res) => {
  const { rut, currentPassword, newPassword } = req.body;

  if (!rut || !newPassword) {
    return res.status(400).json({ error: 'rut y newPassword son obligatorios' });
  }

  const nuevaClave = String(newPassword).trim();
  if (nuevaClave.length < 5) {
    return res.status(400).json({ error: 'La nueva contraseña debe tener al menos 5 caracteres.' });
  }

  try {
    const rutNormalizado = normalizarRut(rut);
    const result = await pool.query(
      `SELECT id, password
       FROM cuentas
       WHERE UPPER(REPLACE(REPLACE(rut, '.', ''), '-', '')) = $1
       LIMIT 1`,
      [rutNormalizado]
    );

    // Mismo mensaje exista o no el RUT: antes el 404 servía para saber qué RUT tienen cuenta.
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'La contraseña actual no coincide.' });
    }

    const cuenta = result.rows[0];
    const minBloqueo = await minutosBloqueoRestantes(cuenta.id);
    if (minBloqueo) return res.status(429).json({ error: mensajeBloqueo(minBloqueo), code: 'CUENTA_BLOQUEADA' });
    const { valid } = await verifyPassword(currentPassword, cuenta.password);
    if (!valid) return respuestaFalloClave(res, cuenta.id);
    await reiniciarFallosClave(cuenta.id);

    const nuevaClaveHash = await hashPassword(nuevaClave);
    await pool.query(
      `UPDATE cuentas
       SET password = $1,
           forzar_clave = false,
           updated_at = NOW()
       WHERE id = $2`,
      [nuevaClaveHash, cuenta.id]
    );

    return res.json({ ok: true, message: 'Contraseña actualizada correctamente.' });
  } catch (err) {
    console.error('[POST /api/auth/change-password]', err);
    return res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 1. ENDPOINTS: COMUNICACIONES
// ==========================================

// GET: Todas las comunicaciones
const ACADEMIA_TIPOS_LOWER = new Set(['academia-video', 'academia-imagen', 'academia-documento']);

// Sin sesión (visitante del feed público de Noticias) o con sesión pero sin
// módulo staff: nunca ve contenido de Academia sin publicar ni fuera de la
// rama/categoría de sus propios pupilos. Antes esta ruta era 100% pública y
// sin filtrar — cualquiera con la URL veía todo, incluido material docente.
const filtrarComunicacionesParaActor = async (filas, actor) => {
  const esProfesor = actor && ['staff', 'admin', 'super_admin'].includes(normalizarRol(actor.rol));
  if (esProfesor) return filas;

  if (!actor) {
    return filas.filter((f) => f.publica === true && !ACADEMIA_TIPOS_LOWER.has(String(f.tipo || '').toLowerCase()));
  }

  const pupilos = await obtenerPupilosDeActor(actor);
  return filas.filter((f) => {
    if (!ACADEMIA_TIPOS_LOWER.has(String(f.tipo || '').toLowerCase())) return true;
    if (f.activo === false) return false;
    return academiaContenidoEsVisibleParaPupilos(f, pupilos);
  });
};

app.get('/api/comunicaciones', authenticateOpcional, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        id, titulo, cuerpo_texto, tipo, rama, categoria, urgencia,
        solicita_asistencia, asistencias,
        COALESCE((SELECT jsonb_object_agg(x.tipo, x.n) FROM (
          SELECT r.tipo, COUNT(*)::int AS n FROM comunicacion_reacciones r WHERE r.comunicacion_id = c.id GROUP BY r.tipo
        ) x), '{}'::jsonb) AS reacciones,
        (SELECT r.tipo FROM comunicacion_reacciones r WHERE r.comunicacion_id = c.id AND r.rut_norm = $1) AS mi_reaccion,
        citacion_id, convocatoria_ruts, convocatoria_alertas_morosidad,
        responsable_nombre, responsable_rol, categorias_objetivo,
        creado_por, academia_video_id, activo, publica,
        created_at as fecha
      FROM comunicaciones c
      ORDER BY created_at DESC
    `, [req.actor ? normalizarRutParaComparar(req.actor.rut) : '']);
    res.json(await filtrarComunicacionesParaActor(result.rows, req.actor));
  } catch (err) {
    console.error('Error:', err);
    res.status(500).json({ error: err.message });
  }
});

const TIPOS_REACCION = new Set(['love', 'great', 'sad']);
const reaccionRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas reacciones seguidas. Espera un momento.' },
});

// Reaccionar: misma reacción otra vez la quita; otra distinta la reemplaza.
app.post('/api/comunicaciones/:id/reaccion', reaccionRateLimiter, authenticate, async (req, res) => {
  const tipo = String(req.body?.tipo || '');
  const id = Number(req.params.id);
  if (!TIPOS_REACCION.has(tipo) || !Number.isInteger(id)) return res.status(400).json({ error: 'Reacción inválida.' });
  const rut = normalizarRutParaComparar(req.actor.rut);
  if (!rut) return res.status(403).json({ error: 'Inicia sesión para reaccionar.' });
  try {
    const existe = (await pool.query('SELECT 1 FROM comunicaciones WHERE id = $1', [id])).rowCount;
    if (!existe) return res.status(404).json({ error: 'La publicación ya no existe.' });
    const quitada = await pool.query(
      'DELETE FROM comunicacion_reacciones WHERE comunicacion_id = $1 AND rut_norm = $2 AND tipo = $3', [id, rut, tipo]
    );
    if (!quitada.rowCount) {
      await pool.query(
        `INSERT INTO comunicacion_reacciones (comunicacion_id, rut_norm, tipo) VALUES ($1, $2, $3)
         ON CONFLICT (comunicacion_id, rut_norm) DO UPDATE SET tipo = EXCLUDED.tipo, creado_en = NOW()`,
        [id, rut, tipo]
      );
    }
    const { rows } = await pool.query(
      'SELECT tipo, COUNT(*)::int AS n FROM comunicacion_reacciones WHERE comunicacion_id = $1 GROUP BY tipo', [id]
    );
    res.json({ reacciones: Object.fromEntries(rows.map((r) => [r.tipo, r.n])), mi_reaccion: quitada.rowCount ? null : tipo });
  } catch (err) {
    console.error('[POST /api/comunicaciones/:id/reaccion]', err);
    res.status(500).json({ error: 'No se pudo guardar la reacción.' });
  }
});

// GET: Comunicación por ID
app.get('/api/comunicaciones/:id', authenticateOpcional, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM comunicaciones WHERE id = $1',
      [req.params.id]
    );
    const fila = result.rows[0];
    if (!fila) return res.json({});
    const visibles = await filtrarComunicacionesParaActor([fila], req.actor);
    res.json(visibles[0] || {});
  } catch (err) {
    console.error('[GET /api/comunicaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: sube un archivo de video para una comunicación del Muro (no de
// Academia — mismo tipo de subida, reutiliza la tabla academia_videos
// porque es genérica: solo guarda el blob y lo sirve con soporte de Range,
// nada ahí es específico de Academia). Devuelve solo la URL; crear la
// comunicación en sí sigue el flujo normal de POST /api/comunicaciones,
// igual que ya pasa con imagen (subir → pegar URL en cuerpo_texto → Publicar).
app.post('/api/comunicaciones/video', authenticate, requireRole('staff', 'admin', 'super_admin'), uploadVideoMemoria.single('archivo'), academiaParaCategoriasDelStaff(), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debes seleccionar un archivo de video.' });
    }
    const extension = path.extname(req.file.originalname).toLowerCase() || '.mp4';
    const filename = `comunicacion-video-${Date.now()}${extension}`;

    const inserted = await pool.query(
      `INSERT INTO academia_videos (titulo, filename, mime_type, file_data, tamano_bytes, subido_por)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id`,
      [filename, filename, req.file.mimetype, req.file.buffer, req.file.size, req.actor.rut]
    );
    const id = inserted.rows[0].id;
    // Misma convención de ruta relativa que usa Academia (ver comentario en
    // GET /api/academia-videos/file/:id): el frontend la resuelve contra
    // API_BASE_URL_CONFIG, no contra el origen de Vite.
    return res.status(201).json({ id, url: `academia-videos/file/${id}?sig=${firmarArchivoAcademia('video', id)}` });
  } catch (error) {
    console.error('[POST /api/comunicaciones/video]', error);
    return res.status(500).json({ error: error.message || 'No se pudo subir el video.' });
  }
});

// POST: Crear comunicación. requireRole (no requireModule('admin_dashboard'))
// porque 'staff' publica material de Academia desde este mismo endpoint y no
// tiene el módulo admin_dashboard — antes quedaba bloqueado con 403.
app.post('/api/comunicaciones', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff({ soloSiAcademia: true }), async (req, res) => {
  const {
    titulo, cuerpo_texto, tipo, rama, categoria, urgencia, solicita_asistencia,
    citacion_id, convocatoria_ruts, convocatoria_alertas_morosidad,
    responsable_nombre, responsable_rol, categorias_objetivo, publica,
  } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO comunicaciones
       (titulo, cuerpo_texto, tipo, rama, categoria, urgencia, solicita_asistencia, reacciones, asistencias,
        citacion_id, convocatoria_ruts, convocatoria_alertas_morosidad, responsable_nombre, responsable_rol, categorias_objetivo, creado_por, publica)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING *`,
      [
        titulo, cuerpo_texto, tipo, rama, categoria, urgencia, solicita_asistencia || false, '{}', '[]',
        citacion_id || null, JSON.stringify(convocatoria_ruts || []), JSON.stringify(convocatoria_alertas_morosidad || []),
        responsable_nombre || null, responsable_rol || null, JSON.stringify(categorias_objetivo || []), req.actor.rut,
        publica === true && ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol)),
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/comunicaciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Actualizar comunicación. requireRole (no requireModule('admin_dashboard'))
// para que 'staff' pueda editar SU material de Academia — solo lo puede tocar
// quien lo creó (creado_por) o un admin/super_admin.
app.put('/api/comunicaciones/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff({ soloSiAcademia: true }), async (req, res) => {
  const { titulo, cuerpo_texto, urgencia, rama, categoria, categorias_objetivo, activo, publica } = req.body;
  try {
    const existente = await pool.query('SELECT creado_por FROM comunicaciones WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Comunicación no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutCreador = normalizarRutParaComparar(existente.rows[0].creado_por || '');
      if (!rutCreador || rutCreador !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes editar contenido de otro profesor.' });
      }
    }

    const result = await pool.query(
      `UPDATE comunicaciones
       SET titulo = COALESCE($1, titulo),
           cuerpo_texto = COALESCE($2, cuerpo_texto),
           urgencia = COALESCE($3, urgencia),
           rama = COALESCE($4, rama),
           categoria = COALESCE($5, categoria),
           categorias_objetivo = COALESCE($6::jsonb, categorias_objetivo),
           activo = COALESCE($7, activo),
           publica = COALESCE($9, publica),
           updated_at = NOW()
       WHERE id = $8
       RETURNING *`,
      [
        titulo ?? null, cuerpo_texto ?? null, urgencia ?? null, rama ?? null, categoria ?? null,
        categorias_objetivo !== undefined ? JSON.stringify(categorias_objetivo) : null,
        activo !== undefined ? Boolean(activo) : null,
        req.params.id,
        // Solo admin decide qué sale en la portada pública.
        publica !== undefined && esAdminOSuper ? Boolean(publica) : null,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/comunicaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: Eliminar comunicación. Mismo criterio de dueño que el PUT de arriba.
app.delete('/api/comunicaciones/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const existente = await pool.query('SELECT creado_por FROM comunicaciones WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Comunicación no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper) {
      const rutCreador = normalizarRutParaComparar(existente.rows[0].creado_por || '');
      if (!rutCreador || rutCreador !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes eliminar contenido de otro profesor.' });
      }
    }
    await pool.query('DELETE FROM comunicaciones WHERE id = $1', [req.params.id]);
    res.json({ message: 'Comunicación eliminada' });
  } catch (err) {
    console.error('[DELETE /api/comunicaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 2. ENDPOINTS: COMENTARIOS
// ==========================================

// GET: Comentarios de una comunicación — antes sin "authenticate" (a
// diferencia del POST justo debajo, que sí lo exige), así que cualquiera sin
// sesión podía leer comentarios/usuario_id de contenido pensado para
// apoderados de pupilos o staff. El frontend nunca llama esto desde la vista
// pública/sin login, así que no rompe nada.
app.get('/api/comunicaciones/:comId/comentarios', authenticate, requireModule('comunicaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM comentarios 
       WHERE comunicacion_id = $1 
       ORDER BY created_at ASC`,
      [req.params.comId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/comunicaciones/:comId/comentarios]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear comentario
app.post('/api/comunicaciones/:comId/comentarios', authenticate, requireModule('comunicaciones'), async (req, res) => {
  const { usuario_id, texto, parent_id } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO comentarios 
       (comunicacion_id, usuario_id, texto, parent_id, likes)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [req.params.comId, usuario_id, texto, parent_id || null, 0]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/comunicaciones/:comId/comentarios]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Like comentario
app.put('/api/comentarios/:comentId/like', authenticate, requireModule('comunicaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE comentarios 
       SET likes = likes + 1
       WHERE id = $1
       RETURNING *`,
      [req.params.comentId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/comentarios/:comentId/like]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 3. ENDPOINTS: PAGOS & TESORERÍA
// ==========================================

// GET: Pagos por usuario
app.get('/api/pagos/usuario/:usuarioId', authenticate, requireOwnerIdOrModule('usuarioId', 'validacion_pagos'), requireAnyModule('perfil', 'validacion_pagos'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM pagos 
       WHERE usuario_id = $1 
       ORDER BY created_at DESC`,
      [req.params.usuarioId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/pagos/usuario/:usuarioId]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Todos los pagos (admin)
app.get('/api/pagos', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT p.*, u.nombre 
       FROM pagos p
       LEFT JOIN usuarios u ON p.usuario_id = u.id
       ORDER BY p.created_at DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/pagos]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear pago
app.post('/api/pagos', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { usuario_id, monto, tipo, estado, comprobante } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const result = await client.query(
      `INSERT INTO pagos 
       (usuario_id, monto, tipo, estado, comprobante)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [usuario_id, monto, tipo, estado || 'pendiente', comprobante]
    );

    const usuarioRes = await client.query(
      `SELECT email FROM usuarios WHERE id = $1 LIMIT 1`,
      [usuario_id]
    );

    const rutJugadorMirror = null;
    const correccionesPago = [];
    if (!rutJugadorMirror) {
      correccionesPago.push('rut_jugador pendiente de asignacion');
    }
    const estadoMensualidad = correccionesPago.length > 0
      ? 'pendiente'
      : normalizarEstadoPagoMensualidad(estado || 'pendiente');
    const fechaMesActual = new Date().toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });

    await client.query(
      `INSERT INTO pagos_mensualidades (
         rut_jugador,
         correo_apoderado,
         concepto_pago,
         cantidad_meses_pagados,
         meses_correspondientes,
         monto_total_pagado,
         comprobante_url,
         estado_pago,
         fecha_aprobacion,
         notas_tesoreria,
         updated_at
       ) VALUES (
         $1,
         $2,
         $3,
         1,
         $4,
         $5,
         $6,
         $7,
         CASE WHEN $7 = 'aprobado' THEN NOW() ELSE NULL END,
         $8,
         NOW()
       )`,
      [
        rutJugadorMirror,
        usuarioRes.rows[0]?.email || null,
        tipo || 'Pago general',
        fechaMesActual,
        monto,
        comprobante || null,
        estadoMensualidad,
        correccionesPago.length > 0
          ? `Origen: /api/pagos (registro automático) | Correccion requerida: ${correccionesPago.join(', ')}`
          : 'Origen: /api/pagos (registro automático)',
      ]
    );

    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST /api/pagos]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT: Validar pago (admin)
app.put('/api/pagos/:pagoId/validar', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { estado } = req.body;
  try {
    const result = await pool.query(
      `UPDATE pagos 
       SET estado = $1, fecha_pago = NOW()
       WHERE id = $2
       RETURNING *`,
      [estado, req.params.pagoId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/pagos/:pagoId/validar]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4. ENDPOINTS: USUARIOS
// ==========================================

// GET: Todos los usuarios
app.get('/api/usuarios', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, nombre, email, telefono, rol, activo, created_at 
       FROM usuarios 
       ORDER BY nombre ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/usuarios]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Usuario por ID
app.get('/api/usuarios/:id', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, nombre, email, telefono, rol, activo FROM usuarios WHERE id = $1',
      [req.params.id]
    );
    res.json(result.rows[0] || {});
  } catch (err) {
    console.error('[GET /api/usuarios/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear usuario
app.post('/api/usuarios', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { nombre, email, telefono, rol } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO usuarios (nombre, email, telefono, rol, activo)
       VALUES ($1, $2, $3, $4, true)
       RETURNING *`,
      [nombre, email, telefono, rol]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/usuarios]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 4.1 ENDPOINTS: CUENTAS (APODERADOS/SOCIOS/STAFF)
// ==========================================

// GET: Todas las cuentas
app.get('/api/cuentas', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM cuentas ORDER BY apellido_paterno ASC, nombres ASC`
    );

    const cuentas = result.rows.map((cuenta) => ({
      ...omitPassword(cuenta),
      rut: cuenta.rut ? formatearRut(cuenta.rut) : cuenta.rut,
      campos_faltantes: detectarCamposFaltantesCuenta(cuenta),
    }));

    res.json(cuentas);
  } catch (err) {
    console.error('[GET /api/cuentas]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Cuentas con información incompleta
app.get('/api/cuentas/incompletas', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM cuentas ORDER BY updated_at DESC');
    const incompletas = result.rows
      .map((cuenta) => ({
        ...omitPassword(cuenta),
        rut: cuenta.rut ? formatearRut(cuenta.rut) : cuenta.rut,
        campos_faltantes: detectarCamposFaltantesCuenta(cuenta),
      }))
      .filter((cuenta) => cuenta.campos_faltantes.length > 0);

    res.json(incompletas);
  } catch (err) {
    console.error('[GET /api/cuentas/incompletas]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Cuenta por ID
app.get('/api/cuentas/:id', authenticate, requireOwnerIdOrModule('id', 'admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM cuentas WHERE id = $1', [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Cuenta no encontrada' });
    }

    const cuenta = result.rows[0];
    res.json({
      ...omitPassword(cuenta),
      rut: cuenta.rut ? formatearRut(cuenta.rut) : cuenta.rut,
      campos_faltantes: detectarCamposFaltantesCuenta(cuenta),
      familia_vinculada: cuenta.rut ? await cuentasFamiliaVinculada(cuenta.rut) : [],
    });
  } catch (err) {
    console.error('[GET /api/cuentas/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear cuenta
app.post('/api/cuentas', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const {
    correo,
    rut,
    password,
    nombres,
    apellido_paterno,
    apellido_materno,
    fecha_nacimiento,
    estado_civil,
    direccion,
    comuna,
    prefijo_tel,
    telefono,
    profesion_oficio,
    nombre_segundo_contacto,
    parentesco_segundo_contacto,
    num_segundo_contacto,
    es_socio,
    fecha_ingreso_socio,
    mes_inicio_cobro,
    rol,
    perfil_principal,
    cargo_directiva,
    socio_admin,
    aprobado_superadmin,
    acceso_nivel,
    utm_valor_referencia,
    monto_mensual_base,
    monto_mensual_override,
    condiciones_pago,
    fecha_corte_utm,
    permisos_override,
    forzar_clave,
    foto_perfil_url,
    requiere_foto_perfil,
    logo_url,
    estado,
    autorizacion_imagen,
    dia_pago_acordado,
  } = req.body;

  if (!correo || !rut) {
    return res.status(400).json({ error: 'correo y rut son obligatorios' });
  }
  const revisionDuenos = revisarCreacionCuenta({ actor: req.actor, body: req.body });
  if (revisionDuenos.error) return res.status(403).json({ error: revisionDuenos.error });

  if (!validarRutChileno(rut)) {
    return res.status(400).json({ error: 'RUT chileno inválido' });
  }

  try {
    const rutNormalizado = formatearRut(rut);
    const logoPerfilUrl = foto_perfil_url || logo_url || null;
    const passwordHash = password ? await hashPassword(password) : null;
    const result = await pool.query(
      `INSERT INTO cuentas (
        correo, rut, password, nombres, apellido_paterno, apellido_materno,
        fecha_nacimiento, estado_civil, direccion, comuna, prefijo_tel, telefono,
        profesion_oficio, nombre_segundo_contacto, parentesco_segundo_contacto,
        num_segundo_contacto, es_socio, fecha_ingreso_socio, mes_inicio_cobro, rol, perfil_principal,
        cargo_directiva, socio_admin, aprobado_superadmin, acceso_nivel,
        utm_valor_referencia, monto_mensual_base, monto_mensual_override,
        condiciones_pago, fecha_corte_utm, permisos_override, forzar_clave, foto_perfil_url,
        requiere_foto_perfil, estado, autorizacion_imagen, dia_pago_acordado
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37
      ) RETURNING *`,
      [
        correo,
        rutNormalizado,
        passwordHash,
        nombres || null,
        apellido_paterno || null,
        apellido_materno || null,
        fecha_nacimiento || null,
        estado_civil || null,
        direccion || null,
        comuna || null,
        prefijo_tel || null,
        telefono || null,
        profesion_oficio || null,
        nombre_segundo_contacto || null,
        parentesco_segundo_contacto || null,
        num_segundo_contacto || null,
        es_socio ?? false,
        fecha_ingreso_socio || null,
        mes_inicio_cobro || null,
        rol || 'apoderado',
        perfil_principal || rol || 'apoderado',
        cargo_directiva || null,
        socio_admin ?? false,
        aprobado_superadmin ?? false,
        acceso_nivel || 'estandar',
        utm_valor_referencia || null,
        monto_mensual_base || null,
        monto_mensual_override || null,
        condiciones_pago || null,
        fecha_corte_utm || null,
        permisos_override && typeof permisos_override === 'object' ? JSON.stringify(permisos_override) : JSON.stringify({}),
        forzar_clave ?? false,
        logoPerfilUrl,
        requiere_foto_perfil ?? false,
        estado || 'activo',
        autorizacion_imagen ?? false,
        dia_pago_acordado || null,
      ]
    );

    const cuenta = result.rows[0];
    res.json({
      ...omitPassword(cuenta),
      campos_faltantes: detectarCamposFaltantesCuenta(cuenta),
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'correo o rut ya existe' });
    }
    console.error('[POST /api/cuentas]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Actualizar cuenta
const CAMPOS_CUENTA_SOLO_ADMIN = [
  'rol', 'perfil_principal', 'cargo_directiva', 'socio_admin', 'aprobado_superadmin',
  'acceso_nivel', 'utm_valor_referencia', 'monto_mensual_base', 'monto_mensual_override',
  'condiciones_pago', 'fecha_corte_utm', 'permisos_override', 'forzar_clave', 'estado',
  'autorizacion_imagen', 'dia_pago_acordado', 'es_socio', 'fecha_ingreso_socio', 'mes_inicio_cobro',
  // rut y correo son la identidad con la que obtenerPupilosDeActor vincula
  // a un apoderado con sus deportistas (rut_apoderado / correo_apoderado):
  // si el dueño pudiera cambiarlos, bastaba ponerse el correo o RUT de otro
  // apoderado para "adoptar" a sus hijos (ver pagos, ficha médica, citaciones).
  // Ningún flujo de autoservicio los edita (el onboarding solo manda nombre,
  // teléfono, dirección y foto). password tampoco: el dueño cambia su clave
  // por /api/auth/change-password, que exige la clave actual.
  'rut', 'correo', 'password', 'motivo_baja', 'categorias_asignadas', 'ramas_asignadas', 'nivel_entrenador',
];

app.put(
  '/api/cuentas/:id',
  authenticate,
  requireOwnerIdOrModule('id', 'admin_dashboard'),
  stripFieldsUnlessModule(CAMPOS_CUENTA_SOLO_ADMIN, 'admin_dashboard'),
  // Las categorías del staff además requieren el permiso Gestión de Staff.
  stripFieldsUnlessModule(['categorias_asignadas', 'ramas_asignadas', 'nivel_entrenador'], 'gestion_staff'),
  // Tipo de cuenta, permisos y cuentas admin ajenas: solo las cuentas dueñas (security/duenos.js).
  async (req, res, next) => {
    if (esDuenoSistema(req.actor)) return next();
    try {
      const objetivo = (await pool.query('SELECT id, rol, perfil_principal, permisos_override FROM cuentas WHERE id = $1', [req.params.id])).rows[0];
      const { error } = revisarEdicionCuenta({ actor: req.actor, objetivo, body: req.body });
      return error ? res.status(403).json({ error }) : next();
    } catch (err) {
      console.error('[PUT /api/cuentas/:id] revisión de dueños', err);
      return res.status(500).json({ error: 'No se pudo validar el cambio.' });
    }
  },
  async (req, res) => {
  const {
    correo,
    rut,
    password,
    nombres,
    apellido_paterno,
    apellido_materno,
    fecha_nacimiento,
    estado_civil,
    direccion,
    comuna,
    prefijo_tel,
    telefono,
    profesion_oficio,
    nombre_segundo_contacto,
    parentesco_segundo_contacto,
    num_segundo_contacto,
    es_socio,
    fecha_ingreso_socio,
    mes_inicio_cobro,
    rol,
    perfil_principal,
    cargo_directiva,
    socio_admin,
    aprobado_superadmin,
    acceso_nivel,
    utm_valor_referencia,
    monto_mensual_base,
    monto_mensual_override,
    condiciones_pago,
    fecha_corte_utm,
    permisos_override,
    forzar_clave,
    foto_perfil_url,
    requiere_foto_perfil,
    estado,
    autorizacion_imagen,
    dia_pago_acordado,
    logo_url,
    categorias_asignadas,
  } = req.body;

  if (rut && !validarRutChileno(rut)) {
    return res.status(400).json({ error: 'RUT chileno inválido' });
  }

  try {
    const rutNormalizado = rut ? formatearRut(rut) : null;
    const logoPerfilUrl = foto_perfil_url || logo_url || null;
    const passwordHash = password ? await hashPassword(password) : null;
    const previo = estado ? (await pool.query('SELECT estado FROM cuentas WHERE id = $1', [req.params.id])).rows[0] : null;
    const result = await pool.query(
      `UPDATE cuentas SET
        correo = COALESCE($1, correo),
        rut = COALESCE($2, rut),
        password = COALESCE($3, password),
        nombres = COALESCE($4, nombres),
        apellido_paterno = COALESCE($5, apellido_paterno),
        apellido_materno = COALESCE($6, apellido_materno),
        fecha_nacimiento = COALESCE($7, fecha_nacimiento),
        estado_civil = COALESCE($8, estado_civil),
        direccion = COALESCE($9, direccion),
        comuna = COALESCE($10, comuna),
        prefijo_tel = COALESCE($11, prefijo_tel),
        telefono = COALESCE($12, telefono),
        profesion_oficio = COALESCE($13, profesion_oficio),
        nombre_segundo_contacto = COALESCE($14, nombre_segundo_contacto),
        parentesco_segundo_contacto = COALESCE($15, parentesco_segundo_contacto),
        num_segundo_contacto = COALESCE($16, num_segundo_contacto),
        es_socio = COALESCE($17, es_socio),
        fecha_ingreso_socio = COALESCE($18, fecha_ingreso_socio),
        mes_inicio_cobro = COALESCE($19, mes_inicio_cobro),
        rol = COALESCE($20, rol),
        perfil_principal = COALESCE($21, perfil_principal),
        cargo_directiva = COALESCE($22, cargo_directiva),
        socio_admin = COALESCE($23, socio_admin),
        aprobado_superadmin = COALESCE($24, aprobado_superadmin),
        acceso_nivel = COALESCE($25, acceso_nivel),
        utm_valor_referencia = COALESCE($26, utm_valor_referencia),
        monto_mensual_base = COALESCE($27, monto_mensual_base),
        monto_mensual_override = COALESCE($28, monto_mensual_override),
        condiciones_pago = COALESCE($29, condiciones_pago),
        fecha_corte_utm = COALESCE($30, fecha_corte_utm),
        permisos_override = COALESCE($31::jsonb, permisos_override),
        forzar_clave = COALESCE($32, forzar_clave),
        foto_perfil_url = COALESCE($33, foto_perfil_url),
        requiere_foto_perfil = COALESCE($34, requiere_foto_perfil),
        estado = COALESCE($35, estado),
        autorizacion_imagen = COALESCE($36, autorizacion_imagen),
        dia_pago_acordado = COALESCE($37, dia_pago_acordado),
        categorias_asignadas = COALESCE($39::jsonb, categorias_asignadas),
        updated_at = NOW()
      WHERE id = $38
      RETURNING *`,
      [
        correo || null,
        rutNormalizado,
        passwordHash,
        nombres || null,
        apellido_paterno || null,
        apellido_materno || null,
        fecha_nacimiento || null,
        estado_civil || null,
        direccion || null,
        comuna || null,
        prefijo_tel || null,
        telefono || null,
        profesion_oficio || null,
        nombre_segundo_contacto || null,
        parentesco_segundo_contacto || null,
        num_segundo_contacto || null,
        es_socio,
        fecha_ingreso_socio || null,
        mes_inicio_cobro || null,
        rol || null,
        perfil_principal || null,
        cargo_directiva || null,
        socio_admin,
        aprobado_superadmin,
        acceso_nivel || null,
        utm_valor_referencia || null,
        monto_mensual_base || null,
        monto_mensual_override || null,
        condiciones_pago || null,
        fecha_corte_utm || null,
        permisos_override && typeof permisos_override === 'object' ? JSON.stringify(permisos_override) : null,
        forzar_clave,
        logoPerfilUrl,
        requiere_foto_perfil,
        estado || null,
        autorizacion_imagen,
        dia_pago_acordado || null,
        req.params.id,
        Array.isArray(categorias_asignadas)
          ? JSON.stringify(categorias_asignadas.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 50))
          : null,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Cuenta no encontrada' });
    }

    const cuenta = result.rows[0];
    await registrarCambioEstado(req, 'cuenta', previo, cuenta);
    if (Array.isArray(req.body?.ramas_asignadas)) {
      const ramas = req.body.ramas_asignadas.map((r) => String(r || '').trim().toUpperCase()).filter(Boolean).slice(0, 10);
      await pool.query('UPDATE cuentas SET ramas_asignadas = $1::jsonb WHERE id = $2', [JSON.stringify(ramas), cuenta.id]);
      cuenta.ramas_asignadas = ramas;
    }
    if (typeof req.body?.nivel_entrenador === 'string') {
      const nivel = req.body.nivel_entrenador.trim().slice(0, 80) || null;
      await pool.query('UPDATE cuentas SET nivel_entrenador = $1 WHERE id = $2', [nivel, cuenta.id]);
      cuenta.nivel_entrenador = nivel;
    }
    res.json({
      ...omitPassword(cuenta),
      campos_faltantes: detectarCamposFaltantesCuenta(cuenta),
    });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ error: 'correo o rut ya existe' });
    }
    console.error('[POST /api/cuentas]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: Borrar cuenta definitivamente (solo super admin)
// Vincular familia: dos cuentas (ej. ambos padres socios) quedan en el mismo
// cuentas.grupo_familiar. Ambas ven y pagan a los pupilos de la otra,
// Tesorería las muestra en una sola fila, y los pupilos de las dos quedan
// como hermanos (jugadores.grupo_familiar) para la tarifa de hermanos.
const RUT_SQL = (col) => `REPLACE(REPLACE(UPPER(${col}), '.', ''), '-', '')`;
// Dentro de una transacción ya abierta (la usa también la aprobación de
// solicitudes de acceso). Devuelve null si falta una de las dos cuentas.
const unirFamiliaCuentas = async (client, rutA, rutB) => {
    const cuentas = (await client.query(
      `SELECT rut, correo, grupo_familiar FROM cuentas WHERE ${RUT_SQL('rut')} = ANY($1)`, [[rutA, rutB]]
    )).rows;
    if (cuentas.length < 2) return null;
    const previos = [...new Set(cuentas.map((c) => String(c.grupo_familiar || '').trim()).filter(Boolean))];
    const grupo = previos[0] || `fam-${rutA}`;
    // Une también a quienes ya estaban en la familia de cualquiera de las dos.
    const familia = (await client.query(
      `UPDATE cuentas SET grupo_familiar = $1, updated_at = NOW()
       WHERE ${RUT_SQL('rut')} = ANY($2) OR TRIM(grupo_familiar) = ANY($3)
       RETURNING rut, correo`,
      [grupo, [rutA, rutB], previos]
    )).rows;
    const ruts = familia.map((c) => normalizarRutParaComparar(c.rut));
    const correos = familia.map((c) => String(c.correo || '').trim().toLowerCase()).filter(Boolean);
    const pupilos = (await client.query(
      `SELECT rut_jugador, grupo_familiar FROM jugadores
       WHERE ${RUT_SQL('rut_apoderado')} = ANY($1) OR LOWER(TRIM(correo_apoderado)) = ANY($2)`,
      [ruts, correos]
    )).rows;
    const gruposHermanos = [...new Set(pupilos.map((j) => String(j.grupo_familiar || '').trim()).filter(Boolean))];
    await client.query(
      `UPDATE jugadores SET grupo_familiar = $1
       WHERE rut_jugador = ANY($2) OR TRIM(grupo_familiar) = ANY($3)`,
      [grupo, pupilos.map((j) => j.rut_jugador), gruposHermanos]
    );
    return { grupo, cuentas: ruts, pupilos: pupilos.length };
};

app.post('/api/cuentas/:rut/familia', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const rutA = normalizarRutParaComparar(req.params.rut);
  const rutB = normalizarRutParaComparar(req.body?.rut_otra_cuenta);
  if (!rutA || !rutB || rutA === rutB) return res.status(400).json({ error: 'Elige otra cuenta para vincular.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const familia = await unirFamiliaCuentas(client, rutA, rutB);
    if (!familia) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'No se encontró una de las cuentas.' });
    }
    await client.query('COMMIT');
    res.json(familia);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/cuentas/:rut/familia]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Desvincular: la cuenta sale de la familia. Los pupilos siguen siendo
// hermanos entre sí (eso se deshace aparte, en Agrupar hermanos).
app.delete('/api/cuentas/:rut/familia', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const rut = normalizarRutParaComparar(req.params.rut);
    const r = await pool.query(
      `UPDATE cuentas SET grupo_familiar = NULL, updated_at = NOW() WHERE ${RUT_SQL('rut')} = $1 RETURNING rut`, [rut]
    );
    if (r.rowCount === 0) return res.status(404).json({ error: 'Cuenta no encontrada.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/cuentas/:rut/familia]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/cuentas/:id', authenticate, requireRole('super_admin'), async (req, res) => {
  const actor = req.actor;

  const idCuenta = Number.parseInt(String(req.params.id || ''), 10);
  if (!Number.isFinite(idCuenta) || idCuenta <= 0) {
    return res.status(400).json({ error: 'ID de cuenta inválido.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const cuentaRes = await client.query(
      `SELECT id, correo, rut, rol, perfil_principal
       FROM cuentas
       WHERE id = $1
       LIMIT 1`,
      [idCuenta]
    );

    if (cuentaRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cuenta no encontrada.' });
    }

    const cuenta = cuentaRes.rows[0];
    const rolCuenta = normalizarRolSistema(cuenta.rol || cuenta.perfil_principal || '');
    if (rolCuenta === 'super_admin') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No se puede borrar una cuenta super admin.' });
    }
    if (rolCuenta === 'admin' && !esDuenoSistema(actor)) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Solo las cuentas dueñas del sistema pueden borrar administradores.' });
    }

    const rutCuentaNormalizado = normalizarRut(cuenta.rut || '');
    if ((actor.id && String(actor.id) === String(cuenta.id)) || (actor.rut && normalizarRut(actor.rut) === rutCuentaNormalizado)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No puedes borrar tu propia cuenta.' });
    }

    let jugadoresDesvinculados = 0;
    const correoCuenta = String(cuenta.correo || '').trim().toLowerCase();
    if (correoCuenta) {
      const desvincular = await client.query(
        `UPDATE jugadores
         SET correo_apoderado = ''
         WHERE LOWER(COALESCE(correo_apoderado, '')) = $1`,
        [correoCuenta]
      );
      jugadoresDesvinculados = desvincular.rowCount || 0;
    }

    await client.query('DELETE FROM cuentas WHERE id = $1', [idCuenta]);

    await client.query('COMMIT');
    return res.json({
      ok: true,
      message: 'Cuenta eliminada definitivamente.',
      deleted: { id: idCuenta },
      jugadores_desvinculados: jugadoresDesvinculados,
    });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignorar errores secundarios de rollback.
    }
    console.error('[DELETE /api/cuentas/:id]', err);
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==========================================
// 5. ENDPOINTS: CONTACTOS WHATSAPP
// ==========================================

// GET: Contactos WhatsApp
app.get('/api/whatsapp/contactos', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM contactos_whatsapp WHERE activo = true ORDER BY nombre ASC'
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/whatsapp/contactos]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Agregar contacto WhatsApp
app.post('/api/whatsapp/contactos', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { nombre, numero } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO contactos_whatsapp (nombre, numero, activo)
       VALUES ($1, $2, true)
       RETURNING *`,
      [nombre, numero]
    );
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      res.status(400).json({ error: 'Número ya existe' });
    } else {
      console.error('[POST /api/whatsapp/contactos]', err);
      res.status(500).json({ error: err.message });
    }
  }
});

// DELETE: Eliminar contacto WhatsApp
app.delete('/api/whatsapp/contactos/:id', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    await pool.query(
      'UPDATE contactos_whatsapp SET activo = false WHERE id = $1',
      [req.params.id]
    );
    res.json({ message: 'Contacto eliminado' });
  } catch (err) {
    console.error('[DELETE /api/whatsapp/contactos/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Enviar mensaje WhatsApp (simulado)
app.post('/api/whatsapp/enviar', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { numero, mensaje, tipo } = req.body;
  try {
    // Guardar en historial
    const result = await pool.query(
      `INSERT INTO historial_whatsapp (numero, mensaje, tipo, estado)
       VALUES ($1, $2, $3, 'enviado')
       RETURNING *`,
      [numero, mensaje, tipo]
    );
    
    // Simular webhook después de 2s
    setTimeout(() => {
      pool.query(
        `UPDATE historial_whatsapp SET estado = 'entregado' WHERE id = $1`,
        [result.rows[0].id]
      );
    }, 2000);
    
    res.json({ success: true, mensaje_id: result.rows[0].id });
  } catch (err) {
    console.error('[POST /api/whatsapp/enviar]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 6. ENDPOINTS: REPORTES & ANALYTICS
// ==========================================

// GET: Reportes de engagement
app.get('/api/reportes/engagement', authenticate, requireModule('reportes'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        (SELECT COUNT(*) FROM comunicaciones) as total_comunicaciones,
        (SELECT SUM(CAST(reacciones->>key AS INTEGER)) FROM comunicaciones, jsonb_object_keys(reacciones) key) as total_reacciones,
        (SELECT COUNT(*) FROM comentarios) as total_comentarios,
        (SELECT COUNT(DISTINCT usuario_id) FROM comentarios) as usuarios_activos
    `);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[GET /api/reportes/engagement]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Top comunicaciones
app.get('/api/reportes/top-comunicaciones', authenticate, requireModule('reportes'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        c.id,
        c.titulo,
        COUNT(com.id) as comentarios,
        (SELECT SUM(CAST(value AS INTEGER)) FROM jsonb_each_text(c.reacciones)) as reacciones
      FROM comunicaciones c
      LEFT JOIN comentarios com ON c.id = com.comunicacion_id
      GROUP BY c.id, c.titulo
      ORDER BY comentarios DESC
      LIMIT 10
    `);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/reportes/top-comunicaciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 7. ENCUESTAS
// ==========================================

// GET: Encuestas
app.get('/api/encuestas', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM encuestas ORDER BY created_at DESC');
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/encuestas]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear encuesta
app.post('/api/encuestas', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { pregunta, opciones } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO encuestas (pregunta, opciones, votos)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [pregunta, JSON.stringify(opciones), JSON.stringify({})]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/encuestas]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Votar en encuesta
app.put('/api/encuestas/:encuestaId/votar', authenticate, requireModule('comunicaciones'), async (req, res) => {
  const { opcion } = req.body;
  try {
    const encuesta = await pool.query('SELECT votos FROM encuestas WHERE id = $1', [req.params.encuestaId]);
    const votos = encuesta.rows[0]?.votos || {};
    votos[opcion] = (votos[opcion] || 0) + 1;
    
    const result = await pool.query(
      'UPDATE encuestas SET votos = $1 WHERE id = $2 RETURNING *',
      [JSON.stringify(votos), req.params.encuestaId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/encuestas/:encuestaId/votar]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 8. TASKS AUTOMÁTICAS (Cron)
// ==========================================

// Trae automáticamente lo que se cargue directo en el Google Sheet (ej. altas
// masivas de CUENTAS o JUGADORES) hacia Postgres, sin depender de que alguien
// entre a Panel > Auditoría a apretar "Sincronizar ahora". Mismo motor
// incremental (solo agrega filas nuevas, no pisa lo que ya existe en la app)
// y mismo lock isSheetsSyncRunning que usa ese botón manual, para que nunca
// corran los dos a la vez. La dirección app -> Sheet ya es automática aparte
// (ver el middleware de auto-export más arriba, sheetsSyncManager.enqueueTable).
cron.schedule('*/10 * * * *', async () => {
  if (!process.env.GOOGLE_SHEET_ID) return;
  if (isSheetsSyncRunning) return;

  isSheetsSyncRunning = true;
  lastSheetsSyncStatus = {
    status: 'running',
    startedAt: new Date().toISOString(),
    syncedAt: lastSheetsSyncStatus?.syncedAt || null,
    totals: lastSheetsSyncStatus?.totals || null,
    mode: 'incremental-cron',
  };

  try {
    const result = await runImportFromSheets({ logger: console, incrementalOnly: true });
    const totals = result.summary.reduce(
      (acc, item) => {
        acc.total += item.total;
        acc.importadas += item.imported;
        acc.omitidas += item.skipped;
        acc.errores += item.errors;
        return acc;
      },
      { total: 0, importadas: 0, omitidas: 0, errores: 0 }
    );

    lastSheetsSyncStatus = {
      status: 'success',
      sheetId: result.sheetId,
      totals,
      detail: result.summary,
      mode: 'incremental-cron',
      startedAt: lastSheetsSyncStatus?.startedAt || new Date().toISOString(),
      syncedAt: new Date().toISOString(),
    };

    if (totals.importadas > 0) {
      console.log(`[CRON] Sincronización Google Sheets: ${totals.importadas} fila(s) nueva(s) importada(s).`);
    }
  } catch (err) {
    lastSheetsSyncStatus = {
      status: 'error',
      startedAt: lastSheetsSyncStatus?.startedAt || new Date().toISOString(),
      syncedAt: new Date().toISOString(),
      error: err.message,
    };
    console.error('[CRON] Error sincronizando desde Google Sheets:', err.message);
  } finally {
    isSheetsSyncRunning = false;
  }
});

// Limpiar notificaciones antiguas cada 7 días (la tabla real es
// notificaciones_app; esta consulta apuntaba a una tabla "notificaciones"
// que nunca existió con ese nombre y fallaba en silencio cada domingo).
cron.schedule('0 3 * * 0', async () => {
  console.log('[CRON] Limpiando notificaciones antiguas...');
  try {
    await pool.query(`
      DELETE FROM notificaciones_app
      WHERE creado_en < NOW() - INTERVAL '30 days'
    `);
  } catch (err) {
    console.error('[CRON] Error limpiando notificaciones antiguas:', err.message);
  }
});

// Recalcula la UTM histórica del año en curso — pisa (UPDATE) cada fila
// con el valor real de mindicador.cl aunque ya existiera guardada. Nace de
// un caso real: algunos meses de utm_mensual habían quedado con un valor
// placeholder (68000, de antes de que existiera el fetch real) y como
// obtenerUTMParaMes normalmente nunca vuelve a tocar una fila que ya
// existe (ver su comentario), la cuota de socio de esos meses quedaba mal
// para siempre sin que nadie lo notara. Se corre una vez al arrancar el
// servidor (corrige de inmediato en el próximo deploy) y de ahí en
// adelante el día 1 de cada mes, sin depender de que un admin entre a
// apretar el botón manual de Auditoría.
const recalcularUtmHistoricaAnioActual = async () => {
  const anio = new Date().getFullYear();
  const mesTope = new Date().getMonth() + 1;
  for (let mes = 1; mes <= mesTope; mes += 1) {
    await obtenerUTMParaMes(anio, mes, { forzarRecalculo: true });
  }
  sheetsSyncManager.enqueueTable('utm_mensual');
};

cron.schedule('0 6 1 * *', async () => {
  console.log('[CRON] Recalculando UTM histórica del año en curso...');
  try {
    await recalcularUtmHistoricaAnioActual();
    console.log('[CRON] UTM histórica recalculada.');
  } catch (err) {
    console.error('[CRON] Error recalculando UTM histórica:', err.message);
  }
});

// Marca 'no asiste' automáticamente a quien no respondió una citación antes
// de su hora_maxima_confirmacion (ver barrerCitacionesVencidas).
cron.schedule('*/5 * * * *', async () => {
  try {
    await barrerCitacionesVencidas();
  } catch (err) {
    console.error('[CRON] Error en barrido de citaciones vencidas:', err.message);
  }
});

// ==========================================
// 9. ENDPOINTS: JUGADORES (FASE 1)
// ==========================================

// GET: Todos los jugadores
// Sin gate de módulo: casi todos los roles reales (jugador/apoderado vía
// bootstrap para resolver su propio pupilo, staff, mesa para el roster en
// vivo, admin) necesitan esta lista hoy. Solo se exige sesión válida.
// Antes devolvía el roster completo a cualquier cuenta autenticada (un
// apoderado o socio podía traerse los datos de TODOS los deportistas del
// club, no solo los suyos, llamando la API directo). Staff/admin/super_admin
// y cualquier otro rol no listado en ROLES_JUGADORES_ACOTADOS siguen viendo
// todo, igual que hoy.
// Nivel de Academia derivado de xp_total (100 XP por nivel). Réplica exacta
// de calcularNivelDesdeXP en src/utils/gamificacion.js — mantener ambas en sync.
const calcularNivelDesdeXPTotal = (xpTotal) => Math.floor(Number(xpTotal || 0) / 100) + 1;

app.get('/api/jugadores', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT j.*, COALESCE(SUM(gp.puntos_obtenidos), 0) AS xp_total
       FROM jugadores j
       LEFT JOIN gamificacion_puntos gp ON gp.rut_jugador = j.rut_jugador
       GROUP BY j.rut_jugador
       ORDER BY j.apellido_paterno ASC`
    );
    // password_jugador es una columna legada (clave en texto plano, sin uso en
    // el frontend): nunca se devuelve.
    const filas = result.rows.map(({ password_jugador: _omitida, ...j }) => ({ ...j, xp_total: Number(j.xp_total), nivel_actual: calcularNivelDesdeXPTotal(j.xp_total) }));
    if (await tienePlantelCompleto(req.actor)) {
      // es_pupilo_propio: la app separa sus pupilos (incluidos los del otro padre) del resto del
      // plantel. También para staff, que puede ser apoderado y ver la cuenta de su hijo.
      const propios = new Set((await obtenerPupilosDeActor(req.actor)).map((p) => normalizarRutParaComparar(p.rut_jugador)));
      const esPropio = (j) => propios.has(normalizarRutParaComparar(j.rut_jugador));
      // Staff con categorías asignadas: solo recibe esas categorías (y sus propios hijos).
      const alcance = await alcanceDeStaff(req.actor);
      const visibles = filas.filter((j) => enAlcance(alcance, j) || esPropio(j));
      // Perfil familiar con un módulo de plantel por excepción: sin motivo_baja (interno) salvo que tenga Admin.
      const ocultarInterno = ROLES_JUGADORES_ACOTADOS.includes(normalizarRol(req.actor.rol))
        && !(await resolverPermisosDeActor(req.actor)).admin_dashboard;
      const marcar = (j) => ({ ...j, es_pupilo_propio: esPropio(j) });
      if (!ocultarInterno) return res.json(visibles.map(marcar));
      return res.json(visibles.map(({ motivo_baja: _interno, ...j }) => marcar(j)));
    }
    const pupilos = await obtenerPupilosDeActor(req.actor);
    const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
    // motivo_baja es interno del club: las familias no lo reciben.
    res.json(filas
      .filter((j) => rutsPupilos.has(normalizarRutParaComparar(j.rut_jugador)))
      .map(({ motivo_baja: _interno, ...j }) => ({ ...j, es_pupilo_propio: true })));
  } catch (err) {
    console.error('[GET /api/jugadores]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Jugador por RUT — mismo criterio de acotamiento que la lista de arriba.
app.get('/api/jugadores/:rut', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT j.*, COALESCE(SUM(gp.puntos_obtenidos), 0) AS xp_total
       FROM jugadores j
       LEFT JOIN gamificacion_puntos gp ON gp.rut_jugador = j.rut_jugador
       WHERE j.rut_jugador = $1
       GROUP BY j.rut_jugador`,
      [req.params.rut]
    );
    const jugador = result.rows[0];
    if (!jugador) return res.json({});
    if (!enAlcance(await alcanceDeStaff(req.actor), jugador)) {
      return res.status(403).json({ error: 'Deportista fuera de tus categorías asignadas.' });
    }
    delete jugador.password_jugador;
    jugador.xp_total = Number(jugador.xp_total);
    jugador.nivel_actual = calcularNivelDesdeXPTotal(jugador.xp_total);

    if (!(await tienePlantelCompleto(req.actor))) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
      if (!rutsPupilos.has(normalizarRutParaComparar(jugador.rut_jugador))) {
        return res.status(403).json({ error: 'No tienes acceso a este deportista.' });
      }
      delete jugador.motivo_baja;
    }
    res.json(jugador);
  } catch (err) {
    console.error('[GET /api/jugadores/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear jugador
const CAMPOS_JUGADOR_EXTRA_AL_CREAR = [
  'fecha_nacimiento', 'año_nacimiento', 'colegio', 'correo_jugador', 'rut_apoderado', 'parentesco_apoderado',
  'posicion_de_juego', 'numero_camiseta', 'estatura', 'peso', 'mano_habil', 'talla_camiseta', 'talla_short',
  'prevision', 'tipo_sangre', 'alergias', 'nombre_emergencia', 'parentesco_emergencia', 'num_emergencia',
  'fecha_ingreso', 'apoderado_socio', 'matricula_pagada', 'derechos_imagen',
];
// Inserta un deportista a partir de un cuerpo ya normalizado (categoría por
// edad y teléfonos). Lo usan el alta directa del admin y la aprobación de una
// solicitud del staff, para que ambos guarden exactamente lo mismo.
const insertarJugador = async (db, body) => {
  const {
    rut_jugador,
    nombres,
    apellido_paterno,
    apellido_materno,
    rama,
    categoria,
    correo_apoderado,
    foto_jugador,
  } = body;
  const columnasJugadores = await obtenerColumnasTabla('jugadores');
  const columnas = ['rut_jugador', 'nombres', 'apellido_paterno', 'apellido_materno', 'rama', 'categoria', 'correo_apoderado', 'estado'];
  const valores = [rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria, correo_apoderado, 'activo'];

  if (foto_jugador !== undefined && columnasJugadores.has('foto_jugador')) {
    columnas.push('foto_jugador');
    valores.push(foto_jugador);
  }
  // El registro por secciones envía la ficha completa (datos personales,
  // físicos, salud, club). Solo se guardan columnas que existen y vienen con
  // valor; '' se omite para no chocar con columnas DATE/numéricas.
  for (const campo of CAMPOS_JUGADOR_EXTRA_AL_CREAR) {
    const valor = body[campo];
    if (valor === undefined || valor === null || valor === '' || !columnasJugadores.has(campo)) continue;
    columnas.push(campo);
    valores.push(valor);
  }
  if (body.estado && ['ACTIVO', 'INACTIVO'].includes(String(body.estado).toUpperCase())) {
    valores[columnas.indexOf('estado')] = String(body.estado).toUpperCase();
  }

  const placeholders = columnas.map((_columna, indice) => `$${indice + 1}`).join(', ');
  const result = await db.query(
    `INSERT INTO jugadores (${columnas.join(', ')}) VALUES (${placeholders}) RETURNING *`,
    valores
  );
  return result.rows[0];
};

app.post('/api/jugadores', authenticate, requireModule('admin_dashboard'), asignarCategoriaPorEdad, async (req, res) => {
  // RUT válido es obligatorio en fichas (antes solo lo revisaba la pantalla).
  if (!validarRutChileno(req.body?.rut_jugador)) return res.status(400).json({ error: 'RUT del deportista inválido.' });
  if (String(req.body?.rut_apoderado || '').trim() && !validarRutChileno(req.body.rut_apoderado)) {
    return res.status(400).json({ error: 'RUT del apoderado inválido.' });
  }
  try {
    res.json(await insertarJugador(pool, { ...req.body, rut_jugador: formatearRut(req.body.rut_jugador) }));
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Ya existe un deportista con ese RUT.' });
    console.error('[POST /api/jugadores]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// SOLICITUDES DE INCORPORACIÓN DE DEPORTISTAS
// ==========================================
// El staff no da de alta deportistas directo: propone uno con los datos
// básicos y queda 'pendiente' hasta que un admin/super_admin lo aprueba (se
// crea el deportista con insertarJugador) o lo rechaza con un motivo.
// Contadores de ID (secuencias SERIAL) atrasados respecto del MAX(id) real,
// típico tras importar o restaurar filas con id explícito: cada INSERT falla
// con "llave duplicada" (pasó con asistencia en la BD local). Al arrancar se
// adelanta solo la secuencia que quedó atrás; nunca se retrocede ninguna.
const realinearSecuenciasAtrasadas = async () => {
  const columnas = await pool.query(`
    SELECT table_name, column_name, pg_get_serial_sequence(format('%I', table_name), column_name) AS secuencia
    FROM information_schema.columns
    WHERE table_schema = 'public' AND column_default LIKE 'nextval(%'
  `);
  const corregidas = [];
  for (const { table_name: tabla, column_name: columna, secuencia } of columnas.rows) {
    if (!secuencia) continue;
    const { rows: [estado] } = await pool.query(
      `SELECT (SELECT MAX(${pgIdent(columna)}) FROM ${pgIdent(tabla)}) AS maximo, last_value, is_called FROM ${secuencia}`
    );
    const maximo = Number(estado?.maximo);
    const ultimo = Number(estado?.last_value);
    if (!Number.isFinite(maximo) || maximo < ultimo || (maximo === ultimo && estado.is_called)) continue;
    await pool.query('SELECT setval($1, $2, true)', [secuencia, maximo]);
    corregidas.push(`${tabla}.${columna} → ${maximo}`);
  }
  if (corregidas.length) console.log(`🔢 Secuencias realineadas: ${corregidas.join(', ')}`);
};
const pgIdent = (nombre) => `"${String(nombre).replace(/"/g, '""')}"`;

const ensureSolicitudesJugadorTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS solicitudes_jugador (
      id SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) NOT NULL,
      datos JSONB NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      creado_por_id INT,
      creado_por_rut VARCHAR(20),
      creado_por_nombre VARCHAR(255),
      resuelto_por_rut VARCHAR(20),
      motivo_rechazo TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      resuelto_at TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_solicitudes_jugador_estado ON solicitudes_jugador (estado)');
};

const CAMPOS_SOLICITUD_JUGADOR = [
  'nombres', 'apellido_paterno', 'apellido_materno', 'rut_jugador', 'fecha_nacimiento', 'rama',
  'categoria', 'colegio', 'alergias', 'rut_apoderado', 'nombre_apoderado', 'parentesco_apoderado',
  'telefono_apoderado', 'correo_apoderado', 'mes_ingreso',
];

// Valida y normaliza los datos que manda el staff. Devuelve { error } o { datos }.
const prepararDatosSolicitudJugador = (body = {}) => {
  const datos = {};
  for (const campo of CAMPOS_SOLICITUD_JUGADOR) {
    const valor = String(body[campo] ?? '').trim().slice(0, 255);
    if (valor) datos[campo] = valor;
  }
  const faltan = ['nombres', 'apellido_paterno', 'rut_jugador', 'fecha_nacimiento', 'rama', 'mes_ingreso', 'nombre_apoderado', 'rut_apoderado', 'telefono_apoderado', 'correo_apoderado']
    .filter((c) => !datos[c]);
  if (faltan.length) return { error: `Faltan datos obligatorios: ${faltan.join(', ')}.` };
  if (!validarRutChileno(datos.rut_jugador)) return { error: 'RUT del deportista inválido.' };
  if (!validarRutChileno(datos.rut_apoderado)) return { error: 'RUT del apoderado inválido.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datos.fecha_nacimiento) || Number.isNaN(Date.parse(datos.fecha_nacimiento))) {
    return { error: 'Fecha de nacimiento inválida.' };
  }
  // Mes de ingreso "AAAA-MM": desde ahí se cobra la mensualidad (fecha_ingreso = día 1).
  const mesActual = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date()).slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(datos.mes_ingreso) || datos.mes_ingreso > mesActual) {
    return { error: 'Mes de ingreso inválido (no puede ser futuro).' };
  }
  if (datos.correo_apoderado && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.correo_apoderado)) {
    return { error: 'Correo del apoderado inválido.' };
  }
  datos.rut_jugador = formatearRut(datos.rut_jugador);
  datos.rut_apoderado = formatearRut(datos.rut_apoderado);
  datos.telefono_apoderado = normalizarTelefonoChile(datos.telefono_apoderado);
  if (datos.correo_apoderado) datos.correo_apoderado = datos.correo_apoderado.toLowerCase();
  const reqFalso = { body: datos };
  asignarCategoriaPorEdad(reqFalso, null, () => {});
  return { datos: reqFalso.body };
};

const existeJugadorConRut = async (db, rut) => {
  const r = await db.query(
    "SELECT 1 FROM jugadores WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = $1 LIMIT 1",
    [normalizarRutParaComparar(rut)]
  );
  return r.rows.length > 0;
};

app.post('/api/solicitudes-jugador', authenticate, requireAnyModule('asistencia_staff', 'admin_dashboard'), async (req, res) => {
  const { error, datos } = prepararDatosSolicitudJugador(req.body);
  if (error) return res.status(400).json({ error });
  try {
    if (await existeJugadorConRut(pool, datos.rut_jugador)) {
      return res.status(409).json({ error: 'Ya existe un deportista con ese RUT.' });
    }
    const pendiente = await pool.query(
      "SELECT 1 FROM solicitudes_jugador WHERE estado = 'pendiente' AND REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = $1",
      [normalizarRutParaComparar(datos.rut_jugador)]
    );
    if (pendiente.rows.length) return res.status(409).json({ error: 'Ya hay una solicitud pendiente para ese RUT.' });

    const creador = (await pool.query('SELECT nombres, apellido_paterno FROM cuentas WHERE id = $1', [req.actor.id])).rows[0] || {};
    const nombreCreador = `${creador.nombres || ''} ${creador.apellido_paterno || ''}`.trim() || req.actor.rut;
    const result = await pool.query(
      `INSERT INTO solicitudes_jugador (rut_jugador, datos, creado_por_id, creado_por_rut, creado_por_nombre)
       VALUES ($1, $2::jsonb, $3, $4, $5) RETURNING *`,
      [datos.rut_jugador, JSON.stringify(datos), req.actor.id, req.actor.rut, nombreCreador]
    );
    const solicitud = result.rows[0];

    const admins = await pool.query("SELECT rut FROM cuentas WHERE LOWER(rol) IN ('admin', 'super_admin', 'superadmin') AND COALESCE(LOWER(estado), 'activo') = 'activo'");
    await Promise.all(admins.rows.map((row) => crearNotificacionApp({
      rut: row.rut,
      tipo: 'datos',
      titulo: 'Nuevo deportista por aprobar',
      cuerpo: `${nombreCreador} propone incorporar a ${datos.nombres} ${datos.apellido_paterno} (${datos.categoria || 'sin categoría'}). Revísalo en Usuarios y Cuentas.`,
      referenciaTipo: 'solicitud_jugador',
      referenciaId: solicitud.id,
    })));
    res.status(201).json(solicitud);
  } catch (err) {
    console.error('[POST /api/solicitudes-jugador]', err);
    res.status(500).json({ error: 'No se pudo guardar la solicitud.' });
  }
});

// Admin ve todas; el staff solo las que creó (para seguir su estado).
app.get('/api/solicitudes-jugador', authenticate, requireAnyModule('asistencia_staff', 'admin_dashboard'), async (req, res) => {
  try {
    const permisos = await resolverPermisosDeActor(req.actor);
    const esAdmin = Boolean(permisos.admin_dashboard);
    const estado = ['pendiente', 'aprobada', 'rechazada'].includes(req.query.estado) ? req.query.estado : null;
    const condiciones = [];
    const params = [];
    if (!esAdmin) { params.push(req.actor.id); condiciones.push(`s.creado_por_id = $${params.length}`); }
    if (estado) { params.push(estado); condiciones.push(`s.estado = $${params.length}`); }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    // apoderado_cuenta: si el apoderado ya tiene cuenta (al aprobar queda vinculado por RUT) o se le creará una.
    const result = await pool.query(
      `SELECT s.*, ap.id AS apoderado_cuenta_id, TRIM(CONCAT(ap.nombres, ' ', ap.apellido_paterno)) AS apoderado_cuenta_nombre
       FROM solicitudes_jugador s
       LEFT JOIN LATERAL (
         SELECT id, nombres, apellido_paterno FROM cuentas
         WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(REPLACE(UPPER(s.datos->>'rut_apoderado'), '.', ''), '-', '')
         LIMIT 1
       ) ap ON true
       ${where} ORDER BY s.created_at DESC LIMIT 200`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/solicitudes-jugador]', err);
    res.status(500).json({ error: 'No se pudieron cargar las solicitudes.' });
  }
});

app.post('/api/solicitudes-jugador/:id/resolver', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const aprobar = req.body?.aprobar === true;
  const motivo = String(req.body?.motivo || '').trim().slice(0, 500);
  if (!aprobar && !motivo) return res.status(400).json({ error: 'Indica el motivo del rechazo.' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const fila = (await client.query('SELECT * FROM solicitudes_jugador WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!fila) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Solicitud no encontrada.' }); }
    if (fila.estado !== 'pendiente') { await client.query('ROLLBACK'); return res.status(409).json({ error: `La solicitud ya fue ${fila.estado}.` }); }

    let jugador = null;
    let cuentaApoderadoCreada = false;
    if (aprobar) {
      // El admin puede corregir datos al aprobar; se re-validan completos.
      const { error, datos } = prepararDatosSolicitudJugador({ ...fila.datos, ...(req.body?.datos || {}) });
      if (error) { await client.query('ROLLBACK'); return res.status(400).json({ error }); }
      if (await existeJugadorConRut(client, datos.rut_jugador)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Ya existe un deportista con ese RUT.' });
      }
      // Apoderado sin cuenta: se crea como en la importación de planilla (sin
      // clave, se activa con el código del club). Si su correo ya lo usa otra
      // cuenta, queda con correo provisorio.
      const partes = String(datos.nombre_apoderado || '').split(/\s+/).filter(Boolean);
      const [nombresAp, paternoAp, maternoAp] = partes.length >= 3
        ? [partes.slice(0, -2).join(' '), partes[partes.length - 2], partes[partes.length - 1]]
        : [partes[0] || null, partes[1] || null, null];
      const cuentaCreada = await client.query(
        `INSERT INTO cuentas (correo, rut, nombres, apellido_paterno, apellido_materno, telefono, prefijo_tel, rol, perfil_principal, estado, forzar_clave)
         SELECT CASE WHEN $1::varchar IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cuentas WHERE LOWER(correo) = LOWER($1::varchar)) THEN $1::varchar ELSE $2 END,
                $3::varchar, $4, $5, $6, $7, '+56', 'apoderado', 'apoderado', 'activo', true
         WHERE NOT EXISTS (SELECT 1 FROM cuentas WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(UPPER($3::varchar), '-', ''))
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [datos.correo_apoderado || null, construirCorreoPlaceholderDesdeRut(datos.rut_apoderado.replace('-', '')), datos.rut_apoderado,
          nombresAp, paternoAp, maternoAp, datos.telefono_apoderado || null]
      );
      cuentaApoderadoCreada = cuentaCreada.rows[0]?.id || false;
      jugador = await insertarJugador(client, {
        ...datos,
        correo_apoderado: datos.correo_apoderado || null,
        // Contacto de emergencia por defecto = el apoderado que informó el staff.
        nombre_emergencia: datos.nombre_apoderado,
        parentesco_emergencia: datos.parentesco_apoderado,
        num_emergencia: datos.telefono_apoderado,
        fecha_ingreso: `${datos.mes_ingreso}-01`,
      });
      await client.query("UPDATE solicitudes_jugador SET estado = 'aprobada', datos = $2::jsonb, resuelto_por_rut = $3, resuelto_at = NOW() WHERE id = $1", [fila.id, JSON.stringify(datos), req.actor.rut]);
    } else {
      await client.query("UPDATE solicitudes_jugador SET estado = 'rechazada', motivo_rechazo = $2, resuelto_por_rut = $3, resuelto_at = NOW() WHERE id = $1", [fila.id, motivo, req.actor.rut]);
    }
    await client.query('COMMIT');

    const nombre = `${fila.datos.nombres || ''} ${fila.datos.apellido_paterno || ''}`.trim();
    await crearNotificacionApp({
      rut: fila.creado_por_rut,
      tipo: 'asistencia',
      titulo: aprobar ? `Deportista aprobado: ${nombre}` : `Solicitud rechazada: ${nombre}`,
      cuerpo: aprobar ? `${nombre} ya está incorporado y aparece en Pasar Lista.` : `Motivo: ${motivo}`,
      referenciaTipo: 'solicitud_jugador',
      referenciaId: fila.id,
    });
    res.json({ ok: true, estado: aprobar ? 'aprobada' : 'rechazada', jugador, cuenta_apoderado_creada: Boolean(cuentaApoderadoCreada), cuenta_apoderado_id: cuentaApoderadoCreada || null });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/solicitudes-jugador/:id/resolver]', err);
    res.status(500).json({ error: 'No se pudo resolver la solicitud.' });
  } finally {
    client.release();
  }
});

// ==========================================
// SOLICITUDES DE BAJA DE DEPORTISTAS
// ==========================================
// El staff pide la baja de un deportista que ya no está en el club, con el
// motivo, y se avisa a los admins. El admin la resuelve con un clic:
// "Suspender" deja al deportista INACTIVO con motivo_baja (reversible desde la
// ficha; si ya estaba inactivo o lo eliminaron, solo cierra la solicitud) o
// "Rechazar" con un motivo.
const ensureSolicitudesBajaTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS solicitudes_baja_jugador (
      id SERIAL PRIMARY KEY,
      rut_jugador VARCHAR(20) NOT NULL,
      nombre_jugador VARCHAR(255),
      motivo TEXT NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      creado_por_id INT,
      creado_por_rut VARCHAR(20),
      creado_por_nombre VARCHAR(255),
      resuelto_por_rut VARCHAR(20),
      motivo_rechazo TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      resuelto_at TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_solicitudes_baja_estado ON solicitudes_baja_jugador (estado)');
};

// Nombres y datos de personas siempre en MAYÚSCULAS, entren por donde entren
// (formularios, importadores, planilla). translate() cubre tildes/ñ aunque la BD
// tenga locale C. Correos, claves, RUT y URLs no se tocan.
const CAMPOS_MAYUSCULAS = {
  jugadores: ['nombres', 'apellido_paterno', 'apellido_materno', 'colegio', 'club_anterior',
    'nombre_emergencia', 'parentesco_emergencia', 'parentesco_apoderado'],
  cuentas: ['nombres', 'apellido_paterno', 'apellido_materno', 'direccion', 'comuna', 'profesion_oficio',
    'nombre_segundo_contacto', 'parentesco_segundo_contacto'],
  staff: ['nombres', 'apellido_paterno', 'apellido_materno'],
};
const ensureMayusculasPersonas = async () => {
  await pool.query(`
    CREATE OR REPLACE FUNCTION a_mayusculas(t TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS
    $$ SELECT UPPER(translate(t, 'áéíóúüñàèìòù', 'ÁÉÍÓÚÜÑÀÈÌÒÙ')) $$
  `);
  for (const [tabla, campos] of Object.entries(CAMPOS_MAYUSCULAS)) {
    if (!(await pool.query('SELECT to_regclass($1) AS t', [tabla])).rows[0].t) continue;
    const existentes = (await pool.query(
      'SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND column_name = ANY($2)',
      [tabla, campos],
    )).rows.map((r) => r.column_name);
    if (!existentes.length) continue;
    await pool.query(`
      CREATE OR REPLACE FUNCTION mayusculas_${tabla}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        ${existentes.map((c) => `NEW.${c} := a_mayusculas(NEW.${c});`).join('\n        ')}
        RETURN NEW;
      END $$
    `);
    await pool.query(`DROP TRIGGER IF EXISTS trg_mayusculas_${tabla} ON ${tabla}`);
    await pool.query(`CREATE TRIGGER trg_mayusculas_${tabla} BEFORE INSERT OR UPDATE ON ${tabla} FOR EACH ROW EXECUTE FUNCTION mayusculas_${tabla}()`);
    // Lo ya guardado: tocar solo filas con minúsculas; el trigger las convierte.
    const { rowCount } = await pool.query(
      `UPDATE ${tabla} SET ${existentes[0]} = ${existentes[0]} WHERE ${existentes.map((c) => `${c} IS DISTINCT FROM a_mayusculas(${c})`).join(' OR ')}`,
    );
    if (rowCount) console.log(`🔠 ${tabla}: ${rowCount} fila(s) pasadas a mayúsculas`);
  }
};

const buscarJugadorPorRut = async (db, rut) => (await db.query(
  "SELECT * FROM jugadores WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = $1 LIMIT 1",
  [normalizarRutParaComparar(rut)]
)).rows[0];

app.post('/api/solicitudes-baja', authenticate, requireAnyModule('asistencia_staff', 'admin_dashboard'),
  async (req, res) => {
    const motivo = String(req.body?.motivo || '').trim().slice(0, 500);
    if (!motivo) return res.status(400).json({ error: 'Indica el motivo de la baja.' });
    try {
      const jugador = await buscarJugadorPorRut(pool, req.body?.rut_jugador || '');
      if (!jugador) return res.status(404).json({ error: 'Deportista no encontrado.' });
      // Mismo alcance que soloCategoriasDelStaff (definido más abajo en el archivo).
      if ((await rutsFueraDeCategoriasStaff(req.actor, [jugador.rut_jugador])).length) {
        return res.status(403).json({ error: 'Ese deportista está fuera de tus categorías asignadas.' });
      }
      if (!personaActiva(jugador)) return res.status(409).json({ error: 'El deportista ya está inactivo.' });
      const pendiente = await pool.query(
        "SELECT 1 FROM solicitudes_baja_jugador WHERE estado = 'pendiente' AND rut_jugador = $1", [jugador.rut_jugador]
      );
      if (pendiente.rows.length) return res.status(409).json({ error: 'Ya hay una solicitud de baja pendiente para ese deportista.' });

      const creador = (await pool.query('SELECT nombres, apellido_paterno FROM cuentas WHERE id = $1', [req.actor.id])).rows[0] || {};
      const nombreCreador = `${creador.nombres || ''} ${creador.apellido_paterno || ''}`.trim() || req.actor.rut;
      const nombreJugador = `${jugador.nombres || ''} ${jugador.apellido_paterno || ''}`.trim();
      const solicitud = (await pool.query(
        `INSERT INTO solicitudes_baja_jugador (rut_jugador, nombre_jugador, motivo, creado_por_id, creado_por_rut, creado_por_nombre)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [jugador.rut_jugador, nombreJugador, motivo, req.actor.id, req.actor.rut, nombreCreador]
      )).rows[0];

      const admins = await pool.query("SELECT rut FROM cuentas WHERE LOWER(rol) IN ('admin', 'super_admin', 'superadmin') AND COALESCE(LOWER(estado), 'activo') = 'activo'");
      await Promise.all(admins.rows.map((row) => crearNotificacionApp({
        rut: row.rut,
        tipo: 'datos',
        titulo: 'Baja de deportista por revisar',
        cuerpo: `${nombreCreador} pide dar de baja a ${nombreJugador} (${jugador.categoria || 'sin categoría'}). Motivo: ${motivo}. Revísalo en Usuarios y Cuentas.`,
        referenciaTipo: 'solicitud_baja',
        referenciaId: solicitud.id,
      })));
      res.status(201).json(solicitud);
    } catch (err) {
      console.error('[POST /api/solicitudes-baja]', err);
      res.status(500).json({ error: 'No se pudo guardar la solicitud de baja.' });
    }
  });

// Admin ve todas; el staff solo las que creó.
app.get('/api/solicitudes-baja', authenticate, requireAnyModule('asistencia_staff', 'admin_dashboard'), async (req, res) => {
  try {
    const permisos = await resolverPermisosDeActor(req.actor);
    const estado = ['pendiente', 'aprobada', 'rechazada'].includes(req.query.estado) ? req.query.estado : null;
    const condiciones = [];
    const params = [];
    if (!permisos.admin_dashboard) { params.push(req.actor.id); condiciones.push(`s.creado_por_id = $${params.length}`); }
    if (estado) { params.push(estado); condiciones.push(`s.estado = $${params.length}`); }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT s.*, j.categoria, j.rama FROM solicitudes_baja_jugador s
       LEFT JOIN jugadores j ON j.rut_jugador = s.rut_jugador
       ${where} ORDER BY s.created_at DESC LIMIT 200`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/solicitudes-baja]', err);
    res.status(500).json({ error: 'No se pudieron cargar las solicitudes de baja.' });
  }
});

app.post('/api/solicitudes-baja/:id/resolver', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const aprobar = req.body?.aprobar === true;
  const motivoRechazo = String(req.body?.motivo || '').trim().slice(0, 500);
  if (!aprobar && !motivoRechazo) return res.status(400).json({ error: 'Indica el motivo del rechazo.' });

  const client = await pool.connect();
  let previo = null;
  let actual = null;
  let fila;
  try {
    await client.query('BEGIN');
    fila = (await client.query('SELECT * FROM solicitudes_baja_jugador WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!fila) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Solicitud no encontrada.' }); }
    if (fila.estado !== 'pendiente') { await client.query('ROLLBACK'); return res.status(409).json({ error: `La solicitud ya fue ${fila.estado}.` }); }
    if (aprobar) {
      previo = (await client.query('SELECT * FROM jugadores WHERE rut_jugador = $1 FOR UPDATE', [fila.rut_jugador])).rows[0];
      if (previo && personaActiva(previo)) {
        const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
        actual = (await client.query(
          "UPDATE jugadores SET estado = 'INACTIVO', fecha_inicio_baja = $2, motivo_baja = $3 WHERE rut_jugador = $1 RETURNING *",
          [previo.rut_jugador, hoy, fila.motivo.slice(0, 300)]
        )).rows[0];
      }
      await client.query("UPDATE solicitudes_baja_jugador SET estado = 'aprobada', resuelto_por_rut = $2, resuelto_at = NOW() WHERE id = $1", [fila.id, req.actor.rut]);
    } else {
      await client.query("UPDATE solicitudes_baja_jugador SET estado = 'rechazada', motivo_rechazo = $2, resuelto_por_rut = $3, resuelto_at = NOW() WHERE id = $1", [fila.id, motivoRechazo, req.actor.rut]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/solicitudes-baja/:id/resolver]', err);
    return res.status(500).json({ error: 'No se pudo resolver la solicitud de baja.' });
  } finally {
    client.release();
  }

  // Mismo historial de altas/bajas que al suspender desde la ficha.
  if (actual) await registrarCambioEstado({ actor: req.actor, body: { motivo_baja: fila.motivo } }, 'jugador', previo, actual);
  await crearNotificacionApp({
    rut: fila.creado_por_rut,
    tipo: 'asistencia',
    titulo: aprobar ? `Baja realizada: ${fila.nombre_jugador}` : `Baja rechazada: ${fila.nombre_jugador}`,
    cuerpo: aprobar ? `${fila.nombre_jugador} ya no está activo en el club.` : `Motivo: ${motivoRechazo}`,
    referenciaTipo: 'solicitud_baja',
    referenciaId: fila.id,
  });
  res.json({ ok: true, estado: aprobar ? 'aprobada' : 'rechazada', jugador: actual });
});

// ==========================================
// SOLICITUDES DE ACCESO (desde la portada, sin sesión)
// ==========================================
// Apoderados, deportistas adultos y socios piden su código con sus datos.
// Nada se crea ni se vincula hasta que un admin aprueba en Usuarios y Cuentas:
// con el RUT de un niño cualquiera podría pedir ver su ficha. La respuesta
// pública es siempre la misma (no revela si un RUT existe).
const ensureSolicitudesAccesoTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS solicitudes_acceso (
      id SERIAL PRIMARY KEY,
      tipo VARCHAR(20) NOT NULL,
      rut VARCHAR(20) NOT NULL,
      datos JSONB NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      ip VARCHAR(64),
      cuenta_id INT,
      resuelto_por_rut VARCHAR(20),
      motivo_rechazo TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      resuelto_at TIMESTAMP
    )
  `);
  // Una pendiente por RUT: si la persona la vuelve a enviar, se actualiza.
  await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS ux_solicitudes_acceso_pendiente ON solicitudes_acceso (rut) WHERE estado = 'pendiente'");
};

const RESPUESTA_SOLICITUD_ACCESO = { ok: true, mensaje: 'Recibimos tu solicitud. El club la revisará y te enviará tu código por WhatsApp.' };

// Holgado: con datos móviles muchas familias comparten la misma IP pública.
const solicitudAccesoRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: limiteIp(20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas solicitudes desde esta conexión. Espera unos minutos e inténtalo de nuevo.' },
});

// Un aviso por admin mientras no lo lea: al compartir el enlace llegan muchas juntas.
const avisarAdminsSolicitudAcceso = async (id) => {
  const admins = await pool.query(
    `SELECT c.rut FROM cuentas c
     WHERE LOWER(c.rol) IN ('admin', 'super_admin', 'superadmin') AND COALESCE(LOWER(c.estado), 'activo') = 'activo'
       AND NOT EXISTS (SELECT 1 FROM notificaciones_app n
                       WHERE n.rut_destinatario = c.rut AND n.referencia_tipo = 'solicitud_acceso' AND n.leida = false)`
  );
  await Promise.all(admins.rows.map((row) => crearNotificacionApp({
    rut: row.rut,
    tipo: 'datos',
    titulo: 'Solicitudes de acceso por revisar',
    cuerpo: 'Hay personas que pidieron su código para entrar a la app. Revísalas en Usuarios y Cuentas.',
    referenciaTipo: 'solicitud_acceso',
    referenciaId: id,
  })));
};

app.post('/api/solicitudes-acceso', solicitudAccesoRateLimiter, async (req, res) => {
  // Campo trampa: invisible para las personas; los bots lo llenan.
  if (String(req.body?.sitio_web || '').trim()) return res.status(201).json(RESPUESTA_SOLICITUD_ACCESO);
  const { error, datos } = prepararSolicitudAcceso(req.body || {});
  if (error) return res.status(400).json({ error });
  try {
    const fila = (await pool.query(
      `INSERT INTO solicitudes_acceso (tipo, rut, datos, ip) VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (rut) WHERE estado = 'pendiente'
       DO UPDATE SET tipo = EXCLUDED.tipo, datos = EXCLUDED.datos, ip = EXCLUDED.ip, updated_at = NOW()
       RETURNING id, (xmax = 0) AS nueva`,
      [datos.tipo, datos.rut, JSON.stringify(datos), String(req.ip || '').slice(0, 64) || null]
    )).rows[0];
    if (fila.nueva) await avisarAdminsSolicitudAcceso(fila.id).catch((e) => console.error('[solicitudes-acceso] aviso:', e.message));
    res.status(201).json(RESPUESTA_SOLICITUD_ACCESO);
  } catch (err) {
    console.error('[POST /api/solicitudes-acceso]', err);
    res.status(500).json({ error: 'No se pudo enviar la solicitud. Inténtalo de nuevo.' });
  }
});

const digitosTelefono = (prefijo, telefono) => `${String(prefijo || '').replace(/\D/g, '')}${String(telefono || '').replace(/\D/g, '')}`;
const nombreCorto = (x) => `${x?.nombres || ''} ${x?.apellido_paterno || ''}`.trim();
const cuentaActiva = (estado) => !estado || String(estado).toLowerCase() === 'activo';

// Cruza cada solicitud con lo que el club ya tiene: la cuenta de quien pide
// y, por cada deportista, su ficha y su apoderado actual.
const cruzarSolicitudesAcceso = async (filas) => {
  const rutsDeportistas = filas.flatMap((s) => (s.tipo === 'jugador' ? [s.rut] : (s.datos?.deportistas || []).map((d) => d.rut)));
  const jugadores = (await pool.query(
    `SELECT rut_jugador, nombres, apellido_paterno, categoria, rama, estado, fecha_nacimiento, rut_apoderado
     FROM jugadores WHERE ${RUT_SQL('rut_jugador')} = ANY($1)`,
    [rutsDeportistas.map(normalizarRutParaComparar)]
  )).rows;
  const porRutJugador = new Map(jugadores.map((j) => [normalizarRutParaComparar(j.rut_jugador), j]));
  const rutsCuentas = [...filas.map((s) => s.rut), ...jugadores.map((j) => j.rut_apoderado).filter(Boolean)];
  const cuentas = (await pool.query(
    `SELECT id, rut, nombres, apellido_paterno, rol, estado, prefijo_tel, telefono FROM cuentas WHERE ${RUT_SQL('rut')} = ANY($1)`,
    [rutsCuentas.map(normalizarRutParaComparar)]
  )).rows;
  const porRutCuenta = new Map(cuentas.map((c) => [normalizarRutParaComparar(c.rut), c]));

  return filas.map((s) => {
    const rutSol = normalizarRutParaComparar(s.rut);
    const cuenta = porRutCuenta.get(rutSol);
    const lista = s.tipo === 'jugador' ? [{ rut: s.rut, nombre: s.datos?.nombre }] : (s.datos?.deportistas || []);
    return {
      id: s.id,
      tipo: s.tipo,
      rut: s.rut,
      nombre: s.datos?.nombre,
      telefono: s.datos?.telefono,
      correo: s.datos?.correo,
      created_at: s.created_at,
      cuenta: cuenta ? {
        id: cuenta.id,
        nombre: nombreCorto(cuenta),
        rol: normalizarRol(cuenta.rol),
        activa: cuentaActiva(cuenta.estado),
        telefono: digitosTelefono(cuenta.prefijo_tel, cuenta.telefono),
        privilegiada: esRolPrivilegiado(cuenta.rol),
      } : null,
      deportistas: lista.map((d) => {
        const j = porRutJugador.get(normalizarRutParaComparar(d.rut));
        if (!j) return { rut: d.rut, nombre: d.nombre, padron: null };
        const rutApo = normalizarRutParaComparar(j.rut_apoderado);
        const apoderado = !validarRutChileno(j.rut_apoderado) ? 'ninguno' : rutApo === rutSol ? 'mismo' : 'otro';
        const otra = apoderado === 'otro' ? porRutCuenta.get(rutApo) : null;
        return {
          rut: d.rut,
          nombre: d.nombre,
          padron: {
            nombre: nombreCorto(j),
            categoria: j.categoria,
            rama: j.rama,
            activo: !j.estado || String(j.estado).toUpperCase() === 'ACTIVO',
            edad: calcularEdad(j.fecha_nacimiento),
          },
          apoderado,
          apoderado_nombre: otra ? nombreCorto(otra) : null,
          apoderado_con_cuenta: Boolean(otra),
        };
      }),
    };
  });
};

app.get('/api/solicitudes-acceso', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const estado = ['pendiente', 'aprobada', 'rechazada'].includes(req.query.estado) ? req.query.estado : 'pendiente';
  try {
    const filas = (await pool.query(
      'SELECT id, tipo, rut, datos, created_at FROM solicitudes_acceso WHERE estado = $1 ORDER BY created_at LIMIT 300',
      [estado]
    )).rows;
    res.json(await cruzarSolicitudesAcceso(filas));
  } catch (err) {
    console.error('[GET /api/solicitudes-acceso]', err);
    res.status(500).json({ error: 'No se pudieron cargar las solicitudes.' });
  }
});

// Aprobar: crea la cuenta si no existe (sin clave, se activa con el código),
// vincula a los deportistas que el admin marcó y genera el código de 48 h.
app.post('/api/solicitudes-acceso/:id/resolver', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const aprobar = req.body?.aprobar === true;
  const motivo = String(req.body?.motivo || '').trim().slice(0, 500) || null;
  const vincular = new Set((Array.isArray(req.body?.vincular) ? req.body.vincular : []).map((r) => normalizarRutParaComparar(r)));
  const client = await pool.connect();
  const cancelar = async (status, error) => {
    await client.query('ROLLBACK');
    return res.status(status).json({ error });
  };
  try {
    await client.query('BEGIN');
    const fila = (await client.query('SELECT * FROM solicitudes_acceso WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!fila) return cancelar(404, 'Solicitud no encontrada.');
    if (fila.estado !== 'pendiente') return cancelar(409, `La solicitud ya fue ${fila.estado}.`);
    if (!aprobar) {
      await client.query(
        "UPDATE solicitudes_acceso SET estado = 'rechazada', motivo_rechazo = $2, resuelto_por_rut = $3, resuelto_at = NOW() WHERE id = $1",
        [fila.id, motivo, req.actor.rut]
      );
      await client.query('COMMIT');
      return res.json({ ok: true, estado: 'rechazada' });
    }

    const d = fila.datos || {};
    const rutSol = normalizarRutParaComparar(fila.rut);
    const columnas = 'id, rut, rol, estado, nombres, apellido_paterno, prefijo_tel, telefono, correo';
    let cuenta = (await client.query(`SELECT ${columnas} FROM cuentas WHERE ${RUT_SQL('rut')} = $1 LIMIT 1`, [rutSol])).rows[0];
    // Con el código se crea una clave nueva: para una cuenta admin equivale a tomarla.
    if (cuenta && esRolPrivilegiado(cuenta.rol) && !esDuenoSistema(req.actor)) {
      return cancelar(403, 'Ese RUT es de un administrador: solo las cuentas dueñas del sistema pueden darle un código.');
    }
    if (cuenta && !cuentaActiva(cuenta.estado)) return cancelar(409, 'La cuenta de esa persona está inactiva: actívala primero desde su ficha.');
    if (fila.tipo === 'jugador' && !(await buscarJugadorPorRut(client, fila.rut))) {
      return cancelar(409, 'No hay ficha de deportista con ese RUT. Créala primero o rechaza la solicitud.');
    }

    let cuentaCreada = false;
    if (!cuenta) {
      cuenta = (await client.query(
        `INSERT INTO cuentas (correo, rut, nombres, apellido_paterno, apellido_materno, telefono, prefijo_tel, rol, perfil_principal, estado, forzar_clave)
         SELECT CASE WHEN $1::varchar IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cuentas WHERE LOWER(correo) = LOWER($1::varchar)) THEN $1::varchar ELSE $2 END,
                $3, $4, $5, $6, $7, '+56', $8, $8, 'activo', true
         ON CONFLICT DO NOTHING
         RETURNING ${columnas}`,
        [d.correo || null, construirCorreoPlaceholderDesdeRut(rutSol), fila.rut, d.nombres || null, d.apellido_paterno || null,
          d.apellido_materno || null, d.telefono, fila.tipo]
      )).rows[0];
      if (!cuenta) return cancelar(409, 'No se pudo crear la cuenta: ese RUT o correo ya está en uso.');
      cuentaCreada = true;
    } else {
      // Solo completa lo que falta (sin teléfono o con correo provisorio); nunca pisa datos.
      cuenta = (await client.query(
        `UPDATE cuentas SET
           telefono = CASE WHEN COALESCE(TRIM(telefono), '') = '' THEN $2 ELSE telefono END,
           prefijo_tel = CASE WHEN COALESCE(TRIM(telefono), '') = '' THEN '+56' ELSE prefijo_tel END,
           correo = CASE WHEN $3::varchar IS NOT NULL AND (COALESCE(TRIM(correo), '') = '' OR correo ILIKE '%@actualizar.local')
                          AND NOT EXISTS (SELECT 1 FROM cuentas WHERE LOWER(correo) = LOWER($3::varchar)) THEN $3 ELSE correo END,
           updated_at = NOW()
         WHERE id = $1
         RETURNING ${columnas}`,
        [cuenta.id, d.telefono, d.correo || null]
      )).rows[0];
    }

    const vinculados = [];
    const omitidos = [];
    if (fila.tipo === 'apoderado') {
      for (const dep of d.deportistas || []) {
        if (!vincular.has(normalizarRutParaComparar(dep.rut))) continue;
        const jugador = await buscarJugadorPorRut(client, dep.rut);
        const nombre = jugador ? nombreCorto(jugador) : (dep.nombre || dep.rut);
        if (!jugador) { omitidos.push(`${nombre}: no está en el padrón`); continue; }
        const rutApo = normalizarRutParaComparar(jugador.rut_apoderado);
        if (!validarRutChileno(jugador.rut_apoderado)) {
          await client.query('UPDATE jugadores SET rut_apoderado = $2, updated_at = NOW() WHERE rut_jugador = $1', [jugador.rut_jugador, cuenta.rut]);
          vinculados.push(nombre);
        } else if (rutApo === rutSol) {
          vinculados.push(nombre);
        } else if (await unirFamiliaCuentas(client, rutSol, rutApo)) {
          vinculados.push(`${nombre} (familia unida con su otro apoderado)`);
        } else {
          omitidos.push(`${nombre}: su otro apoderado no tiene cuenta`);
        }
      }
    }

    const { codigo, expiraEn } = await crearCodigo({
      cuentaId: cuenta.id,
      proposito: 'acceso',
      minutos: CODIGO_ACTIVACION_HORAS * 60,
      creadoPor: Number.parseInt(String(req.actor?.id ?? ''), 10) || null,
      db: client,
    });
    await client.query(
      "UPDATE solicitudes_acceso SET estado = 'aprobada', cuenta_id = $2, resuelto_por_rut = $3, resuelto_at = NOW() WHERE id = $1",
      [fila.id, cuenta.id, req.actor.rut]
    );
    await client.query('COMMIT');

    // Trazabilidad (sin el código), como en "Código de acceso".
    await pool.query(
      `INSERT INTO auditoria (usuario_id, tabla_afectada, tipo_accion, registro_id, valores_nuevos, descripcion, ip_usuario)
       VALUES ($1, 'cuentas', 'POST', $2, $3::jsonb, $4, $5)`,
      [
        Number.parseInt(String(req.actor?.id ?? ''), 10) || null,
        cuenta.id,
        JSON.stringify({ accion: 'solicitud_acceso_aprobada', solicitud_id: fila.id, cuenta_creada: cuentaCreada, vinculados: vinculados.length }),
        'Solicitud de acceso aprobada: código de activación generado',
        req.ip || null,
      ]
    ).catch((error) => console.error('[AUDITORIA] solicitud_acceso:', error.message));
    sheetsSyncManager.enqueueTable('cuentas');
    if (vinculados.length) sheetsSyncManager.enqueueTable('jugadores');
    await sheetsSyncManager.flush().catch((e) => console.error('[solicitudes-acceso] flush Sheets:', e.message));

    // Por seguridad el código va al teléfono que ya tenía la cuenta, no al de la solicitud.
    const telefonoCuenta = digitosTelefono(cuenta.prefijo_tel, cuenta.telefono);
    return res.json({
      ok: true,
      estado: 'aprobada',
      cuenta_creada: cuentaCreada,
      codigo,
      expira_en: expiraEn,
      vigencia_horas: CODIGO_ACTIVACION_HORAS,
      rut: cuenta.rut,
      nombre: nombreCorto(cuenta),
      telefono: telefonoCuenta || `56${d.telefono}`,
      telefono_distinto: Boolean(telefonoCuenta) && telefonoCuenta.slice(-9) !== String(d.telefono || '').slice(-9),
      vinculados,
      omitidos,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/solicitudes-acceso/:id/resolver]', err);
    return res.status(500).json({ error: 'No se pudo resolver la solicitud.' });
  } finally {
    client.release();
  }
});

// ==========================================
// CERTIFICADOS DEL CLUB
// ==========================================
// El apoderado (o el propio deportista) solicita un certificado para un
// pupilo; un admin lo emite (o rechaza). Al emitir se guarda una "foto" de
// los datos (datos) para que el PDF y la verificación pública muestren
// siempre lo mismo aunque la ficha cambie después. El QR del PDF lleva el
// codigo_verificacion, que cualquiera puede validar sin iniciar sesión.
const ensureCertificadosTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS certificados (
      id SERIAL PRIMARY KEY,
      tipo VARCHAR(40) NOT NULL,
      rut_jugador VARCHAR(20) NOT NULL,
      estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
      motivo TEXT,
      presentado_ante VARCHAR(255),
      solicitado_por_id INT,
      solicitado_por_rut VARCHAR(20),
      solicitado_por_nombre VARCHAR(255),
      folio VARCHAR(30) UNIQUE,
      codigo_verificacion VARCHAR(20) UNIQUE,
      datos JSONB,
      vigencia_hasta DATE,
      motivo_rechazo TEXT,
      resuelto_por_rut VARCHAR(20),
      emitido_at TIMESTAMP,
      anulado_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_certificados_estado ON certificados (estado)');
};

const nombreCompleto = (o = {}) => [o.nombres, o.apellido_paterno, o.apellido_materno].filter(Boolean).join(' ').trim();
const hoyChileISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
const fechaISO = (v) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

const notificarCertificado = async (rut, titulo, cuerpo, id) => crearNotificacionApp({
  rut, tipo: 'certificado', titulo, cuerpo, referenciaTipo: 'certificado', referenciaId: id,
});

app.post('/api/certificados', authenticate, async (req, res) => {
  const tipo = String(req.body?.tipo || '');
  const rutJugador = String(req.body?.rut_jugador || '').trim();
  const motivo = String(req.body?.motivo || '').trim().slice(0, 300);
  const presentadoAnte = String(req.body?.presentado_ante || '').trim().slice(0, 255);
  if (!TIPOS_CERTIFICADO[tipo]) return res.status(400).json({ error: 'Tipo de certificado no válido.' });
  if (!rutJugador) return res.status(400).json({ error: 'Elige el deportista.' });
  if (tipo === 'participacion_permiso' && !presentadoAnte) {
    return res.status(400).json({ error: 'Indica el tipo y nombre del establecimiento educacional al que va dirigido.' });
  }
  try {
    // Familias: solo para sus propios pupilos. Otros perfiles: solo admin.
    if (ROLES_JUGADORES_ACOTADOS.includes(normalizarRol(req.actor.rol))) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      if (!pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(rutJugador))) {
        return res.status(403).json({ error: 'Solo puedes solicitar certificados de tus pupilos.' });
      }
    } else if (!(await resolverPermisosDeActor(req.actor)).admin_dashboard) {
      return res.status(403).json({ error: 'No tienes permiso para solicitar certificados.' });
    }
    const jugador = (await pool.query('SELECT rut_jugador FROM jugadores WHERE rut_jugador = $1', [rutJugador])).rows[0];
    if (!jugador) return res.status(404).json({ error: 'Deportista no encontrado.' });
    const repetida = await pool.query(
      "SELECT 1 FROM certificados WHERE estado = 'pendiente' AND rut_jugador = $1 AND tipo = $2", [rutJugador, tipo]
    );
    if (repetida.rows.length) return res.status(409).json({ error: 'Ya hay una solicitud pendiente de ese certificado.' });

    const cuenta = (await pool.query('SELECT nombres, apellido_paterno FROM cuentas WHERE id = $1', [req.actor.id])).rows[0] || {};
    const nombreSolicitante = nombreCompleto(cuenta) || req.actor.rut;
    const { rows: [cert] } = await pool.query(
      `INSERT INTO certificados (tipo, rut_jugador, motivo, presentado_ante, solicitado_por_id, solicitado_por_rut, solicitado_por_nombre)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [tipo, rutJugador, motivo || null, presentadoAnte || null, req.actor.id, req.actor.rut, nombreSolicitante]
    );
    const admins = await pool.query("SELECT rut FROM cuentas WHERE LOWER(rol) IN ('admin', 'super_admin', 'superadmin') AND COALESCE(LOWER(estado), 'activo') = 'activo'");
    await Promise.all(admins.rows.map((a) => notificarCertificado(
      a.rut, 'Certificado por emitir',
      `${nombreSolicitante} solicitó un ${TIPOS_CERTIFICADO[tipo].titulo.toLowerCase()}.${tipo === 'vigencia_pago' ? ' Solo se puede emitir si tiene todas las mensualidades al día.' : ''}`,
      cert.id
    )));
    res.status(201).json(cert);
  } catch (err) {
    console.error('[POST /api/certificados]', err);
    res.status(500).json({ error: 'No se pudo registrar la solicitud.' });
  }
});

// Admin ve todos; las familias, los que pidieron o los de sus pupilos.
app.get('/api/certificados', authenticate, async (req, res) => {
  try {
    const esAdmin = Boolean((await resolverPermisosDeActor(req.actor)).admin_dashboard);
    const estado = ['pendiente', 'emitido', 'rechazado', 'anulado'].includes(req.query.estado) ? req.query.estado : null;
    const { rows } = await pool.query(
      `SELECT c.*, TRIM(CONCAT(j.nombres, ' ', j.apellido_paterno, ' ', COALESCE(j.apellido_materno, ''))) AS nombre_jugador,
              j.categoria AS categoria_actual, j.rama AS rama_actual
       FROM certificados c LEFT JOIN jugadores j ON j.rut_jugador = c.rut_jugador
       WHERE ($1::text IS NULL OR c.estado = $1)
       ORDER BY c.created_at DESC LIMIT 300`,
      [estado]
    );
    if (esAdmin) return res.json(rows);
    const pupilos = await obtenerPupilosDeActor(req.actor);
    const ruts = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
    res.json(rows.filter((c) => c.solicitado_por_id === req.actor.id || ruts.has(normalizarRutParaComparar(c.rut_jugador))));
  } catch (err) {
    console.error('[GET /api/certificados]', err);
    res.status(500).json({ error: 'No se pudieron cargar los certificados.' });
  }
});

app.post('/api/certificados/:id/emitir', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const cambios = req.body || {};
  if (cambios.tipo !== undefined && !TIPOS_CERTIFICADO[cambios.tipo]) return res.status(400).json({ error: 'Tipo de certificado no válido.' });
  if (cambios.vigencia_hasta && !/^\d{4}-\d{2}-\d{2}$/.test(String(cambios.vigencia_hasta))) return res.status(400).json({ error: 'Fecha de vigencia inválida.' });
  if (cambios.fecha_ingreso && !/^\d{4}-\d{2}-\d{2}$/.test(String(cambios.fecha_ingreso))) return res.status(400).json({ error: 'Fecha de ingreso inválida.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const cert = (await client.query('SELECT * FROM certificados WHERE id = $1 FOR UPDATE', [req.params.id])).rows[0];
    if (!cert) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Certificado no encontrado.' }); }
    if (cert.estado !== 'pendiente') { await client.query('ROLLBACK'); return res.status(409).json({ error: `El certificado ya está ${cert.estado}.` }); }
    const j = (await client.query('SELECT * FROM jugadores WHERE rut_jugador = $1', [cert.rut_jugador])).rows[0];
    if (!j) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'El deportista ya no existe.' }); }
    const apoderado = j.rut_apoderado
      ? (await client.query(
        "SELECT nombres, apellido_paterno, apellido_materno, rut FROM cuentas WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = $1 LIMIT 1",
        [normalizarRutParaComparar(j.rut_apoderado)]
      )).rows[0]
      : null;
    const tipo = cambios.tipo || cert.tipo;
    const datos = {
      titulo: TIPOS_CERTIFICADO[tipo].titulo,
      colegio: j.colegio || null,
      extra: limpiarExtraCertificado(cambios.extra),
      nombre: nombreCompleto(j),
      rut: formatearRut(j.rut_jugador),
      fecha_nacimiento: fechaISO(j.fecha_nacimiento),
      rama: j.rama || null,
      categoria: j.categoria || null,
      fecha_ingreso: cambios.fecha_ingreso || fechaISO(j.fecha_ingreso),
      apoderado: apoderado ? nombreCompleto(apoderado) : (j.nombre_emergencia || null),
      rut_apoderado: apoderado ? formatearRut(apoderado.rut) : (j.rut_apoderado || null),
      presentado_ante: String(cambios.presentado_ante ?? cert.presentado_ante ?? '').trim().slice(0, 255) || null,
      observacion: String(cambios.observacion || '').trim().slice(0, 500) || null,
      fecha_emision: hoyChileISO(),
    };
    const falta = faltaParaEmitir(tipo, {
      extra: datos.extra, presentadoAnte: datos.presentado_ante, alDiaVerificado: cambios.al_dia_verificado,
    });
    if (falta) { await client.query('ROLLBACK'); return res.status(400).json({ error: falta }); }
    // Vigencia: la que indique el admin o la de la plantilla del tipo.
    const vigencia = cambios.vigencia_hasta
      || (TIPOS_CERTIFICADO[tipo].vigenciaDias ? sumarDias(datos.fecha_emision, TIPOS_CERTIFICADO[tipo].vigenciaDias) : null);
    let actualizado = null;
    for (let intento = 0; intento < 3 && !actualizado; intento += 1) {
      await client.query('SAVEPOINT codigo');
      try {
        actualizado = (await client.query(
          `UPDATE certificados SET tipo = $2, estado = 'emitido', datos = $3::jsonb, folio = $4, codigo_verificacion = $5,
             vigencia_hasta = $6, presentado_ante = $7, resuelto_por_rut = $8, emitido_at = NOW()
           WHERE id = $1 RETURNING *`,
          [cert.id, tipo, JSON.stringify(datos), folioCertificado(cert.id), generarCodigoVerificacion(), vigencia, datos.presentado_ante, req.actor.rut]
        )).rows[0];
      } catch (err) {
        // Choque improbable de código aleatorio: se reintenta con otro.
        if (err.code !== '23505') throw err;
        await client.query('ROLLBACK TO SAVEPOINT codigo');
      }
    }
    if (!actualizado) throw new Error('No se pudo generar un código único.');
    await client.query('COMMIT');
    await notificarCertificado(cert.solicitado_por_rut, `Certificado listo: ${datos.nombre}`,
      `Tu ${datos.titulo.toLowerCase()} ya está disponible para descargar en Mi Cuenta.`, cert.id);
    res.json(actualizado);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/certificados/:id/emitir]', err);
    res.status(500).json({ error: 'No se pudo emitir el certificado.' });
  } finally {
    client.release();
  }
});

const cambiarEstadoCertificado = (desde, hacia, columnaFecha) => async (req, res) => {
  const motivo = String(req.body?.motivo || '').trim().slice(0, 500);
  if (!motivo) return res.status(400).json({ error: 'Indica el motivo.' });
  try {
    const { rows: [cert] } = await pool.query(
      `UPDATE certificados SET estado = $2, motivo_rechazo = $3, resuelto_por_rut = $4${columnaFecha ? `, ${columnaFecha} = NOW()` : ''}
       WHERE id = $1 AND estado = $5 RETURNING *`,
      [req.params.id, hacia, motivo, req.actor.rut, desde]
    );
    if (!cert) return res.status(409).json({ error: `Solo se puede hacer con certificados en estado ${desde}.` });
    await notificarCertificado(cert.solicitado_por_rut,
      hacia === 'rechazado' ? 'Solicitud de certificado rechazada' : 'Certificado anulado', `Motivo: ${motivo}`, cert.id);
    res.json(cert);
  } catch (err) {
    console.error(`[certificados ${hacia}]`, err);
    res.status(500).json({ error: 'No se pudo actualizar el certificado.' });
  }
};
app.post('/api/certificados/:id/rechazar', authenticate, requireModule('admin_dashboard'), cambiarEstadoCertificado('pendiente', 'rechazado', null));
app.post('/api/certificados/:id/anular', authenticate, requireModule('admin_dashboard'), cambiarEstadoCertificado('emitido', 'anulado', 'anulado_at'));


// Firmas y timbre: los sube un admin y se guardan en la BD (no en el código
// público). Solo se entregan junto a un certificado ya emitido, a quien
// puede verlo, para armar el PDF.
const ensureCertificadosRecursosTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS certificados_recursos (
      clave VARCHAR(40) PRIMARY KEY,
      mime_type VARCHAR(40) NOT NULL,
      data BYTEA NOT NULL,
      actualizado_por VARCHAR(20),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
};
const uploadRecursoCertificado = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => {
    if (!['image/png', 'image/jpeg'].includes(file.mimetype)) {
      cb(new Error('Usa una imagen PNG (ideal, con fondo transparente) o JPG.'));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 3 * 1024 * 1024 },
});

app.get('/api/certificados-recursos', authenticate, requireModule('admin_dashboard'), async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT clave, updated_at FROM certificados_recursos');
    res.json(RECURSOS_CERTIFICADO.map((clave) => ({ clave, cargado_en: rows.find((r) => r.clave === clave)?.updated_at || null })));
  } catch (err) {
    console.error('[GET /api/certificados-recursos]', err);
    res.status(500).json({ error: 'No se pudieron cargar las firmas.' });
  }
});

app.put('/api/certificados-recursos/:clave', authenticate, requireModule('admin_dashboard'), uploadRecursoCertificado.single('archivo'), async (req, res) => {
  if (!RECURSOS_CERTIFICADO.includes(req.params.clave)) return res.status(400).json({ error: 'Recurso no válido.' });
  if (!req.file) return res.status(400).json({ error: 'Selecciona una imagen.' });
  try {
    await pool.query(
      `INSERT INTO certificados_recursos (clave, mime_type, data, actualizado_por, updated_at) VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (clave) DO UPDATE SET mime_type = EXCLUDED.mime_type, data = EXCLUDED.data, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [req.params.clave, req.file.mimetype, req.file.buffer, req.actor.rut]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[PUT /api/certificados-recursos]', err);
    res.status(500).json({ error: 'No se pudo guardar la imagen.' });
  }
});

app.get('/api/certificados/:id/recursos', authenticate, async (req, res) => {
  try {
    const cert = (await pool.query("SELECT rut_jugador, solicitado_por_id, estado FROM certificados WHERE id = $1", [req.params.id])).rows[0];
    if (!cert || cert.estado !== 'emitido') return res.status(404).json({ error: 'Certificado no disponible.' });
    if (!(await resolverPermisosDeActor(req.actor)).admin_dashboard && cert.solicitado_por_id !== req.actor.id) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      if (!pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(cert.rut_jugador))) {
        return res.status(403).json({ error: 'No tienes acceso a este certificado.' });
      }
    }
    const { rows } = await pool.query('SELECT clave, mime_type, data FROM certificados_recursos');
    res.set('Cache-Control', 'no-store');
    res.json(Object.fromEntries(rows.map((r) => [r.clave, `data:${r.mime_type};base64,${r.data.toString('base64')}`])));
  } catch (err) {
    console.error('[GET /api/certificados/:id/recursos]', err);
    res.status(500).json({ error: 'No se pudieron cargar las firmas.' });
  }
});

// Verificación pública (la abre el QR del PDF). Solo datos mínimos: el RUT
// va enmascarado y no se devuelve fecha de nacimiento ni apoderado.
const verificarCertificadoRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiadas consultas. Espera unos minutos.' },
});
app.get('/api/certificados/verificar/:codigo', verificarCertificadoRateLimiter, async (req, res) => {
  const codigo = String(req.params.codigo || '').trim().toUpperCase();
  if (!codigoValido(codigo)) return res.status(404).json({ valido: false, error: 'Código no válido.' });
  try {
    const cert = (await pool.query(
      "SELECT folio, estado, datos, vigencia_hasta, emitido_at, anulado_at FROM certificados WHERE codigo_verificacion = $1 AND estado IN ('emitido', 'anulado')",
      [codigo]
    )).rows[0];
    if (!cert) return res.status(404).json({ valido: false, error: 'No existe un certificado con ese código.' });
    const vigencia = fechaISO(cert.vigencia_hasta);
    const vencido = Boolean(vigencia && vigencia < hoyChileISO());
    res.json({
      valido: cert.estado === 'emitido' && !vencido,
      estado: cert.estado === 'anulado' ? 'anulado' : (vencido ? 'vencido' : 'vigente'),
      folio: cert.folio,
      titulo: cert.datos?.titulo,
      nombre: cert.datos?.nombre,
      rut: enmascararRut(cert.datos?.rut),
      rama: cert.datos?.rama,
      categoria: cert.datos?.categoria,
      fecha_emision: cert.datos?.fecha_emision,
      vigencia_hasta: vigencia,
    });
  } catch (err) {
    console.error('[GET /api/certificados/verificar]', err);
    res.status(500).json({ valido: false, error: 'No se pudo verificar el certificado.' });
  }
});

// PUT: Actualizar jugador por RUT
const CAMPOS_JUGADOR_SOLO_ADMIN = [
  'rut_apoderado', 'correo_apoderado', 'correo_jugador', 'password_jugador', 'forzar_clave_jugador',
  'rama', 'categoria', 'numero_camiseta', 'fecha_ingreso', 'mes_inicio_cobro', 'beca', 'exento_mensualidad',
  'valor_mensualidad', 'matricula_pagada', 'polera_entregada', 'poleron_entregado',
  'estado', 'estado_deportivo', 'fecha_inicio_baja', 'fecha_fin_baja', 'xp_puntos', 'apoderado_socio',
  'grupo_familiar', 'motivo_baja', 'cuotas_por_mes',
];

// El apoderado dueño (rut_apoderado registrado) puede editar el perfil de su propio
// pupilo (datos personales, salud, contacto, tallas); los campos administrativos
// (categoría, mensualidad, beca, vínculo de cuenta, etc.) quedan reservados a admin.
app.put('/api/jugadores/:rut', authenticate, requireApoderadoDeJugadorOModule(pool, 'admin_dashboard', { permitirPropioJugador: true }), stripFieldsUnlessModule(CAMPOS_JUGADOR_SOLO_ADMIN, 'admin_dashboard'), asignarCategoriaPorEdad, async (req, res) => {
  if (String(req.body?.rut_apoderado || '').trim() && !validarRutChileno(req.body.rut_apoderado)) {
    return res.status(400).json({ error: 'RUT del apoderado inválido.' });
  }
  const {
    rut_apoderado,
    correo_apoderado,
    correo_jugador,
    password_jugador,
    forzar_clave_jugador,
    parentesco_apoderado,
    nombres,
    apellido_paterno,
    apellido_materno,
    fecha_nacimiento,
    año_nacimiento,
    colegio,
    rama,
    categoria,
    posicion_de_juego,
    estatura,
    peso,
    mano_habil,
    numero_camiseta,
    club_anterior,
    fecha_ingreso,
    mes_inicio_cobro,
    beca,
    valor_mensualidad,
    matricula_pagada,
    talla_camiseta,
    talla_short,
    polera_entregada,
    poleron_entregado,
    derechos_imagen,
    prevision,
    tipo_sangre,
    alergias,
    nombre_emergencia,
    parentesco_emergencia,
    num_emergencia,
    estado,
    foto_jugador,
    estado_deportivo,
    fecha_inicio_baja,
    fecha_fin_baja,
    xp_puntos,
    diseno_marco,
    exento_mensualidad,
  } = req.body;

  try {
    const previo = estado ? (await pool.query('SELECT estado FROM jugadores WHERE rut_jugador = $1', [req.params.rut])).rows[0] : null;
    const result = await pool.query(
      `UPDATE jugadores SET
        correo_apoderado = COALESCE($1, correo_apoderado),
        correo_jugador = COALESCE($2, correo_jugador),
        password_jugador = COALESCE($3, password_jugador),
        forzar_clave_jugador = COALESCE($4, forzar_clave_jugador),
        parentesco_apoderado = COALESCE($5, parentesco_apoderado),
        nombres = COALESCE($6, nombres),
        apellido_paterno = COALESCE($7, apellido_paterno),
        apellido_materno = COALESCE($8, apellido_materno),
        fecha_nacimiento = COALESCE($9, fecha_nacimiento),
        año_nacimiento = COALESCE($10, año_nacimiento),
        colegio = COALESCE($11, colegio),
        rama = COALESCE($12, rama),
        categoria = COALESCE($13, categoria),
        posicion_de_juego = COALESCE($14, posicion_de_juego),
        estatura = COALESCE($15, estatura),
        peso = COALESCE($16, peso),
        mano_habil = COALESCE($17, mano_habil),
        numero_camiseta = COALESCE($18, numero_camiseta),
        club_anterior = COALESCE($19, club_anterior),
        fecha_ingreso = COALESCE($20, fecha_ingreso),
        mes_inicio_cobro = COALESCE($21, mes_inicio_cobro),
        beca = COALESCE($22, beca),
        valor_mensualidad = COALESCE($23, valor_mensualidad),
        matricula_pagada = COALESCE($24, matricula_pagada),
        talla_camiseta = COALESCE($25, talla_camiseta),
        talla_short = COALESCE($26, talla_short),
        polera_entregada = COALESCE($27, polera_entregada),
        poleron_entregado = COALESCE($28, poleron_entregado),
        derechos_imagen = COALESCE($29, derechos_imagen),
        prevision = COALESCE($30, prevision),
        tipo_sangre = COALESCE($31, tipo_sangre),
        alergias = COALESCE($32, alergias),
        nombre_emergencia = COALESCE($33, nombre_emergencia),
        parentesco_emergencia = COALESCE($34, parentesco_emergencia),
        num_emergencia = COALESCE($35, num_emergencia),
        estado = COALESCE($36, estado),
        foto_jugador = COALESCE($37, foto_jugador),
        estado_deportivo = COALESCE($38, estado_deportivo),
        fecha_inicio_baja = COALESCE($39, fecha_inicio_baja),
        fecha_fin_baja = COALESCE($40, fecha_fin_baja),
        xp_puntos = COALESCE($41, xp_puntos),
        rut_apoderado = COALESCE($42, rut_apoderado),
        diseno_marco = COALESCE($43, diseno_marco),
        exento_mensualidad = COALESCE($44, exento_mensualidad),
        apoderado_socio = COALESCE($46, apoderado_socio),
        -- '' borra el grupo (quitar hermano); undefined lo deja igual.
        grupo_familiar = CASE WHEN $47::text IS NULL THEN grupo_familiar ELSE NULLIF(TRIM($47::text), '') END,
        updated_at = NOW()
      WHERE rut_jugador = $45
      RETURNING *`,
      [
        correo_apoderado ?? null,
        correo_jugador ?? null,
        password_jugador ?? null,
        forzar_clave_jugador ?? null,
        parentesco_apoderado ?? null,
        nombres ?? null,
        apellido_paterno ?? null,
        apellido_materno ?? null,
        fecha_nacimiento || null, // '' en una fecha rompe el cast a DATE
        año_nacimiento ?? null,
        colegio ?? null,
        rama ?? null,
        categoria ?? null,
        posicion_de_juego ?? null,
        estatura ?? null,
        peso ?? null,
        mano_habil ?? null,
        numero_camiseta ?? null,
        club_anterior ?? null,
        fecha_ingreso || null,
        mes_inicio_cobro ?? null,
        beca ?? null,
        valor_mensualidad ?? null,
        matricula_pagada ?? null,
        talla_camiseta ?? null,
        talla_short ?? null,
        polera_entregada ?? null,
        poleron_entregado ?? null,
        derechos_imagen ?? null,
        prevision ?? null,
        tipo_sangre ?? null,
        alergias ?? null,
        nombre_emergencia ?? null,
        parentesco_emergencia ?? null,
        num_emergencia ?? null,
        estado ?? null,
        foto_jugador ?? null,
        estado_deportivo ?? null,
        fecha_inicio_baja || null,
        fecha_fin_baja || null,
        xp_puntos ?? null,
        rut_apoderado ?? null,
        diseno_marco ?? null,
        exento_mensualidad ?? null,
        req.params.rut,
        typeof req.body?.apoderado_socio === 'boolean' ? req.body.apoderado_socio : null,
        typeof req.body?.grupo_familiar === 'string' ? req.body.grupo_familiar.slice(0, 80) : null,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Jugador no encontrado' });
    }

    await registrarCambioEstado(req, 'jugador', previo, result.rows[0]);
    const cuotas = req.body?.cuotas_por_mes;
    if (cuotas && typeof cuotas === 'object' && !Array.isArray(cuotas)) {
      // Solo meses "AAAA-MM" con montos >= 0; un mes vacío se omite (= cuota normal).
      const limpias = Object.fromEntries(Object.entries(cuotas)
        .filter(([mes, monto]) => /^\d{4}-(0[1-9]|1[0-2])$/.test(mes) && monto !== '' && monto !== null && Number.isFinite(Number(monto)) && Number(monto) >= 0)
        .map(([mes, monto]) => [mes, Math.round(Number(monto))]));
      await pool.query('UPDATE jugadores SET cuotas_por_mes = $1::jsonb WHERE rut_jugador = $2', [JSON.stringify(limpias), result.rows[0].rut_jugador]);
      result.rows[0].cuotas_por_mes = limpias;
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/jugadores/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: marca/desmarca a un deportista como "autogestionable" (puede pagar
// su propia cuota, ve 'Mi Cuenta' y su Tesorería propia) — pedido explícito
// del club para deportistas mayores que no dependen de su apoderado para
// pagar. Técnicamente esto ya funcionaba con solo dar el permiso 'perfil'
// vía el override de la cuenta (mismo mecanismo que Ajustes > Permisos), acá
// se expone directo desde la ficha del deportista para no obligar al admin a
// buscar la cuenta en la matriz completa. Si el deportista todavía no tiene
// cuenta propia (nunca inició sesión), se crea una mínima con la clave
// universal '12345' ya hasheada — el mismo bootstrap que login ya soporta.
app.post('/api/jugadores/:rut/autogestionable', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const rutNormalizado = normalizarRutParaComparar(req.params.rut);
  const activo = Boolean(req.body?.activo);

  try {
    const jugadorRes = await pool.query(
      `SELECT rut_jugador, nombres, apellido_paterno, estado
       FROM jugadores
       WHERE UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1
       LIMIT 1`,
      [rutNormalizado]
    );
    if (jugadorRes.rows.length === 0) {
      return res.status(404).json({ error: 'No existe ningún deportista con ese RUT.' });
    }
    const jugador = jugadorRes.rows[0];

    let cuenta = await obtenerCuentaPorRutNormalizado(rutNormalizado);
    if (!cuenta) {
      const rutFormateado = formatearRut(jugador.rut_jugador || rutNormalizado);
      const correoPlaceholder = construirCorreoPlaceholderDesdeRut(rutNormalizado);
      const passwordHashDefault = await hashPassword('12345');
      await pool.query(
        `INSERT INTO cuentas (correo, rut, password, nombres, apellido_paterno, rol, perfil_principal, estado, forzar_clave, permisos_override)
         VALUES ($1, $2, $3, $4, $5, 'jugador', 'jugador', 'activo', true, '{}'::jsonb)`,
        [correoPlaceholder, rutFormateado, passwordHashDefault, jugador.nombres || null, jugador.apellido_paterno || null]
      );
      cuenta = await obtenerCuentaPorRutNormalizado(rutNormalizado);
    }

    const overrideActual = (cuenta.permisos_override && typeof cuenta.permisos_override === 'object') ? cuenta.permisos_override : {};
    const nuevoOverride = { ...overrideActual, perfil: activo };

    const actualizada = await pool.query(
      `UPDATE cuentas SET permisos_override = $1::jsonb, updated_at = NOW() WHERE id = $2
       RETURNING id, rut, rol, permisos_override`,
      [JSON.stringify(nuevoOverride), cuenta.id]
    );

    res.json(actualizada.rows[0]);
  } catch (err) {
    console.error('[POST /api/jugadores/:rut/autogestionable]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: el apoderado dueño del jugador (o admin) sube la foto de PERFIL
// general del deportista (foto_jugador) — la que se usa en el avatar del
// header, Tesoreria, Tarjeta Oficial CCF, etc. Reutiliza el almacenamiento
// de logo_assets (misma tabla BYTEA que ya sirve logos) en vez de crear
// otra tabla para lo mismo. Distinta de /foto-tarjeta (ver mas abajo).
app.post('/api/jugadores/:rut/foto', authenticate, requireApoderadoDeJugadorOModule(pool, 'admin_dashboard', { permitirPropioJugador: true }), uploadLogoMemoria.single('archivo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debes seleccionar una foto.' });
    }

    const rut = String(req.params.rut || '').trim();
    const extension = path.extname(req.file.originalname).toLowerCase() || '.png';
    const filename = `foto-jugador-${normalizarRutParaComparar(rut)}-${Date.now()}${extension}`;

    await pool.query(
      `INSERT INTO logo_assets (nombre, tipo, filename, mime_type, file_data)
       VALUES ($1, 'foto-jugador', $2, $3, $4)`,
      [`Foto ${rut}`, filename, req.file.mimetype, req.file.buffer]
    );

    const urlFoto = `/api/logo-assets/file/${encodeURIComponent(filename)}`;
    const result = await pool.query(
      `UPDATE jugadores SET foto_jugador = $1, updated_at = NOW() WHERE rut_jugador = $2 RETURNING *`,
      [urlFoto, rut]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Jugador no encontrado.' });
    }
    return res.json(result.rows[0]);
  } catch (error) {
    console.error('[POST /api/jugadores/:rut/foto]', error);
    return res.status(500).json({ error: error.message || 'No se pudo subir la foto.' });
  }
});

// POST: foto SOLO para la tarjeta coleccionable (foto_tarjeta_coleccion) —
// campo separado de foto_jugador a pedido explicito del usuario: subir una
// foto para la tarjeta no debe cambiar la foto de perfil general.
app.post('/api/jugadores/:rut/foto-tarjeta', authenticate, requireApoderadoDeJugadorOModule(pool, 'admin_dashboard', { permitirPropioJugador: true }), uploadLogoMemoria.single('archivo'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Debes seleccionar una foto.' });
    }

    const rut = String(req.params.rut || '').trim();
    const extension = path.extname(req.file.originalname).toLowerCase() || '.png';
    const filename = `foto-tarjeta-${normalizarRutParaComparar(rut)}-${Date.now()}${extension}`;

    await pool.query(
      `INSERT INTO logo_assets (nombre, tipo, filename, mime_type, file_data)
       VALUES ($1, 'foto-tarjeta-coleccion', $2, $3, $4)`,
      [`Foto tarjeta ${rut}`, filename, req.file.mimetype, req.file.buffer]
    );

    const urlFoto = `/api/logo-assets/file/${encodeURIComponent(filename)}`;
    const result = await pool.query(
      `UPDATE jugadores SET foto_tarjeta_coleccion = $1, updated_at = NOW() WHERE rut_jugador = $2 RETURNING *`,
      [urlFoto, rut]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Jugador no encontrado.' });
    }
    return res.json(result.rows[0]);
  } catch (error) {
    console.error('[POST /api/jugadores/:rut/foto-tarjeta]', error);
    return res.status(500).json({ error: error.message || 'No se pudo subir la foto.' });
  }
});

// POST: agrega la tarjeta de otro jugador (rut_objetivo) al álbum de :rut,
// escaneada desde el QR de colección de la tarjeta ajena. ON CONFLICT DO
// NOTHING porque volver a escanear una tarjeta ya coleccionada no es un
// error — simplemente no suma una segunda vez.
app.post('/api/jugadores/:rut/coleccion', authenticate, requireApoderadoDeJugadorOModule(pool, 'admin_dashboard', { permitirPropioJugador: true }), async (req, res) => {
  try {
    const rutColeccionista = String(req.params.rut || '').trim();
    const rutObjetivo = String(req.body?.rut_objetivo || '').trim();

    if (!rutObjetivo) {
      return res.status(400).json({ error: 'Falta el rut de la tarjeta a coleccionar.' });
    }
    if (normalizarRutParaComparar(rutColeccionista) === normalizarRutParaComparar(rutObjetivo)) {
      return res.status(400).json({ error: 'No puedes coleccionar tu propia tarjeta.' });
    }

    const jugadorObjetivo = await pool.query(
      `SELECT rut_jugador, nombres, apellido_paterno, apellido_materno FROM jugadores WHERE rut_jugador = $1`,
      [rutObjetivo]
    );
    if (jugadorObjetivo.rows.length === 0) {
      return res.status(404).json({ error: 'Esa tarjeta no corresponde a ningún jugador del club.' });
    }

    const insertado = await pool.query(
      `INSERT INTO tarjetas_coleccionadas (rut_coleccionista, rut_coleccionado)
       VALUES ($1, $2)
       ON CONFLICT (rut_coleccionista, rut_coleccionado) DO NOTHING
       RETURNING id`,
      [rutColeccionista, rutObjetivo]
    );

    const nombreObjetivo = `${jugadorObjetivo.rows[0].nombres || ''} ${jugadorObjetivo.rows[0].apellido_paterno || ''}`.trim();
    return res.json({
      ok: true,
      nueva: insertado.rows.length > 0,
      nombre: nombreObjetivo,
    });
  } catch (error) {
    console.error('[POST /api/jugadores/:rut/coleccion]', error);
    return res.status(500).json({ error: error.message || 'No se pudo agregar la tarjeta.' });
  }
});

// GET: álbum de tarjetas coleccionadas por :rut, con nivel calculado igual
// que el resto de la app (xp_total real vía gamificacion_puntos, no un campo
// estático) para que el marco de cada mini-tarjeta coleccionada muestre la
// rareza correcta. total_club: cuántos jugadores activos hay para coleccionar
// en total (para el progreso "X/Y"), sin exponer el roster completo.
app.get('/api/jugadores/:rut/coleccion', authenticate, requireApoderadoDeJugadorOModule(pool, 'admin_dashboard', { permitirPropioJugador: true }), async (req, res) => {
  try {
    const rutColeccionista = String(req.params.rut || '').trim();

    const coleccion = await pool.query(
      `SELECT j.rut_jugador, j.nombres, j.apellido_paterno, j.apellido_materno, j.foto_jugador,
              j.foto_tarjeta_coleccion, j.diseno_marco, j.posicion_de_juego, j.estatura,
              j.año_nacimiento, j.categoria, j.rama, j.numero_camiseta,
              COALESCE(SUM(gp.puntos_obtenidos), 0) AS xp_total,
              tc.fecha_coleccion
       FROM tarjetas_coleccionadas tc
       JOIN jugadores j ON j.rut_jugador = tc.rut_coleccionado
       LEFT JOIN gamificacion_puntos gp ON gp.rut_jugador = j.rut_jugador
       WHERE tc.rut_coleccionista = $1
       GROUP BY j.rut_jugador, j.nombres, j.apellido_paterno, j.apellido_materno, j.foto_jugador,
                j.foto_tarjeta_coleccion, j.diseno_marco, j.posicion_de_juego, j.estatura,
                j.año_nacimiento, j.categoria, j.rama, j.numero_camiseta, tc.fecha_coleccion
       ORDER BY tc.fecha_coleccion DESC`,
      [rutColeccionista]
    );

    const totalClub = await pool.query(
      // UPPER(): datos importados desde Google Sheets guardan "ACTIVO" en
      // mayúscula, mientras el resto de la app escribe "activo" — sin esto
      // el conteo daba 0 aunque hubiera cientos de jugadores activos.
      `SELECT COUNT(*) AS total FROM jugadores WHERE UPPER(estado) = 'ACTIVO' AND rut_jugador != $1`,
      [rutColeccionista]
    );

    const items = coleccion.rows.map((fila) => ({
      ...fila,
      xp_total: Number(fila.xp_total),
      nivel: calcularNivelDesdeXPTotal(fila.xp_total),
    }));

    return res.json({ items, total_club: Number(totalClub.rows[0]?.total || 0) });
  } catch (error) {
    console.error('[GET /api/jugadores/:rut/coleccion]', error);
    return res.status(500).json({ error: error.message || 'No se pudo cargar el álbum.' });
  }
});

// ---- Ausencias por tipo (ver ensureAusenciasJugadorTable) ----
const nombreDeActor = (actor) => `${actor?.nombres || ''} ${actor?.apellido_paterno || ''}`.trim() || actor?.correo || actor?.rut;
// El token solo trae rut y rol: el nombre de quien informa o sube sale de su cuenta.
const cargarNombreActor = async (req, _res, next) => {
  try {
    const r = await pool.query('SELECT nombres, apellido_paterno, correo FROM cuentas WHERE id = $1', [req.actor?.id ?? null]);
    if (r.rows[0]) Object.assign(req.actor, r.rows[0]);
  } catch (error) {
    console.warn('[ausencias] sin nombre de quien informa:', error.message);
  }
  next();
};
const fechaCortaCl = (iso) => String(iso || '').slice(0, 10).split('-').reverse().join('-');

// Vigente hoy = bloquea citaciones y Pasar Lista. La lesión, hasta el alta confirmada.
const AUSENCIA_VIGENTE_SQL = `a.fecha_inicio <= CURRENT_DATE
  AND CASE WHEN a.tipo = 'lesion' THEN NOT a.confirmada_vuelta ELSE CURRENT_DATE <= a.fecha_fin END`;
// Qué documentos tiene cada ausencia, sin el archivo.
const DOCUMENTOS_AUSENCIA_SQL = `COALESCE((
  SELECT json_agg(json_build_object('id', d.id, 'clase', d.clase, 'nombre', d.nombre, 'mime', d.mime,
                                    'subido_por_nombre', d.subido_por_nombre, 'creado_en', d.creado_en) ORDER BY d.id)
  FROM ausencias_documentos d WHERE d.ausencia_id = a.id), '[]'::json) AS documentos`;

const uploadDocumentoAusencia = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_req, file, cb) => (
    [...MIMES_RASTER, 'application/pdf'].includes(file.mimetype)
      ? cb(null, true)
      : cb(new Error('Formato no permitido. Usa una foto (JPG, PNG o WEBP) o un PDF.'))
  ),
  limits: { fileSize: 5 * 1024 * 1024, files: 3 },
});
const recibirDocumentosAusencia = (campos) => (req, res, next) => uploadDocumentoAusencia.fields(campos)(req, res, (err) => (
  err ? res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Cada archivo puede pesar hasta 5 MB.' : err.message }) : next()
));
const guardarDocumentoAusencia = async (db, ausenciaId, clase, archivo, actor) => (await db.query(
  `INSERT INTO ausencias_documentos (ausencia_id, clase, nombre, mime, archivo, subido_por_rut, subido_por_nombre)
   VALUES ($1, $2, $3, $4, $5, $6, $7)
   RETURNING id, clase, nombre, mime, subido_por_nombre, creado_en`,
  [ausenciaId, clase, String(archivo.originalname || '').slice(0, 160) || null, archivo.mimetype, archivo.buffer, actor?.rut || null, nombreDeActor(actor)]
)).rows[0];

// Relación con el deportista: 'gestion' (administración, o staff de su
// categoría) o 'familia' (apoderado, familia vinculada o el propio
// deportista). Los documentos son datos de salud: solo ellos los ven, no
// cualquier cuenta con permiso de Pasar Lista.
const relacionConDeportista = async (actor, rutJugador) => {
  const permisos = await resolverPermisosDeActor(actor);
  if (permisos.admin_dashboard) return 'gestion';
  if (normalizarRol(actor?.rol) === 'staff' && !(await rutsFueraDeCategoriasStaff(actor, [rutJugador])).length) return 'gestion';
  const yo = normalizarRutParaComparar(actor?.rut);
  if (!yo) return null;
  if (yo === normalizarRutParaComparar(rutJugador)) return 'familia';
  const apoderado = normalizarRutParaComparar((await pool.query('SELECT rut_apoderado FROM jugadores WHERE rut_jugador = $1', [rutJugador])).rows[0]?.rut_apoderado || '');
  return apoderado && (apoderado === yo || await sonMismaFamilia(pool, apoderado, yo)) ? 'familia' : null;
};
const requireRelacionDeportista = async (req, res, next) => {
  try {
    if (await relacionConDeportista(req.actor, String(req.params.rut || '').trim())) return next();
    return res.status(403).json({ error: 'Solo la familia del deportista, su staff o la administración pueden ver o informar sus ausencias.' });
  } catch (err) {
    console.error('[requireRelacionDeportista]', err);
    return res.status(500).json({ error: 'No se pudo verificar el acceso.' });
  }
};

// Avisos: staff a cargo de la categoría y/o familia, nunca a quien hizo la acción.
const staffACargoDe = async (jugador) => {
  const { rows } = await pool.query(
    `SELECT rut, categorias_asignadas, ramas_asignadas FROM cuentas
     WHERE LOWER(TRIM(COALESCE(rol, ''))) IN ('staff', 'entrenador', 'profesor')
       AND LOWER(TRIM(COALESCE(estado, ''))) <> ALL($1)`,
    [[...ESTADOS_PERSONA_INACTIVOS]]
  );
  return rows.filter((c) => enAlcance(leerAlcance(c), jugador)).map((c) => normalizarRutParaComparar(c.rut));
};
const avisarAusencia = (ruts, actor, { titulo, cuerpo, ausenciaId }) => {
  const yo = normalizarRutParaComparar(actor?.rut);
  return Promise.all([...new Set(ruts)].filter((rut) => rut && rut !== yo).map((rut) => crearNotificacionApp({
    rut, tipo: 'ausencia', titulo, cuerpo, referenciaTipo: 'ausencia', referenciaId: Number(ausenciaId) || null,
  })));
};
const etiquetaAusencia = (a) => (a.tipo === 'licencia' ? `Licencia médica (${a.tipo_licencia})` : TIPOS_AUSENCIA[a.tipo] || 'Ausencia');
const jugadorDeAusencia = async (rutJugador) => (await pool.query(
  'SELECT rut_jugador, nombres, apellido_paterno, rama, categoria FROM jugadores WHERE rut_jugador = $1', [rutJugador]
)).rows[0];
const nombreDeJugador = (j) => `${j?.nombres || ''} ${j?.apellido_paterno || ''}`.trim();

const avisarNuevaAusencia = async ({ ausencia, datos, jugador, documentos, actor }) => {
  try {
    const nombre = nombreDeJugador(jugador);
    const etiqueta = etiquetaAusencia(datos);
    const periodo = datos.tipo === 'lesion'
      ? `Lesión del ${fechaCortaCl(datos.fecha_inicio)}, reposo hasta el ${fechaCortaCl(datos.fecha_fin)}.`
      : `Del ${fechaCortaCl(datos.fecha_inicio)} al ${fechaCortaCl(datos.fecha_fin)}.`;
    const faltaCertificado = datos.tipo === 'lesion' && !documentos.some((d) => d.clase === 'certificado');
    await avisarAusencia(await staffACargoDe(jugador), actor, {
      ausenciaId: ausencia.id,
      titulo: `${etiqueta}: ${nombre}`,
      cuerpo: `${jugador.categoria || 'Sin categoría'} · informó ${nombreDeActor(actor)}. ${periodo}${faltaCertificado ? ' Falta el certificado de reposo.' : ''}`,
    });
    // Si informó el staff o la administración, la familia se entera.
    const familia = await resolverDestinatariosCitacion([{ rut_jugador: jugador.rut_jugador }]);
    if (familia.has(normalizarRutParaComparar(actor?.rut))) return;
    const pasosLesion = datos.tipo === 'lesion'
      ? `${faltaCertificado ? ' Sube el certificado de reposo en su ficha.' : ''} Para que vuelva a jugar, sube el alta deportiva en su ficha.`
      : '';
    await avisarAusencia(familia, actor, {
      ausenciaId: ausencia.id,
      titulo: `Ausencia informada: ${nombre}`,
      cuerpo: `${nombreDeActor(actor)} informó: ${etiqueta}. ${periodo}${pasosLesion}`,
    });
  } catch (err) {
    console.error('[avisarNuevaAusencia]', err.message);
  }
};

// POST: informa una ausencia (multipart: campos del formulario + certificado,
// indicaciones o licencia opcionales). La informa la familia, el propio
// deportista adulto, el staff de su categoría o la administración.
app.post('/api/jugadores/:rut/ausencias', authenticate, requireRelacionDeportista, cargarNombreActor,
  recibirDocumentosAusencia([{ name: 'certificado', maxCount: 1 }, { name: 'indicaciones', maxCount: 1 }, { name: 'licencia', maxCount: 1 }]),
  async (req, res) => {
    const rutJugador = String(req.params.rut || '').trim();
    const { error, datos } = prepararAusencia(req.body);
    if (error) return res.status(400).json({ error });
    let client;
    try {
      const jugador = await jugadorDeAusencia(rutJugador);
      if (!jugador) return res.status(404).json({ error: 'Deportista no encontrado.' });
      client = await pool.connect();
      await client.query('BEGIN');
      const ausencia = (await client.query(
        `INSERT INTO ausencias_jugador (rut_jugador, motivo, fecha_inicio, fecha_fin, reportado_por_rut, reportado_por_nombre, tipo, tipo_licencia, indicaciones)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING *`,
        [rutJugador, datos.motivo, datos.fecha_inicio, datos.fecha_fin, req.actor.rut || null, nombreDeActor(req.actor), datos.tipo, datos.tipo_licencia, datos.indicaciones]
      )).rows[0];
      const documentos = [];
      for (const clase of documentosPermitidos(datos.tipo)) {
        const archivo = req.files?.[clase]?.[0];
        if (archivo) documentos.push(await guardarDocumentoAusencia(client, ausencia.id, clase, archivo, req.actor));
      }
      await client.query('COMMIT');
      void avisarNuevaAusencia({ ausencia, datos, jugador, documentos, actor: req.actor });
      return res.status(201).json({ ...ausencia, documentos });
    } catch (err) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      console.error('[POST /api/jugadores/:rut/ausencias]', err);
      return res.status(500).json({ error: 'No se pudo registrar la ausencia.' });
    } finally {
      client?.release();
    }
  });

// GET: historial de ausencias de UN jugador (para mostrar en su ficha/tarjeta).
app.get('/api/jugadores/:rut/ausencias', authenticate, requireRelacionDeportista, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, ${DOCUMENTOS_AUSENCIA_SQL} FROM ausencias_jugador a WHERE a.rut_jugador = $1 ORDER BY a.fecha_inicio DESC`,
      [String(req.params.rut || '').trim()]
    );
    return res.json(result.rows);
  } catch (error) {
    console.error('[GET /api/jugadores/:rut/ausencias]', error);
    return res.status(500).json({ error: error.message || 'No se pudo obtener el historial de ausencias.' });
  }
});

// POST: sube un documento a una ausencia ya informada (el certificado que
// llegó después, las indicaciones o el alta deportiva) y avisa al staff.
app.post('/api/jugadores/:rut/ausencias/:id/documentos', authenticate, requireRelacionDeportista, cargarNombreActor,
  recibirDocumentosAusencia([{ name: 'archivo', maxCount: 1 }]),
  async (req, res) => {
    try {
      const rutJugador = String(req.params.rut || '').trim();
      const ausencia = (await pool.query('SELECT * FROM ausencias_jugador WHERE id = $1 AND rut_jugador = $2', [Number(req.params.id) || 0, rutJugador])).rows[0];
      if (!ausencia) return res.status(404).json({ error: 'Ausencia no encontrada.' });
      const clase = String(req.body?.clase || '').trim();
      if (!documentosPermitidos(ausencia.tipo).includes(clase)) return res.status(400).json({ error: 'Ese documento no corresponde a esta ausencia.' });
      const archivo = req.files?.archivo?.[0];
      if (!archivo) return res.status(400).json({ error: 'Adjunta una foto o un PDF.' });
      const documento = await guardarDocumentoAusencia(pool, ausencia.id, clase, archivo, req.actor);

      const jugador = await jugadorDeAusencia(rutJugador);
      const [titulo, cuerpo] = clase === 'alta'
        ? [`Alta deportiva: ${nombreDeJugador(jugador)}`, `${nombreDeActor(req.actor)} subió el alta deportiva. Revísala y confirma el alta para que vuelva a citaciones y Pasar Lista.`]
        : [`${DOCUMENTOS_AUSENCIA[clase]}: ${nombreDeJugador(jugador)}`, `${nombreDeActor(req.actor)} lo subió a su ausencia (${etiquetaAusencia(ausencia)}).`];
      void staffACargoDe(jugador)
        .then((ruts) => avisarAusencia(ruts, req.actor, { titulo, cuerpo, ausenciaId: ausencia.id }))
        .catch((err) => console.error('[aviso documento ausencia]', err.message));
      return res.status(201).json(documento);
    } catch (err) {
      console.error('[POST /api/jugadores/:rut/ausencias/:id/documentos]', err);
      return res.status(500).json({ error: 'No se pudo subir el documento.' });
    }
  });

// GET: abre un documento. Se baja con sesión (blob), nunca por URL pública.
app.get('/api/jugadores/:rut/ausencias/:id/documentos/:docId', authenticate, requireRelacionDeportista, async (req, res) => {
  try {
    const documento = (await pool.query(
      `SELECT d.archivo, d.mime FROM ausencias_documentos d
       JOIN ausencias_jugador a ON a.id = d.ausencia_id
       WHERE d.id = $1 AND a.id = $2 AND a.rut_jugador = $3`,
      [Number(req.params.docId) || 0, Number(req.params.id) || 0, String(req.params.rut || '').trim()]
    )).rows[0];
    if (!documento) return res.status(404).json({ error: 'Documento no encontrado.' });
    res.set({ 'Content-Type': documento.mime, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.send(documento.archivo);
  } catch (err) {
    console.error('[GET documento ausencia]', err);
    return res.status(500).json({ error: 'No se pudo abrir el documento.' });
  }
});

// GET: las ausencias vigentes hoy (ver AUSENCIA_VIGENTE_SQL), con datos del
// jugador — Pasar Lista y Citaciones las usan para bloquear/avisar sin
// consultar jugador por jugador. El staff con categorías ve solo las suyas.
app.get('/api/ausencias/activas', authenticate, requireAnyModule('admin_dashboard', 'asistencia_staff', 'citaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, j.nombres, j.apellido_paterno, j.apellido_materno, j.rama, j.categoria, ${DOCUMENTOS_AUSENCIA_SQL}
       FROM ausencias_jugador a
       JOIN jugadores j ON j.rut_jugador = a.rut_jugador
       WHERE ${AUSENCIA_VIGENTE_SQL}
       ORDER BY a.fecha_fin ASC`
    );
    const alcance = await alcanceDeStaff(req.actor);
    return res.json(sinRestriccion(alcance) ? result.rows : result.rows.filter((a) => enAlcance(alcance, a)));
  } catch (error) {
    console.error('[GET /api/ausencias/activas]', error);
    return res.status(500).json({ error: error.message || 'No se pudo obtener las ausencias vigentes.' });
  }
});

// POST: el staff de la categoría (o la administración) confirma el regreso.
// En una lesión es obligatorio y exige el alta deportiva ya subida: hasta
// entonces sigue bloqueado aunque haya pasado la fecha del reposo. En los
// demás tipos es solo una constancia (vuelven solos al terminar el período).
app.post('/api/ausencias/:id/confirmar-regreso', authenticate, cargarNombreActor, async (req, res) => {
  try {
    const ausencia = (await pool.query(
      `SELECT a.*, EXISTS (SELECT 1 FROM ausencias_documentos d WHERE d.ausencia_id = a.id AND d.clase = 'alta') AS tiene_alta
       FROM ausencias_jugador a WHERE a.id = $1`,
      [Number(req.params.id) || 0]
    )).rows[0];
    if (!ausencia) return res.status(404).json({ error: 'Ausencia no encontrada.' });
    if (await relacionConDeportista(req.actor, ausencia.rut_jugador) !== 'gestion') {
      return res.status(403).json({ error: 'Solo el staff de su categoría o la administración confirman el alta.' });
    }
    if (ausencia.tipo === 'lesion' && !ausencia.tiene_alta) {
      return res.status(409).json({ error: 'Primero hay que subir el alta deportiva.' });
    }
    const result = await pool.query(
      `UPDATE ausencias_jugador
       SET confirmada_vuelta = true, fecha_confirmacion = NOW(), confirmada_por_nombre = $1
       WHERE id = $2
       RETURNING *`,
      [nombreDeActor(req.actor), ausencia.id]
    );
    if (ausencia.tipo === 'lesion' && !ausencia.confirmada_vuelta) {
      const jugador = await jugadorDeAusencia(ausencia.rut_jugador);
      void resolverDestinatariosCitacion([{ rut_jugador: ausencia.rut_jugador }])
        .then((familia) => avisarAusencia(familia, req.actor, {
          ausenciaId: ausencia.id,
          titulo: `Alta confirmada: ${nombreDeJugador(jugador)}`,
          cuerpo: 'El staff revisó el alta deportiva. Ya puede volver a citaciones y Pasar Lista.',
        }))
        .catch((err) => console.error('[aviso alta confirmada]', err.message));
    }
    return res.json(result.rows[0]);
  } catch (error) {
    console.error('[POST /api/ausencias/:id/confirmar-regreso]', error);
    return res.status(500).json({ error: error.message || 'No se pudo confirmar el regreso.' });
  }
});

// DELETE: cancela un reporte de ausencia (ej. error de fecha) — solo quien
// la reportó o admin/superadmin, mismo criterio que editar un video de
// Academia (PUT /api/academia-videos/:id, ver más arriba).
app.delete('/api/ausencias/:id', authenticate, async (req, res) => {
  try {
    const existente = await pool.query('SELECT reportado_por_rut FROM ausencias_jugador WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) return res.status(404).json({ error: 'Ausencia no encontrada.' });

    const permisos = await resolverPermisosDeActor(req.actor);
    if (!permisos.admin_dashboard) {
      const rutReporto = normalizarRutParaComparar(existente.rows[0].reportado_por_rut || '');
      if (!rutReporto || rutReporto !== normalizarRutParaComparar(req.actor.rut)) {
        return res.status(403).json({ error: 'No puedes cancelar una ausencia reportada por otra persona.' });
      }
    }

    await pool.query('DELETE FROM ausencias_jugador WHERE id = $1', [req.params.id]);
    return res.json({ ok: true });
  } catch (error) {
    console.error('[DELETE /api/ausencias/:id]', error);
    return res.status(500).json({ error: error.message || 'No se pudo cancelar la ausencia.' });
  }
});

// DELETE: Borrar jugador definitivamente (solo super admin)
app.delete('/api/jugadores/:rut', authenticate, requireRole('super_admin'), async (req, res) => {
  const actor = req.actor;

  const rutObjetivoNormalizado = normalizarRut(req.params.rut || '');
  if (!rutObjetivoNormalizado) {
    return res.status(400).json({ error: 'RUT de jugador inválido.' });
  }

  if (actor.rut && normalizarRut(actor.rut) === rutObjetivoNormalizado) {
    return res.status(400).json({ error: 'No puedes borrar tu propio registro por RUT.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const jugadorRes = await client.query(
      `SELECT rut_jugador
       FROM jugadores
       WHERE UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1
       LIMIT 1`,
      [rutObjetivoNormalizado]
    );

    if (jugadorRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Jugador no encontrado.' });
    }

    const cleanupTables = await client.query(
      `SELECT table_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND column_name IN ('rut_jugador', 'rut_pagos')
         AND table_name <> 'jugadores'
       GROUP BY table_name
       ORDER BY table_name ASC`
    );

    const resumenEliminados = {};
    for (const row of cleanupTables.rows) {
      const tableName = String(row.table_name || '').trim();
      if (!/^[a-zA-Z0-9_]+$/.test(tableName)) continue;

      const columnsRes = await client.query(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = $1
           AND column_name IN ('rut_jugador', 'rut_pagos')`,
        [tableName]
      );

      const tieneRutJugador = columnsRes.rows.some((col) => col.column_name === 'rut_jugador');
      const tieneRutPagos = columnsRes.rows.some((col) => col.column_name === 'rut_pagos');
      if (!tieneRutJugador && !tieneRutPagos) continue;

      const condiciones = [];
      if (tieneRutJugador) {
        condiciones.push(`UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1`);
      }
      if (tieneRutPagos) {
        condiciones.push(`UPPER(REPLACE(REPLACE(COALESCE(rut_pagos, ''), '.', ''), '-', '')) = $1`);
      }

      const sql = `DELETE FROM ${quoteIdent(tableName)} WHERE ${condiciones.join(' OR ')}`;
      const deletedRes = await client.query(sql, [rutObjetivoNormalizado]);
      if ((deletedRes.rowCount || 0) > 0) {
        resumenEliminados[tableName] = deletedRes.rowCount;
      }
    }

    const deletedJugador = await client.query(
      `DELETE FROM jugadores
       WHERE UPPER(REPLACE(REPLACE(COALESCE(rut_jugador, ''), '.', ''), '-', '')) = $1`,
      [rutObjetivoNormalizado]
    );

    if ((deletedJugador.rowCount || 0) === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Jugador no encontrado.' });
    }

    await client.query('COMMIT');
    return res.json({
      ok: true,
      message: 'Jugador eliminado definitivamente.',
      deleted: { rut: rutObjetivoNormalizado },
      cleanup: resumenEliminados,
    });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignorar errores secundarios de rollback.
    }
    console.error('[DELETE /api/jugadores/:rut]', err);
    return res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==========================================
// 10. ENDPOINTS: PAGOS MENSUALIDADES (FASE 1)
// ==========================================

// Un pago "pertenece" al actor si él fue quien pagó (rut_pagos, o su correo
// si el rut no quedó registrado) o si es de uno de sus propios pupilos —
// mismo criterio de pertenencia que ya usa /api/jugadores.
// Las otras cuentas de la familia vinculada (cuentas.grupo_familiar, ej. ambos
// padres socios): cada padre ve y paga la cuota de socio del otro en Mi Cuenta.
const cuentasFamiliaVinculada = async (rut) => {
  const { rows } = await pool.query(
    `SELECT id, rut, nombres, apellido_paterno, correo, es_socio, fecha_ingreso_socio, mes_inicio_cobro,
            monto_mensual_base, utm_valor_referencia, estado, grupo_familiar
     FROM cuentas
     WHERE NULLIF(TRIM(grupo_familiar), '') IS NOT NULL
       AND TRIM(grupo_familiar) = (SELECT TRIM(grupo_familiar) FROM cuentas WHERE rut = $1 LIMIT 1)
       AND REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') <> REPLACE(REPLACE(UPPER($1), '.', ''), '-', '')
       AND LOWER(TRIM(COALESCE(estado, 'activo'))) = 'activo'`,
    [rut]
  );
  return rows;
};

const pagoEsDelActor = (pago, actor, rutsPupilos, correoActor, rutsFamilia = new Set()) => {
  const rutActor = normalizarRutParaComparar(actor.rut);
  if (rutActor && normalizarRutParaComparar(pago.rut_pagos) === rutActor) return true;
  if (rutsFamilia.has(normalizarRutParaComparar(pago.rut_pagos))) return true;
  if (correoActor && String(pago.correo_apoderado || '').trim().toLowerCase() === correoActor) return true;
  if (pago.rut_jugador && rutsPupilos.has(normalizarRutParaComparar(pago.rut_jugador))) return true;
  // Pagos legacy sin rut_jugador poblado (solo rut_pagos, ej. de antes del
  // fix de FK vacía) -- mismo fallback que ya usa construirMorososDesdePagos
  // en el admin (App.jsx: "rutPagoJugador || rutPagoPagador"). Sin esto, un
  // pago real de un pupilo con rut_jugador vacío nunca le llegaba al
  // apoderado (aparecía "pagado" en el admin y "pendiente" en su propia
  // cuenta, mismo pago).
  if (!pago.rut_jugador && pago.rut_pagos && rutsPupilos.has(normalizarRutParaComparar(pago.rut_pagos))) return true;
  return false;
};

// GET: Todos los pagos de mensualidades — sin módulo de tesorería, un actor
// solo ve SUS PROPIOS pagos (los suyos como socio o los de sus pupilos), no
// los de otras familias. Antes cualquier sesión logueada recibía la tabla
// completa (monto, comprobante_url, notas de tesorería de todo el club).
app.get('/api/pagos-mensualidades', authenticate, async (req, res) => {
  try {
    const incluirLegacy = ['1', 'true', 'yes', 'si'].includes(String(req.query.includeLegacy || '').trim().toLowerCase());
    const whereLegacy = incluirLegacy
      ? ''
      : `WHERE NOT (
           COALESCE(pm.monto_total_pagado, 0) <= 0
           AND (
             COALESCE(pm.meses_correspondientes, '') ~* '^sinmes\\b'
             OR LOWER(COALESCE(pm.notas_tesoreria, '')) LIKE '%correccion requerida%'
           )
         )`;

    const result = await pool.query(
      `SELECT pm.*, j.nombres, j.apellido_paterno
       FROM pagos_mensualidades pm
       LEFT JOIN jugadores j ON pm.rut_jugador = j.rut_jugador
       ${whereLegacy}
       ORDER BY pm.fecha_registro DESC`
    );

    const permisos = await resolverPermisosDeActor(req.actor);
    if (permisos.validacion_pagos || permisos.admin_dashboard) {
      return res.json(result.rows);
    }
    // Sin 'perfil' (Mi Cuenta) no se ve ningún pago, ni propio: p. ej. el
    // deportista que el club no marcó autogestionable. Lista vacía y no 403
    // porque la app la pide en la carga inicial para todas las sesiones.
    if (!permisos.perfil) return res.json([]);
    const [pupilos, cuentaActor, familia] = await Promise.all([
      obtenerPupilosDeActor(req.actor),
      pool.query('SELECT correo FROM cuentas WHERE rut = $1', [req.actor.rut]),
      cuentasFamiliaVinculada(req.actor.rut),
    ]);
    const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
    const correoActor = String(cuentaActor.rows[0]?.correo || '').trim().toLowerCase();
    const rutsFamilia = new Set(familia.map((c) => normalizarRutParaComparar(c.rut)));
    res.json(result.rows.filter((pago) => pagoEsDelActor(pago, req.actor, rutsPupilos, correoActor, rutsFamilia)));
  } catch (err) {
    console.error('[GET /api/pagos-mensualidades]', err);
    res.status(500).json({ error: err.message });
  }
});

// UTM (Unidad Tributaria Mensual) real, consultada a mindicador.cl — antes
// getUTMLastDayPreviousMonth (src/utils/appHelpers.js) era una tabla fija a
// mano que ni siquiera distinguía año (mismo valor para "agosto 2025" y
// "agosto 2026"). La cuota socio (0.3 UTM) depende de que este número sea
// real y se actualice solo — se consulta con el valor del ÚLTIMO DÍA DEL MES
// ANTERIOR (mismo criterio que ya usaba appHelpers), y se cachea en memoria
// por mes calendario para no golpear la API externa en cada request: el
// valor no cambia dentro del mismo mes, así que basta refrescarlo una vez
// al mes (o al reiniciar el server).
let utmCache = { claveMes: null, valor: null, fechaConsultada: null, actualizadoEn: null };

// mindicador.cl a veces se cae o no responde: sin límite, cada carga de la app
// esperaba esa respuesta (y reintentaba en cada consulta). Tras una falla se
// espera unos minutos antes de volver a preguntar por ese mismo mes.
const UTM_TIMEOUT_MS = 4000;
const UTM_REINTENTO_MS = 5 * 60 * 1000;
const fallosUtm = new Map(); // clave 'anio-mes' -> momento de la última falla
const consultarMindicadorUTM = async (claveMes, fechaTexto) => {
  const ultimoFallo = fallosUtm.get(claveMes);
  if (ultimoFallo && Date.now() - ultimoFallo < UTM_REINTENTO_MS) {
    throw new Error('mindicador.cl no respondió hace poco; se reintentará en unos minutos.');
  }
  try {
    const respuesta = await fetch(`https://mindicador.cl/api/utm/${fechaTexto}`, { signal: AbortSignal.timeout(UTM_TIMEOUT_MS) });
    if (!respuesta.ok) throw new Error(`mindicador.cl respondió ${respuesta.status}`);
    const datos = await respuesta.json();
    const valor = Number(datos?.serie?.[0]?.valor);
    if (!Number.isFinite(valor) || valor <= 0) throw new Error('Respuesta de mindicador.cl sin un valor de UTM válido.');
    fallosUtm.delete(claveMes);
    return valor;
  } catch (err) {
    fallosUtm.set(claveMes, Date.now());
    throw err;
  }
};
const UTM_FALLBACK_ULTIMO_CONOCIDO = 71649; // agosto 2026 — solo si la API externa y el caché fallan a la vez.

const calcularUltimoDiaMesAnterior = () => {
  const hoy = new Date();
  return new Date(hoy.getFullYear(), hoy.getMonth(), 0);
};

const formatearFechaMindicador = (fecha) => {
  const dd = String(fecha.getDate()).padStart(2, '0');
  const mm = String(fecha.getMonth() + 1).padStart(2, '0');
  return `${dd}-${mm}-${fecha.getFullYear()}`;
};

// Historial persistente de UTM POR MES DE COBRO — sin esto, "cuánto debía
// junio" no se podía responder nunca en agosto: obtenerUTMVigente() solo
// sabe el valor de "el mes pasado relativo a HOY", pisado cada vez que
// cambia el mes calendario. La cuota socio (0,3 UTM) varía mes a mes (ver
// obtenerUTMParaMes), así que un socio con 3 meses impagos debe la SUMA de
// 3 cuotas distintas, no 3 veces la cuota de hoy. Una vez guardado acá, el
// valor de un mes de cobro ya cerrado nunca se vuelve a tocar (es historia).
const ensureUtmMensualTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS utm_mensual (
      id SERIAL PRIMARY KEY,
      anio INT NOT NULL,
      mes INT NOT NULL,
      valor NUMERIC(12,2) NOT NULL,
      fecha_corte DATE,
      fuente VARCHAR(30) DEFAULT 'mindicador.cl',
      creado_en TIMESTAMP DEFAULT NOW(),
      UNIQUE(anio, mes)
    )
  `);
  console.log('📅 Tabla utm_mensual verificada');
};

// UTM que corresponde cobrar en (anioObjetivo, mesObjetivo): la vigente al
// último día del mes ANTERIOR (misma regla de negocio que obtenerUTMVigente,
// pero aplicada al mes que se está cobrando, no al mes calendario actual).
// Enero pide el corte de diciembre del año anterior.
const obtenerUTMParaMes = async (anioObjetivo, mesObjetivo, opciones = {}) => {
  const { forzarRecalculo = false } = opciones;
  const anio = Number(anioObjetivo);
  const mes = Number(mesObjetivo);
  if (!Number.isFinite(anio) || !Number.isFinite(mes) || mes < 1 || mes > 12) {
    return { anio, mes, valor: null, error: 'Mes/año inválido' };
  }

  if (!forzarRecalculo) {
    const existente = await pool.query('SELECT * FROM utm_mensual WHERE anio = $1 AND mes = $2', [anio, mes]);
    if (existente.rows.length > 0) {
      const fila = existente.rows[0];
      return { anio, mes, valor: Number(fila.valor), fechaCorte: fila.fecha_corte, fuente: fila.fuente };
    }
  }

  const fechaCorte = mes === 1
    ? new Date(anio - 1, 11, 31)
    : new Date(anio, mes - 1, 0);

  try {
    const valor = await consultarMindicadorUTM(`${anio}-${mes}`, formatearFechaMindicador(fechaCorte));

    // ON CONFLICT DO UPDATE (no DO NOTHING): un recálculo forzado tiene que
    // poder pisar una fila existente con datos viejos/incorrectos (ver
    // /api/admin/utm-historico/recalcular), no solo insertar cuando falta.
    await pool.query(
      `INSERT INTO utm_mensual (anio, mes, valor, fecha_corte, fuente) VALUES ($1, $2, $3, $4, 'mindicador.cl')
       ON CONFLICT (anio, mes) DO UPDATE SET valor = EXCLUDED.valor, fecha_corte = EXCLUDED.fecha_corte, fuente = EXCLUDED.fuente`,
      [anio, mes, valor, fechaCorte.toISOString().slice(0, 10)]
    );
    // Esto pasa dentro de un GET (/api/utm-vigente, /api/utm-historico) — el
    // middleware genérico de auto-export solo mira métodos mutantes
    // (POST/PUT/PATCH/DELETE), así que un INSERT real acá nunca se
    // encolaría solo si no se avisa a mano.
    sheetsSyncManager.enqueueTable('utm_mensual');
    return { anio, mes, valor, fechaCorte: fechaCorte.toISOString().slice(0, 10), fuente: 'mindicador.cl' };
  } catch (err) {
    console.error(`[obtenerUTMParaMes] Error consultando UTM de corte para ${anio}-${mes}:`, err.message);
    return { anio, mes, valor: null, fechaCorte: fechaCorte.toISOString().slice(0, 10), error: err.message };
  }
};

const obtenerUTMVigente = async () => {
  const fechaObjetivo = calcularUltimoDiaMesAnterior();
  const claveMes = `${fechaObjetivo.getFullYear()}-${fechaObjetivo.getMonth() + 1}`;
  if (utmCache.claveMes === claveMes && Number.isFinite(utmCache.valor)) {
    return utmCache;
  }
  try {
    const valor = await consultarMindicadorUTM(`vigente-${claveMes}`, formatearFechaMindicador(fechaObjetivo));
    utmCache = {
      claveMes,
      valor,
      fechaConsultada: fechaObjetivo.toISOString().slice(0, 10),
      actualizadoEn: new Date().toISOString(),
    };
    return utmCache;
  } catch (err) {
    console.error('[obtenerUTMVigente] Error consultando mindicador.cl:', err.message);
    // Caché de un mes anterior sirve mejor que un valor fijo desactualizado
    // años atrás; solo cae al fallback fijo si nunca se logró consultar.
    if (Number.isFinite(utmCache.valor)) return { ...utmCache, claveMes, esCacheAnterior: true };
    return { claveMes, valor: UTM_FALLBACK_ULTIMO_CONOCIDO, fechaConsultada: null, actualizadoEn: null, esFallback: true };
  }
};

// GET: valor de UTM vigente para calcular la cuota socio (0.3 UTM). No
// requiere ningún módulo especial: es un dato de referencia, no algo que
// pueda modificarse desde acá.
app.get('/api/utm-vigente', authenticate, async (req, res) => {
  try {
    const info = await obtenerUTMVigente();
    res.json(info);
  } catch (err) {
    console.error('[GET /api/utm-vigente]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: valor de UTM de corte para CADA mes de un año — para que la deuda
// de un socio con varios meses impagos sume la cuota real de cada mes
// (0,3 UTM del corte de ese mes) en vez de multiplicar el mes actual por
// la cantidad de meses. Solo devuelve meses ya iniciados (no futuros: la
// UTM de un mes que aún no llega no existe todavía).
app.get('/api/utm-historico', authenticate, async (req, res) => {
  try {
    const anio = Number(req.query.anio) || new Date().getFullYear();
    const hoy = new Date();
    const mesTope = anio === hoy.getFullYear() ? (hoy.getMonth() + 1) : (anio < hoy.getFullYear() ? 12 : 0);

    const meses = Array.from({ length: mesTope }, (_, i) => i + 1);
    // Una sola consulta para los meses ya guardados; solo los que faltan
    // pasan por obtenerUTMParaMes (que consulta mindicador.cl y los guarda).
    // Antes eran hasta 12 consultas en paralelo por request, compitiendo por
    // el pool con el resto de las llamadas de arranque (~1 s en local).
    const guardados = await pool.query('SELECT mes, valor FROM utm_mensual WHERE anio = $1', [anio]);
    const porMes = {};
    guardados.rows.forEach((fila) => { porMes[Number(fila.mes)] = Number(fila.valor); });
    const faltantes = meses.filter((mes) => !Number.isFinite(porMes[mes]));
    const resultados = await Promise.all(faltantes.map((mes) => obtenerUTMParaMes(anio, mes)));
    resultados.forEach((r) => { porMes[r.mes] = r.valor; });
    Object.keys(porMes).forEach((mes) => { if (Number(mes) > mesTope) delete porMes[mes]; });
    res.json({ anio, porMes });
  } catch (err) {
    console.error('[GET /api/utm-historico]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: recalcula y pisa (UPDATE, no solo INSERT) el valor de UTM guardado
// para cada mes ya iniciado de un año. Uso puntual: corregir filas viejas
// (ej. sembradas con un valor placeholder antes de que existiera el fetch
// real a mindicador.cl) que de otro modo quedan congeladas para siempre,
// porque obtenerUTMParaMes normalmente nunca vuelve a tocar una fila que
// ya existe (ver comentario en ensureUtmMensualTable).
app.post('/api/admin/utm-historico/recalcular', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const anio = Number(req.body?.anio) || new Date().getFullYear();
    const hoy = new Date();
    const mesTope = anio === hoy.getFullYear() ? (hoy.getMonth() + 1) : (anio < hoy.getFullYear() ? 12 : 0);

    const meses = Array.from({ length: mesTope }, (_, i) => i + 1);
    const resultados = [];
    for (const mes of meses) {
      // Secuencial (no Promise.all) para no golpear mindicador.cl con 12
      // requests simultáneas de una vez.
      resultados.push(await obtenerUTMParaMes(anio, mes, { forzarRecalculo: true }));
    }

    sheetsSyncManager.enqueueTable('utm_mensual');
    res.json({ anio, resultados });
  } catch (err) {
    console.error('[POST /api/admin/utm-historico/recalcular]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: cuentas de socio con un monto de cuota "pisado a mano"
// (monto_mensual_base o utm_valor_referencia), que por diseño gana por
// sobre el cálculo real de 0,3 UTM del mes — ver obtenerCuotaSocioDelMes
// en App.jsx. Sirve para auditar antes de limpiar un valor viejo (ver
// /api/admin/cuentas-socio-override/limpiar).
app.get('/api/admin/cuentas-socio-override', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT id, rut, nombres, apellido_paterno, monto_mensual_base, utm_valor_referencia
      FROM cuentas
      WHERE (es_socio = true OR perfil_principal IN ('socio', 'socio_apoderado', 'directiva') OR rol IN ('socio', 'socio_apoderado', 'directiva'))
        AND (COALESCE(monto_mensual_base, 0) > 0 OR COALESCE(utm_valor_referencia, 0) > 0)
      ORDER BY nombres
    `);
    res.json({ total: resultado.rows.length, cuentas: resultado.rows });
  } catch (err) {
    console.error('[GET /api/admin/cuentas-socio-override]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: limpia (deja en NULL) el override de cuota de socio SOLO en las
// cuentas donde vale exactamente 68000 — el placeholder que quedaba
// guardado por el formulario de cuenta antes de existir el cálculo real
// (ver comentario de aplicarReglaMensualidad en SuperAdminPanel.jsx). No
// toca cuentas con un valor distinto: ese sí podría ser un acuerdo real
// escrito a mano por un admin y no se borra sin revisión.
app.post('/api/admin/cuentas-socio-override/limpiar', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const resultado = await pool.query(`
      UPDATE cuentas
      SET monto_mensual_base = NULL, utm_valor_referencia = NULL
      WHERE (monto_mensual_base = 68000 OR utm_valor_referencia = 68000)
      RETURNING id, rut, nombres, apellido_paterno
    `);
    if (resultado.rows.length > 0) {
      sheetsSyncManager.enqueueTable('cuentas');
    }
    res.json({ total: resultado.rows.length, cuentas: resultado.rows });
  } catch (err) {
    console.error('[POST /api/admin/cuentas-socio-override/limpiar]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: cuentas donde `rol` y `perfil_principal` no coinciden. Solo `rol`
// determina permisos reales (ver signToken en security/auth.js) --
// `perfil_principal` históricamente era solo decorativo, así que ambos
// podían desincronizarse (ej. rol=admin + perfil_principal=apoderado deja
// a la cuenta sin el módulo de Pupilos aunque la etiqueta diga
// "apoderado"). El frontend ya escribe ambos campos juntos desde un único
// selector de ahora en adelante; esto es para reconciliar cuentas viejas.
app.get('/api/admin/cuentas-perfil-mismatch', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const resultado = await pool.query(`
      SELECT id, rut, correo, nombres, apellido_paterno, rol, perfil_principal, es_socio
      FROM cuentas
      WHERE UPPER(COALESCE(rol, '')) <> UPPER(COALESCE(perfil_principal, ''))
      ORDER BY nombres
    `);
    const cuentas = resultado.rows.map((c) => {
      const rolNormalizado = normalizarRol(c.rol);
      if (!c.rol) {
        return { ...c, accion: 'usar_perfil_principal', automatica: true };
      }
      if (Object.prototype.hasOwnProperty.call(ROLES_BASE, rolNormalizado)) {
        return { ...c, accion: 'sincronizar_a_rol', automatica: true };
      }
      return { ...c, accion: 'revisar_a_mano', automatica: false };
    });
    res.json({ total: cuentas.length, cuentas });
  } catch (err) {
    console.error('[GET /api/admin/cuentas-perfil-mismatch]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: aplica la reconciliación automática (ver GET de arriba) -- deja
// intactas las que necesitan revisión manual (accion: 'revisar_a_mano').
app.post('/api/admin/cuentas-perfil-mismatch/reconciliar', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  if (!esDuenoSistema(req.actor)) return res.status(403).json({ error: 'Solo las cuentas dueñas del sistema pueden cambiar tipos de cuenta.' });
  try {
    const pendientes = await pool.query(`
      SELECT id, rol, perfil_principal
      FROM cuentas
      WHERE UPPER(COALESCE(rol, '')) <> UPPER(COALESCE(perfil_principal, ''))
    `);

    const corregidas = [];
    const saltadas = [];
    for (const c of pendientes.rows) {
      let valorFinal = null;
      if (!c.rol) {
        valorFinal = c.perfil_principal;
      } else if (Object.prototype.hasOwnProperty.call(ROLES_BASE, normalizarRol(c.rol))) {
        valorFinal = normalizarRol(c.rol);
      }
      if (!valorFinal) {
        saltadas.push(c.id);
        continue;
      }
      const actualizada = await pool.query(
        `UPDATE cuentas SET rol = $1, perfil_principal = $1, updated_at = NOW() WHERE id = $2 RETURNING id, rut, nombres, apellido_paterno, rol, perfil_principal`,
        [valorFinal, c.id]
      );
      corregidas.push(actualizada.rows[0]);
    }

    if (corregidas.length > 0) {
      sheetsSyncManager.enqueueTable('cuentas');
    }
    res.json({ corregidas: corregidas.length, cuentas: corregidas, saltadasPorRevisar: saltadas.length });
  } catch (err) {
    console.error('[POST /api/admin/cuentas-perfil-mismatch/reconciliar]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear pago de mensualidad
const ANIO_OBJETIVO_TESORERIA = 2026;
const MESES_ABREV_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const obtenerMesNumeroDesdeTexto = (texto = '') => {
  const normalizado = String(texto || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  if (!normalizado) return null;
  const token = normalizado.slice(0, 3);
  const idx = MESES_ABREV_ES.findIndex((m) => m === token);
  return idx >= 0 ? idx + 1 : null;
};

// Primer mes/año de un pago, tolerante a los dos formatos vigentes:
// "mar-2026" (autoservicio de apoderado) y "Marzo 2026" / "Marzo-Abril 2026" (form admin).
const parsearPrimerMesDePago = (mesesCorrespondientes = '') => {
  const texto = String(mesesCorrespondientes || '').trim();
  if (!texto) return null;
  const anioMatch = texto.match(/(20\d{2})/);
  const anio = anioMatch ? Number(anioMatch[1]) : null;
  const sinAnio = texto.replace(/20\d{2}/g, '').trim();
  const primerToken = sinAnio.split(/[-\s]+/).filter(Boolean)[0] || '';
  const mes = obtenerMesNumeroDesdeTexto(primerToken);
  if (!mes || !anio) return null;
  return { mes, anio };
};

// Primer mes cobrable de un jugador. Si el admin fijó mes_inicio_cobro a mano,
// ese valor es su criterio final y se respeta tal cual (mismo criterio que ya
// usa el cálculo de morosos). Si no, se deriva de fecha_ingreso cobrando DESDE
// el mes de ingreso (regla confirmada por el club 2026-11-05; antes era el mes
// siguiente y no coincidía con el resumen de deuda del frontend). Debe
// coincidir con obtenerInicioCobro (PerfilTesoreriaPanel) y getMesIngreso (App).
const obtenerPrimerMesCobrableJugador = (jugador = {}) => {
  const anioCandidatos = [jugador?.anio_ingreso, jugador?.año_ingreso]
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v >= 2000 && v <= 2100);
  let anio = anioCandidatos[0] || null;

  const mesDesdeCampo = obtenerMesNumeroDesdeTexto(jugador?.mes_inicio_cobro || '');
  if (mesDesdeCampo) {
    if (!anio) {
      const matchFecha = String(jugador?.fecha_ingreso || '').match(/(20\d{2})/);
      anio = matchFecha ? Number(matchFecha[1]) : ANIO_OBJETIVO_TESORERIA;
    }
    return { anio, mes: mesDesdeCampo };
  }

  const fechaIngreso = String(jugador?.fecha_ingreso || '').trim();
  const fecha = fechaIngreso ? new Date(fechaIngreso) : null;
  if (fecha instanceof Date && !Number.isNaN(fecha.getTime())) {
    const anioFecha = anio || fecha.getFullYear();
    const mesFecha = fecha.getMonth() + 1;
    return { anio: anioFecha, mes: mesFecha };
  }

  return null;
};

// ==========================================
// IMPORTAR PAGOS 2026 DESDE LA PLANILLA DE TESORERÍA (solo super admin)
// ==========================================
// GET revisa (no cambia nada) y POST aplica el MISMO plan recalculado en el
// servidor (ver backend/lib/importarPagosPlanilla.js). Con la carga
// automática activada, un cron aplica cada 30 min lo que falte (crear
// deportistas y agregar pagos; los duplicados se borran solo a mano). La
// planilla debe estar compartida "cualquiera con el enlace" (lectura).
const leerPlanillaPagos = async (urlPlanilla) => {
  const id = (String(urlPlanilla || '').match(/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/) || [])[1];
  if (!id) throw Object.assign(new Error('Pega el enlace completo de la planilla de Google.'), { status: 400 });
  const errorLectura = (hoja) => Object.assign(
    new Error(`No se pudo leer la hoja "${hoja}". Revisa que la planilla esté compartida con "Cualquier persona con el enlace".`),
    { status: 400 }
  );
  const esHtml = (texto) => /^\s*<!DOCTYPE|<html/i.test(texto);
  // gid de cada pestaña: la exportación por gid trae TODAS las filas (gviz
  // puede truncar). Si no se logra, se usa gviz por nombre como respaldo.
  let gids = {};
  try {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${id}/edit`, { signal: AbortSignal.timeout(20000) });
    if (r.ok) gids = parsearGidsPlanilla(await r.text());
  } catch { /* respaldo gviz */ }
  const leerHoja = async (hoja, { opcional = false } = {}) => {
    const gid = gids[hoja.toLowerCase()];
    const url = gid
      ? `https://docs.google.com/spreadsheets/d/${id}/export?format=csv&gid=${gid}`
      : `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(hoja)}`;
    // Un reintento: Google a veces corta una de las lecturas simultáneas.
    const intentar = async () => {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      const texto = await r.text();
      if (!r.ok || esHtml(texto)) throw errorLectura(hoja);
      return texto;
    };
    try {
      try {
        return await intentar();
      } catch {
        await new Promise((resolver) => { setTimeout(resolver, 1500); });
        return await intentar();
      }
    } catch (error) {
      if (opcional) {
        console.warn(`[IMPORTAR-PLANILLA] No se pudo leer la hoja opcional "${hoja}" (${gid ? `gid ${gid}` : 'sin gid'}): ${error.message}`);
        return '';
      }
      throw error.status ? error : errorLectura(hoja);
    }
  };
  const [csvDeportistas, csvSocios, csvBase] = await Promise.all([
    leerHoja('Pagos deportistas'), leerHoja('Pagos Socio'), leerHoja('Base Principal', { opcional: true }),
  ]);
  return { csvDeportistas, csvSocios, csvBase };
};

const construirPlanImportacionPagos = async (urlPlanilla) => {
  const { csvDeportistas, csvSocios, csvBase } = await leerPlanillaPagos(urlPlanilla);
  const [jugadores, cuentas, pagos, utm] = await Promise.all([
    pool.query('SELECT rut_jugador, nombres, apellido_paterno, rut_apoderado, correo_apoderado, valor_mensualidad, cuotas_por_mes, beca, exento_mensualidad, apoderado_socio FROM jugadores'),
    pool.query('SELECT rut, nombres, apellido_paterno, correo, es_socio, monto_mensual_base, utm_valor_referencia, monto_mensual_override FROM cuentas'),
    pool.query('SELECT id, rut_jugador, rut_pagos, concepto_pago, meses_correspondientes, monto_total_pagado, estado_pago, comprobante_url, notas_tesoreria FROM pagos_mensualidades'),
    pool.query('SELECT mes, valor FROM utm_mensual WHERE anio = 2026'),
  ]);
  const historialTarifas = (await leerConfigTarifas().catch(() => null))?.historial || null;
  try {
    return planificarImportacion({
      csvDeportistas, csvSocios, csvBase, historialTarifas,
      jugadores: jugadores.rows, cuentas: cuentas.rows, pagos: pagos.rows,
      utmPorMes: Object.fromEntries(utm.rows.map((r) => [Number(r.mes), Number(r.valor)])),
    });
  } catch (error) {
    throw Object.assign(error, { status: 400 });
  }
};

// Aplica un plan en UNA transacción: fichas nuevas → pagos → (opcional)
// borrar duplicados. Quien llama debe tener tomado isSheetsSyncRunning.
const aplicarPlanImportacionPagos = async (plan, { borrarDuplicados, actualizarFichas = false }) => {
  const client = await pool.connect();
  let creados = 0;
  let actualizadas = 0;
  let borrados = 0;
  try {
    await client.query('BEGIN');
    for (const { ficha } of plan.crearDeportistas || []) {
      const r = await client.query(
        `INSERT INTO jugadores (rut_jugador, nombres, apellido_paterno, apellido_materno, fecha_nacimiento, rama, categoria,
                                correo_apoderado, fecha_ingreso, estado, apoderado_socio)
         SELECT $1::varchar, $2, $3, $4, $5::date, $6, $7, $8, $9::date, 'ACTIVO', $10
         WHERE NOT EXISTS (SELECT 1 FROM jugadores WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = REPLACE(UPPER($1::varchar), '-', ''))`,
        [ficha.rut_jugador, ficha.nombres, ficha.apellido_paterno, ficha.apellido_materno, ficha.fecha_nacimiento,
          (ficha.rama ? String(ficha.rama).trim().toUpperCase() : ficha.rama), ficha.categoria, ficha.correo_apoderado, ficha.fecha_ingreso, Boolean(ficha.apoderado_socio)]
      );
      creados += r.rowCount;
    }
    if (actualizarFichas) {
      for (const { rut, cambios } of plan.actualizarFichas || []) {
        const r = await client.query(
          `UPDATE jugadores SET apoderado_socio = COALESCE($2, apoderado_socio),
                                correo_apoderado = CASE WHEN COALESCE(TRIM(correo_apoderado), '') = '' THEN COALESCE($3, correo_apoderado) ELSE correo_apoderado END,
                                updated_at = NOW()
           WHERE rut_jugador = $1`,
          [rut, cambios.apoderado_socio ?? null, cambios.correo_apoderado ?? null]
        );
        actualizadas += r.rowCount;
      }
    }
    for (const item of plan.agregar) {
      const p = item.pago;
      await client.query(
        `INSERT INTO pagos_mensualidades (rut_jugador, rut_pagos, correo_apoderado, concepto_pago, cantidad_meses_pagados,
                                          meses_correspondientes, monto_total_pagado, estado_pago, fecha_aprobacion, notas_tesoreria)
         VALUES ($1, $2, $3, $4, 1, $5, $6, 'APROBADO', NOW(), $7)`,
        [p.rut_jugador, p.rut_pagos, p.correo_apoderado, p.concepto_pago, p.meses_correspondientes, p.monto_total_pagado, p.notas_tesoreria]
      );
    }
    const ids = borrarDuplicados ? plan.duplicadosBorrar.map((d) => d.id) : [];
    if (ids.length) borrados = (await client.query('DELETE FROM pagos_mensualidades WHERE id = ANY($1::int[])', [ids])).rowCount;
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  // Reescribe ya las pestañas de BASE_CCF (antes de soltar el bloqueo de la
  // importación automática, que re-insertaría por id lo borrado).
  if (creados || actualizadas) sheetsSyncManager.enqueueTable('jugadores');
  sheetsSyncManager.enqueueTable('pagos_mensualidades');
  await sheetsSyncManager.flush().catch((e) => console.error('[IMPORTAR-PLANILLA] flush Sheets:', e.message));
  return { creados, actualizadas, agregados: plan.agregar.length, borrados };
};

// Configuración persistente (tabla clave/valor; ver migrations/init.js).
let tablaConfiguracionLista = null;
const asegurarTablaConfiguracion = () => {
  tablaConfiguracionLista = tablaConfiguracionLista || pool.query(
    `CREATE TABLE IF NOT EXISTS configuracion_sistema (
       clave VARCHAR(100) PRIMARY KEY,
       valor JSONB NOT NULL DEFAULT '{}'::jsonb,
       actualizado_por VARCHAR(50),
       updated_at TIMESTAMP DEFAULT NOW()
     )`
  ).catch((e) => { tablaConfiguracionLista = null; throw e; });
  return tablaConfiguracionLista;
};
const CLAVE_IMPORTACION_AUTO = 'importacion_planilla_pagos';
const leerConfigImportacion = async () => {
  await asegurarTablaConfiguracion();
  const r = await pool.query('SELECT valor FROM configuracion_sistema WHERE clave = $1', [CLAVE_IMPORTACION_AUTO]);
  return { url: '', activo: false, ultimaEjecucion: null, ...(r.rows[0]?.valor || {}) };
};
const guardarConfigImportacion = async (cambios, actor = null) => {
  const actual = await leerConfigImportacion();
  const nuevo = { ...actual, ...cambios };
  await pool.query(
    `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = COALESCE(EXCLUDED.actualizado_por, configuracion_sistema.actualizado_por), updated_at = NOW()`,
    [CLAVE_IMPORTACION_AUTO, JSON.stringify(nuevo), actor]
  );
  return nuevo;
};

// Categorías por año de nacimiento (lib/categoriaPorEdad.js): al cambiar de
// temporada (enero) o de tabla del club (REGLAS_CATEGORIAS), la categoría de
// quien tiene fecha de nacimiento se recalcula UNA vez y las asignaciones de
// staff con la categoría antigua "SUB-17 / SUB-18" pasan a las nuevas.
const REGLAS_CATEGORIAS = 'sub17-19-23-adulto-v2';
const recalcularCategoriasTemporada = async () => {
  await asegurarTablaConfiguracion();
  const temporada = new Date().getFullYear();
  const fila = (await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'categorias_temporada'")).rows[0];
  if ((Number(fila?.valor?.temporada) || 0) >= temporada && fila?.valor?.reglas === REGLAS_CATEGORIAS) return 0;
  // Sin fecha de nacimiento y con la categoría antigua "SUB-17 / SUB-18":
  // quedan en SUB-17 con fecha 1 de enero del primer año de ese tramo (2009 en 2026).
  const sinFecha = await pool.query(
    `UPDATE jugadores SET categoria = 'SUB-17', fecha_nacimiento = make_date($1::int, 1, 1)
     WHERE fecha_nacimiento IS NULL AND categoria ~* '^\\s*sub-17\\s*/\\s*sub-18\\s*$'`,
    [temporada - 17]
  );
  let cambiados = sinFecha.rowCount || 0;
  const { rows } = await pool.query('SELECT rut_jugador, categoria, fecha_nacimiento::text AS fecha FROM jugadores WHERE fecha_nacimiento IS NOT NULL');
  for (const j of rows) {
    const nueva = categoriaPorNacimiento(j.fecha, temporada);
    if (nueva && nueva !== j.categoria) {
      await pool.query('UPDATE jugadores SET categoria = $1 WHERE rut_jugador = $2', [nueva, j.rut_jugador]);
      cambiados += 1;
    }
  }
  if (cambiados) sheetsSyncManager.enqueueTable('jugadores');
  const staff = await pool.query("SELECT id, categorias_asignadas FROM cuentas WHERE categorias_asignadas::text ILIKE '%SUB-17 / SUB-18%'");
  for (const c of staff.rows) {
    await pool.query('UPDATE cuentas SET categorias_asignadas = $1::jsonb WHERE id = $2', [JSON.stringify(migrarAsignacionesStaff(c.categorias_asignadas)), c.id]);
  }
  if (staff.rows.length) sheetsSyncManager.enqueueTable('cuentas');
  await pool.query(
    `INSERT INTO configuracion_sistema (clave, valor, updated_at) VALUES ('categorias_temporada', $1, NOW())
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, updated_at = NOW()`,
    [JSON.stringify({ temporada, reglas: REGLAS_CATEGORIAS, cambiados, sinFechaCompletados: sinFecha.rowCount || 0, staffMigrados: staff.rows.length })]
  );
  if (cambiados || staff.rows.length) console.log(`📋 Categorías recalculadas: ${cambiados} deportista(s) (${sinFecha.rowCount || 0} sin fecha pasados a SUB-17), ${staff.rows.length} staff con asignaciones migradas.`);
  return cambiados;
};
cron.schedule('10 5 * * *', () => {
  recalcularCategoriasTemporada()
    .then((n) => { if (n) console.log(`[CRON] Categorías de la temporada recalculadas: ${n} deportista(s).`); })
    .catch((err) => console.error('[CRON] Error recalculando categorías de la temporada:', err.message));
});

const ejecutarImportacionAutomatica = async () => {
  const config = await leerConfigImportacion().catch(() => null);
  if (!config?.activo || !config.url || isSheetsSyncRunning) return null;
  isSheetsSyncRunning = true;
  let resultado;
  try {
    const plan = await construirPlanImportacionPagos(config.url);
    const hayCambios = plan.agregar.length + (plan.crearDeportistas || []).length > 0;
    const aplicado = hayCambios ? await aplicarPlanImportacionPagos(plan, { borrarDuplicados: false }) : { creados: 0, agregados: 0, borrados: 0 };
    resultado = {
      fecha: new Date().toISOString(), ok: true, ...aplicado,
      omitidos: plan.resumen.omitidos, duplicadosPendientes: plan.resumen.duplicadosBorrar,
    };
    if (hayCambios) console.log(`[IMPORTAR-PLANILLA][AUTO] ${aplicado.creados} deportistas creados, ${aplicado.agregados} pagos agregados.`);
  } catch (error) {
    resultado = { fecha: new Date().toISOString(), ok: false, error: error.message };
    console.error('[IMPORTAR-PLANILLA][AUTO]', error.message);
  } finally {
    isSheetsSyncRunning = false;
  }
  await guardarConfigImportacion({ ultimaEjecucion: resultado }).catch(() => {});
  return resultado;
};
// Cada 30 min, desfasado del cron de BASE_CCF (*/10).
cron.schedule('5,35 * * * *', () => { void ejecutarImportacionAutomatica(); });

app.get('/api/pagos-mensualidades/importar-planilla/auto', authenticate, requireRole('super_admin'), async (req, res) => {
  try {
    res.json(await leerConfigImportacion());
  } catch (err) {
    console.error('[GET importar-planilla/auto]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/pagos-mensualidades/importar-planilla/auto', authenticate, requireRole('super_admin'), async (req, res) => {
  try {
    const activo = Boolean(req.body?.activo);
    const url = String(req.body?.url || '').trim();
    if (activo) {
      // Solo se activa con una planilla que se pueda leer y tenga las hojas esperadas.
      await construirPlanImportacionPagos(url);
    }
    const config = await guardarConfigImportacion({ url, activo }, req.actor?.rut || null);
    let ejecucion = null;
    if (activo) ejecucion = await ejecutarImportacionAutomatica();
    res.json({ ...config, ultimaEjecucion: ejecucion || config.ultimaEjecucion });
  } catch (err) {
    if (!err.status) console.error('[PUT importar-planilla/auto]', err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.get('/api/pagos-mensualidades/importar-planilla', authenticate, requireRole('super_admin'), async (req, res) => {
  try {
    res.json(await construirPlanImportacionPagos(req.query.url));
  } catch (err) {
    if (!err.status) console.error('[GET /api/pagos-mensualidades/importar-planilla]', err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

app.post('/api/pagos-mensualidades/importar-planilla', authenticate, requireRole('super_admin'), async (req, res) => {
  // Mientras se aplica, se pausa la importación automática desde BASE_CCF
  // (cron cada 10 min), que re-insertaría por id los duplicados borrados.
  if (isSheetsSyncRunning) {
    return res.status(409).json({ error: 'Hay una sincronización con Google Sheets en curso. Intenta de nuevo en un minuto.' });
  }
  isSheetsSyncRunning = true;
  try {
    const plan = await construirPlanImportacionPagos(req.body?.url);
    // Lo que se aplica debe ser lo que el admin revisó.
    const esperado = req.body?.resumen || {};
    const cambio = ['crearDeportistas', 'actualizarFichas', 'agregarDeportistas', 'agregarSocios', 'duplicadosBorrar']
      .some((k) => Number(esperado[k] || 0) !== Number(plan.resumen[k] || 0));
    if (cambio) {
      return res.status(409).json({ error: 'Los datos cambiaron desde que revisaste la planilla. Vuelve a revisarla antes de aplicar.', resumen: plan.resumen });
    }
    const aplicado = await aplicarPlanImportacionPagos(plan, { borrarDuplicados: true, actualizarFichas: true });
    console.log(`[IMPORTAR-PLANILLA] ${aplicado.creados} deportistas creados, ${aplicado.agregados} pagos agregados, ${aplicado.borrados} duplicados borrados (por ${req.actor?.rut}).`);
    return res.json({ ok: true, ...aplicado, resumen: plan.resumen });
  } catch (err) {
    if (!err.status) console.error('[POST /api/pagos-mensualidades/importar-planilla]', err);
    return res.status(err.status || 500).json({ error: err.message });
  } finally {
    isSheetsSyncRunning = false;
  }
});

// ==========================================
// IMPORTAR JUGADORES + APODERADOS DESDE FILAS PEGADAS (solo super admin)
// ==========================================
// { texto, rama } revisa (no cambia nada); con aplicar: true + el resumen
// revisado, aplica el MISMO plan recalculado. Ver backend/lib/importarJugadoresPlanilla.js.
app.post('/api/jugadores/importar-planilla', authenticate, requireRole('super_admin'), async (req, res) => {
  const { texto = '', rama = null, aplicar = false, resumen = {} } = req.body || {};
  if (!String(texto).trim()) return res.status(400).json({ error: 'Pega las filas de la planilla.' });
  try {
    const [jugadores, cuentas] = await Promise.all([
      pool.query('SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, fecha_nacimiento, fecha_ingreso, rut_apoderado, correo_apoderado FROM jugadores'),
      pool.query('SELECT rut, nombres, apellido_paterno, apellido_materno, correo FROM cuentas'),
    ]);
    const plan = planificarImportacionJugadores({ texto, rama, jugadores: jugadores.rows, cuentas: cuentas.rows });
    if (!aplicar) return res.json(plan);
    if (['crear', 'completar', 'crearApoderados', 'completarCorreos'].some((k) => Number(resumen[k] || 0) !== Number(plan.resumen[k] || 0))) {
      return res.status(409).json({ error: 'Los datos cambiaron desde que revisaste. Vuelve a revisar antes de aplicar.', resumen: plan.resumen });
    }
    const client = await pool.connect();
    let apoderadosCreados = 0;
    let creados = 0;
    let completados = 0;
    let correosCompletados = 0;
    try {
      await client.query('BEGIN');
      // Apoderado sin cuenta: se crea sin clave (activa con el código del club)
      // y con el correo de la planilla (o uno provisorio si no viene).
      for (const { cuenta } of plan.apoderados.filter((a) => !a.existe)) {
        const r = await client.query(
          `INSERT INTO cuentas (correo, rut, nombres, apellido_paterno, apellido_materno, rol, perfil_principal, estado, forzar_clave)
           SELECT $1, $2::varchar, $3, $4, $5, 'apoderado', 'apoderado', 'activo', true
           WHERE NOT EXISTS (SELECT 1 FROM cuentas WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(UPPER($2::varchar), '-', ''))
           ON CONFLICT DO NOTHING`,
          [cuenta.correo || construirCorreoPlaceholderDesdeRut(cuenta.rut.replace('-', '')), cuenta.rut, cuenta.nombres || null, cuenta.apellido_paterno || null, cuenta.apellido_materno || null]
        );
        apoderadosCreados += r.rowCount;
      }
      // Cuentas que ya existían sin correo real: se completa con el de la planilla.
      for (const a of plan.apoderados.filter((x) => x.completarCorreo)) {
        const r = await client.query(
          `UPDATE cuentas SET correo = $2
           WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(UPPER($1::varchar), '-', '')
             AND (COALESCE(TRIM(correo), '') = '' OR correo ILIKE '%@actualizar.local')
             AND NOT EXISTS (SELECT 1 FROM cuentas WHERE LOWER(correo) = LOWER($2))`,
          [a.rut, a.correo]
        );
        correosCompletados += r.rowCount;
      }
      for (const { ficha: f } of plan.crear) {
        const r = await client.query(
          `INSERT INTO jugadores (rut_jugador, nombres, apellido_paterno, apellido_materno, fecha_nacimiento, fecha_ingreso, rama, categoria, rut_apoderado, correo_apoderado, estado)
           SELECT $1::varchar, $2, $3, $4, $5::date, $6::date, $7, $8, $9, $10, 'ACTIVO'
           WHERE NOT EXISTS (SELECT 1 FROM jugadores WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = REPLACE(UPPER($1::varchar), '-', ''))`,
          [f.rut_jugador, f.nombres, f.apellido_paterno, f.apellido_materno, f.fecha_nacimiento, f.fecha_ingreso, (f.rama ? String(f.rama).trim().toUpperCase() : f.rama), f.categoria, f.rut_apoderado, f.correo_apoderado]
        );
        creados += r.rowCount;
      }
      // Solo campos vacíos (la condición se repite en SQL por si cambió algo).
      for (const { rut, cambios: c } of plan.completar) {
        const r = await client.query(
          `UPDATE jugadores SET
             fecha_nacimiento = COALESCE(fecha_nacimiento, $2::date),
             fecha_ingreso = COALESCE(fecha_ingreso, $3::date),
             rut_apoderado = CASE WHEN COALESCE(TRIM(rut_apoderado), '') = '' THEN COALESCE($4, rut_apoderado) ELSE rut_apoderado END,
             correo_apoderado = CASE WHEN COALESCE(TRIM(correo_apoderado), '') = '' THEN COALESCE($5, correo_apoderado) ELSE correo_apoderado END,
             updated_at = NOW()
           WHERE rut_jugador = $1`,
          [rut, c.fecha_nacimiento || null, c.fecha_ingreso || null, c.rut_apoderado || null, c.correo_apoderado || null]
        );
        completados += r.rowCount;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (apoderadosCreados || correosCompletados) sheetsSyncManager.enqueueTable('cuentas');
    if (creados || completados) sheetsSyncManager.enqueueTable('jugadores');
    await sheetsSyncManager.flush().catch((e) => console.error('[IMPORTAR-JUGADORES] flush Sheets:', e.message));
    console.log(`[IMPORTAR-JUGADORES] ${creados} jugadores creados, ${completados} completados, ${apoderadosCreados} apoderados creados (por ${req.actor?.rut}).`);
    return res.json({ ok: true, creados, completados, apoderadosCreados, correosCompletados, resumen: plan.resumen });
  } catch (err) {
    console.error('[POST /api/jugadores/importar-planilla]', err);
    return res.status(500).json({ error: err.message });
  }
});

app.post('/api/pagos-mensualidades', authenticate, requireAnyModule('perfil', 'validacion_pagos', 'admin_dashboard'), async (req, res) => {
  const {
    rut_jugador,
    rut_pagos,
    correo_apoderado,
    concepto_pago,
    cantidad_meses_pagados,
    meses_correspondientes,
    monto_total_pagado,
    comprobante_url,
  } = req.body;
  try {
    const rolNormalizadoPago = normalizarRol(req.actor.rol);
    const esStaffOAdminPago = !ROLES_JUGADORES_ACOTADOS.includes(rolNormalizadoPago);
    // Una familia solo puede informar pagos de sus propios pupilos (antes
    // podía crear pagos pendientes a nombre de cualquier deportista).
    // Tesorería/admin (por permiso, no solo por rol: ej. directiva con
    // override de validacion_pagos) sí registran pagos de cualquiera.
    const permisosPago = esStaffOAdminPago ? null : await resolverPermisosDeActor(req.actor);
    const puedeRegistrarPagosAjenos = esStaffOAdminPago || permisosPago.validacion_pagos || permisosPago.admin_dashboard;
    // Solo SUS pupilos: ver todo el plantel (p. ej. por "Pasar lista") no
    // habilita a informar pagos de otras familias.
    if (!puedeRegistrarPagosAjenos && String(rut_jugador || '').trim()
      && !(await obtenerPupilosDeActor(req.actor)).some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(rut_jugador))) {
      return res.status(403).json({ error: 'Solo puedes informar pagos de tus propios deportistas.' });
    }
    // La matrícula se registra en enero ("ene-2027") aunque el deportista entre después: no es un mes de mensualidad.
    const esMatriculaPago = String(concepto_pago || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').startsWith('matricula');
    if (!esStaffOAdminPago && !esMatriculaPago && String(rut_jugador || '').trim()) {
      const jugadorPago = (await pool.query(
        'SELECT fecha_ingreso, mes_inicio_cobro FROM jugadores WHERE rut_jugador = $1',
        [rut_jugador]
      )).rows[0];
      const primerMesCobrable = jugadorPago ? obtenerPrimerMesCobrableJugador(jugadorPago) : null;
      const primerMesDelPago = parsearPrimerMesDePago(meses_correspondientes);
      if (primerMesCobrable && primerMesDelPago) {
        const ordinalCobrable = primerMesCobrable.anio * 12 + primerMesCobrable.mes;
        const ordinalPago = primerMesDelPago.anio * 12 + primerMesDelPago.mes;
        if (ordinalPago < ordinalCobrable) {
          return res.status(400).json({
            error: `No se pueden pagar meses anteriores al inicio de cobro (${MESES_ABREV_ES[primerMesCobrable.mes - 1]}-${primerMesCobrable.anio}).`,
          });
        }
      }
    }

    let rutPagosFinal = String(rut_pagos || '').trim();

    if (!rutPagosFinal) {
      if (String(correo_apoderado || '').trim()) {
        const cuentaPorCorreo = await pool.query(
          `SELECT rut
           FROM cuentas
           WHERE LOWER(COALESCE(correo, '')) = LOWER($1)
           LIMIT 1`,
          [correo_apoderado]
        );
        rutPagosFinal = String(cuentaPorCorreo.rows[0]?.rut || '').trim();
      }

      if (!rutPagosFinal && String(rut_jugador || '').trim()) {
        const cuentaDesdeJugador = await pool.query(
          `SELECT c.rut
           FROM jugadores j
           LEFT JOIN cuentas c
             ON LOWER(COALESCE(c.correo, '')) = LOWER(COALESCE(j.correo_apoderado, ''))
           WHERE UPPER(REPLACE(REPLACE(COALESCE(j.rut_jugador, ''), '.', ''), '-', '')) = UPPER(REPLACE(REPLACE($1, '.', ''), '-', ''))
           LIMIT 1`,
          [rut_jugador]
        );
        rutPagosFinal = String(cuentaDesdeJugador.rows[0]?.rut || '').trim();
      }
    }

    const comprobantes = prepararComprobantes({
      principal: String(comprobante_url || '').trim(),
      adicionales: req.body.comprobantes_adicionales,
      exigirPropio: !puedeRegistrarPagosAjenos,
    });
    if (comprobantes.error) return res.status(400).json({ error: comprobantes.error });

    const correccionesPago = [];
    if (!String(rut_jugador || '').trim() && !String(rutPagosFinal || '').trim()) {
      correccionesPago.push('rut_jugador/rut_pagos vacio');
    }
    if (!String(meses_correspondientes || '').trim()) correccionesPago.push('meses_correspondientes vacio');
    // $0 es válido a propósito (ej. un mes que el club decide dejar sin
    // cobro puntual) — antes esto también marcaba "corrección requerida" y
    // esPagoInvalidoLegacy (App.jsx) trataba ese pago como legacy inválido,
    // ignorándolo por completo pese a haberse guardado bien.
    if (monto_total_pagado === undefined || monto_total_pagado === null || monto_total_pagado === ''
      || !Number.isFinite(Number(monto_total_pagado)) || Number(monto_total_pagado) < 0) {
      correccionesPago.push('monto_total_pagado invalido');
    }

    const result = await pool.query(
      `INSERT INTO pagos_mensualidades 
       (rut_jugador, rut_pagos, correo_apoderado, concepto_pago, cantidad_meses_pagados, meses_correspondientes, monto_total_pagado, comprobante_url, estado_pago, notas_tesoreria, comprobantes_adicionales)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pendiente', $9, $10::jsonb)
       RETURNING *`,
      [
        // rut_jugador tiene FK a jugadores — un pago "solo cuota de socio"
        // (sin deportista asociado) manda '' desde el frontend, que viola
        // la FK (a diferencia de NULL, que sí está permitido en la columna).
        String(rut_jugador || '').trim() || null,
        rutPagosFinal || null,
        correo_apoderado,
        concepto_pago,
        cantidad_meses_pagados,
        meses_correspondientes,
        monto_total_pagado,
        comprobante_url,
        // Nota de Tesorería (p. ej. "Deuda condonada" o el detalle de un
        // pago manual): antes se descartaba siempre. Solo staff/admin la
        // puede escribir; una familia que sube un comprobante, no.
        [
          correccionesPago.length > 0 ? `Correccion requerida: ${correccionesPago.join(', ')}` : '',
          esStaffOAdminPago ? String(req.body?.notas_tesoreria || '').trim().slice(0, 1000) : '',
        ].filter(Boolean).join(' · ') || null,
        JSON.stringify(comprobantes.adicionales),
      ]
    );
    // Una familia subió un comprobante: avisar a Tesorería (admins) para que
    // lo valide pronto. Un aviso por familia cada 15 min aunque el
    // comprobante cubra varios meses (se crea un pago por mes).
    if (!esStaffOAdminPago) void avisarComprobanteATesoreria(req.actor, result.rows[0]);
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/pagos-mensualidades]', err);
    res.status(500).json({ error: err.message });
  }
});

// Resuelve a quién avisar cuando se aprueba/rechaza un pago (manual o de la
// bandeja de validación): quien realmente pagó (rut_pagos), su cuenta por
// correo_apoderado como respaldo, y la cuenta propia del jugador si inició
// sesión alguna vez con su propio RUT — mismo criterio que
// resolverDestinatariosCitacion, para que un pago registrado sin pasar por
// la familia (ej. pago manual del admin) también le llegue.
const resolverDestinatariosPago = async (pago) => {
  const ruts = new Set();
  const rutPagos = String(pago.rut_pagos || '').trim();
  if (rutPagos) ruts.add(normalizarRutParaComparar(rutPagos));

  const correoApoderado = String(pago.correo_apoderado || '').trim();
  if (correoApoderado) {
    const cuentaPorCorreo = await pool.query('SELECT rut FROM cuentas WHERE LOWER(correo) = LOWER($1)', [correoApoderado]);
    if (cuentaPorCorreo.rows[0]?.rut) ruts.add(normalizarRutParaComparar(cuentaPorCorreo.rows[0].rut));
  }

  const rutJugador = String(pago.rut_jugador || '').trim();
  if (rutJugador) {
    const cuentaJugador = await pool.query(
      "SELECT rut FROM cuentas WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = $1",
      [normalizarRutParaComparar(rutJugador)]
    );
    if (cuentaJugador.rows[0]?.rut) ruts.add(normalizarRutParaComparar(cuentaJugador.rows[0].rut));
    // El apoderado registrado del deportista (puede no ser quien pagó).
    const apoderado = (await pool.query('SELECT rut_apoderado FROM jugadores WHERE rut_jugador = $1', [rutJugador])).rows[0]?.rut_apoderado;
    if (apoderado) ruts.add(normalizarRutParaComparar(apoderado));
  }

  return sumarFamiliaVinculada(ruts);
};

// PUT: Validar pago de mensualidad (admin) — también es el paso final del
// pago manual (create + validar en el mismo flujo), así que notificar acá
// cubre ambos casos con un solo cambio.
// Valida de una vez todos los meses de un mismo comprobante (antes Tesorería
// aprobaba mes por mes y la familia recibía un aviso por cada uno). Solo toca
// pagos que siguen pendientes: si otro tesorero ya validó uno, no lo pisa.
// Va antes de PUT /:id para que "validar-lote" no se lea como un id.
const MAX_PAGOS_POR_LOTE = 200;
app.put('/api/pagos-mensualidades/validar-lote', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const estado = String(req.body?.estado_pago || '').toLowerCase();
  const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number))];
  if (!['aprobado', 'rechazado'].includes(estado) || !ids.length || ids.length > MAX_PAGOS_POR_LOTE || !ids.every((id) => Number.isInteger(id) && id > 0)) {
    return res.status(400).json({ error: `Indica los pagos (hasta ${MAX_PAGOS_POR_LOTE}) y si se aprueban o se rechazan.` });
  }
  try {
    const { rows } = await pool.query(
      `UPDATE pagos_mensualidades
       SET estado_pago = $1, fecha_aprobacion = NOW(), updated_at = NOW()
       WHERE id = ANY($2::int[]) AND LOWER(TRIM(estado_pago)) = 'pendiente'
       RETURNING *`,
      [estado, ids]
    );
    res.json({ actualizados: rows.length, pagos: rows });

    try {
      const porDestinatario = new Map();
      for (const pago of rows.filter((p) => !esPagoMigrado(p))) {
        for (const rut of await resolverDestinatariosPago(pago)) {
          if (!porDestinatario.has(rut)) porDestinatario.set(rut, []);
          porDestinatario.get(rut).push(pago);
        }
      }
      await Promise.all([...porDestinatario].map(([rut, pagos]) => crearNotificacionApp({
        rut, tipo: 'pago', ...avisoValidacion(pagos, estado), referenciaTipo: 'pago', referenciaId: pagos[0].id,
      })));
    } catch (notifErr) {
      console.error('[PUT /api/pagos-mensualidades/validar-lote] error notificando:', notifErr.message);
    }
  } catch (err) {
    console.error('[PUT /api/pagos-mensualidades/validar-lote]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/pagos-mensualidades/:id/validar', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { estado_pago } = req.body;
  try {
    const result = await pool.query(
      `UPDATE pagos_mensualidades
       SET estado_pago = $1, fecha_aprobacion = NOW(), updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [estado_pago, req.params.id]
    );
    const pagoActualizado = result.rows[0];
    res.json(pagoActualizado);

    // No debe tumbar la validación si falla — mismo criterio que las
    // notificaciones de citaciones/asistencia.
    try {
      const estadoNormalizado = String(estado_pago || '').toLowerCase();
      if (pagoActualizado && !esPagoMigrado(pagoActualizado) && (estadoNormalizado === 'aprobado' || estadoNormalizado === 'rechazado')) {
        const destinatarios = await resolverDestinatariosPago(pagoActualizado);
        const monto = Number(pagoActualizado.monto_total_pagado || 0);
        const detalle = `${pagoActualizado.concepto_pago || 'Pago'} · ${pagoActualizado.meses_correspondientes || ''} · $${monto.toLocaleString('es-CL')}`.trim();
        const titulo = estadoNormalizado === 'aprobado' ? 'Pago aprobado' : 'Pago rechazado';
        const cuerpo = estadoNormalizado === 'aprobado'
          ? `Se registró y aprobó tu pago: ${detalle}.`
          : `Tu pago fue rechazado: ${detalle}. Revisa el comprobante o contacta a tesorería.`;
        await Promise.all([...destinatarios].map((rut) => crearNotificacionApp({
          rut,
          tipo: 'pago',
          titulo,
          cuerpo,
          referenciaTipo: 'pago',
          referenciaId: pagoActualizado.id,
        })));
      }
    } catch (notifErr) {
      console.error('[PUT /api/pagos-mensualidades/:id/validar] error notificando:', notifErr.message);
    }
  } catch (err) {
    console.error('[PUT /api/pagos-mensualidades/:id/validar]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Obtener pago específico por ID — mismo criterio de pertenencia que la
// lista completa (antes cualquier sesión podía pedir por ID el pago de
// cualquier otra familia, sin comprobar dueño).
app.get('/api/pagos-mensualidades/:id', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT pm.*, j.nombres, j.apellido_paterno
       FROM pagos_mensualidades pm
       LEFT JOIN jugadores j ON pm.rut_jugador = j.rut_jugador
       WHERE pm.id = $1`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Pago no encontrado' });
    }
    const pago = result.rows[0];

    const permisos = await resolverPermisosDeActor(req.actor);
    if (!permisos.validacion_pagos && !permisos.admin_dashboard) {
      if (!permisos.perfil) {
        return res.status(403).json({ error: 'No tienes acceso a este pago.' });
      }
      const [pupilos, cuentaActor] = await Promise.all([
        obtenerPupilosDeActor(req.actor),
        pool.query('SELECT correo FROM cuentas WHERE rut = $1', [req.actor.rut]),
      ]);
      const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
      const correoActor = String(cuentaActor.rows[0]?.correo || '').trim().toLowerCase();
      if (!pagoEsDelActor(pago, req.actor, rutsPupilos, correoActor)) {
        return res.status(403).json({ error: 'No tienes acceso a este pago.' });
      }
    }
    res.json(pago);
  } catch (err) {
    console.error('[GET /api/pagos-mensualidades/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Actualizar pago de mensualidad (edición completa)
// ==========================================
// TARIFAS DE MENSUALIDAD CON HISTORIAL (Tesorería → Tarifas)
// ==========================================
// Cada período rige desde un mes (YYYY-MM). Todas las cuentas autenticadas
// la leen (la familia calcula su propia deuda); solo admin/super admin la
// modifican.
const CLAVES_TARIFA = ['uno', 'hermanos', 'hijoSocio', 'dosHijosSocio'];
const leerConfigTarifas = async () => {
  await asegurarTablaConfiguracion();
  const r = await pool.query("SELECT valor, actualizado_por, updated_at FROM configuracion_sistema WHERE clave = 'tarifas_mensualidad'");
  return r.rows[0] ? { ...r.rows[0].valor, actualizadoPor: r.rows[0].actualizado_por, actualizado: r.rows[0].updated_at } : { historial: null };
};

app.get('/api/configuracion/tarifas', authenticate, async (req, res) => {
  try {
    res.json(await leerConfigTarifas());
  } catch (err) {
    console.error('[GET /api/configuracion/tarifas]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/configuracion/tarifas', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  const entrada = Array.isArray(req.body?.historial) ? req.body.historial : [];
  const historial = entrada.map((t) => ({
    desde: String(t?.desde || '').trim(),
    ...Object.fromEntries(CLAVES_TARIFA.map((k) => [k, Math.round(Number(t?.[k]))])),
    nota: String(t?.nota || '').trim().slice(0, 200),
  }));
  const invalido = historial.find((t) => !/^\d{4}-(0[1-9]|1[0-2])$/.test(t.desde) || CLAVES_TARIFA.some((k) => !Number.isFinite(t[k]) || t[k] < 0 || t[k] > 1000000));
  if (!historial.length || invalido) {
    return res.status(400).json({ error: 'Cada tarifa necesita un mes de inicio (AAAA-MM) y montos válidos.' });
  }
  if (new Set(historial.map((t) => t.desde)).size !== historial.length) {
    return res.status(400).json({ error: 'Hay dos tarifas que empiezan el mismo mes.' });
  }
  historial.sort((a, b) => a.desde.localeCompare(b.desde));
  try {
    await asegurarTablaConfiguracion();
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('tarifas_mensualidad', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [JSON.stringify({ historial }), req.actor?.rut || null]
    );
    res.json(await leerConfigTarifas());
  } catch (err) {
    console.error('[PUT /api/configuracion/tarifas]', err);
    res.status(500).json({ error: err.message });
  }
});

// Valor de la matrícula por año (desde 2027 se cobra en enero a cada
// deportista; los socios no la pagan). Todas las cuentas la leen para
// calcular su deuda; solo admin/super admin (Tesorería) la fija.
const leerConfigMatricula = async () => {
  await asegurarTablaConfiguracion();
  const r = await pool.query("SELECT valor, actualizado_por, updated_at FROM configuracion_sistema WHERE clave = 'matricula_anual'");
  return r.rows[0] ? { valores: r.rows[0].valor?.valores || {}, actualizadoPor: r.rows[0].actualizado_por, actualizado: r.rows[0].updated_at } : { valores: {} };
};

app.get('/api/configuracion/matricula', authenticate, async (req, res) => {
  try {
    res.json(await leerConfigMatricula());
  } catch (err) {
    console.error('[GET /api/configuracion/matricula]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/configuracion/matricula', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  const anio = Number(req.body?.anio);
  const valor = Math.round(Number(req.body?.valor));
  if (!Number.isInteger(anio) || anio < 2027 || anio > 2100 || !Number.isFinite(valor) || valor < 0 || valor > 1000000) {
    return res.status(400).json({ error: 'Indica un año (desde 2027) y un valor de matrícula válido.' });
  }
  try {
    const actual = await leerConfigMatricula();
    const valores = { ...actual.valores, [anio]: valor };
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('matricula_anual', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()`,
      [JSON.stringify({ valores }), req.actor?.rut || null]
    );
    res.json(await leerConfigMatricula());
  } catch (err) {
    console.error('[PUT /api/configuracion/matricula]', err);
    res.status(500).json({ error: err.message });
  }
});

// Informe de pagos para el staff: estados mes a mes de cada deportista, SIN
// montos. Tesorería ya los calcula en su app (mismos números que "Informes");
// al cargarlos los publica aquí y el staff lee solo sus categorías.
const ESTADOS_INFORME = ['pagado', 'condonado', 'debe', 'parcial', 'exento', 'no-aplica', 'en-curso', 'futuro'];
app.put('/api/informe-pagos/estados', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const filas = (Array.isArray(req.body?.filas) ? req.body.filas : []).slice(0, 5000).map((f) => ({
    rut: String(f?.rut || '').slice(0, 20),
    nombre: String(f?.nombre || '').slice(0, 120),
    nombres: String(f?.nombres || '').slice(0, 80),
    apellido: String(f?.apellido || '').slice(0, 80),
    fechaNacimiento: String(f?.fechaNacimiento || '').slice(0, 30),
    rama: String(f?.rama || '').slice(0, 40),
    categoria: String(f?.categoria || '').slice(0, 40),
    beca: Math.max(0, Math.min(100, Number(f?.beca) || 0)),
    estados: (Array.isArray(f?.estados) ? f.estados : []).slice(0, 12).map((e) => (ESTADOS_INFORME.includes(e) ? e : 'no-aplica')),
    mesesDeuda: Math.max(0, Math.min(120, Math.round(Number(f?.mesesDeuda) || 0))),
    mesesAnteriores: Math.max(0, Math.min(120, Math.round(Number(f?.mesesAnteriores) || 0))),
    matricula: Boolean(f?.matricula),
  })).filter((f) => f.rut && f.estados.length === 12);
  try {
    await asegurarTablaConfiguracion();
    const anio = Number(req.body?.anio) || new Date().getFullYear();
    // Sin cambios no se reescribe (la app de Tesorería lo envía en cada recarga).
    await pool.query(
      `INSERT INTO configuracion_sistema (clave, valor, actualizado_por, updated_at) VALUES ('informe_estados_pagos', $1, $2, NOW())
       ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado_por = EXCLUDED.actualizado_por, updated_at = NOW()
       WHERE configuracion_sistema.valor IS DISTINCT FROM EXCLUDED.valor`,
      [JSON.stringify({ anio, filas }), req.actor?.rut || null]
    );
    res.json({ ok: true, filas: filas.length });
  } catch (err) {
    console.error('[PUT /api/informe-pagos/estados]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/informe-pagos/estados', authenticate, async (req, res) => {
  try {
    const rol = normalizarRol(req.actor?.rol);
    const permisos = await resolverPermisosDeActor(req.actor);
    if (!['staff', 'admin', 'super_admin'].includes(rol) && !permisos.validacion_pagos) {
      return res.status(403).json({ error: 'Solo staff y Tesorería ven el informe de pagos.' });
    }
    await asegurarTablaConfiguracion();
    const r = await pool.query("SELECT valor, updated_at FROM configuracion_sistema WHERE clave = 'informe_estados_pagos'");
    const valor = r.rows[0]?.valor || { filas: [] };
    const alcance = await alcanceDeStaff(req.actor);
    res.json({
      anio: valor.anio || null,
      actualizado: r.rows[0]?.updated_at || null,
      filas: (valor.filas || []).filter((f) => enAlcance(alcance, f)),
    });
  } catch (err) {
    console.error('[GET /api/informe-pagos/estados]', err);
    res.status(500).json({ error: err.message });
  }
});

// Borrar un pago (solo admin/super admin, desde la ficha). Pausa la
// importación desde BASE_CCF y reescribe su pestaña de pagos antes de
// soltarla: si no, la importación re-insertaría el pago por su id.
app.delete('/api/pagos-mensualidades/:id', authenticate, requireRole('admin', 'super_admin'), async (req, res) => {
  const id = Number.parseInt(String(req.params.id), 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'Pago no válido.' });
  if (isSheetsSyncRunning) {
    return res.status(409).json({ error: 'Hay una sincronización con Google Sheets en curso. Intenta de nuevo en un minuto.' });
  }
  isSheetsSyncRunning = true;
  try {
    const r = await pool.query('DELETE FROM pagos_mensualidades WHERE id = $1 RETURNING id, rut_jugador, rut_pagos, concepto_pago, meses_correspondientes, monto_total_pagado', [id]);
    if (!r.rows.length) return res.status(404).json({ error: 'Pago no encontrado.' });
    sheetsSyncManager.enqueueTable('pagos_mensualidades');
    await sheetsSyncManager.flush().catch((e) => console.error('[DELETE pago] flush Sheets:', e.message));
    console.log(`[DELETE pago] #${id} borrado por ${req.actor?.rut}`);
    return res.json({ ok: true, borrado: r.rows[0] });
  } catch (err) {
    console.error('[DELETE /api/pagos-mensualidades/:id]', err);
    return res.status(500).json({ error: err.message });
  } finally {
    isSheetsSyncRunning = false;
  }
});

app.put('/api/pagos-mensualidades/:id', authenticate, requireAnyModule('validacion_pagos', 'admin_dashboard'), async (req, res) => {
  const {
    rut_jugador,
    rut_pagos,
    correo_apoderado,
    concepto_pago,
    cantidad_meses_pagados,
    meses_correspondientes,
    monto_total_pagado,
    comprobante_url,
    notas_tesoreria,
  } = req.body;
  try {
    const anterior = await pool.query('SELECT notas_tesoreria FROM pagos_mensualidades WHERE id = $1', [req.params.id]);
    const result = await pool.query(
      `UPDATE pagos_mensualidades
       SET rut_jugador = $1, rut_pagos = $2, correo_apoderado = $3, concepto_pago = $4, cantidad_meses_pagados = $5,
           meses_correspondientes = $6, monto_total_pagado = $7, comprobante_url = $8, notas_tesoreria = $9, updated_at = NOW()
       WHERE id = $10
       RETURNING *`,
      [
        // Mismo motivo que en POST /api/pagos-mensualidades: rut_jugador
        // tiene FK a jugadores, '' la viola (NULL sí está permitido).
        String(rut_jugador || '').trim() || null,
        rut_pagos,
        correo_apoderado,
        concepto_pago,
        cantidad_meses_pagados,
        meses_correspondientes,
        monto_total_pagado,
        comprobante_url,
        conservarMarcaMigrado(anterior.rows[0]?.notas_tesoreria, notas_tesoreria),
        req.params.id
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Pago no encontrado' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/pagos-mensualidades/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: jugadores con beca activa (%>0) y si ya tienen revisión del mes
// pedido — el admin/superadmin designado confirma mes a mes que la beca
// sigue vigente (ver tabla beca_revisiones).
app.get('/api/beca-revisiones', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const mes = String(req.query.mes || '').trim();
  if (!/^\d{4}-\d{2}$/.test(mes)) {
    return res.status(400).json({ error: 'Falta el parámetro mes en formato YYYY-MM.' });
  }
  try {
    const becados = await pool.query(
      `SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria, beca
       FROM jugadores
       WHERE beca IS NOT NULL AND beca > 0 AND (estado IS NULL OR UPPER(estado) <> 'BAJA')
       ORDER BY nombres ASC`
    );
    const revisiones = await pool.query(
      `SELECT rut_jugador, porcentaje, revisado_por, revisado_en FROM beca_revisiones WHERE mes = $1`,
      [mes]
    );
    const revisionesPorRut = new Map(revisiones.rows.map((r) => [String(r.rut_jugador).trim(), r]));

    const resultado = becados.rows.map((j) => ({
      ...j,
      revision_mes_actual: revisionesPorRut.get(String(j.rut_jugador).trim()) || null,
    }));
    res.json(resultado);
  } catch (err) {
    console.error('[GET /api/beca-revisiones]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: confirma (o actualiza) la revisión mensual de una beca. Si el
// porcentaje cambió respecto al de jugadores.beca, también lo actualiza ahí
// (ej. se le bajó o retiró la beca al revisarla).
app.post('/api/beca-revisiones', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { rut_jugador, mes, porcentaje } = req.body;
  if (!String(rut_jugador || '').trim() || !/^\d{4}-\d{2}$/.test(String(mes || ''))) {
    return res.status(400).json({ error: 'Faltan rut_jugador o mes (formato YYYY-MM) válidos.' });
  }
  const porcentajeNum = Number(porcentaje);
  if (!Number.isFinite(porcentajeNum) || porcentajeNum < 0 || porcentajeNum > 100) {
    return res.status(400).json({ error: 'El porcentaje debe estar entre 0 y 100.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const revision = await client.query(
      `INSERT INTO beca_revisiones (rut_jugador, mes, porcentaje, revisado_por, revisado_en)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (rut_jugador, mes) DO UPDATE
         SET porcentaje = EXCLUDED.porcentaje, revisado_por = EXCLUDED.revisado_por, revisado_en = NOW()
       RETURNING *`,
      [rut_jugador, mes, porcentajeNum, req.actor?.rut || null]
    );
    await client.query('UPDATE jugadores SET beca = $1 WHERE rut_jugador = $2', [porcentajeNum, rut_jugador]);
    await client.query('COMMIT');
    res.status(201).json(revision.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/beca-revisiones]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET: lista completa de becados (beca > 0 hoy), con vigencia y estado
// calculado — reemplaza tener que adivinar "¿esto sigue corriendo?" mirando
// solo el %. DIAS_ALERTA_VENCIMIENTO = ventana en la que una beca con fecha
// de fin ya pasa a marcarse "por_vencer" en vez de "vigente".
const DIAS_ALERTA_VENCIMIENTO_BECA = 15;
const calcularEstadoBeca = (fechaFin) => {
  if (!fechaFin) return 'vigente';
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const fin = new Date(fechaFin);
  fin.setHours(0, 0, 0, 0);
  const diasRestantes = Math.round((fin.getTime() - hoy.getTime()) / (1000 * 60 * 60 * 24));
  if (diasRestantes < 0) return 'vencida';
  if (diasRestantes <= DIAS_ALERTA_VENCIMIENTO_BECA) return 'por_vencer';
  return 'vigente';
};

app.get('/api/becas', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  try {
    const becados = await pool.query(
      `SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria,
              beca, beca_fecha_inicio, beca_fecha_fin, beca_motivo, correo_apoderado
       FROM jugadores
       WHERE beca IS NOT NULL AND beca > 0 AND (estado IS NULL OR UPPER(estado) <> 'BAJA')
       ORDER BY nombres ASC`
    );
    const resultado = becados.rows.map((j) => ({
      ...j,
      estado_beca: calcularEstadoBeca(j.beca_fecha_fin),
    }));
    res.json(resultado);
  } catch (err) {
    console.error('[GET /api/becas]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: historial completo de ajustes de beca de UN jugador.
app.get('/api/becas/historial/:rut', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  try {
    const historial = await pool.query(
      `SELECT * FROM beca_historial WHERE rut_jugador = $1 ORDER BY creado_en DESC`,
      [req.params.rut]
    );
    res.json(historial.rows);
  } catch (err) {
    console.error('[GET /api/becas/historial/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: otorga o ajusta la beca de un jugador — deja una fila permanente en
// beca_historial (auditoría real, no se sobreescribe) Y actualiza el estado
// "actual" en jugadores para que el resto de la app (calcularCuotaFinal,
// morosos, etc.) siga leyendo un solo campo simple. fecha_fin es opcional
// (beca indefinida); fecha_inicio es obligatoria — el club pidió que TODO
// ajuste de beca quede con período explícito, no solo un % suelto.
app.post('/api/becas', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { rut_jugador, porcentaje, motivo, fecha_inicio, fecha_fin } = req.body;
  if (!String(rut_jugador || '').trim()) {
    return res.status(400).json({ error: 'Falta rut_jugador.' });
  }
  const porcentajeNum = Number(porcentaje);
  if (!Number.isFinite(porcentajeNum) || porcentajeNum < 0 || porcentajeNum > 100) {
    return res.status(400).json({ error: 'El porcentaje debe estar entre 0 y 100.' });
  }
  if (!fecha_inicio) {
    return res.status(400).json({ error: 'Falta la fecha de inicio de la beca.' });
  }
  if (fecha_fin && new Date(fecha_fin) < new Date(fecha_inicio)) {
    return res.status(400).json({ error: 'La fecha de término no puede ser anterior a la de inicio.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const historial = await client.query(
      `INSERT INTO beca_historial (rut_jugador, porcentaje, motivo, fecha_inicio, fecha_fin, creado_por)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [rut_jugador, porcentajeNum, motivo || null, fecha_inicio, fecha_fin || null, req.actor?.rut || null]
    );
    const jugadorActualizado = await client.query(
      `UPDATE jugadores
       SET beca = $1, beca_fecha_inicio = $2, beca_fecha_fin = $3, beca_motivo = $4, updated_at = NOW()
       WHERE rut_jugador = $5
       RETURNING rut_jugador, nombres, apellido_paterno, beca, beca_fecha_inicio, beca_fecha_fin, beca_motivo`,
      [porcentajeNum, fecha_inicio, fecha_fin || null, motivo || null, rut_jugador]
    );
    if (jugadorActualizado.rows.length === 0) {
      throw new Error(`No existe ningún jugador con rut ${rut_jugador}.`);
    }
    await client.query('COMMIT');
    // El middleware genérico de auto-export (ver getTableFromApiRequest) ya
    // encola 'jugadores' para este recurso — beca_historial se encola a mano
    // porque una sola fila de RESOURCE_TABLE_MAP no puede cubrir las dos
    // tablas que este endpoint toca en la misma transacción.
    sheetsSyncManager.enqueueTable('beca_historial');
    res.status(201).json({
      historial: historial.rows[0],
      jugador: { ...jugadorActualizado.rows[0], estado_beca: calcularEstadoBeca(jugadorActualizado.rows[0].beca_fecha_fin) },
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/becas]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==========================================
// 11. ENDPOINTS: CONVOCATORIAS/CITACIONES (FASE 1)
// ==========================================

// GET: Todas las convocatorias
app.get('/api/convocatorias', authenticate, requireModule('citaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM convocatorias ORDER BY dia_partido DESC, hora_citacion ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/convocatorias]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear convocatoria
app.post('/api/convocatorias', authenticate, requireModule('citaciones'), async (req, res) => {
  const { rama, categoria, competencia, dia_partido, hora_citacion, hora_partido, lugar, entrenador } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO convocatorias 
       (rama, categoria, competencia, dia_partido, hora_citacion, hora_partido, lugar, entrenador, estado)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'activa')
       RETURNING *`,
      [rama, categoria, competencia, dia_partido, hora_citacion, hora_partido, lugar, entrenador]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/convocatorias]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 11B. ENDPOINTS: CITACIONES (persistencia real + RSVP + notificaciones)
// ==========================================

// pg devuelve las columnas DATE como objetos Date; interpolarlas directo en un
// template literal cae en Date.toString() (verboso, con huso horario). Esto
// las deja en YYYY-MM-DD para el cuerpo de la notificación.
const formatearFechaCitacion = (valor) => {
  if (!valor) return 'por confirmar';
  const fecha = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(fecha.getTime())) return String(valor);
  return fecha.toISOString().slice(0, 10);
};

const avisarComprobanteATesoreria = async (actor, pago) => {
  try {
    const quien = (await pool.query('SELECT nombres, apellido_paterno FROM cuentas WHERE id = $1', [actor?.id])).rows[0];
    const nombre = `${quien?.nombres || ''} ${quien?.apellido_paterno || ''}`.trim() || actor?.rut || 'Una familia';
    const admins = (await pool.query(
      `SELECT rut FROM cuentas
       WHERE LOWER(COALESCE(rol, '')) IN ('admin', 'super_admin', 'superadmin')
         AND LOWER(COALESCE(estado, 'activo')) NOT IN ('inactivo', 'baja')`
    )).rows;
    for (const { rut } of admins) {
      const reciente = await pool.query(
        `SELECT 1 FROM notificaciones_app
         WHERE rut_destinatario = $1 AND tipo = 'pago' AND referencia_tipo = 'comprobante'
           AND titulo = $2 AND creado_en > NOW() - INTERVAL '15 minutes' LIMIT 1`,
        [rut, `Comprobante de ${nombre}`]
      );
      if (reciente.rows.length) continue;
      await crearNotificacionApp({
        rut,
        tipo: 'pago',
        titulo: `Comprobante de ${nombre}`,
        cuerpo: `Subió un comprobante (${pago?.concepto_pago || 'Mensualidad'}, ${pago?.meses_correspondientes || ''}). Revísalo en Tesorería → Validar pagos.`,
        referenciaTipo: 'comprobante',
        referenciaId: pago?.id || null,
      });
    }
  } catch (error) {
    console.error('[AVISO-COMPROBANTE]', error.message);
  }
};

// Staff con categorías asignadas (cuentas.categorias_asignadas, [] = todas):
// solo puede pasar lista, citar y evaluar a deportistas de esas categorías.
// Antes el filtro era solo de pantalla y la API aceptaba cualquier RUT.
// Categorías del staff en minúsculas; [] = sin restricción (o no es staff).
// Alcance del staff: categorías y ramas en minúsculas; [] = sin restricción.
// Un deportista entra si su categoría Y su rama están dentro.
// Pares "RAMA|CATEGORÍA" (ver lib/alcanceStaff.js).
const alcanceDeStaff = async (actor) => {
  if (normalizarRol(actor?.rol) !== 'staff' || !actor?.id) return leerAlcance({});
  const cuenta = (await pool.query('SELECT categorias_asignadas, ramas_asignadas FROM cuentas WHERE id = $1', [actor.id])).rows[0];
  return leerAlcance(cuenta || {});
};
// Solo las categorías (sin rama): filtro grueso para Academia y el ranking.
const categoriasDeStaff = async (actor) => (await alcanceDeStaff(actor)).categorias;

const rutsFueraDeCategoriasStaff = async (actor, ruts) => {
  const alcance = await alcanceDeStaff(actor);
  const lista = [...new Set((ruts || []).map((r) => normalizarRutParaComparar(r)).filter(Boolean))];
  if (sinRestriccion(alcance) || !lista.length) return [];
  const result = await pool.query(
    `SELECT rut_jugador, nombres, apellido_paterno, rama, categoria FROM jugadores
     WHERE REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = ANY($1)`,
    [lista]
  );
  return result.rows.filter((j) => !enAlcance(alcance, j));
};

// Middleware: extraerRuts(req) devuelve los RUT de deportistas que toca la acción.
const soloCategoriasDelStaff = (extraerRuts) => async (req, res, next) => {
  try {
    const fuera = await rutsFueraDeCategoriasStaff(req.actor, await extraerRuts(req));
    if (!fuera.length) return next();
    const nombres = fuera.map((j) => `${j.nombres || ''} ${j.apellido_paterno || ''}`.trim() || j.rut_jugador).join(', ');
    return res.status(403).json({ error: `Fuera de tus categorías asignadas: ${nombres}.` });
  } catch (err) {
    console.error('[soloCategoriasDelStaff]', err);
    return res.status(500).json({ error: 'No se pudieron verificar tus categorías.' });
  }
};

// Crea una fila de notificación in-app para un RUT destinatario. No lanza:
// una notificación fallida no debe tumbar la creación/RSVP de la citación.
const crearNotificacionApp = async ({ rut, tipo, titulo, cuerpo, referenciaTipo, referenciaId }) => {
  const rutLimpio = String(rut || '').trim();
  if (!rutLimpio) return;
  try {
    await pool.query(
      `INSERT INTO notificaciones_app (rut_destinatario, tipo, titulo, cuerpo, referencia_tipo, referencia_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [rutLimpio, tipo, titulo, cuerpo, referenciaTipo, referenciaId]
    );
  } catch (err) {
    console.error('❌ Error creando notificación in-app:', err.message);
    return;
  }
  // Además, aviso nativo en los teléfonos donde la persona activó las
  // notificaciones. Sin await: un push lento no debe frenar a quien la creó.
  void enviarPushARut(rutLimpio, { titulo, cuerpo, tipo });
};

// ==========================================
// NOTIFICACIONES NATIVAS (Web Push)
// ==========================================
// Las claves VAPID se generan solas la primera vez y quedan en
// configuracion_sistema: no hay que configurar variables de entorno.
let vapidListo = null;
const obtenerVapid = () => {
  vapidListo = vapidListo || (async () => {
    await asegurarTablaConfiguracion();
    let fila = (await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'webpush_vapid'")).rows[0];
    if (!fila?.valor?.publicKey) {
      const claves = webpush.generateVAPIDKeys();
      await pool.query(
        `INSERT INTO configuracion_sistema (clave, valor, updated_at) VALUES ('webpush_vapid', $1, NOW())
         ON CONFLICT (clave) DO NOTHING`,
        [JSON.stringify(claves)]
      );
      fila = (await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'webpush_vapid'")).rows[0];
    }
    const { publicKey, privateKey } = fila.valor;
    webpush.setVapidDetails(`mailto:${process.env.PUSH_CONTACTO || 'cdculturafisica702@gmail.com'}`, publicKey, privateKey);
    return { publicKey };
  })().catch((e) => { vapidListo = null; throw e; });
  return vapidListo;
};

// Reacciones del Muro: una por persona y publicación (la clave primaria lo
// garantiza aunque se hagan muchos clics). La columna comunicaciones.reacciones
// quedó en desuso: la app nunca la guardaba.
const ensureComunicacionReaccionesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS comunicacion_reacciones (
      comunicacion_id INT NOT NULL REFERENCES comunicaciones(id) ON DELETE CASCADE,
      rut_norm VARCHAR(20) NOT NULL,
      tipo VARCHAR(20) NOT NULL,
      creado_en TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (comunicacion_id, rut_norm)
    )
  `);
};

const ensurePushSuscripcionesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_suscripciones (
      id SERIAL PRIMARY KEY,
      rut_norm VARCHAR(20) NOT NULL,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      creado_en TIMESTAMP DEFAULT NOW(),
      ultimo_envio TIMESTAMP
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_push_suscripciones_rut ON push_suscripciones (rut_norm)');
};

// Adónde abre el aviso al tocarlo: las citaciones van al Muro (ahí aparece la
// ventana para confirmar); el resto abre la app.
const urlDePush = (tipo = '') => (String(tipo).startsWith('citacion') ? '/?abrir=citaciones' : '/');

const enviarPushARut = async (rut, { titulo, cuerpo, tipo }) => {
  try {
    const rutNorm = normalizarRutParaComparar(rut);
    const { rows } = await pool.query('SELECT id, endpoint, p256dh, auth FROM push_suscripciones WHERE rut_norm = $1', [rutNorm]);
    if (!rows.length) return;
    await obtenerVapid();
    const payload = JSON.stringify({ titulo, cuerpo, url: urlDePush(tipo), tag: tipo || 'ccf' });
    await Promise.all(rows.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24 });
        await pool.query('UPDATE push_suscripciones SET ultimo_envio = NOW() WHERE id = $1', [s.id]);
      } catch (err) {
        // 404/410: el teléfono anuló el permiso o desinstaló la app.
        if ([404, 410].includes(err.statusCode)) await pool.query('DELETE FROM push_suscripciones WHERE id = $1', [s.id]);
        else console.error('[push]', err.statusCode || '', err.message);
      }
    }));
  } catch (err) {
    console.error('[enviarPushARut]', err.message);
  }
};

app.get('/api/push/clave-publica', async (_req, res) => {
  try {
    res.json(await obtenerVapid());
  } catch (err) {
    console.error('[GET /api/push/clave-publica]', err);
    res.status(500).json({ error: 'Notificaciones no disponibles.' });
  }
});

app.post('/api/push/suscribir', authenticate, async (req, res) => {
  const sub = req.body?.suscripcion || {};
  const endpoint = String(sub.endpoint || '');
  const p256dh = String(sub.keys?.p256dh || '');
  const auth = String(sub.keys?.auth || '');
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth) {
    return res.status(400).json({ error: 'Suscripción inválida.' });
  }
  try {
    await pool.query(
      `INSERT INTO push_suscripciones (rut_norm, endpoint, p256dh, auth) VALUES ($1, $2, $3, $4)
       ON CONFLICT (endpoint) DO UPDATE SET rut_norm = EXCLUDED.rut_norm, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth`,
      [normalizarRutParaComparar(req.actor.rut), endpoint, p256dh.slice(0, 200), auth.slice(0, 100)]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[POST /api/push/suscribir]', err);
    res.status(500).json({ error: 'No se pudo activar las notificaciones.' });
  }
});

app.delete('/api/push/suscribir', authenticate, async (req, res) => {
  try {
    await pool.query('DELETE FROM push_suscripciones WHERE endpoint = $1 AND rut_norm = $2', [String(req.body?.endpoint || ''), normalizarRutParaComparar(req.actor.rut)]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Resuelve los RUT a notificar por cada convocado: el apoderado registrado
// (por rut_apoderado, con correo_apoderado como respaldo) y la cuenta propia
// del jugador si inició sesión alguna vez con su propio RUT.
// Suma a los destinatarios las otras cuentas de su familia vinculada
// (cuentas.grupo_familiar, ej. padre y madre): ambos deben recibir el aviso.
const sumarFamiliaVinculada = async (ruts) => {
  if (!ruts.size) return ruts;
  const { rows } = await pool.query(
    `SELECT rut FROM cuentas
     WHERE NULLIF(TRIM(grupo_familiar), '') IS NOT NULL
       AND TRIM(grupo_familiar) IN (SELECT TRIM(grupo_familiar) FROM cuentas WHERE ${RUT_SQL('rut')} = ANY($1))`,
    [[...ruts]]
  );
  rows.forEach((r) => { if (r.rut) ruts.add(normalizarRutParaComparar(r.rut)); });
  return ruts;
};

const resolverDestinatariosCitacion = async (convocados) => {
  const ruts = new Set();
  for (const conv of convocados) {
    const rutJugador = String(conv.rut_jugador || '').trim();
    if (!rutJugador) continue;

    const jugadorRow = await pool.query(
      'SELECT rut_apoderado, correo_apoderado FROM jugadores WHERE rut_jugador = $1',
      [rutJugador]
    );
    const rutApoderado = String(jugadorRow.rows[0]?.rut_apoderado || '').trim();
    const correoApoderado = String(jugadorRow.rows[0]?.correo_apoderado || conv.correo_apoderado || '').trim();

    // RUT y correo pueden ser de apoderados distintos (padre y madre): ambos reciben.
    if (rutApoderado) ruts.add(normalizarRutParaComparar(rutApoderado));
    if (correoApoderado) {
      const cuentaPorCorreo = await pool.query('SELECT rut FROM cuentas WHERE LOWER(correo) = LOWER($1)', [correoApoderado]);
      if (cuentaPorCorreo.rows[0]?.rut) ruts.add(normalizarRutParaComparar(cuentaPorCorreo.rows[0].rut));
    }

    const cuentaJugador = await pool.query(
      "SELECT rut FROM cuentas WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = $1",
      [normalizarRutParaComparar(rutJugador)]
    );
    if (cuentaJugador.rows[0]?.rut) ruts.add(normalizarRutParaComparar(cuentaJugador.rows[0].rut));
  }
  return sumarFamiliaVinculada(ruts);
};

// Destinatarios de un evento de RSVP (confirmación/rechazo, manual o
// automático por vencimiento de plazo): el responsable de la citación
// (quien la creó) más toda cuenta admin/super_admin, para que el club
// siempre se entere aunque no haya sido ese admin quien la creó.
const resolverDestinatariosRSVP = async (responsableRut) => {
  const ruts = new Set();
  if (responsableRut) ruts.add(normalizarRutParaComparar(responsableRut));
  const admins = await pool.query("SELECT rut FROM cuentas WHERE LOWER(rol) IN ('admin', 'super_admin', 'superadmin')");
  admins.rows.forEach((row) => { if (row.rut) ruts.add(normalizarRutParaComparar(row.rut)); });
  return ruts;
};

// citacion_convocados ya guardaba estado_excepcion='solicitada' al convocar
// a un moroso (columna que existía desde antes), pero nadie se enteraba: no
// se avisaba a admin/super_admin ni había forma de resolverlo, así que
// quedaba en 'solicitada' para siempre sin bloquear ni aprobar nada de
// verdad. Esto notifica esa solicitud pendiente; el endpoint
// POST /api/citaciones/:id/convocados/:rut/resolver-excepcion (admin/super_admin
// only) es lo que ahora sí puede resolverla.
const notificarExcepcionMorosidadPendiente = async (morosos, citacion, responsableNombre) => {
  if (!Array.isArray(morosos) || morosos.length === 0) return;
  try {
    const adminsRes = await pool.query("SELECT rut FROM cuentas WHERE LOWER(rol) IN ('admin', 'super_admin', 'superadmin')");
    if (adminsRes.rows.length === 0) return;
    const nombresMorosos = morosos.map((m) => m.nombre || m.rut_jugador).filter(Boolean).join(', ');
    const titulo = `Autorización pendiente: ${morosos.length} deportista${morosos.length > 1 ? 's' : ''} con deuda`;
    const cuerpo = `${responsableNombre || 'Un integrante del staff'} citó a ${nombresMorosos} (mensualidad pendiente) para ${citacion.tipo_competencia || ''} ${citacion.competencia_nombre} vs ${citacion.rival_nombre}. Requiere tu autorización.`.trim();
    await Promise.all(adminsRes.rows.map((row) => crearNotificacionApp({
      rut: row.rut, tipo: 'citacion_excepcion_pendiente', titulo, cuerpo, referenciaTipo: 'citacion', referenciaId: citacion.id,
    })));
  } catch (err) {
    console.error('[notificarExcepcionMorosidadPendiente]', err.message);
  }
};

// Barrido idempotente: cualquier convocado 'pendiente' cuya citación ya pasó
// su hora_maxima_confirmacion se marca 'no' automáticamente (sin
// justificación, respondido_automaticamente=true). Se puede correr tantas
// veces como se quiera: una segunda corrida no vuelve a tocar filas que ya
// dejaron de estar 'pendiente'. Se llama desde un cron (cada 5 min) y además
// al inicio de los GET de citaciones, para que la vista se vea correcta al
// instante aunque el cron no haya corrido todavía.
// La hora máxima llega del formulario como hora de Chile ("AAAA-MM-DDTHH:MM").
const ahoraChileISO = () => new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Santiago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
}).format(new Date()).replace(' ', 'T');

const barrerCitacionesVencidas = async () => {
  const result = await pool.query(`
    UPDATE citacion_convocados cc
    SET respuesta = 'no', respondido_automaticamente = true, actualizado_en = NOW()
    FROM citaciones c
    WHERE cc.citacion_id = c.id
      AND cc.respuesta = 'pendiente'
      AND COALESCE(cc.rol_convocatoria, 'titular') = 'titular'
      AND c.hora_maxima_confirmacion IS NOT NULL
      AND c.hora_maxima_confirmacion <= (NOW() AT TIME ZONE 'America/Santiago')
    RETURNING cc.id, cc.citacion_id, cc.nombre, c.responsable_rut, c.tipo_competencia, c.competencia_nombre, c.rival_nombre, c.dia_citacion
  `);
  if (result.rows.length === 0) return;

  const porCitacion = new Map();
  result.rows.forEach((row) => {
    const lista = porCitacion.get(row.citacion_id) || [];
    lista.push(row);
    porCitacion.set(row.citacion_id, lista);
  });

  for (const [citacionId, filas] of porCitacion) {
    const info = filas[0];
    const destinatarios = await resolverDestinatariosRSVP(info.responsable_rut);
    const titulo = `Plazo vencido: ${filas.length} sin responder`;
    const cuerpo = `${filas.length} deportista(s) fueron marcados automáticamente como "no asiste" por no responder antes del plazo — ${info.tipo_competencia || ''} ${info.competencia_nombre || ''} vs ${info.rival_nombre || ''} (${formatearFechaCitacion(info.dia_citacion)}).`;
    await Promise.all([...destinatarios].map((rut) => crearNotificacionApp({
      rut, tipo: 'citacion_rsvp_automatico', titulo, cuerpo, referenciaTipo: 'citacion', referenciaId: citacionId,
    })));
  }
};

// Trae los RUT de los pupilos del actor (apoderado) o el propio RUT si el
// actor es un jugador con cuenta propia, junto a su rama/categoría — base
// para filtrar qué citaciones puede ver un usuario no administrativo.
// Además de rut_apoderado/rut_jugador, hace fallback por correo_apoderado:
// mismo criterio que ya usa el frontend (pupilosDisponibles en App.jsx) y
// resolverDestinatariosCitacion, porque no todo jugador tiene rut_apoderado
// completo (el backfill de esa columna no cubre el 100% de los casos) —
// sin este fallback, un apoderado que solo calza por correo vería CERO
// pupilos en vez de los suyos al filtrar por rol.
const obtenerPupilosDeActor = async (actor) => {
  const rutActor = normalizarRutParaComparar(actor.rut);
  const cuentaActor = await pool.query('SELECT correo FROM cuentas WHERE rut = $1', [actor.rut]);
  const correoActor = String(cuentaActor.rows[0]?.correo || '').trim().toLowerCase();

  // Familia vinculada (cuentas.grupo_familiar, ej. ambos padres): los
  // pupilos de la otra cuenta también son suyos.
  const familia = await pool.query(
    `SELECT rut, correo FROM cuentas
     WHERE NULLIF(TRIM(grupo_familiar), '') IS NOT NULL
       AND TRIM(grupo_familiar) = (SELECT TRIM(grupo_familiar) FROM cuentas WHERE rut = $1 LIMIT 1)`,
    [actor.rut]
  );
  const ruts = [rutActor, ...familia.rows.map((c) => normalizarRutParaComparar(c.rut))].filter(Boolean);
  const correos = [correoActor, ...familia.rows.map((c) => String(c.correo || '').trim().toLowerCase())].filter(Boolean);

  const result = await pool.query(
    `SELECT rut_jugador, rama, categoria FROM jugadores
     WHERE REPLACE(REPLACE(UPPER(rut_apoderado), '.', ''), '-', '') = ANY($1)
        OR REPLACE(REPLACE(UPPER(rut_jugador), '.', ''), '-', '') = $2
        OR LOWER(TRIM(correo_apoderado)) = ANY($3)`,
    [ruts, rutActor, correos]
  );
  return result.rows;
};

// Roles cuyo acceso a /api/jugadores debe quedar acotado a sus propios
// pupilos (mismo criterio que esJugadorAutenticado/esPerfilFamiliar en
// App.jsx). Cualquier otro rol (staff, admin, super_admin, etc.) mantiene el
// comportamiento actual sin cambios. 'mesa' (solo módulo scoreboard_live) y
// 'visita' (solo comunicaciones/jugador propio/mesa_publica) recibían el
// roster COMPLETO sin filtrar — incluyendo tipo_sangre, alergias y RUT de
// todos los deportistas, muchos menores de edad — pese a no tener ningún
// módulo que justifique ver el roster ajeno. Ninguno de los dos necesita
// esta lista para su función real (scoreboard/marcador en vivo, o su propia
// ficha), así que quedan acotados igual que jugador/apoderado/socio.
const ROLES_JUGADORES_ACOTADOS = ['jugador', 'apoderado', 'socio', 'socio_apoderado', 'socio-apoderado', 'directiva', 'mesa', 'visita'];

// Módulos de gestión deportiva que trabajan sobre TODO el plantel. Si el
// superadmin le habilita uno a un perfil familiar (excepción por usuario),
// esa cuenta deja de estar acotada a sus pupilos: antes un apoderado con
// "Pasar lista" solo veía a su propio hijo en la nómina.
const MODULOS_PLANTEL_COMPLETO = ['asistencia_staff', 'evaluacion_staff', 'citaciones', 'admin_dashboard', 'invitados', 'reportes'];
const tienePlantelCompleto = async (actor) => {
  if (!ROLES_JUGADORES_ACOTADOS.includes(normalizarRol(actor?.rol))) return true;
  const permisos = await resolverPermisosDeActor(actor);
  return MODULOS_PLANTEL_COMPLETO.some((modulo) => permisos[modulo]);
};

// true si el actor puede ver/actuar sobre ese deportista: cualquier rol no
// acotado (staff/admin/...), o un rol acotado cuyo pupilo (o él mismo) es ese RUT.
const actorPuedeVerJugador = async (actor, rutJugador) => {
  if (await tienePlantelCompleto(actor)) return true;
  const objetivo = normalizarRutParaComparar(rutJugador);
  if (!objetivo) return false;
  const pupilos = await obtenerPupilosDeActor(actor);
  return pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === objetivo);
};

// Antes también hacía visible una citación a CUALQUIER apoderado/jugador de
// la misma rama/categoría, aunque su pupilo no estuviera convocado — y como
// cargarCitacionConConvocados siempre devuelve el arreglo COMPLETO de
// convocados (nombres, respuesta, morosidad de cada uno), esa familia veía
// la nómina entera de otras/os deportistas que no eran su hija/o. Ahora la
// nómina llega única y exclusivamente a quien fue efectivamente convocado
// (o a quien también esté convocado en esa misma citación, como corresponde
// a un roster compartido de un mismo evento).
const citacionEsVisibleParaPupilos = (citacion, pupilos) => {
  const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
  return (citacion.convocados || []).some((c) => rutsPupilos.has(normalizarRutParaComparar(c.rut_jugador)));
};

// Mismo criterio que ya usaba el frontend para materiales (AcademiaPanel.jsx
// materialesVisibles): rama 'General' o sin categorias_objetivo = visible
// para toda la rama del pupilo; con categorias_objetivo, el pupilo debe
// calzar. Se usa para dar filtrado real en el servidor a pizarras y quiz,
// que antes no filtraban nada.
const academiaContenidoEsVisibleParaPupilos = (contenido, pupilos) => {
  const ramaContenido = String(contenido.rama || 'General').toLowerCase();
  const categoriasObjetivo = Array.isArray(contenido.categorias_objetivo)
    ? contenido.categorias_objetivo.map((c) => String(c).toLowerCase())
    : [];
  return pupilos.some((p) => {
    const ramaCoincide = ramaContenido === 'general' || ramaContenido === String(p.rama || '').toLowerCase();
    if (!ramaCoincide) return false;
    if (categoriasObjetivo.length === 0) return true;
    return categoriasObjetivo.includes(String(p.categoria || '').toLowerCase());
  });
};

// Lista explícita de columnas de "citaciones" (en vez de SELECT/RETURNING *)
// para poder castear hora_maxima_confirmacion con to_char: es un TIMESTAMP
// sin timezone que pg parsearía a un JS Date interpretándolo con el timezone
// del PROCESO NODE (no el de la sesión de Postgres) — verificado que en un
// host con timezone distinta a Chile eso desfasa la hora al serializar a
// JSON. to_char devuelve el valor guardado tal cual, sin conversión alguna.
const CITACION_COLUMNAS_SQL = `
  id, tipo_competencia, competencia_nombre, competencia_logo_url,
  dia_citacion, hora_citacion, hora_presentacion,
  rival_nombre, rival_logo_url, rama, categoria_base, categorias_apoyo,
  responsable_nombre, responsable_rut, responsable_correo, responsable_rol,
  estado, creado_en, updated_at, lugar_nombre, lugar_direccion, mensaje_adicional, token_publico,
  to_char(hora_maxima_confirmacion, 'YYYY-MM-DD"T"HH24:MI') AS hora_maxima_confirmacion
`;

// Convocados con lo que necesita cada vista: rut_apoderado (autoriza el
// RSVP), autogestionado (el propio deportista puede responder solo si el club
// lo marcó autogestionable) y, para quien gestiona la citación, nombre y
// teléfono del apoderado para avisar por WhatsApp.
const CONVOCADOS_SELECT_SQL = `
  SELECT cc.*, j.rut_apoderado, j.fecha_nacimiento,
         -- Nómina con primer nombre y primer apellido (también en citaciones ya
         -- creadas, que guardaron el nombre completo). Reemplaza cc.nombre: en
         -- node-pg la última columna con el mismo nombre gana.
         COALESCE(NULLIF(TRIM(CONCAT(split_part(TRIM(j.nombres), ' ', 1), ' ', TRIM(j.apellido_paterno))), ''), cc.nombre) AS nombre,
         COALESCE((ca.permisos_override->>'perfil') = 'true', false) AS autogestionado,
         NULLIF(TRIM(CONCAT(ap.nombres, ' ', ap.apellido_paterno)), '') AS apoderado_nombre,
         COALESCE(NULLIF(TRIM(ap.telefono), ''), NULLIF(TRIM(j.num_emergencia), '')) AS apoderado_telefono
  FROM citacion_convocados cc
  LEFT JOIN jugadores j ON j.rut_jugador = cc.rut_jugador
  LEFT JOIN LATERAL (
    SELECT permisos_override FROM cuentas
    WHERE REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(REPLACE(UPPER(cc.rut_jugador), '.', ''), '-', '')
    LIMIT 1
  ) ca ON true
  LEFT JOIN LATERAL (
    SELECT nombres, apellido_paterno, telefono FROM cuentas
    WHERE j.rut_apoderado IS NOT NULL
      AND REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') = REPLACE(REPLACE(UPPER(j.rut_apoderado), '.', ''), '-', '')
    LIMIT 1
  ) ap ON true`;

// Las familias no reciben enlaces ni teléfonos de otros apoderados.
const CAMPOS_CONVOCADO_SOLO_GESTION = ['token_respuesta', 'apoderado_telefono', 'apoderado_nombre'];
const citacionParaFamilia = ({ token_publico: _enlace, ...citacion }) => ({
  ...citacion,
  convocados: (citacion.convocados || []).map((c) => {
    const limpio = { ...c };
    CAMPOS_CONVOCADO_SOLO_GESTION.forEach((campo) => { delete limpio[campo]; });
    return limpio;
  }),
});

const cargarCitacionConConvocados = async (id) => {
  const citacionRes = await pool.query(`SELECT ${CITACION_COLUMNAS_SQL} FROM citaciones WHERE id = $1`, [id]);
  if (citacionRes.rows.length === 0) return null;
  // Se agrega jugadores.rut_apoderado (no vive en citacion_convocados) para
  // que el frontend identifique al apoderado por la MISMA columna que ya usa
  // requireApoderadoDeJugador para autorizar el RSVP, en vez de adivinar por correo.
  // fecha_nacimiento se agrega para la regla sub-13: a partir de esa edad el
  // propio jugador también puede responder su citación (ver ComunicacionesPanel).
  const convocadosRes = await pool.query(
    `${CONVOCADOS_SELECT_SQL}
     WHERE cc.citacion_id = $1
     ORDER BY cc.rol_convocatoria DESC, cc.nombre ASC`,
    [id]
  );
  return { ...citacionRes.rows[0], convocados: convocadosRes.rows };
};

// POST: crear citación con su nómina inicial de convocados. Notifica al
// apoderado y, si existe, a la cuenta propia del jugador de cada convocado.
const textoCitacion = (v, max) => (String(v ?? '').trim().slice(0, max) || null);

app.post('/api/citaciones', authenticate, requireModule('citaciones'), soloCategoriasDelStaff((req) => (Array.isArray(req.body?.convocados) ? req.body.convocados.map((c) => c?.rut_jugador) : [])), async (req, res) => {
  const {
    tipo_competencia, competencia_nombre, competencia_logo_url,
    dia_citacion, hora_citacion, hora_presentacion, hora_maxima_confirmacion,
    rival_nombre, rival_logo_url,
    rama, categoria_base, categorias_apoyo,
    convocados,
  } = req.body;

  if (!String(competencia_nombre || '').trim() || !String(rival_nombre || '').trim()) {
    return res.status(400).json({ error: 'Debes indicar la competencia y el equipo rival.' });
  }
  if (!Array.isArray(convocados) || convocados.length === 0) {
    return res.status(400).json({ error: 'Selecciona al menos un deportista para la citación.' });
  }
  if (hora_maxima_confirmacion && String(hora_maxima_confirmacion).slice(0, 16) <= ahoraChileISO()) {
    return res.status(400).json({ error: 'La hora máxima de confirmación ya pasó: elige una fecha y hora futura.' });
  }
  const rolDe = (c) => (c?.rol === 'banca' ? 'banca' : 'titular');
  if (convocados.filter((c) => rolDe(c) === 'titular').length > MAX_TITULARES_CITACION) {
    return res.status(400).json({ error: `Máximo ${MAX_TITULARES_CITACION} titulares por citación; el resto puede ir en banca.` });
  }
  if (!convocados.some((c) => rolDe(c) === 'titular')) {
    return res.status(400).json({ error: 'Debe haber al menos un titular; la banca es solo de reserva.' });
  }

  const client = await pool.connect();
  try {
    const actorRow = await client.query('SELECT nombres, apellido_paterno, correo, rol FROM cuentas WHERE rut = $1', [req.actor.rut]);
    const actorCuenta = actorRow.rows[0] || {};
    const responsableNombre = `${actorCuenta.nombres || ''} ${actorCuenta.apellido_paterno || ''}`.trim() || actorCuenta.correo || 'Administración CCF';

    await client.query('BEGIN');
    const citacionRes = await client.query(
      `INSERT INTO citaciones
        (tipo_competencia, competencia_nombre, competencia_logo_url, dia_citacion, hora_citacion, hora_presentacion,
         hora_maxima_confirmacion,
         rival_nombre, rival_logo_url, rama, categoria_base, categorias_apoyo,
         responsable_nombre, responsable_rut, responsable_correo, responsable_rol,
         lugar_nombre, lugar_direccion, mensaje_adicional)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       RETURNING ${CITACION_COLUMNAS_SQL}`,
      [
        tipo_competencia || null, competencia_nombre, competencia_logo_url || null,
        dia_citacion || null, hora_citacion || null, hora_presentacion || null,
        hora_maxima_confirmacion || null,
        rival_nombre, rival_logo_url || null, rama || 'todas', categoria_base || 'todas',
        JSON.stringify(Array.isArray(categorias_apoyo) ? categorias_apoyo : []),
        responsableNombre, req.actor.rut, actorCuenta.correo || null, actorCuenta.rol || req.actor.rol,
        textoCitacion(req.body?.lugar_nombre, 255), textoCitacion(req.body?.lugar_direccion, 255), textoCitacion(req.body?.mensaje_adicional, 1000),
      ]
    );
    const citacion = citacionRes.rows[0];

    for (const conv of convocados) {
      if (!String(conv.rut_jugador || '').trim()) continue;
      await client.query(
        `INSERT INTO citacion_convocados
          (citacion_id, rut_jugador, nombre, rama, categoria, correo_apoderado, requiere_excepcion_morosidad, estado_excepcion, rol_convocatoria)
         VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $7 THEN 'solicitada' ELSE 'no_requiere' END, $8)
         ON CONFLICT (citacion_id, rut_jugador) DO NOTHING`,
        [
          citacion.id, conv.rut_jugador, conv.nombre || '', conv.rama || '', conv.categoria || '',
          conv.correo_apoderado || null, Boolean(conv.requiere_excepcion_morosidad), rolDe(conv),
        ]
      );
    }

    await client.query('COMMIT');

    await notificarConvocatoria(citacion, convocados.filter((c) => rolDe(c) === 'titular'), 'titular');
    await notificarConvocatoria(citacion, convocados.filter((c) => rolDe(c) === 'banca'), 'banca');

    await notificarExcepcionMorosidadPendiente(
      convocados.filter((c) => c.requiere_excepcion_morosidad),
      citacion,
      responsableNombre
    );

    const completa = await cargarCitacionConConvocados(citacion.id);
    res.status(201).json(completa);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/citaciones]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET: lista de citaciones visibles para el actor. Admin/super_admin con
// módulo citaciones ven todas; cualquier otra cuenta con el módulo (ej. un
// profesor con permiso individual) ve solo las que creó; el resto solo las
// suyas como convocado o las de la rama/categoría de sus pupilos.
app.get('/api/citaciones', authenticate, async (req, res) => {
  try {
    await barrerCitacionesVencidas();

    const citacionesRes = await pool.query(`SELECT ${CITACION_COLUMNAS_SQL} FROM citaciones ORDER BY dia_citacion DESC NULLS LAST, hora_citacion ASC`);
    const convocadosRes = await pool.query(`${CONVOCADOS_SELECT_SQL} ORDER BY cc.rol_convocatoria DESC, cc.nombre ASC`);
    const convocadosPorCitacion = new Map();
    convocadosRes.rows.forEach((c) => {
      const lista = convocadosPorCitacion.get(c.citacion_id) || [];
      lista.push(c);
      convocadosPorCitacion.set(c.citacion_id, lista);
    });
    const citaciones = citacionesRes.rows.map((c) => ({ ...c, convocados: convocadosPorCitacion.get(c.id) || [] }));

    const permisos = await resolverPermisosDeActor(req.actor);
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (permisos.citaciones && esAdminOSuper) {
      return res.json(citaciones);
    }
    if (permisos.citaciones) {
      const rutActor = normalizarRutParaComparar(req.actor.rut);
      return res.json(citaciones.filter((c) => normalizarRutParaComparar(c.responsable_rut) === rutActor));
    }

    const pupilos = await obtenerPupilosDeActor(req.actor);
    const visibles = citaciones.filter((c) => citacionEsVisibleParaPupilos(c, pupilos));
    res.json(visibles.map(citacionParaFamilia));
  } catch (err) {
    console.error('[GET /api/citaciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: detalle de una citación (mismas reglas de visibilidad que la lista).
app.get('/api/citaciones/:id', authenticate, async (req, res) => {
  try {
    await barrerCitacionesVencidas();

    const citacion = await cargarCitacionConConvocados(req.params.id);
    if (!citacion) return res.status(404).json({ error: 'Citación no encontrada.' });

    const permisos = await resolverPermisosDeActor(req.actor);
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (permisos.citaciones && esAdminOSuper) {
      return res.json(citacion);
    }
    if (permisos.citaciones) {
      const rutActor = normalizarRutParaComparar(req.actor.rut);
      if (normalizarRutParaComparar(citacion.responsable_rut) !== rutActor) {
        return res.status(403).json({ error: 'No tienes acceso a esta citación.' });
      }
      return res.json(citacion);
    }

    const pupilos = await obtenerPupilosDeActor(req.actor);
    if (!citacionEsVisibleParaPupilos(citacion, pupilos)) {
      return res.status(403).json({ error: 'No tienes acceso a esta citación.' });
    }
    res.json(citacionParaFamilia(citacion));
  } catch (err) {
    console.error('[GET /api/citaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: edita los datos de una citación existente (fecha, rival, horarios,
// etc). No toca la nómina de convocados, que se gestiona aparte vía
// /convocados. Solo admin/super_admin o quien la creó pueden editarla.
app.put('/api/citaciones/:id', authenticate, requireModule('citaciones'), async (req, res) => {
  const {
    tipo_competencia, competencia_nombre, competencia_logo_url,
    dia_citacion, hora_citacion, hora_presentacion, hora_maxima_confirmacion,
    rival_nombre, rival_logo_url,
    rama, categoria_base, categorias_apoyo,
  } = req.body;

  try {
    const existente = await pool.query('SELECT responsable_rut FROM citaciones WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Citación no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper && normalizarRutParaComparar(existente.rows[0].responsable_rut) !== normalizarRutParaComparar(req.actor.rut)) {
      return res.status(403).json({ error: 'No puedes editar una citación creada por otra persona.' });
    }

    await pool.query(
      `UPDATE citaciones
       SET tipo_competencia = COALESCE($1, tipo_competencia),
           competencia_nombre = COALESCE($2, competencia_nombre),
           competencia_logo_url = COALESCE($3, competencia_logo_url),
           dia_citacion = COALESCE($4, dia_citacion),
           hora_citacion = COALESCE($5, hora_citacion),
           hora_presentacion = COALESCE($6, hora_presentacion),
           hora_maxima_confirmacion = COALESCE($7, hora_maxima_confirmacion),
           rival_nombre = COALESCE($8, rival_nombre),
           rival_logo_url = COALESCE($9, rival_logo_url),
           rama = COALESCE($10, rama),
           categoria_base = COALESCE($11, categoria_base),
           categorias_apoyo = COALESCE($12, categorias_apoyo),
           lugar_nombre = CASE WHEN $14 THEN $15 ELSE lugar_nombre END,
           lugar_direccion = CASE WHEN $14 THEN $16 ELSE lugar_direccion END,
           mensaje_adicional = CASE WHEN $14 THEN $17 ELSE mensaje_adicional END,
           updated_at = NOW()
       WHERE id = $13`,
      [
        tipo_competencia || null, competencia_nombre || null, competencia_logo_url || null,
        dia_citacion || null, hora_citacion || null, hora_presentacion || null,
        hora_maxima_confirmacion || null,
        rival_nombre || null, rival_logo_url || null,
        rama || null, categoria_base || null,
        Array.isArray(categorias_apoyo) ? JSON.stringify(categorias_apoyo) : null,
        req.params.id,
        // Solo se tocan si el formulario los envía (se pueden borrar dejándolos vacíos).
        ['lugar_nombre', 'lugar_direccion', 'mensaje_adicional'].some((c) => req.body?.[c] !== undefined),
        textoCitacion(req.body?.lugar_nombre, 255), textoCitacion(req.body?.lugar_direccion, 255), textoCitacion(req.body?.mensaje_adicional, 1000),
      ]
    );

    const completa = await cargarCitacionConConvocados(req.params.id);
    res.json(completa);
  } catch (err) {
    console.error('[PUT /api/citaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: borra una citación completa. citacion_convocados se limpia solo
// (ON DELETE CASCADE), pero comunicaciones.citacion_id no tiene FK (ver nota
// junto a ensureComunicacionesExtendedColumns) así que el post del muro
// vinculado se borra a mano, igual que en /api/academia-videos/:id. Solo
// admin/super_admin o quien la creó pueden borrarla.
app.delete('/api/citaciones/:id', authenticate, requireModule('citaciones'), async (req, res) => {
  const client = await pool.connect();
  try {
    const existente = await client.query('SELECT responsable_rut FROM citaciones WHERE id = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Citación no encontrada.' });
    }
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (!esAdminOSuper && normalizarRutParaComparar(existente.rows[0].responsable_rut) !== normalizarRutParaComparar(req.actor.rut)) {
      return res.status(403).json({ error: 'No puedes borrar una citación creada por otra persona.' });
    }

    await client.query('BEGIN');
    await client.query('DELETE FROM comunicaciones WHERE citacion_id = $1', [req.params.id]);
    await client.query('DELETE FROM citaciones WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[DELETE /api/citaciones/:id]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST: agrega un convocado a una citación existente y lo notifica.
app.post('/api/citaciones/:id/convocados', authenticate, requireModule('citaciones'), soloCategoriasDelStaff((req) => [req.body?.rut_jugador]), async (req, res) => {
  const { rut_jugador, nombre, rama, categoria, correo_apoderado, requiere_excepcion_morosidad } = req.body;
  const rol = req.body?.rol === 'banca' ? 'banca' : 'titular';
  if (!String(rut_jugador || '').trim()) {
    return res.status(400).json({ error: 'Falta el RUT del deportista.' });
  }
  try {
    if (rol === 'titular' && (await contarTitularesActivos(req.params.id)) >= MAX_TITULARES_CITACION) {
      return res.status(409).json({ error: `Ya hay ${MAX_TITULARES_CITACION} titulares: agrégalo en banca o reemplaza a alguien que se bajó.` });
    }
    const result = await pool.query(
      `INSERT INTO citacion_convocados
        (citacion_id, rut_jugador, nombre, rama, categoria, correo_apoderado, requiere_excepcion_morosidad, estado_excepcion, rol_convocatoria)
       VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $7 THEN 'solicitada' ELSE 'no_requiere' END, $8)
       ON CONFLICT (citacion_id, rut_jugador) DO NOTHING
       RETURNING *`,
      [req.params.id, rut_jugador, nombre || '', rama || '', categoria || '', correo_apoderado || null, Boolean(requiere_excepcion_morosidad), rol]
    );
    if (result.rows.length === 0) {
      return res.status(409).json({ error: 'Ese deportista ya está en la nómina.' });
    }

    const citacion = await pool.query('SELECT id, tipo_competencia, competencia_nombre, rival_nombre, dia_citacion, hora_presentacion FROM citaciones WHERE id = $1', [req.params.id]);
    await notificarConvocatoria(citacion.rows[0], [{ rut_jugador, correo_apoderado }], rol);

    if (requiere_excepcion_morosidad) {
      const actorRow = await pool.query('SELECT nombres, apellido_paterno, correo FROM cuentas WHERE rut = $1', [req.actor.rut]);
      const actorNombre = `${actorRow.rows[0]?.nombres || ''} ${actorRow.rows[0]?.apellido_paterno || ''}`.trim() || actorRow.rows[0]?.correo;
      await notificarExcepcionMorosidadPendiente(
        [{ nombre: nombre || rut_jugador, rut_jugador }],
        { id: Number(req.params.id), ...citacion.rows[0] },
        actorNombre
      );
    }

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/citaciones/:id/convocados]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: admin/super_admin aprueba o rechaza la excepción de morosidad de un
// convocado (estado_excepcion 'solicitada' -> 'aprobada'/'rechazada'). Antes
// no existía ningún endpoint que resolviera esto — la fila quedaba en
// 'solicitada' para siempre sin que nadie se enterara ni pudiera actuar.
app.post('/api/citaciones/:id/convocados/:rut/resolver-excepcion', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { aprobar } = req.body;
  const nuevoEstado = aprobar ? 'aprobada' : 'rechazada';
  try {
    const result = await pool.query(
      `UPDATE citacion_convocados
       SET estado_excepcion = $1, actualizado_en = NOW()
       WHERE citacion_id = $2 AND rut_jugador = $3 AND estado_excepcion = 'solicitada'
       RETURNING *`,
      [nuevoEstado, req.params.id, req.params.rut]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'No hay una solicitud pendiente para ese convocado en esta citación.' });
    }

    const citaRow = await pool.query('SELECT responsable_rut, tipo_competencia, competencia_nombre, rival_nombre FROM citaciones WHERE id = $1', [req.params.id]);
    const cita = citaRow.rows[0];
    if (cita?.responsable_rut) {
      await crearNotificacionApp({
        rut: cita.responsable_rut,
        tipo: 'citacion_excepcion_resuelta',
        titulo: aprobar ? 'Autorización aprobada' : 'Autorización rechazada',
        cuerpo: `${result.rows[0].nombre || req.params.rut} ${aprobar ? 'fue autorizada/o' : 'no fue autorizada/o'} para citar a ${cita.tipo_competencia || ''} ${cita.competencia_nombre} vs ${cita.rival_nombre}.`.trim(),
        referenciaTipo: 'citacion',
        referenciaId: Number(req.params.id),
      });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/citaciones/:id/convocados/:rut/resolver-excepcion]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: quita un convocado de la nómina.
app.delete('/api/citaciones/:id/convocados/:rut', authenticate, requireModule('citaciones'), async (req, res) => {
  try {
    await pool.query(
      'DELETE FROM citacion_convocados WHERE citacion_id = $1 AND rut_jugador = $2',
      [req.params.id, req.params.rut]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/citaciones/:id/convocados/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// PATCH: marca asistencia real del día (staff escaneando el QR de la
// Tarjeta del jugador) — acción de staff, guard igual a agregar/quitar
// convocado, a diferencia del RSVP de abajo que solo puede hacer el
// apoderado. Independiente de "respuesta" (RSVP previo): confirmar
// asistencia no es lo mismo que haber llegado.
app.patch('/api/citaciones/:id/convocados/:rut/asistencia', authenticate, requireModule('citaciones'), soloCategoriasDelStaff((req) => [req.params.rut]), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE citacion_convocados SET asistio_evento = true, hora_asistencia_marcada = NOW()
       WHERE citacion_id = $1 AND rut_jugador = $2 RETURNING *`,
      [req.params.id, req.params.rut]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Este jugador no está convocado a esta citación.' });
    }
    res.json(result.rows[0]);

    // Aviso puntual (no repetitivo como sería en cada entrenamiento) — tiene
    // valor real: confirma al apoderado que su hijo/a llegó bien a la citación.
    try {
      const citacion = await pool.query(
        'SELECT competencia_nombre, rival_nombre FROM citaciones WHERE id = $1', [req.params.id]
      );
      const destinatarios = await resolverDestinatariosCitacion([result.rows[0]]);
      const cuerpo = `${result.rows[0].nombre || 'El deportista'} fue registrado presente en ${citacion.rows[0]?.competencia_nombre || 'la citación'} vs ${citacion.rows[0]?.rival_nombre || ''}.`.trim();
      await Promise.all([...destinatarios].map((rut) => crearNotificacionApp({
        rut,
        tipo: 'asistencia',
        titulo: 'Asistencia confirmada',
        cuerpo,
        referenciaTipo: 'citacion',
        referenciaId: Number(req.params.id),
      })));
    } catch (notifErr) {
      console.error('[PATCH /api/citaciones/:id/convocados/:rut/asistencia] error notificando:', notifErr.message);
    }
  } catch (err) {
    console.error('[PATCH /api/citaciones/:id/convocados/:rut/asistencia]', err);
    res.status(500).json({ error: err.message });
  }
});

// PATCH: confirma/rechaza la citación — solo el apoderado registrado del
// deportista puede responder (ni admin ni staff responden en su lugar).
// respuesta es opcional: el apoderado puede guardar solo un mensaje al
// profesor (o corregir la justificación) sin volver a confirmar/rechazar.
const MAX_TITULARES_CITACION = 12;

const contarTitularesActivos = async (citacionId) => Number((await pool.query(
  `SELECT COUNT(*)::int AS n FROM citacion_convocados
   WHERE citacion_id = $1 AND COALESCE(rol_convocatoria, 'titular') = 'titular' AND respuesta <> 'no'`,
  [citacionId]
)).rows[0].n);

// Aviso in-app al apoderado (y a la cuenta propia del deportista) de cada
// convocado: titular ("confirma o rechaza") o banca ("quedó de reserva").
const notificarConvocatoria = async (citacion, convocados, rol) => {
  if (!citacion || !convocados.length) return;
  const destinatarios = await resolverDestinatariosCitacion(convocados);
  const partido = `${citacion.tipo_competencia || ''} ${citacion.competencia_nombre || ''} vs ${citacion.rival_nombre || ''}`.replace(/\s+/g, ' ').trim();
  const cuando = `Día ${formatearFechaCitacion(citacion.dia_citacion)}, presentación ${citacion.hora_presentacion || '-'}.`;
  const [titulo, cuerpo] = rol === 'banca'
    ? [`En banca: ${partido}`, `Quedó en la banca (reserva) para ${partido}. ${cuando} Si se libera un cupo te avisaremos para confirmar.`]
    : [`Citación ${citacion.tipo_competencia || ''}: ${citacion.competencia_nombre || ''}`.trim(), `Convocatoria vs ${citacion.rival_nombre || ''}. ${cuando} Confirma o indica el motivo si no asiste.`];
  await Promise.all([...destinatarios].map((rut) => crearNotificacionApp({
    rut, tipo: 'citacion', titulo, cuerpo, referenciaTipo: 'citacion', referenciaId: Number(citacion.id),
  })));
};

// Registra sí/no de un convocado (desde la app o desde el enlace directo) y
// avisa al responsable y a los admins. Si se baja un titular y hay banca
// disponible, el aviso lo dice para que reemplacen rápido.
const registrarRespuestaCitacion = async ({ citacionId, rut, respuesta, justificacion, mensajeProfesor, excepcionSolicitada = null, origen }) => {
  const hayRespuesta = respuesta !== undefined && respuesta !== null;
  const result = await pool.query(
    `UPDATE citacion_convocados SET
      respuesta = COALESCE($1, respuesta),
      justificacion = CASE WHEN $1 = 'si' THEN NULL ELSE COALESCE($2, justificacion) END,
      mensaje_profesor = COALESCE($3, mensaje_profesor),
      excepcion_solicitada = COALESCE($4, excepcion_solicitada),
      estado_excepcion = CASE WHEN $4 THEN 'solicitada' ELSE estado_excepcion END,
      respondido_automaticamente = CASE WHEN $1 IS NOT NULL THEN false ELSE respondido_automaticamente END,
      respondido_por = CASE WHEN $1 IS NOT NULL THEN $7 ELSE respondido_por END,
      actualizado_en = NOW()
     WHERE citacion_id = $5 AND rut_jugador = $6
     RETURNING *`,
    [hayRespuesta ? respuesta : null, justificacion || null, mensajeProfesor || null, excepcionSolicitada, citacionId, rut, origen || 'app']
  );
  const convocado = result.rows[0];
  if (!convocado || !hayRespuesta) return convocado || null;

  const info = (await pool.query(
    'SELECT responsable_rut, tipo_competencia, competencia_nombre, rival_nombre, dia_citacion FROM citaciones WHERE id = $1',
    [citacionId]
  )).rows[0];
  let estado = convocado.respuesta === 'si'
    ? 'confirmó asistencia'
    : `no asistirá${convocado.justificacion ? ` (motivo: ${convocado.justificacion})` : ''}`;
  if (convocado.respuesta === 'no' && (convocado.rol_convocatoria || 'titular') === 'titular') {
    const banca = Number((await pool.query(
      "SELECT COUNT(*)::int AS n FROM citacion_convocados WHERE citacion_id = $1 AND rol_convocatoria = 'banca' AND respuesta <> 'no'",
      [citacionId]
    )).rows[0].n);
    if (banca > 0) estado += `. Hay ${banca} en banca para reemplazar`;
  }
  const destinatarios = await resolverDestinatariosRSVP(info?.responsable_rut);
  const titulo = `Respuesta de citación: ${convocado.nombre || rut}`;
  const cuerpo = `${convocado.nombre || 'El deportista'} ${estado} — ${info?.tipo_competencia || ''} ${info?.competencia_nombre || ''} vs ${info?.rival_nombre || ''} (${formatearFechaCitacion(info?.dia_citacion)}).`;
  await Promise.all([...destinatarios].map((r) => crearNotificacionApp({
    rut: r, tipo: 'citacion_rsvp', titulo, cuerpo, referenciaTipo: 'citacion', referenciaId: Number(citacionId),
  })));
  return convocado;
};

// Banca → titular (reemplazo de quien se bajó): queda pendiente de confirmar
// y se avisa a su apoderado. Mismo permiso que agregar a la nómina.
app.post('/api/citaciones/:id/convocados/:rut/promover', authenticate, requireModule('citaciones'), soloCategoriasDelStaff((req) => [req.params.rut]), async (req, res) => {
  try {
    if ((await contarTitularesActivos(req.params.id)) >= MAX_TITULARES_CITACION) {
      return res.status(409).json({ error: `Ya hay ${MAX_TITULARES_CITACION} titulares activos. Primero debe bajarse alguien.` });
    }
    const { rows: [conv] } = await pool.query(
      `UPDATE citacion_convocados SET rol_convocatoria = 'titular', respuesta = 'pendiente', justificacion = NULL,
         respondido_automaticamente = false, respondido_por = NULL, actualizado_en = NOW()
       WHERE citacion_id = $1 AND rut_jugador = $2 AND rol_convocatoria = 'banca'
       RETURNING *`,
      [req.params.id, req.params.rut]
    );
    if (!conv) return res.status(404).json({ error: 'Ese deportista no está en la banca de esta citación.' });
    const citacion = (await pool.query('SELECT id, tipo_competencia, competencia_nombre, rival_nombre, dia_citacion, hora_presentacion FROM citaciones WHERE id = $1', [req.params.id])).rows[0];
    await notificarConvocatoria(citacion, [conv], 'titular');
    res.json(conv);
  } catch (err) {
    console.error('[POST /api/citaciones/:id/convocados/:rut/promover]', err);
    res.status(500).json({ error: err.message });
  }
});

// Enlace de la citación (el del WhatsApp del grupo, ?partido=TOKEN): exige
// iniciar sesión y solo abre la citación a quien corresponde. Nadie responde
// sin sesión: confirma el apoderado (o staff/admin desde el control).
const TOKEN_CITACION = /^[a-f0-9]{32}$/;
const citacionPorTokenRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espera unos minutos.' },
});

app.get('/api/citaciones/por-enlace/:token', citacionPorTokenRateLimiter, authenticate, async (req, res) => {
  const sinCitacion = () => res.status(404).json({ error: 'No tiene citación asignada para este juego.', sin_citacion: true });
  if (!TOKEN_CITACION.test(String(req.params.token || ''))) return sinCitacion();
  try {
    const cita = (await pool.query('SELECT id, responsable_rut FROM citaciones WHERE token_publico = $1', [req.params.token])).rows[0];
    if (!cita) return sinCitacion();
    const permisos = await resolverPermisosDeActor(req.actor);
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (permisos.citaciones && (esAdminOSuper || normalizarRutParaComparar(cita.responsable_rut) === normalizarRutParaComparar(req.actor.rut))) {
      return res.json({ citacion_id: cita.id, acceso: 'gestion' });
    }
    const convocados = (await pool.query('SELECT rut_jugador FROM citacion_convocados WHERE citacion_id = $1', [cita.id])).rows
      .map((c) => normalizarRutParaComparar(c.rut_jugador));
    const pupilos = (await obtenerPupilosDeActor(req.actor)).map((p) => normalizarRutParaComparar(p.rut_jugador));
    const rutActor = normalizarRutParaComparar(req.actor.rut);
    // obtenerPupilosDeActor incluye al propio deportista con cuenta: se
    // distingue porque solo responde si es autogestionado (ver requireApoderadoDeJugador).
    if (convocados.includes(rutActor)) return res.json({ citacion_id: cita.id, acceso: 'jugador' });
    if (pupilos.some((r) => convocados.includes(r))) return res.json({ citacion_id: cita.id, acceso: 'apoderado' });
    return sinCitacion();
  } catch (err) {
    console.error('[GET /api/citaciones/por-enlace]', err);
    res.status(500).json({ error: 'No se pudo abrir la citación.' });
  }
});

// Quién confirma o rechaza: el apoderado del deportista, o quien gestiona
// citaciones (admin/super_admin, y staff solo para sus categorías).
const autorizarRespuestaCitacion = async (req, res, next) => {
  if (!req.actor) return res.status(401).json({ error: 'Falta token de autenticación.' });
  try {
    const permisos = await resolverPermisosDeActor(req.actor);
    const esAdminOSuper = ['admin', 'super_admin', 'superadmin'].includes(normalizarRol(req.actor.rol));
    if (esAdminOSuper) return next();
    if (permisos.citaciones && normalizarRol(req.actor.rol) === 'staff') {
      return soloCategoriasDelStaff((r) => [r.params.rut])(req, res, next);
    }
    return requireApoderadoDeJugador(pool)(req, res, next);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};

app.patch('/api/citaciones/:id/convocados/:rut/rsvp', authenticate, autorizarRespuestaCitacion, async (req, res) => {
  const { respuesta, justificacion, mensaje_profesor, excepcion_solicitada } = req.body;
  const hayRespuesta = respuesta !== undefined && respuesta !== null;

  if (hayRespuesta && !['si', 'no'].includes(respuesta)) {
    return res.status(400).json({ error: 'Respuesta inválida: debe ser "si" o "no".' });
  }
  if (respuesta === 'no' && !String(justificacion || '').trim()) {
    return res.status(400).json({ error: 'Debes indicar una justificación para rechazar la citación.' });
  }
  if (!hayRespuesta && mensaje_profesor === undefined && justificacion === undefined) {
    return res.status(400).json({ error: 'No hay ningún cambio para guardar.' });
  }

  const excepcionProvista = excepcion_solicitada === undefined || excepcion_solicitada === null
    ? null
    : Boolean(excepcion_solicitada);

  try {
    const convocado = await registrarRespuestaCitacion({
      citacionId: req.params.id, rut: req.params.rut, respuesta: hayRespuesta ? respuesta : null,
      justificacion, mensajeProfesor: mensaje_profesor, excepcionSolicitada: excepcionProvista, origen: 'app',
    });
    if (!convocado) {
      return res.status(404).json({ error: 'No se encontró ese convocado en la citación.' });
    }

    res.json(convocado);
  } catch (err) {
    console.error('[PATCH /api/citaciones/:id/convocados/:rut/rsvp]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: notificaciones in-app del actor autenticado.
// Recordatorio de pago dentro de la app (Tesorería → Por cobrar). La deuda
// la calcula el frontend (mismos números que Por cobrar); aquí solo se
// valida que cada RUT sea una cuenta activa y se evita repetir el mismo día.
app.post('/api/notificaciones/recordatorio-pagos', authenticate, requireAnyModule('validacion_pagos', 'admin_dashboard'), async (req, res) => {
  const avisos = Array.isArray(req.body?.avisos) ? req.body.avisos.slice(0, 600) : [];
  try {
    const activas = new Set((await pool.query(
      `SELECT REPLACE(REPLACE(UPPER(rut), '.', ''), '-', '') AS rut FROM cuentas
       WHERE LOWER(COALESCE(estado, 'activo')) NOT IN ('inactivo', 'baja')`
    )).rows.map((r) => r.rut));
    let enviados = 0;
    let omitidos = 0;
    for (const aviso of avisos) {
      const rut = String(aviso?.rut || '').trim();
      const rutNorm = rut.replace(/[.\s-]/g, '').toUpperCase();
      if (!rutNorm || !activas.has(rutNorm)) { omitidos += 1; continue; }
      const hoy = await pool.query(
        `SELECT 1 FROM notificaciones_app WHERE REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $1
           AND tipo = 'pago' AND referencia_tipo = 'recordatorio' AND creado_en::date = CURRENT_DATE LIMIT 1`,
        [rutNorm]
      );
      if (hoy.rows.length) { omitidos += 1; continue; }
      await crearNotificacionApp({
        rut,
        tipo: 'pago',
        titulo: 'Recordatorio de pago',
        cuerpo: String(aviso?.cuerpo || 'Tienes cuotas pendientes. Sube tu comprobante desde el Muro.').slice(0, 600),
        referenciaTipo: 'recordatorio',
        referenciaId: null,
      });
      enviados += 1;
    }
    await guardarConfigRecordatorio({ ultimoEnvio: new Date().toISOString(), enviados, por: req.actor?.rut || null }).catch(() => {});
    res.json({ enviados, omitidos });
  } catch (err) {
    console.error('[POST /api/notificaciones/recordatorio-pagos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/notificaciones/recordatorio-pagos', authenticate, requireAnyModule('validacion_pagos', 'admin_dashboard'), async (req, res) => {
  try {
    await asegurarTablaConfiguracion();
    const r = await pool.query("SELECT valor FROM configuracion_sistema WHERE clave = 'recordatorio_pagos'");
    res.json(r.rows[0]?.valor || {});
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const guardarConfigRecordatorio = async (valor) => {
  await asegurarTablaConfiguracion();
  await pool.query(
    `INSERT INTO configuracion_sistema (clave, valor, updated_at) VALUES ('recordatorio_pagos', $1, NOW())
     ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, updated_at = NOW()`,
    [JSON.stringify(valor)]
  );
};

app.get('/api/notificaciones', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM notificaciones_app WHERE REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $1
       ORDER BY creado_en DESC LIMIT 100`,
      [normalizarRutParaComparar(req.actor.rut)]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/notificaciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// PATCH: marca TODAS las notificaciones propias como leídas (botón del panel).
app.patch('/api/notificaciones/leidas', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE notificaciones_app SET leida = true
       WHERE leida IS NOT TRUE AND REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $1`,
      [normalizarRutParaComparar(req.actor.rut)]
    );
    res.json({ ok: true, actualizadas: result.rowCount });
  } catch (err) {
    console.error('[PATCH /api/notificaciones/leidas]', err);
    res.status(500).json({ error: err.message });
  }
});

// PATCH: marca una notificación propia como leída.
app.patch('/api/notificaciones/:id/leida', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE notificaciones_app SET leida = true
       WHERE id = $1 AND REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $2
       RETURNING *`,
      [req.params.id, normalizarRutParaComparar(req.actor.rut)]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Notificación no encontrada.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PATCH /api/notificaciones/:id/leida]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: borra una notificación propia (botón "Borrar" / al usar "Ir a").
app.delete('/api/notificaciones/:id', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `DELETE FROM notificaciones_app
       WHERE id = $1 AND REPLACE(REPLACE(UPPER(rut_destinatario), '.', ''), '-', '') = $2
       RETURNING id`,
      [req.params.id, normalizarRutParaComparar(req.actor.rut)]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Notificación no encontrada.' });
    }
    res.json({ ok: true, deleted: { id: result.rows[0].id } });
  } catch (err) {
    console.error('[DELETE /api/notificaciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 12. ENDPOINTS: EVENTOS (FASE 1)
// ==========================================

// GET: Todos los eventos
app.get('/api/eventos', authenticate, requireModule('citaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM eventos ORDER BY fecha DESC, hora ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/eventos]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear evento
app.post('/api/eventos', authenticate, requireModule('citaciones'), async (req, res) => {
  const { fecha, hora, titulo, lugar, descripcion } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO eventos (fecha, hora, titulo, lugar, descripcion)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [fecha, hora, titulo, lugar, descripcion]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/eventos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 13. ENDPOINTS: ASISTENCIA (FASE 1)
// ==========================================

// GET: Asistencia
// GET: lista de sesiones de asistencia (una fila por "pasar lista"), con
// conteos agregados — base del resumen filtrable por rama/categoría/profesor.
// WHERE de asistencia con los filtros del Resumen + el alcance del staff.
const filtrosAsistencia = async (req) => {
  const { rama, categoria, entrenador, desde, hasta } = req.query;
  const condiciones = [];
  const valores = [];
  if (rama && rama !== 'todas') {
    valores.push(rama);
    condiciones.push(`LOWER(TRIM(rama)) = LOWER(TRIM($${valores.length}))`);
  }
  if (categoria) {
    // Una o varias categorías separadas por coma (filtro de selección múltiple).
    valores.push(String(categoria).split(',').map((c) => c.trim().toLowerCase()).filter(Boolean));
    condiciones.push(`LOWER(TRIM(categoria)) = ANY($${valores.length}::text[])`);
  }
  if (entrenador) {
    valores.push(`%${entrenador}%`);
    condiciones.push(`entrenador_cargo ILIKE $${valores.length}`);
  }
  if (desde) {
    valores.push(desde);
    condiciones.push(`fecha >= $${valores.length}`);
  }
  if (hasta) {
    valores.push(hasta);
    condiciones.push(`fecha <= $${valores.length}`);
  }
  const alcance = await alcanceDeStaff(req.actor);
  if (alcance.ramas.length) {
    valores.push(alcance.ramas);
    condiciones.push(`LOWER(TRIM(rama)) = ANY($${valores.length}::text[])`);
  }
  if (alcance.pares.length || alcance.solas.length) {
    valores.push(alcance.solas, alcance.pares);
    condiciones.push(`(LOWER(TRIM(categoria)) = ANY($${valores.length - 1}::text[])
      OR (LOWER(TRIM(COALESCE(rama, ''))) || '|' || LOWER(TRIM(categoria))) = ANY($${valores.length}::text[]))`);
  }
  return { where: condiciones.length > 0 ? `WHERE ${condiciones.join(' AND ')}` : '', valores };
};

app.get('/api/asistencia/sesiones', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), async (req, res) => {
  try {
    const { where, valores } = await filtrosAsistencia(req);
    const result = await pool.query(
      `SELECT
        sesion_id, fecha, rama, entrenador_cargo, hora_inicio, hora_fin,
        MAX(trabajo_sesion) AS trabajo_sesion,
        array_agg(DISTINCT categoria) FILTER (WHERE categoria IS NOT NULL AND categoria != '') AS categorias,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'presente') AS presentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'ausente') AS ausentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'justificado') AS justificados,
        MAX(created_at) AS creado_en
       FROM asistencia
       ${where}
       GROUP BY sesion_id, fecha, rama, entrenador_cargo, hora_inicio, hora_fin
       ORDER BY fecha DESC, creado_en DESC`,
      valores
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/asistencia/sesiones]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: resumen por deportista con los mismos filtros (a pedido del entrenador).
app.get('/api/asistencia/resumen-deportistas', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), async (req, res) => {
  try {
    const { where, valores } = await filtrosAsistencia(req);
    const result = await pool.query(
      `SELECT rut_jugador, MAX(nombre_jugador) AS nombre, MAX(categoria) AS categoria, MAX(rama) AS rama,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'presente')::int AS presentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'ausente')::int AS ausentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'justificado')::int AS justificados
       FROM asistencia ${where ? `${where} AND` : 'WHERE'} rut_jugador IS NOT NULL
       GROUP BY rut_jugador
       ORDER BY MAX(nombre_jugador) ASC`,
      valores
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/asistencia/resumen-deportistas]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: seguimiento para el staff (sus categorías): faltas seguidas sin aviso
// (últimos 90 días) y teléfono del apoderado para escribirle por WhatsApp.
app.get('/api/staff/seguimiento', authenticate, requireAnyModule('asistencia_staff', 'citaciones', 'admin_dashboard'), async (req, res) => {
  try {
    const [jugadores, faltas] = await Promise.all([
      pool.query(
        `SELECT j.rut_jugador, j.rama, j.categoria, c.telefono AS telefono_apoderado
         FROM jugadores j
         LEFT JOIN cuentas c ON REPLACE(REPLACE(UPPER(c.rut), '.', ''), '-', '') = REPLACE(REPLACE(UPPER(j.rut_apoderado), '.', ''), '-', '')`
      ),
      pool.query(
        `WITH r AS (
           SELECT rut_jugador, estado_asistencia,
             ROW_NUMBER() OVER (PARTITION BY rut_jugador ORDER BY fecha DESC, created_at DESC) AS rn
           FROM asistencia WHERE rut_jugador IS NOT NULL AND fecha >= CURRENT_DATE - 90
         )
         SELECT rut_jugador, COALESCE(MIN(rn) FILTER (WHERE LOWER(estado_asistencia) <> 'ausente') - 1, COUNT(*))::int AS faltas_seguidas
         FROM r GROUP BY rut_jugador`
      ),
    ]);
    const alcance = await alcanceDeStaff(req.actor);
    const faltasPorRut = new Map(faltas.rows.map((f) => [normalizarRutParaComparar(f.rut_jugador), f.faltas_seguidas]));
    res.json(jugadores.rows.filter((j) => enAlcance(alcance, j)).map((j) => ({
      rut_jugador: j.rut_jugador,
      faltas_seguidas: faltasPorRut.get(normalizarRutParaComparar(j.rut_jugador)) || 0,
      telefono_apoderado: j.telefono_apoderado || null,
    })));
  } catch (err) {
    console.error('[GET /api/staff/seguimiento]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: detalle de una sesión (una fila por jugador).
app.get('/api/asistencia/sesiones/:sesionId', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM asistencia WHERE sesion_id = $1 ORDER BY nombre_jugador ASC`,
      [req.params.sesionId]
    );
    const alcance = await alcanceDeStaff(req.actor);
    res.json(result.rows.filter((r) => enAlcance(alcance, r)));
  } catch (err) {
    console.error('[GET /api/asistencia/sesiones/:sesionId]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: resumen de asistencia de UN jugador (para su tarjeta/perfil) —
// cuenta los registros de las listas ya guardadas por staff. Mismo criterio
// de acceso que GET /api/jugadores/:rut: el propio jugador, su apoderado, o
// staff/admin vía obtenerPupilosDeActor.
app.get('/api/asistencia/jugador/:rut', authenticate, soloCategoriasDelStaff((req) => [req.params.rut]), async (req, res) => {
  try {
    if (!(await tienePlantelCompleto(req.actor))) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
      if (!rutsPupilos.has(normalizarRutParaComparar(req.params.rut))) {
        return res.status(403).json({ error: 'No tienes acceso a este deportista.' });
      }
    }

    const result = await pool.query(
      `SELECT
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) IN ('presente', 'ausente', 'justificado')) AS total,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'presente') AS presentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'ausente') AS ausentes,
        COUNT(*) FILTER (WHERE LOWER(estado_asistencia) = 'justificado') AS justificados,
        MAX(fecha) FILTER (WHERE LOWER(estado_asistencia) = 'presente') AS ultima_presente
       FROM asistencia
       WHERE rut_jugador = $1`,
      [req.params.rut]
    );
    const fila = result.rows[0] || {};
    const total = Number(fila.total || 0);
    const presentes = Number(fila.presentes || 0);

    // Detalle para que el apoderado vea algo más que un %: últimos
    // entrenamientos (tabla asistencia) y últimas citaciones/torneos a los
    // que fue convocado (citacion_convocados + citaciones), con si quedó
    // registrado presente vía QR (asistio_evento).
    const historialEntrenamientos = await pool.query(
      `SELECT fecha, estado_asistencia, observacion
       FROM asistencia
       WHERE rut_jugador = $1
       ORDER BY fecha DESC, created_at DESC
       LIMIT 10`,
      [req.params.rut]
    );
    const historialCitaciones = await pool.query(
      `SELECT c.dia_citacion, c.competencia_nombre, c.rival_nombre, c.tipo_competencia,
              cc.respuesta, cc.asistio_evento
       FROM citacion_convocados cc
       JOIN citaciones c ON c.id = cc.citacion_id
       WHERE cc.rut_jugador = $1
       ORDER BY c.dia_citacion DESC
       LIMIT 10`,
      [req.params.rut]
    );

    res.json({
      total,
      presentes,
      ausentes: Number(fila.ausentes || 0),
      justificados: Number(fila.justificados || 0),
      porcentaje: total > 0 ? Math.round((presentes / total) * 100) : null,
      ultima_presente: fila.ultima_presente || null,
      historialEntrenamientos: historialEntrenamientos.rows,
      historialCitaciones: historialCitaciones.rows,
    });
  } catch (err) {
    console.error('[GET /api/asistencia/jugador/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: promedio de estadísticas de juego de UN jugador (para su Tarjeta) —
// mismo criterio de acceso que GET /api/asistencia/jugador/:rut. Sin
// partidos registrados, "partidos: 0" — el frontend muestra un mensaje
// honesto en vez de inventar promedios en 0.
app.get('/api/estadisticas/jugador/:rut/resumen', authenticate, async (req, res) => {
  try {
    if (!(await tienePlantelCompleto(req.actor))) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      const rutsPupilos = new Set(pupilos.map((p) => normalizarRutParaComparar(p.rut_jugador)));
      if (!rutsPupilos.has(normalizarRutParaComparar(req.params.rut))) {
        return res.status(403).json({ error: 'No tienes acceso a este deportista.' });
      }
    }

    const result = await pool.query(
      `SELECT
        COUNT(*) AS partidos,
        COALESCE(AVG(puntos), 0) AS pts,
        COALESCE(AVG(rebotes), 0) AS reb,
        COALESCE(AVG(asistencias), 0) AS ast
       FROM estadisticas
       WHERE rut_jugador = $1`,
      [req.params.rut]
    );
    const fila = result.rows[0] || {};
    res.json({
      partidos: Number(fila.partidos || 0),
      pts: Math.round(Number(fila.pts || 0) * 10) / 10,
      reb: Math.round(Number(fila.reb || 0) * 10) / 10,
      ast: Math.round(Number(fila.ast || 0) * 10) / 10,
    });
  } catch (err) {
    console.error('[GET /api/estadisticas/jugador/:rut/resumen]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: registra una sesión completa de una sola vez (todo el roster de esa
// pasada de lista), en una transacción con un sesion_id común.
app.post('/api/asistencia/sesion', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), soloCategoriasDelStaff((req) => (Array.isArray(req.body?.registros) ? req.body.registros.map((r) => r?.rut_jugador) : [])), async (req, res) => {
  const { fecha, rama, hora_inicio, hora_fin, entrenador_cargo, registros } = req.body;
  if (!Array.isArray(registros) || registros.length === 0) {
    return res.status(400).json({ error: 'No hay registros de asistencia para guardar.' });
  }
  const trabajoSesion = String(req.body?.trabajo_sesion || '').trim().slice(0, 2000) || null;

  const sesionId = `ses_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const registro of registros) {
      await client.query(
        `INSERT INTO asistencia
          (sesion_id, fecha, rama, categoria, rut_jugador, nombre_jugador, estado_asistencia, observacion, entrenador_cargo, hora_inicio, hora_fin, trabajo_sesion)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          sesionId, fecha || null, rama || null, registro.categoria || null,
          registro.rut_jugador || null, registro.nombre_jugador || '', registro.estado_asistencia || 'pendiente',
          registro.observacion || null, entrenador_cargo || null, hora_inicio || null, hora_fin || null, trabajoSesion,
        ]
      );
    }
    await client.query('COMMIT');
    const creada = await pool.query('SELECT * FROM asistencia WHERE sesion_id = $1 ORDER BY nombre_jugador ASC', [sesionId]);
    res.status(201).json({ sesion_id: sesionId, registros: creada.rows });

    // XP real por asistencia confirmada — antes la tarjeta mostraba
    // "Asistencia" como parte del progreso de nivel sin que ninguna acción
    // real sumara XP (el único mecanismo activo era el quiz semanal). No
    // bloquea la respuesta: si falla no debe tumbar el guardado de la lista.
    const presentes = registros.filter((r) => r.estado_asistencia === 'presente' && r.rut_jugador);
    for (const registro of presentes) {
      try {
        await pool.query(
          `INSERT INTO gamificacion_puntos (rut_jugador, tipo_logro, puntos_obtenidos, descripcion)
           VALUES ($1, 'asistencia_confirmada', 10, $2)`,
          [registro.rut_jugador, `Asistencia a entrenamiento del ${fecha || 'día'}`]
        );
      } catch (xpErr) {
        console.error('[POST /api/asistencia/sesion] error sumando XP de asistencia:', xpErr.message);
      }
    }

    // Avisar solo lo accionable: ausencia SIN aviso (no "justificado", que ya
    // implica que el apoderado avisó antes). No se avisa "presente" en cada
    // entrenamiento — con 2-3 sesiones por semana sería puro ruido.
    const ausentesSinAviso = registros.filter((r) => r.estado_asistencia === 'ausente' && r.rut_jugador);
    for (const registro of ausentesSinAviso) {
      try {
        const destinatarios = await resolverDestinatariosCitacion([{ rut_jugador: registro.rut_jugador }]);
        await Promise.all([...destinatarios].map((rut) => crearNotificacionApp({
          rut,
          tipo: 'asistencia',
          titulo: 'Ausencia en entrenamiento',
          cuerpo: `${registro.nombre_jugador || 'El deportista'} no registró asistencia en el entrenamiento del ${fecha || 'día de hoy'}.`,
          referenciaTipo: 'asistencia',
          referenciaId: null,
        })));
      } catch (notifErr) {
        console.error('[POST /api/asistencia/sesion] error notificando ausencia:', notifErr.message);
      }
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/asistencia/sesion]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// PUT: corrige el estado/observación de un jugador dentro de una sesión ya guardada.
app.put('/api/asistencia/:id', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), soloCategoriasDelStaff(async (req) => (await pool.query('SELECT rut_jugador FROM asistencia WHERE id_asistencia = $1', [req.params.id])).rows.map((r) => r.rut_jugador)), async (req, res) => {
  const { estado_asistencia, observacion } = req.body;
  try {
    const result = await pool.query(
      `UPDATE asistencia SET
        estado_asistencia = COALESCE($1, estado_asistencia),
        observacion = COALESCE($2, observacion),
        updated_at = NOW()
       WHERE id_asistencia = $3
       RETURNING *`,
      [estado_asistencia || null, observacion, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Registro de asistencia no encontrado.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/asistencia/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: borra un registro individual (un jugador dentro de una sesión).
app.delete('/api/asistencia/:id', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), async (req, res) => {
  try {
    await pool.query('DELETE FROM asistencia WHERE id_asistencia = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/asistencia/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: borra una sesión completa (toda una pasada de lista).
app.delete('/api/asistencia/sesiones/:sesionId', authenticate, requireAnyModule('citaciones', 'asistencia_staff'), async (req, res) => {
  try {
    await pool.query('DELETE FROM asistencia WHERE sesion_id = $1', [req.params.sesionId]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/asistencia/sesiones/:sesionId]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 14. ENDPOINTS: PARTIDOS EN VIVO (FASE 1)
// ==========================================

// GET: Partidos en vivo
app.get('/api/partidos-live', authenticateOpcional, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM partidos_live ORDER BY fecha_hora DESC`
    );
    // Cada partido llega solo a su audiencia; quien gestiona resultados, mesa,
    // torneos o el plantel completo (staff/admin) los ve todos.
    if (req.actor) {
      const permisos = await resolverPermisosDeActor(req.actor);
      if (permisos.resultados || permisos.scoreboard_live || permisos.torneos || await tienePlantelCompleto(req.actor)) {
        return res.json(result.rows);
      }
    }
    const pupilos = req.actor ? await obtenerPupilosDeActor(req.actor) : null;
    res.json(result.rows.filter((p) => partidoVisiblePara(p, pupilos)));
  } catch (err) {
    console.error('[GET /api/partidos-live]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: Historial mesa con filtros
app.get('/api/partidos-live/historial', async (req, res) => {
  try {
    const {
      rival = '',
      torneo = '',
      rama = '',
      categoria = '',
      limit = '40',
    } = req.query || {};

    const valores = [];
    const where = [`(estado_juego ILIKE 'finalizado' OR finalizado_at IS NOT NULL)`];

    if (String(rival || '').trim()) {
      valores.push(`%${String(rival).trim()}%`);
      where.push(`equipo_visitante ILIKE $${valores.length}`);
    }
    if (String(torneo || '').trim()) {
      valores.push(`%${String(torneo).trim()}%`);
      where.push(`COALESCE(competencia_nombre, torneo_nombre, '') ILIKE $${valores.length}`);
    }
    if (String(rama || '').trim()) {
      valores.push(String(rama).trim());
      where.push(`COALESCE(rama, '') ILIKE $${valores.length}`);
    }
    if (String(categoria || '').trim()) {
      valores.push(String(categoria).trim());
      where.push(`COALESCE(categoria, '') ILIKE $${valores.length}`);
    }

    const limite = Math.min(200, Math.max(5, Number(limit) || 40));
    valores.push(limite);

    const result = await pool.query(
      `SELECT id_partido, fecha_hora, cancha_sede, rama, categoria,
              equipo_local, equipo_visitante,
              logo_local_url, logo_visitante_url,
              COALESCE(competencia_nombre, torneo_nombre) AS competencia_nombre,
              COALESCE(competencia_logo_url, torneo_logo_url) AS competencia_logo_url,
              pts_local, pts_visitante, estado_juego, iniciado_at, finalizado_at,
              mesa_payload, play_by_play_json, eventos_json, operadores_json, analisis_json,
              created_at, updated_at
       FROM partidos_live
       WHERE ${where.join(' AND ')}
       ORDER BY COALESCE(finalizado_at, updated_at, fecha_hora, created_at) DESC
       LIMIT $${valores.length}`,
      valores
    );

    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/partidos-live/historial]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear partido
app.post('/api/partidos-live', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'resultados', 'torneos'), async (req, res) => {
  const {
    fecha_hora, cancha_sede, categoria_rama, rama, categoria, equipo_local, equipo_visitante,
    rut_planillero, estado_juego,
    logo_local_url, logo_visitante_url, torneo_nombre, torneo_logo_url, id_torneo,
    id_equipo_local, id_equipo_visitante,
    pts_local, pts_visitante, publicado, hora_partido, afiche_url, audiencia,
    jornada, link_transmision_vivo, cuartos,
  } = req.body;
  // Mismo formato que el PUT: [{ l, v }] hasta 8 (4 cuartos + alargues).
  const cuartosNuevos = Array.isArray(cuartos) && cuartos.length
    ? JSON.stringify(cuartos.slice(0, 8).map((q) => ({ l: Math.max(0, Math.round(Number(q?.l)) || 0), v: Math.max(0, Math.round(Number(q?.v)) || 0) })))
    : null;
  try {
    // Use new rama/categoria if provided, otherwise use old categoria_rama for backward compatibility
    const ramafinal = rama || 'Mixta';
    const categoriafinal = categoria || 'SUB-13';
    const categoria_rama_final = categoria_rama || `${ramafinal}-${categoriafinal}`;

    const result = await pool.query(
      `INSERT INTO partidos_live
       (fecha_hora, cancha_sede, categoria_rama, rama, categoria, equipo_local, equipo_visitante, rut_planillero,
        estado_juego, logo_local_url, logo_visitante_url, torneo_nombre, torneo_logo_url, id_torneo,
        id_equipo_local, id_equipo_visitante,
        pts_local, pts_visitante, publicado, hora_partido, afiche_url, audiencia, jornada, link_transmision_vivo, cuartos)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9,'pendiente'), $10, $11, $12, $13, $14, $15, $16,
        COALESCE($17, 0), COALESCE($18, 0), COALESCE($19, true), $20, $21, $22, $23, $24, $25::jsonb)
       RETURNING *`,
      [
        fecha_hora, cancha_sede, categoria_rama_final, ramafinal, categoriafinal,
        equipo_local, equipo_visitante, rut_planillero || null,
        estado_juego || 'pendiente',
        logo_local_url || null, logo_visitante_url || null,
        torneo_nombre || null, torneo_logo_url || null, id_torneo || null,
        id_equipo_local || null, id_equipo_visitante || null,
        pts_local ?? 0, pts_visitante ?? 0, publicado,
        hora_partido || null, afiche_url || null, audiencia ? JSON.stringify(audiencia) : null,
        jornada || null, link_transmision_vivo || null, cuartosNuevos,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/partidos-live]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Actualizar marcador
app.put('/api/partidos-live/:id', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'resultados', 'torneos'), async (req, res) => {
  const {
    pts_local,
    pts_visitante,
    estado_juego,
    periodo_actual,
    fecha_hora,
    cancha_sede,
    categoria_rama,
    rama,
    categoria,
    equipo_local,
    equipo_visitante,
    logo_local_url,
    logo_visitante_url,
    torneo_nombre,
    torneo_logo_url,
    id_torneo,
    id_equipo_local,
    id_equipo_visitante,
    publicado,
    hora_partido,
    afiche_url,
    audiencia,
    jornada,
    link_transmision_vivo,
    cuartos,
  } = req.body;
  // [{ l, v }] hasta 4 cuartos + alargues; [] borra los cuartos cargados.
  const cuartosValidos = Array.isArray(cuartos)
    ? cuartos.slice(0, 8).map((q) => ({ l: Math.max(0, Math.round(Number(q?.l)) || 0), v: Math.max(0, Math.round(Number(q?.v)) || 0) }))
    : null;
  try {
    const result = await pool.query(
      `UPDATE partidos_live
       SET pts_local = COALESCE($1, pts_local),
           pts_visitante = COALESCE($2, pts_visitante),
           estado_juego = COALESCE($3, estado_juego),
           periodo_actual = COALESCE($4, periodo_actual),
           fecha_hora = COALESCE($5, fecha_hora),
           cancha_sede = COALESCE($6, cancha_sede),
           categoria_rama = COALESCE($7, categoria_rama),
           rama = COALESCE($8, rama),
           categoria = COALESCE($9, categoria),
           equipo_local = COALESCE($10, equipo_local),
           equipo_visitante = COALESCE($11, equipo_visitante),
           logo_local_url = COALESCE($12, logo_local_url),
           logo_visitante_url = COALESCE($13, logo_visitante_url),
           torneo_nombre = COALESCE($14, torneo_nombre),
           torneo_logo_url = COALESCE($15, torneo_logo_url),
           id_torneo = COALESCE($16, id_torneo),
           publicado = COALESCE($17, publicado),
           id_equipo_local = COALESCE($18, id_equipo_local),
           id_equipo_visitante = COALESCE($19, id_equipo_visitante),
           hora_partido = COALESCE($21, hora_partido),
           afiche_url = COALESCE($22, afiche_url),
           audiencia = COALESCE($23::jsonb, audiencia),
           jornada = COALESCE($24, jornada),
           -- '' borra el enlace de la transmisión; undefined lo deja igual.
           link_transmision_vivo = CASE WHEN $25::boolean THEN NULLIF($26, '') ELSE link_transmision_vivo END,
           cuartos = CASE WHEN $27::boolean THEN NULLIF($28::jsonb, '[]'::jsonb) ELSE cuartos END,
           updated_at = NOW()
       WHERE id_partido = $20
       RETURNING *`,
      [
        pts_local,
        pts_visitante,
        estado_juego,
        periodo_actual,
        fecha_hora,
        cancha_sede,
        categoria_rama,
        rama,
        categoria,
        equipo_local,
        equipo_visitante,
        logo_local_url,
        logo_visitante_url,
        torneo_nombre,
        torneo_logo_url,
        id_torneo,
        publicado,
        id_equipo_local,
        id_equipo_visitante,
        req.params.id,
        hora_partido,
        afiche_url,
        audiencia ? JSON.stringify(audiencia) : null,
        jornada ?? null,
        link_transmision_vivo !== undefined, link_transmision_vivo ?? null,
        cuartosValidos !== null, JSON.stringify(cuartosValidos || []),
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Partido no encontrado' });
    }
    if (result.rows[0].estado_juego === 'finalizado' && result.rows[0].ronda_bracket != null) {
      await avanzarGanadorBracket(result.rows[0]);
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/partidos-live/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Finalizar partido desde mesa avanzada (persistencia historica + trazabilidad)
app.post('/api/partidos-live/:id/finalizar-mesa', authenticate, requireModule('scoreboard_live'), async (req, res) => {
  const {
    mesa_payload,
    play_by_play_json,
    eventos_json,
    operadores_json,
    analisis_json,
    competencia_nombre,
    competencia_logo_url,
    cancha_sede,
    pts_local,
    pts_visitante,
    id_torneo,
    publicado,
  } = req.body || {};

  try {
    const result = await pool.query(
      `UPDATE partidos_live
       SET estado_juego = 'finalizado',
           finalizado_at = COALESCE(finalizado_at, NOW()),
           iniciado_at = COALESCE(iniciado_at, NOW()),
           mesa_payload = COALESCE($1::jsonb, mesa_payload),
           play_by_play_json = COALESCE($2::jsonb, play_by_play_json),
           eventos_json = COALESCE($3::jsonb, eventos_json),
           operadores_json = COALESCE($4::jsonb, operadores_json),
           analisis_json = COALESCE($5::jsonb, analisis_json),
           competencia_nombre = COALESCE($6, competencia_nombre, torneo_nombre),
           competencia_logo_url = COALESCE($7, competencia_logo_url, torneo_logo_url),
           cancha_sede = COALESCE($8, cancha_sede),
           pts_local = COALESCE($9, pts_local),
           pts_visitante = COALESCE($10, pts_visitante),
           id_torneo = COALESCE($11, id_torneo),
           publicado = COALESCE($12, publicado),
           updated_at = NOW()
       WHERE id_partido = $13
       RETURNING *`,
      [
        mesa_payload ? JSON.stringify(mesa_payload) : null,
        play_by_play_json ? JSON.stringify(play_by_play_json) : null,
        eventos_json ? JSON.stringify(eventos_json) : null,
        operadores_json ? JSON.stringify(operadores_json) : null,
        analisis_json ? JSON.stringify(analisis_json) : null,
        competencia_nombre || null,
        competencia_logo_url || null,
        cancha_sede || null,
        pts_local ?? null,
        pts_visitante ?? null,
        id_torneo || null,
        publicado,
        req.params.id,
      ]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Partido no encontrado' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/partidos-live/:id/finalizar-mesa]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: Eliminar un partido
app.delete('/api/partidos-live/:id', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Limpiar registros relacionados para evitar errores de llave foranea.
    await client.query(`DELETE FROM resultados WHERE id_partido = $1`, [req.params.id]);
    await client.query(`DELETE FROM estadisticas WHERE id_partido = $1`, [req.params.id]);
    await client.query(`DELETE FROM marcas_tiempo WHERE id_partido = $1`, [req.params.id]);
    await client.query(`DELETE FROM pizarra_tactica WHERE id_partido = $1`, [req.params.id]);

    const result = await client.query(
      `DELETE FROM partidos_live WHERE id_partido = $1 RETURNING id_partido`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Partido no encontrado' });
    }

    await client.query('COMMIT');
    res.json({ success: true, message: 'Partido eliminado correctamente' });
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors and return original error.
    }
    console.error('[DELETE /api/partidos-live/:id]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// ==========================================
// 15. ENDPOINTS: ESTADÍSTICAS (FASE 2)
// ==========================================

// GET: Estadísticas de un partido
app.get('/api/estadisticas/partido/:partidoId', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT e.*, j.nombres, j.apellido_paterno
       FROM estadisticas e
       LEFT JOIN jugadores j ON e.rut_jugador = j.rut_jugador
       WHERE e.id_partido = $1
       ORDER BY e.puntos DESC`,
      [req.params.partidoId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/estadisticas/partido/:partidoId]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear estadística
app.post('/api/estadisticas', authenticate, requireModule('scoreboard_live'), async (req, res) => {
  const { id_partido, rut_jugador, puntos, rebotes, asistencias, robos, tapones, faltas_cometidas, porcentaje_efectividad } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO estadisticas (id_partido, rut_jugador, puntos, rebotes, asistencias, robos, tapones, faltas_cometidas, porcentaje_efectividad)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [id_partido, rut_jugador, puntos, rebotes, asistencias, robos, tapones, faltas_cometidas, porcentaje_efectividad]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/estadisticas]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 16. ENDPOINTS: EVALUACIONES (FASE 2)
// ==========================================

// GET: Evaluaciones de un jugador. Staff/admin/superadmin ven cualquiera;
// el resto (apoderado, jugador, socio, etc.) solo puede ver las de sus
// propios pupilos — antes cualquiera con el módulo 'jugador' podía leer las
// evaluaciones de CUALQUIER rut solo cambiando el parámetro de la URL.
app.get('/api/evaluaciones/jugador/:rut', authenticate, requireAnyModule('evaluacion_staff', 'jugador'), soloCategoriasDelStaff((req) => [req.params.rut]), async (req, res) => {
  try {
    if (!(await tienePlantelCompleto(req.actor))) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      if (!pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(req.params.rut))) {
        return res.status(403).json({ error: 'No tienes acceso a las evaluaciones de ese deportista.' });
      }
    }
    const result = await pool.query(
      `SELECT * FROM evaluaciones WHERE rut_jugador = $1 ORDER BY fecha_evaluacion DESC`,
      [req.params.rut]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/evaluaciones/jugador/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear evaluación
app.post('/api/evaluaciones', authenticate, requireModule('evaluacion_staff'), soloCategoriasDelStaff((req) => [req.body?.rut_jugador]), async (req, res) => {
  const {
    rut_jugador, evaluador_rut, tipo_evaluacion,
    puntaje_tecnica, puntaje_actitud, puntaje_condicion, puntaje_mental,
    puntaje_coordinacion, puntaje_coordinacion_ocular, puntaje_equilibrio, puntaje_orientacion, lateralidad,
    comentarios, recomendaciones,
  } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO evaluaciones (
         rut_jugador, evaluador_rut, fecha_evaluacion, tipo_evaluacion,
         puntaje_tecnica, puntaje_actitud, puntaje_condicion, puntaje_mental,
         puntaje_coordinacion, puntaje_coordinacion_ocular, puntaje_equilibrio, puntaje_orientacion, lateralidad,
         comentarios, recomendaciones
       )
       VALUES ($1, $2, CURRENT_DATE, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        rut_jugador, evaluador_rut, tipo_evaluacion,
        puntaje_tecnica, puntaje_actitud, puntaje_condicion, puntaje_mental,
        puntaje_coordinacion, puntaje_coordinacion_ocular, puntaje_equilibrio, puntaje_orientacion, lateralidad || null,
        comentarios, recomendaciones,
      ]
    );
    res.json(result.rows[0]);

    // XP real por evaluación completada (deportiva o psicomotriz) — mismo
    // criterio que la asistencia: no bloquea la respuesta si falla.
    if (rut_jugador) {
      try {
        await pool.query(
          `INSERT INTO gamificacion_puntos (rut_jugador, tipo_logro, puntos_obtenidos, descripcion)
           VALUES ($1, 'evaluacion_completada', 30, $2)`,
          [rut_jugador, `Evaluación ${tipo_evaluacion || 'deportiva'} completada`]
        );
      } catch (xpErr) {
        console.error('[POST /api/evaluaciones] error sumando XP de evaluación:', xpErr.message);
      }
    }
  } catch (err) {
    console.error('[POST /api/evaluaciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 17. ENDPOINTS: GAMIFICACIÓN (FASE 2)
// ==========================================

// GET: Puntos de un jugador
app.get('/api/gamificacion/:rut', authenticate, requireModule('jugador'), async (req, res) => {
  try {
    if (!(await actorPuedeVerJugador(req.actor, req.params.rut))) {
      return res.status(403).json({ error: 'No tienes acceso a este deportista.' });
    }
    const result = await pool.query(
      `SELECT * FROM gamificacion_puntos WHERE rut_jugador = $1 ORDER BY fecha_logro DESC`,
      [req.params.rut]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/gamificacion/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear logro/puntos
app.post('/api/gamificacion', authenticate, requireAnyModule('evaluacion_staff', 'scoreboard_live', 'admin_dashboard'), async (req, res) => {
  const { rut_jugador, tipo_logro, puntos_obtenidos, descripcion } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO gamificacion_puntos (rut_jugador, tipo_logro, puntos_obtenidos, descripcion)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [rut_jugador, tipo_logro, puntos_obtenidos, descripcion]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/gamificacion]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 18. ENDPOINTS: MARCAS/RÉCORDS (FASE 2)
// ==========================================

// GET: Marcas de un jugador
app.get('/api/marcas/:rut', authenticate, requireModule('jugador'), async (req, res) => {
  try {
    if (!(await actorPuedeVerJugador(req.actor, req.params.rut))) {
      return res.status(403).json({ error: 'No tienes acceso a este deportista.' });
    }
    const result = await pool.query(
      `SELECT * FROM marcas_tiempo WHERE rut_jugador = $1 ORDER BY fecha_marca DESC`,
      [req.params.rut]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/marcas/:rut]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Registrar marca
app.post('/api/marcas', authenticate, requireAnyModule('evaluacion_staff', 'scoreboard_live', 'admin_dashboard'), async (req, res) => {
  const { rut_jugador, categoria, tipo_marca, valor_marca, unidad } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO marcas_tiempo (rut_jugador, categoria, tipo_marca, valor_marca, unidad, fecha_marca)
       VALUES ($1, $2, $3, $4, $5, CURRENT_DATE)
       RETURNING *`,
      [rut_jugador, categoria, tipo_marca, valor_marca, unidad]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/marcas]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 19. ENDPOINTS: RESULTADOS (FASE 2)
// ==========================================

// GET: Resultado de un partido
app.get('/api/resultados/partido/:partidoId', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM resultados WHERE id_partido = $1`,
      [req.params.partidoId]
    );
    res.json(result.rows[0] || {});
  } catch (err) {
    console.error('[GET /api/resultados/partido/:partidoId]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear resultado
app.post('/api/resultados', authenticate, requireModule('scoreboard_live'), async (req, res) => {
  const { id_partido, equipo_ganador, puntos_local, puntos_visitante, validado_por } = req.body;
  try {
    const diferencia = Math.abs(puntos_local - puntos_visitante);
    const result = await pool.query(
      `INSERT INTO resultados (id_partido, equipo_ganador, puntos_local, puntos_visitante, diferencia_puntos, validado_por)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [id_partido, equipo_ganador, puntos_local, puntos_visitante, diferencia, validado_por]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/resultados]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 20. ENDPOINTS: QUIZ (FASE 2)
// ==========================================

// GET: Todas las preguntas
// Staff/super_admin ven todas, también las despublicadas (igual que las
// pizarras): si no, al despublicar una desaparecía de "Mis Publicaciones" y
// no se podía volver a publicar. El resto solo ve las activas y dirigidas a
// la rama/categoría de sus propios pupilos.
app.get('/api/quiz', authenticate, requireModule('academia'), async (req, res) => {
  try {
    const esProfesor = ['staff', 'admin', 'super_admin'].includes(normalizarRol(req.actor.rol));
    const result = await pool.query(
      `SELECT * FROM quiz_preguntas ORDER BY dificultad ASC`
    );
    if (esProfesor) {
      return res.json(result.rows);
    }
    const pupilos = await obtenerPupilosDeActor(req.actor);
    res.json(result.rows.filter((q) => q.activo !== false && academiaContenidoEsVisibleParaPupilos(q, pupilos)));
  } catch (err) {
    console.error('[GET /api/quiz]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear pregunta. requireRole en vez de requireModule('academia'): ese
// módulo también lo tienen jugadores/apoderados, que antes podían crear
// preguntas llamando la API directo aunque ninguna pantalla lo permitiera.
app.post('/api/quiz', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff(), async (req, res) => {
  const { titulo, tipo_quiz, rama, pregunta, opciones_json, respuesta_correcta, dificultad, categorias_objetivo } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO quiz_preguntas (titulo, tipo_quiz, rama, pregunta, opciones_json, respuesta_correcta, dificultad, categorias_objetivo, creado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        titulo, tipo_quiz, rama, pregunta, JSON.stringify(opciones_json), respuesta_correcta, dificultad,
        JSON.stringify(categorias_objetivo || []), req.actor.rut,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/quiz]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT/DELETE: la PK real de quiz_preguntas es id_pregunta (no id) — la ruta
// usa :id por convención pero filtra por id_pregunta. A diferencia de
// materiales/videos/pizarras (dueño o admin), el quiz lo puede editar/borrar
// cualquier staff/admin/superadmin — con pocas cuentas de staff en el club,
// tiene más sentido que el banco de preguntas se mantenga entre todos.
app.put('/api/quiz/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), academiaParaCategoriasDelStaff(), async (req, res) => {
  const { titulo, tipo_quiz, rama, categorias_objetivo, pregunta, opciones_json, respuesta_correcta, dificultad, activo } = req.body;
  try {
    const existente = await pool.query('SELECT id_pregunta FROM quiz_preguntas WHERE id_pregunta = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Pregunta no encontrada.' });
    }
    const result = await pool.query(
      `UPDATE quiz_preguntas SET
         titulo = COALESCE($1, titulo), tipo_quiz = COALESCE($2, tipo_quiz), rama = COALESCE($3, rama),
         categorias_objetivo = COALESCE($4::jsonb, categorias_objetivo), pregunta = COALESCE($5, pregunta),
         opciones_json = COALESCE($6::json, opciones_json), respuesta_correcta = COALESCE($7, respuesta_correcta),
         dificultad = COALESCE($8, dificultad), activo = COALESCE($9, activo), updated_at = NOW()
       WHERE id_pregunta = $10
       RETURNING *`,
      [
        titulo ?? null, tipo_quiz ?? null, rama ?? null,
        categorias_objetivo !== undefined ? JSON.stringify(categorias_objetivo) : null,
        pregunta ?? null, opciones_json !== undefined ? JSON.stringify(opciones_json) : null,
        respuesta_correcta ?? null, dificultad ?? null,
        activo !== undefined ? Boolean(activo) : null,
        req.params.id,
      ]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/quiz/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/quiz/:id', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const existente = await pool.query('SELECT id_pregunta FROM quiz_preguntas WHERE id_pregunta = $1', [req.params.id]);
    if (existente.rows.length === 0) {
      return res.status(404).json({ error: 'Pregunta no encontrada.' });
    }
    await pool.query('DELETE FROM quiz_preguntas WHERE id_pregunta = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/quiz/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: registra la respuesta de un jugador a una pregunta (una sola vez por
// pregunta+jugador vía UNIQUE+ON CONFLICT — reintentar tras refrescar la
// página no duplica ni vuelve a otorgar puntos). Reemplaza el flujo anterior
// donde el frontend llamaba POST /api/gamificacion por separado sin dejar
// registro de a qué pregunta correspondía la respuesta.
app.post('/api/quiz/:id/responder', authenticate, requireModule('academia'), async (req, res) => {
  const { rut_jugador, opcion_seleccionada } = req.body;
  const rutJugador = String(rut_jugador || '').trim();
  if (!rutJugador || !opcion_seleccionada) {
    return res.status(400).json({ error: 'Falta el deportista o la opción elegida.' });
  }
  try {
    const rolNormalizado = normalizarRol(req.actor.rol);
    if (ROLES_JUGADORES_ACOTADOS.includes(rolNormalizado)) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      if (!pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(rutJugador))) {
        return res.status(403).json({ error: 'No puedes responder por ese deportista.' });
      }
    }

    const pregunta = (await pool.query(
      'SELECT id_pregunta, titulo, respuesta_correcta FROM quiz_preguntas WHERE id_pregunta = $1 AND activo = true',
      [req.params.id]
    )).rows[0];
    if (!pregunta) {
      return res.status(404).json({ error: 'Pregunta no encontrada.' });
    }

    const esCorrecta = opcion_seleccionada === pregunta.respuesta_correcta;
    const puntos = esCorrecta ? 50 : 0;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const insertado = await client.query(
        `INSERT INTO quiz_respuestas (id_pregunta, rut_jugador, opcion_seleccionada, es_correcta, puntos_obtenidos, respondido_por)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id_pregunta, rut_jugador) DO NOTHING
         RETURNING *`,
        [req.params.id, rutJugador, opcion_seleccionada, esCorrecta, puntos, req.actor.rut]
      );

      if (insertado.rows.length === 0) {
        await client.query('ROLLBACK');
        const previa = (await pool.query(
          'SELECT * FROM quiz_respuestas WHERE id_pregunta = $1 AND rut_jugador = $2',
          [req.params.id, rutJugador]
        )).rows[0];
        return res.json({ ...previa, duplicado: true });
      }

      if (esCorrecta) {
        await client.query(
          `INSERT INTO gamificacion_puntos (rut_jugador, tipo_logro, puntos_obtenidos, descripcion)
           VALUES ($1, 'quiz_correcto', $2, $3)`,
          [rutJugador, puntos, `Respuesta correcta: ${pregunta.titulo || 'Quiz'}`]
        );
      }

      await client.query('COMMIT');
      res.status(201).json({ ...insertado.rows[0], duplicado: false });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[POST /api/quiz/:id/responder]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: respuestas de una pregunta + quiénes de la audiencia objetivo (misma
// rama/categoría, vía academiaContenidoEsVisibleParaPupilos) todavía no
// respondieron. Uso exclusivo del dashboard de staff.
app.get('/api/quiz/:id/respuestas', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const pregunta = (await pool.query('SELECT * FROM quiz_preguntas WHERE id_pregunta = $1', [req.params.id])).rows[0];
    if (!pregunta) {
      return res.status(404).json({ error: 'Pregunta no encontrada.' });
    }

    const respuestas = (await pool.query(
      `SELECT qr.*, j.nombres, j.apellido_paterno, j.apellido_materno, j.rama, j.categoria
       FROM quiz_respuestas qr
       JOIN jugadores j ON j.rut_jugador = qr.rut_jugador
       WHERE qr.id_pregunta = $1
       ORDER BY qr.created_at ASC`,
      [req.params.id]
    )).rows;

    const todosJugadores = (await pool.query('SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria FROM jugadores')).rows;
    const rutsQueRespondieron = new Set(respuestas.map((r) => normalizarRutParaComparar(r.rut_jugador)));
    const audiencia = todosJugadores.filter((j) => academiaContenidoEsVisibleParaPupilos(pregunta, [{ rut_jugador: j.rut_jugador, rama: j.rama, categoria: j.categoria }]));
    const pendientes = audiencia.filter((j) => !rutsQueRespondieron.has(normalizarRutParaComparar(j.rut_jugador)));

    res.json({
      pregunta,
      respuestas,
      pendientes,
      resumen: {
        totalAudiencia: audiencia.length,
        totalRespondieron: respuestas.length,
        totalCorrectas: respuestas.filter((r) => r.es_correcta).length,
        totalIncorrectas: respuestas.filter((r) => !r.es_correcta).length,
      },
    });
  } catch (err) {
    console.error('[GET /api/quiz/:id/respuestas]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: registra que un jugador abrió/reprodujo un material de Academia
// (video interno o link externo). Fire-and-forget desde el frontend, no
// otorga puntos — solo mide alcance real. ON CONFLICT DO NOTHING = idempotente
// aunque se dispare más de una vez para el mismo material/jugador.
app.post('/api/academia-material-interacciones', authenticate, requireModule('academia'), async (req, res) => {
  const { comunicacion_id, rut_jugador } = req.body;
  const rutJugador = String(rut_jugador || '').trim();
  const comunicacionId = Number(comunicacion_id);
  if (!rutJugador || !Number.isFinite(comunicacionId)) {
    return res.status(400).json({ error: 'Falta el material o el deportista.' });
  }
  try {
    const rolNormalizado = normalizarRol(req.actor.rol);
    if (ROLES_JUGADORES_ACOTADOS.includes(rolNormalizado)) {
      const pupilos = await obtenerPupilosDeActor(req.actor);
      if (!pupilos.some((p) => normalizarRutParaComparar(p.rut_jugador) === normalizarRutParaComparar(rutJugador))) {
        return res.status(403).json({ error: 'No puedes registrar interacción por ese deportista.' });
      }
    }
    const result = await pool.query(
      `INSERT INTO academia_material_interacciones (comunicacion_id, rut_jugador)
       VALUES ($1, $2)
       ON CONFLICT (comunicacion_id, rut_jugador) DO NOTHING
       RETURNING *`,
      [comunicacionId, rutJugador]
    );
    res.status(201).json({ ok: true, duplicado: result.rows.length === 0 });
  } catch (err) {
    console.error('[POST /api/academia-material-interacciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: quiénes interactuaron con un material + quiénes de la audiencia
// objetivo todavía no. Uso exclusivo del dashboard de staff.
app.get('/api/academia-material-interacciones/:comunicacionId', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const material = (await pool.query('SELECT * FROM comunicaciones WHERE id = $1', [req.params.comunicacionId])).rows[0];
    if (!material || !String(material.tipo || '').toLowerCase().startsWith('academia-')) {
      return res.status(404).json({ error: 'Material no encontrado.' });
    }

    const interacciones = (await pool.query(
      `SELECT ai.*, j.nombres, j.apellido_paterno, j.apellido_materno, j.rama, j.categoria
       FROM academia_material_interacciones ai
       JOIN jugadores j ON j.rut_jugador = ai.rut_jugador
       WHERE ai.comunicacion_id = $1
       ORDER BY ai.primera_apertura ASC`,
      [req.params.comunicacionId]
    )).rows;

    const todosJugadores = (await pool.query('SELECT rut_jugador, nombres, apellido_paterno, apellido_materno, rama, categoria FROM jugadores')).rows;
    const rutsQueInteractuaron = new Set(interacciones.map((r) => normalizarRutParaComparar(r.rut_jugador)));
    const audiencia = todosJugadores.filter((j) => academiaContenidoEsVisibleParaPupilos(material, [{ rut_jugador: j.rut_jugador, rama: j.rama, categoria: j.categoria }]));
    const pendientes = audiencia.filter((j) => !rutsQueInteractuaron.has(normalizarRutParaComparar(j.rut_jugador)));

    res.json({
      material,
      interacciones,
      pendientes,
      resumen: { totalAudiencia: audiencia.length, totalInteractuaron: interacciones.length },
    });
  } catch (err) {
    console.error('[GET /api/academia-material-interacciones/:comunicacionId]', err);
    res.status(500).json({ error: err.message });
  }
});

// GET: ranking de puntos/nivel por jugador, filtrable por rama/categoría.
// LEFT JOIN para que también aparezcan jugadores con 0 puntos (no solo los
// que ya tienen registros en gamificacion_puntos).
app.get('/api/academia/ranking', authenticate, requireRole('staff', 'admin', 'super_admin'), async (req, res) => {
  try {
    const rama = String(req.query.rama || '').trim() || null;
    // Una o varias categorías separadas por coma; null = todas.
    const listaCategorias = String(req.query.categoria || '').split(',').map((c) => c.trim().toLowerCase()).filter(Boolean);
    // Staff con categorías asignadas: el ranking nunca sale de ellas.
    const categoriasStaff = await categoriasDeStaff(req.actor);
    const permitidas = categoriasStaff.length
      ? (listaCategorias.length ? listaCategorias.filter((c) => categoriasStaff.includes(c)) : categoriasStaff)
      : listaCategorias;
    const categoria = permitidas.length ? permitidas : (categoriasStaff.length ? ['__ninguna__'] : null);
    const alcanceStaff = await alcanceDeStaff(req.actor);
    const ramasStaff = alcanceStaff.ramas;
    const result = await pool.query(
      `SELECT j.rut_jugador, j.nombres, j.apellido_paterno, j.apellido_materno, j.rama, j.categoria,
              COALESCE(SUM(gp.puntos_obtenidos), 0) AS xp_total,
              COUNT(gp.id_logro) AS logros_totales
       FROM jugadores j
       LEFT JOIN gamificacion_puntos gp ON gp.rut_jugador = j.rut_jugador
       WHERE ($1::text IS NULL OR LOWER(TRIM(j.rama)) = LOWER(TRIM($1))) AND ($2::text[] IS NULL OR LOWER(TRIM(j.categoria)) = ANY($2::text[]))
         AND (cardinality($3::text[]) = 0 OR LOWER(TRIM(j.rama)) = ANY($3::text[]))
       GROUP BY j.rut_jugador, j.nombres, j.apellido_paterno, j.apellido_materno, j.rama, j.categoria
       ORDER BY xp_total DESC, j.apellido_paterno ASC`,
      [rama, categoria, ramasStaff]
    );
    // El filtro SQL va por categoría; acá se aplica el par rama|categoría del staff.
    const filas = result.rows.filter((fila) => enAlcance(alcanceStaff, fila)).map((fila, idx) => ({
      ...fila,
      xp_total: Number(fila.xp_total),
      posicion: idx + 1,
      nivel: calcularNivelDesdeXPTotal(fila.xp_total),
    }));
    res.json(filas);
  } catch (err) {
    console.error('[GET /api/academia/ranking]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 21. ENDPOINTS: PIZARRA TÁCTICA (FASE 2)
// ==========================================

// GET: Tácticas de un partido
app.get('/api/pizarra/partido/:partidoId', authenticate, requireModule('scoreboard_live'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM pizarra_tactica WHERE id_partido = $1 ORDER BY fecha_tactica DESC`,
      [req.params.partidoId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/pizarra/partido/:partidoId]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear táctica
app.post('/api/pizarra', authenticate, requireModule('scoreboard_live'), async (req, res) => {
  const { id_partido, entrenador_rut, nombre_tactica, descripcion, formacion, zona_defensa, zona_ataque } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO pizarra_tactica (id_partido, entrenador_rut, nombre_tactica, descripcion, formacion, zona_defensa, zona_ataque)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id_partido, entrenador_rut, nombre_tactica, descripcion, formacion, zona_defensa, zona_ataque]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/pizarra]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 22. ENDPOINTS: MIGRACIÓN PAGOS (FASE 2)
// ==========================================

// GET: Pagos migrados
app.get('/api/migracion-pagos', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM migracion_pagos ORDER BY fecha_migracion DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/migracion-pagos]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Crear registro de migración
app.post('/api/migracion-pagos', authenticate, requireModule('validacion_pagos'), async (req, res) => {
  const { rut_jugador, nombre_jugador, mes_pago, año_pago, monto_pago, estado_pago, metodo_pago } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO migracion_pagos (rut_jugador, nombre_jugador, mes_pago, año_pago, monto_pago, estado_pago, metodo_pago)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [rut_jugador, nombre_jugador, mes_pago, año_pago, monto_pago, estado_pago, metodo_pago]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/migracion-pagos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 23. ENDPOINTS: JUGADORES VISITA (FASE 2)
// ==========================================

// GET: Jugadores en visita/prueba
app.get('/api/jugadores-visita', authenticate, requireModule('invitados'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM jugadores_visita ORDER BY fecha_visita DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/jugadores-visita]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: Registrar jugador en visita
app.post('/api/jugadores-visita', authenticate, requireModule('invitados'), async (req, res) => {
  const {
    rut_visita,
    nombres,
    apellido_paterno,
    apellido_materno,
    club_procedencia,
    rama,
    categoria,
    posicion,
    contacto_apoderado,
    telefono_contacto,
    club_logo_url,
    foto_jugador,
  } = req.body;
  try {
    const columnasVisita = await obtenerColumnasTabla('jugadores_visita');
    const columnas = ['rut_visita', 'nombres', 'apellido_paterno', 'apellido_materno', 'club_procedencia', 'rama', 'categoria', 'posicion', 'contacto_apoderado', 'telefono_contacto', 'fecha_visita'];
    const valores = [rut_visita, nombres, apellido_paterno, apellido_materno, club_procedencia, rama, categoria, posicion, contacto_apoderado, telefono_contacto];

    if (club_logo_url !== undefined && columnasVisita.has('club_logo_url')) {
      columnas.splice(columnas.length - 1, 0, 'club_logo_url');
      valores.push(club_logo_url);
    } else if (foto_jugador !== undefined && columnasVisita.has('foto_jugador')) {
      columnas.splice(columnas.length - 1, 0, 'foto_jugador');
      valores.push(foto_jugador);
    }

    const placeholders = columnas.slice(0, -1).map((_columna, indice) => `$${indice + 1}`).join(', ');

    const result = await pool.query(
      `INSERT INTO jugadores_visita (${columnas.join(', ')})
       VALUES (${placeholders}, CURRENT_DATE)
       RETURNING *`,
      valores
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/jugadores-visita]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: Actualizar resultado de prueba
app.put('/api/jugadores-visita/:id', authenticate, requireModule('invitados'), async (req, res) => {
  const { prueba_realizada, resultado_prueba, reclutado, observaciones, club_logo_url, foto_jugador } = req.body;
  try {
    const columnasVisita = await obtenerColumnasTabla('jugadores_visita');
    const sets = [
      'prueba_realizada = $1',
      'resultado_prueba = $2',
      'reclutado = $3',
      'observaciones = $4',
    ];
    const valores = [prueba_realizada, resultado_prueba, reclutado, observaciones];

    if (club_logo_url !== undefined && columnasVisita.has('club_logo_url')) {
      sets.push(`club_logo_url = $${valores.length + 1}`);
      valores.push(club_logo_url);
    } else if (foto_jugador !== undefined && columnasVisita.has('foto_jugador')) {
      sets.push(`foto_jugador = $${valores.length + 1}`);
      valores.push(foto_jugador);
    }

    sets.push(`updated_at = NOW()`);
    valores.push(req.params.id);

    const result = await pool.query(
      `UPDATE jugadores_visita 
       SET ${sets.join(', ')}
       WHERE id_visita = $${valores.length}
       RETURNING *`,
      valores
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/jugadores-visita/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 24. ENDPOINTS: AUDITORIA (FASE 3)
// ==========================================

// Usuarios y Cuentas -> "No vienen hace N semanas": deportistas activos sin
// ningún "presente" en pasar lista en ese tiempo, solo si su categoría sí
// tuvo listas (si nadie pasó lista, no hay cómo saberlo). Se excluyen los
// que entraron hace poco y los que tienen una ausencia prolongada vigente.
app.get('/api/asistencia/inactividad', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const semanas = Math.min(Math.max(Number.parseInt(String(req.query.semanas || '4'), 10) || 4, 2), 26);
  const rutSql = (col) => `REPLACE(REPLACE(UPPER(TRIM(${col})), '.', ''), '-', '')`;
  try {
    const { rows } = await pool.query(
      `WITH corte AS (SELECT (CURRENT_DATE - ($1::int * 7)) AS desde),
       por_jugador AS (
         SELECT ${rutSql('a.rut_jugador')} AS rut,
                MAX(a.fecha) FILTER (WHERE LOWER(a.estado_asistencia) = 'presente') AS ultima_presencia,
                COUNT(*) FILTER (WHERE a.fecha >= (SELECT desde FROM corte)) AS listas_recientes,
                COUNT(*) FILTER (WHERE a.fecha >= (SELECT desde FROM corte) AND LOWER(a.estado_asistencia) = 'ausente') AS ausencias_recientes
         FROM asistencia a GROUP BY 1
       ),
       categorias_con_lista AS (
         SELECT DISTINCT LOWER(TRIM(categoria)) AS categoria FROM asistencia
         WHERE fecha >= (SELECT desde FROM corte) AND COALESCE(TRIM(categoria), '') <> ''
       )
       SELECT j.rut_jugador, j.nombres, j.apellido_paterno, j.rama, j.categoria,
              p.ultima_presencia, COALESCE(p.listas_recientes, 0)::int AS listas_recientes,
              COALESCE(p.ausencias_recientes, 0)::int AS ausencias_recientes
       FROM jugadores j
       LEFT JOIN por_jugador p ON p.rut = ${rutSql('j.rut_jugador')}
       WHERE LOWER(TRIM(COALESCE(j.estado, ''))) <> ALL($2)
         AND LOWER(TRIM(COALESCE(j.categoria, ''))) IN (SELECT categoria FROM categorias_con_lista)
         AND (p.ultima_presencia IS NULL OR p.ultima_presencia < (SELECT desde FROM corte))
         AND (j.fecha_ingreso IS NULL OR j.fecha_ingreso < (SELECT desde FROM corte))
         AND NOT EXISTS (
           SELECT 1 FROM ausencias_jugador au
           WHERE au.rut_jugador = j.rut_jugador AND au.confirmada_vuelta = false
             AND (au.fecha_fin >= CURRENT_DATE OR au.tipo = 'lesion')
         )
       ORDER BY j.categoria, j.rama, j.apellido_paterno, j.nombres`,
      [semanas, [...ESTADOS_PERSONA_INACTIVOS]]
    );
    res.json({ semanas, jugadores: rows });
  } catch (err) {
    console.error('[GET /api/asistencia/inactividad]', err);
    res.status(500).json({ error: 'No se pudo calcular quiénes dejaron de venir.' });
  }
});

// Usuarios y Cuentas -> Altas y bajas: activaciones/desactivaciones con motivo.
app.get('/api/historial-estados', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const desde = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.desde || '')) ? req.query.desde : null;
  try {
    const { rows } = await pool.query(
      `SELECT * FROM historial_estado_personas
       WHERE fecha >= COALESCE($1::date, NOW() - INTERVAL '13 months')
       ORDER BY fecha DESC LIMIT 2000`,
      [desde]
    );
    res.json(rows);
  } catch (err) {
    console.error('[GET /api/historial-estados]', err);
    res.status(500).json({ error: 'No se pudo leer el historial de altas y bajas.' });
  }
});

app.get('/api/auditoria', authenticate, requireModule('auditoria'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM auditoria ORDER BY fecha_accion DESC LIMIT 100`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/auditoria]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 25. ENDPOINTS: STAFF (FASE 3)
// ==========================================

app.get('/api/staff', authenticate, requireAnyModule('admin_dashboard', 'asistencia_staff', 'horarios_entrenamiento'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM staff WHERE activo = true ORDER BY apellido_paterno ASC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/staff]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/staff', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  const { rut_staff, nombres, apellido_paterno, apellido_materno, cargo, rama, email, telefono } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO staff (rut_staff, nombres, apellido_paterno, apellido_materno, cargo, rama, email, telefono, fecha_ingreso)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_DATE)
       RETURNING *`,
      [rut_staff, nombres, apellido_paterno, apellido_materno, cargo, rama, email, telefono]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/staff]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 26. ENDPOINTS: TORNEOS (FASE 3)
// ==========================================

// Lectura pública (mismo criterio que GET /api/partidos-live y GET
// /api/resultados/partido/:id): cualquiera puede ver qué torneos existen y su
// tabla de posiciones, incluso sin sesión, para mostrarlo en la fachada
// pública. Crear/editar torneos sigue exigiendo admin o staff con Mesa.
// Equipos esperados por categoría del torneo: { "SUB-13": 4, ... } (enteros 0-64).
const limpiarEquiposEsperados = (valor) => {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) return null;
  const limpio = {};
  Object.entries(valor).slice(0, 40).forEach(([cat, n]) => {
    const clave = String(cat || '').trim().slice(0, 60);
    const num = Math.round(Number(n));
    if (clave && Number.isFinite(num) && num > 0) limpio[clave] = Math.min(num, 64);
  });
  return limpio;
};

app.get('/api/torneos', async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM torneos ORDER BY fecha_inicio DESC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/torneos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/torneos', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { nombre_torneo, rama, categoria, fecha_inicio, fecha_fin, ubicacion, organizador, cantidad_equipos, formato, tipo, tipo_formato, publicar_resultado_en_muro, logo_url, categorias, mostrar_en_portada, equipos_esperados } = req.body;
  const tipoFinal = tipo === 'externo' ? 'externo' : 'interno';
  const tipoFormatoFinal = tipo_formato === 'eliminacion_directa' ? 'eliminacion_directa' : 'liga';
  if (tipoFinal === 'externo' && !String(organizador || '').trim()) {
    return res.status(400).json({ error: 'Indica el club u organización que organiza el torneo externo.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO torneos (nombre_torneo, rama, categoria, fecha_inicio, fecha_fin, ubicacion, organizador, cantidad_equipos, formato, estado, tipo, tipo_formato, publicar_resultado_en_muro, logo_url, categorias, mostrar_en_portada, equipos_esperados)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'activo', $10, $11, $12, $13, $14, $15, $16::jsonb)
       RETURNING *`,
      [nombre_torneo, rama, categoria, fecha_inicio, fecha_fin, ubicacion, organizador, cantidad_equipos, formato, tipoFinal, tipoFormatoFinal, publicar_resultado_en_muro !== false, logo_url || null, categorias || null, mostrar_en_portada === true, JSON.stringify(limpiarEquiposEsperados(equipos_esperados) || {})]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/torneos]', err);
    res.status(500).json({ error: err.message });
  }
});

// PUT: editar un torneo — tanto los campos de gestión (estado, ganador,
// etc., sin los cuales "ganador"/"estado" quedaban huérfanos en el esquema)
// como los datos básicos (nombre, fechas, formato...). Edición parcial: solo
// se tocan las columnas que vienen en el body. Si se marca como finalizado
// con un ganador, dispara el post automático al Muro (según el opt-out del
// propio torneo).
app.put('/api/torneos/:id', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const {
    estado, ganador, subcampeon, premios, publicar_resultado_en_muro,
    nombre_torneo, rama, categoria, fecha_inicio, fecha_fin, ubicacion, organizador, tipo, tipo_formato, cantidad_equipos,
    logo_url, categorias, mostrar_en_portada, costos, quinteto_publicado, equipos_esperados,
  } = req.body;
  try {
    const actual = (await pool.query('SELECT * FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (!actual) {
      return res.status(404).json({ error: 'Torneo no encontrado.' });
    }

    const tipoFinal = tipo === 'externo' ? 'externo' : (tipo === 'interno' ? 'interno' : actual.tipo);
    const organizadorFinal = organizador !== undefined ? organizador : actual.organizador;
    if (tipoFinal === 'externo' && !String(organizadorFinal || '').trim()) {
      return res.status(400).json({ error: 'Indica el club u organización que organiza el torneo externo.' });
    }

    // Cambiar el formato de un torneo que ya tiene equipos o cuadro armado
    // dejaría partidos_live apuntando a rondas/posiciones que no
    // corresponden al nuevo formato — se bloquea antes de tocar nada.
    if (tipo_formato && tipo_formato !== actual.tipo_formato) {
      const tieneEquipos = Number((await pool.query(
        'SELECT COUNT(*) FROM torneo_equipos WHERE id_torneo = $1', [req.params.id]
      )).rows[0].count) > 0;
      if (tieneEquipos || actual.bracket_generado) {
        return res.status(400).json({ error: 'No se puede cambiar el formato de un torneo que ya tiene equipos o cuadro generado.' });
      }
    }

    const result = await pool.query(
      `UPDATE torneos SET
        estado = COALESCE($1, estado),
        ganador = COALESCE($2, ganador),
        "subcampeón" = COALESCE($3, "subcampeón"),
        premios = COALESCE($4, premios),
        publicar_resultado_en_muro = COALESCE($5, publicar_resultado_en_muro),
        nombre_torneo = COALESCE($6, nombre_torneo),
        rama = COALESCE($7, rama),
        categoria = COALESCE($8, categoria),
        fecha_inicio = COALESCE($9, fecha_inicio),
        fecha_fin = COALESCE($10, fecha_fin),
        ubicacion = COALESCE($11, ubicacion),
        organizador = COALESCE($12, organizador),
        tipo = COALESCE($13, tipo),
        tipo_formato = COALESCE($14, tipo_formato),
        cantidad_equipos = COALESCE($15, cantidad_equipos),
        logo_url = COALESCE($17, logo_url),
        categorias = COALESCE($18, categorias),
        mostrar_en_portada = COALESCE($19, mostrar_en_portada),
        costos = COALESCE($20::jsonb, costos),
        quinteto_publicado = COALESCE($21, quinteto_publicado),
        equipos_esperados = COALESCE($22::jsonb, equipos_esperados),
        updated_at = NOW()
       WHERE id_torneo = $16
       RETURNING *`,
      [
        estado || null, ganador || null, subcampeon || null, premios || null, publicar_resultado_en_muro ?? null,
        nombre_torneo || null, rama || null, categoria || null, fecha_inicio || null, fecha_fin || null,
        ubicacion || null, organizador || null, tipo || null, tipo_formato || null, cantidad_equipos || null,
        req.params.id,
        logo_url ?? null, categorias ?? null, typeof mostrar_en_portada === 'boolean' ? mostrar_en_portada : null,
        costos ? JSON.stringify(costos) : null,
        typeof quinteto_publicado === 'boolean' ? quinteto_publicado : null,
        equipos_esperados !== undefined ? JSON.stringify(limpiarEquiposEsperados(equipos_esperados) || {}) : null,
      ]
    );
    if (estado === 'finalizado' && ganador) {
      await publicarResultadoTorneoEnMuro(req.params.id);
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/torneos/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// DELETE: borra un torneo y todo lo que le pertenece. torneo_equipos cae
// solo (FK con ON DELETE CASCADE), pero partidos_live.id_torneo es un
// vínculo débil sin FK (a propósito, ver comentario donde se agrega la
// columna) — si no se borran a mano acá, quedan partidos huérfanos
// apuntando a un id_torneo que ya no existe.
app.delete('/api/torneos/:id', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const torneo = (await client.query('SELECT id_torneo FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (!torneo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Torneo no encontrado.' });
    }
    await client.query('DELETE FROM partidos_live WHERE id_torneo = $1', [req.params.id]);
    await client.query('DELETE FROM torneos WHERE id_torneo = $1', [req.params.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[DELETE /api/torneos/:id]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// POST: arma el cuadro de eliminación directa emparejando los equipos ya
// agregados por orden de alta (equipo 1 vs 2, 3 vs 4, ...) — sin sorteo ni
// sembrado, alcanza para un club chico. No exige potencia de 2: si sobran
// equipos, los primeros pasan directo a la ronda 2 (ver calcularEmparejamientos).
app.post('/api/torneos/:id/generar-cuadro', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    const torneo = (await pool.query('SELECT * FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (!torneo) {
      return res.status(404).json({ error: 'Torneo no encontrado.' });
    }
    if (torneo.tipo_formato !== 'eliminacion_directa') {
      return res.status(400).json({ error: 'Este torneo no es de formato eliminación directa.' });
    }
    if (torneo.bracket_generado) {
      return res.status(400).json({ error: 'El cuadro de este torneo ya fue generado.' });
    }

    const equipos = (await pool.query('SELECT * FROM torneo_equipos WHERE id_torneo = $1 ORDER BY id_equipo ASC', [req.params.id])).rows;
    if (equipos.length < 2) {
      return res.status(400).json({ error: 'Necesitas al menos 2 equipos para generar el cuadro.' });
    }

    // Reclamo atómico antes de insertar: si dos requests llegan casi juntos
    // (doble click), la primera en ejecutar este UPDATE gana y la segunda
    // encuentra bracket_generado ya en true y no llega a duplicar partidos.
    const reclamo = await pool.query(
      `UPDATE torneos SET bracket_generado = true WHERE id_torneo = $1 AND bracket_generado = false RETURNING id_torneo`,
      [req.params.id]
    );
    if (reclamo.rows.length === 0) {
      return res.status(400).json({ error: 'El cuadro de este torneo ya fue generado.' });
    }

    const { partidosReales, pasesDirectos, totalRondas } = calcularEmparejamientos(equipos);
    const meta = { rama: torneo.rama, categoria: torneo.categoria, torneoNombre: torneo.nombre_torneo };

    for (const { posicion, local, visita } of partidosReales) {
      await colocarEnBracket(req.params.id, 1, posicion, true, local, meta);
      await colocarEnBracket(req.params.id, 1, posicion, false, visita, meta);
    }
    for (const { posicion, esLocal, equipo } of pasesDirectos) {
      await colocarEnBracket(req.params.id, 2, posicion, esLocal, equipo, meta);
    }

    res.json({ ok: true, rondas: totalRondas, partidosCreados: partidosReales.length, pasesDirectos: pasesDirectos.length });
  } catch (err) {
    console.error('[POST /api/torneos/:id/generar-cuadro]', err);
    res.status(500).json({ error: err.message });
  }
});

// Coloca un equipo en un lado (local o visita) de la posición de un cuadro
// de eliminación directa. Si el partido en esa (ronda, posicion) todavía no
// existe, lo crea con ese lado lleno y el otro vacío (a la espera de un
// pase directo o de que se resuelva el cruce que lo alimenta); si ya
// existe, solo actualiza ese lado sin tocar el otro. Un mismo helper cubre
// armar la ronda 1, colocar los pases directos, y el avance de ganadores.
const colocarEnBracket = async (idTorneo, ronda, posicion, esLocal, equipo, meta) => {
  const nombre = equipo.nombre_equipo || equipo.nombre || null;
  const idEquipo = equipo.id_equipo ?? equipo.id ?? null;
  const logo = equipo.logo_url || equipo.logo || null;

  const existente = (await pool.query(
    `SELECT id_partido FROM partidos_live WHERE id_torneo = $1 AND ronda_bracket = $2 AND posicion_bracket = $3`,
    [idTorneo, ronda, posicion]
  )).rows[0];

  if (existente) {
    const columnas = esLocal
      ? 'equipo_local = $1, id_equipo_local = $2, logo_local_url = $3'
      : 'equipo_visitante = $1, id_equipo_visitante = $2, logo_visitante_url = $3';
    await pool.query(`UPDATE partidos_live SET ${columnas} WHERE id_partido = $4`, [nombre, idEquipo, logo, existente.id_partido]);
    return;
  }

  const columnasLocal = esLocal ? [nombre, idEquipo, logo] : [null, null, null];
  const columnasVisita = esLocal ? [null, null, null] : [nombre, idEquipo, logo];
  await pool.query(
    `INSERT INTO partidos_live (id_torneo, ronda_bracket, posicion_bracket, equipo_local, equipo_visitante,
     id_equipo_local, id_equipo_visitante, logo_local_url, logo_visitante_url, estado_juego, rama, categoria,
     torneo_nombre, pts_local, pts_visitante)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pendiente',$10,$11,$12,0,0)`,
    [idTorneo, ronda, posicion, columnasLocal[0], columnasVisita[0], columnasLocal[1], columnasVisita[1],
     columnasLocal[2], columnasVisita[2], meta.rama, meta.categoria, meta.torneoNombre]
  );
};

// Al finalizar un partido de bracket, coloca a su ganador en el lado que le
// corresponde (según la paridad de su posición) del partido de la ronda
// siguiente — sin esperar a que ningún "hermano" termine, cada partido
// escribe su propio resultado de forma independiente. Si esta era la
// última ronda, cierra el torneo (ganador + estado) y dispara el post al
// Muro.
const avanzarGanadorBracket = async (partido) => {
  const { id_torneo, ronda_bracket, posicion_bracket } = partido;
  if (ronda_bracket == null || posicion_bracket == null) return;

  const totalEquipos = Number((await pool.query(
    'SELECT COUNT(*) FROM torneo_equipos WHERE id_torneo = $1', [id_torneo]
  )).rows[0].count);
  const totalRondas = Math.ceil(Math.log2(totalEquipos || 1));
  const ganador = (p) => (Number(p.pts_local) >= Number(p.pts_visitante))
    ? { id_equipo: p.id_equipo_local, nombre_equipo: p.equipo_local, logo_url: p.logo_local_url }
    : { id_equipo: p.id_equipo_visitante, nombre_equipo: p.equipo_visitante, logo_url: p.logo_visitante_url };

  if (ronda_bracket >= totalRondas) {
    const campeon = ganador(partido);
    await pool.query(
      `UPDATE torneos SET ganador = $1, estado = 'finalizado' WHERE id_torneo = $2 AND ganador IS NULL`,
      [campeon.nombre_equipo, id_torneo]
    );
    await publicarResultadoTorneoEnMuro(id_torneo);
    return;
  }

  const rondaSiguiente = ronda_bracket + 1;
  const posicionSiguiente = Math.floor(posicion_bracket / 2);
  const esLocal = posicion_bracket % 2 === 0;
  const meta = { rama: partido.rama, categoria: partido.categoria, torneoNombre: partido.torneo_nombre };
  await colocarEnBracket(id_torneo, rondaSiguiente, posicionSiguiente, esLocal, ganador(partido), meta);
};

// Mismo molde que el post automático al subir un video de Academia (ver
// POST /api/academia-videos): inserta directo en comunicaciones con un tipo
// propio y un enlace débil (torneo_id) al origen. No hace nada si el torneo
// optó por no publicar, o si todavía no tiene ganador.
const publicarResultadoTorneoEnMuro = async (idTorneo) => {
  const torneo = (await pool.query('SELECT * FROM torneos WHERE id_torneo = $1', [idTorneo])).rows[0];
  if (!torneo || !torneo.publicar_resultado_en_muro || !torneo.ganador) return;
  await pool.query(
    `INSERT INTO comunicaciones (titulo, cuerpo_texto, tipo, rama, categoria, urgencia, solicita_asistencia, reacciones, asistencias, torneo_id)
     VALUES ($1, $2, 'Torneo', $3, $4, 'Baja', false, '{}', '[]', $5)`,
    [
      `🏆 ${torneo.nombre_torneo}: campeón ${torneo.ganador}`,
      `${torneo.ganador} se consagró campeón de "${torneo.nombre_torneo}".`,
      torneo.rama, torneo.categoria, idTorneo,
    ]
  );
};

// GET: equipos reales (nombre + logo) registrados para un torneo. Pública,
// mismo criterio que el resto de las rutas de lectura de torneos.
app.get('/api/torneos/:id/equipos', authenticateOpcional, async (req, res) => {
  try {
    const gestiona = await puedeGestionarTorneos(req.actor);
    const result = await pool.query(
      `SELECT ${gestiona ? '*' : 'id_equipo, id_torneo, nombre_equipo, logo_url, id_club, categoria, es_del_club, color_primario, color_secundario'}
       FROM torneo_equipos WHERE id_torneo = $1 ORDER BY categoria ASC, nombre_equipo ASC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/torneos/:id/equipos]', err);
    res.status(500).json({ error: err.message });
  }
});

// POST: agregar/actualizar un equipo de un torneo. ON CONFLICT lo hace
// idempotente ante un doble submit del formulario.
app.post('/api/torneos/:id/equipos', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { nombre_equipo, logo_url, id_club, categoria, es_del_club, color_primario, color_secundario } = req.body;
  const color = (c) => (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : null);
  if (!String(nombre_equipo || '').trim()) {
    return res.status(400).json({ error: 'Falta el nombre del equipo.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO torneo_equipos (id_torneo, nombre_equipo, logo_url, id_club, categoria, es_del_club, color_primario, color_secundario)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id_torneo, nombre_equipo, categoria) DO UPDATE SET logo_url = EXCLUDED.logo_url, id_club = EXCLUDED.id_club, es_del_club = EXCLUDED.es_del_club,
         color_primario = COALESCE(torneo_equipos.color_primario, EXCLUDED.color_primario),
         color_secundario = COALESCE(torneo_equipos.color_secundario, EXCLUDED.color_secundario)
       RETURNING *`,
      [req.params.id, nombre_equipo.trim(), logo_url || null, id_club || null, String(categoria || '').trim(), es_del_club === true, color(color_primario), color(color_secundario)]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/torneos/:id/equipos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torneos/:id/equipos/:idEquipo', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    const result = await pool.query(
      `DELETE FROM torneo_equipos WHERE id_equipo = $1 AND id_torneo = $2 RETURNING id_equipo`,
      [req.params.idEquipo, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Equipo no encontrado en este torneo.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/torneos/:id/equipos/:idEquipo]', err);
    res.status(500).json({ error: err.message });
  }
});

// Inscripción de un equipo: nombre/logo/categoría y el seguimiento de pago.
app.put('/api/torneos/:id/equipos/:idEquipo', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { nombre_equipo, logo_url, categoria, es_del_club, monto_inscripcion, monto_pagado, fecha_pago, nota_pago, color_primario, color_secundario } = req.body;
  const colorValido = (c) => (c === undefined ? undefined : (/^#[0-9a-f]{6}$/i.test(String(c || '')) ? String(c).toLowerCase() : null));
  const entero = (v) => (v === undefined || v === null || v === '' ? null : Math.max(0, Math.round(Number(v)) || 0));
  try {
    const result = await pool.query(
      `UPDATE torneo_equipos SET
         nombre_equipo = COALESCE($3, nombre_equipo),
         logo_url = COALESCE($4, logo_url),
         categoria = COALESCE($5, categoria),
         es_del_club = COALESCE($6, es_del_club),
         monto_inscripcion = CASE WHEN $7::boolean THEN $8::int ELSE monto_inscripcion END,
         monto_pagado = COALESCE($9, monto_pagado),
         fecha_pago = CASE WHEN $10::boolean THEN $11::date ELSE fecha_pago END,
         nota_pago = COALESCE($12, nota_pago)
       WHERE id_equipo = $1 AND id_torneo = $2
       RETURNING *`,
      [
        req.params.idEquipo, req.params.id,
        nombre_equipo ? String(nombre_equipo).trim() : null, logo_url ?? null,
        categoria !== undefined ? String(categoria || '').trim() : null,
        typeof es_del_club === 'boolean' ? es_del_club : null,
        monto_inscripcion !== undefined, entero(monto_inscripcion),
        entero(monto_pagado),
        fecha_pago !== undefined, fecha_pago || null,
        nota_pago ?? null,
      ]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Equipo no encontrado en este torneo.' });
    if (color_primario !== undefined || color_secundario !== undefined) {
      // Un club tiene los mismos colores en todas sus categorías.
      const colores = await pool.query(
        `UPDATE torneo_equipos SET
           color_primario = CASE WHEN $3::boolean THEN $4 ELSE color_primario END,
           color_secundario = CASE WHEN $5::boolean THEN $6 ELSE color_secundario END
         WHERE id_torneo = $1 AND LOWER(TRIM(nombre_equipo)) = LOWER(TRIM($2)) RETURNING *`,
        [req.params.id, result.rows[0].nombre_equipo,
          color_primario !== undefined, colorValido(color_primario) ?? null,
          color_secundario !== undefined, colorValido(color_secundario) ?? null]
      );
      return res.json(colores.rows.find((r) => String(r.id_equipo) === String(req.params.idEquipo)) || result.rows[0]);
    }
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Ya existe un equipo con ese nombre en esa categoría.' });
    console.error('[PUT /api/torneos/:id/equipos/:idEquipo]', err);
    res.status(500).json({ error: err.message });
  }
});

// Muro del torneo (público, igual que el resto de lecturas de torneos): todo
// lo que ve un deportista/staff que entra por el botón del torneo en la
// portada. Sin datos de pago ni costos.
app.get('/api/torneos/:id/muro', async (req, res) => {
  try {
    const torneo = (await pool.query(
      `SELECT id_torneo, nombre_torneo, rama, categoria, categorias, fecha_inicio, fecha_fin, ubicacion, organizador,
              estado, ganador, tipo_formato, logo_url, mostrar_en_portada, quinteto_publicado
       FROM torneos WHERE id_torneo = $1`, [req.params.id]
    )).rows[0];
    if (!torneo) return res.status(404).json({ error: 'Torneo no encontrado.' });
    const [equipos, partidos, fotos] = await Promise.all([
      pool.query(`SELECT id_equipo, nombre_equipo, logo_url, categoria, es_del_club, color_primario, color_secundario FROM torneo_equipos WHERE id_torneo = $1 ORDER BY categoria, nombre_equipo`, [req.params.id]),
      pool.query(
        `SELECT id_partido, fecha_hora, hora_partido, cancha_sede, categoria, jornada, equipo_local, equipo_visitante,
                logo_local_url, logo_visitante_url, pts_local, pts_visitante, estado_juego, link_transmision_vivo,
                ronda_bracket, posicion_bracket, cuartos
         FROM partidos_live WHERE id_torneo = $1 ORDER BY fecha_hora ASC NULLS LAST, id_partido ASC`, [req.params.id]),
      pool.query(`SELECT id, jornada, titulo, url, created_at FROM torneo_fotos WHERE id_torneo = $1 ORDER BY created_at ASC`, [req.params.id]),
    ]);
    // Puntos de la mesa en vivo ya sumados en la BD (por partido, lado, cuarto y
    // jugadora): de ahí salen los cuartos y las máximas anotadoras sin traer
    // eventos_json completo.
    const puntosMesa = (await pool.query(
      `SELECT pl.id_partido, pl.categoria, pl.equipo_local, pl.equipo_visitante,
              CASE WHEN e->>'equipo' = 'visita' THEN 'visita' ELSE 'local' END AS lado,
              CASE WHEN e->>'periodo' ~ '^[0-9]+$' THEN (e->>'periodo')::int ELSE 1 END AS periodo,
              NULLIF(TRIM(e->>'jugadorNombre'), '') AS jugador,
              SUM(CASE WHEN e->>'valor' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (e->>'valor')::numeric ELSE 0 END)::int AS pts
       FROM partidos_live pl,
            jsonb_array_elements(CASE WHEN jsonb_typeof(pl.eventos_json) = 'array' THEN pl.eventos_json ELSE '[]'::jsonb END) e
       WHERE pl.id_torneo = $1 AND pl.estado_juego IN ('finalizado', 'en_curso') AND e->>'tipo' = 'PUNTO'
       GROUP BY 1, 2, 3, 4, 5, 6, 7`, [req.params.id]
    )).rows;
    const eventosDe = (idPartido) => puntosMesa.filter((r) => r.id_partido === idPartido)
      .map((r) => ({ tipo: 'PUNTO', periodo: r.periodo, equipo: r.lado, valor: r.pts }));
    const [avisos, mvpPartidos] = await Promise.all([
      pool.query('SELECT id, texto, importante, created_at FROM torneo_avisos WHERE id_torneo = $1 ORDER BY created_at DESC LIMIT 20', [req.params.id]),
      pool.query(
        `SELECT DISTINCT ON (v.id_partido) v.id_partido, p.nombre, p.numero, e.nombre_equipo, COUNT(*) OVER (PARTITION BY v.id_partido, v.id_participante)::int AS votos
         FROM torneo_mvp_partido v JOIN partidos_live pl ON pl.id_partido = v.id_partido
         JOIN torneo_participantes p ON p.id = v.id_participante JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
         WHERE pl.id_torneo = $1 ORDER BY v.id_partido, votos DESC, p.nombre`, [req.params.id]
      ),
    ]);
    const pronosticos = (await pool.query(
      `SELECT pr.id_partido, pr.lado, COUNT(*)::int AS n FROM torneo_pronosticos pr
       JOIN partidos_live pl ON pl.id_partido = pr.id_partido WHERE pl.id_torneo = $1 GROUP BY 1, 2`, [req.params.id]
    )).rows.reduce((acc, r) => { (acc[r.id_partido] ||= { local: 0, visita: 0 })[r.lado] = r.n; return acc; }, {});
    res.json({
      torneo,
      equipos: equipos.rows,
      partidos: partidos.rows.map((p) => ({ ...p, cuartos: cuartosDelPartido(p.cuartos, eventosDe(p.id_partido)) })),
      anotadoras: maximasAnotadoras(puntosMesa),
      avisos: avisos.rows,
      mvp_partidos: Object.fromEntries(mvpPartidos.rows.map(({ id_partido: idP, ...r }) => [idP, r])),
      fotos: fotos.rows,
      posiciones: calcularPosiciones(partidos.rows),
      pronosticos,
      // Al público solo va el resultado, no el detalle de votos.
      quinteto: torneo.quinteto_publicado
        ? Object.fromEntries(Object.entries(await quintetoConNombres(req.params.id)).map(([cat, { quinteto, mvp }]) => [cat, { quinteto, mvp }]))
        : null,
    });
  } catch (err) {
    console.error('[GET /api/torneos/:id/muro]', err);
    res.status(500).json({ error: err.message });
  }
});

// Resultado de la votación con nombre/equipo de cada elegida.
const quintetoConNombres = async (idTorneo) => {
  const votos = (await pool.query('SELECT categoria, votos FROM torneo_votos WHERE id_torneo = $1', [idTorneo])).rows;
  const conteo = contarVotos(votos);
  const ids = new Set();
  Object.values(conteo).forEach((c) => Object.values(c.detalle).flat().forEach((r) => ids.add(r.id)));
  const personas = ids.size ? (await pool.query(
    `SELECT p.id, p.nombre, p.numero, e.nombre_equipo, e.logo_url FROM torneo_participantes p
     JOIN torneo_equipos e ON e.id_equipo = p.id_equipo WHERE p.id = ANY($1::int[])`, [[...ids]]
  )).rows : [];
  const porId = new Map(personas.map((p) => [p.id, p]));
  const conNombre = (r) => (r ? { ...r, ...(porId.get(r.id) || { nombre: '(ya no inscrita)' }) } : null);
  return Object.fromEntries(Object.entries(conteo).map(([cat, c]) => [cat, {
    votantes: c.votantes,
    quinteto: Object.fromEntries(Object.entries(c.quinteto).map(([pos, r]) => [pos, conNombre(r)])),
    mvp: conNombre(c.mvp),
    detalle: Object.fromEntries(Object.entries(c.detalle).map(([campo, lista]) => [campo, lista.map(conNombre)])),
  }]));
};

// ---------- Acceso de deportistas y staff: club + RUT ----------
app.post('/api/torneos/:id/acceso', accesoTorneoRateLimiter, async (req, res) => {
  const rut = normalizarRut(req.body?.rut);
  const club = String(req.body?.club || '').trim().toLowerCase();
  if (!validarRutChileno(rut) || !club) return res.status(400).json({ error: 'Elige tu club e ingresa un RUT válido.' });
  try {
    const torneo = (await pool.query('SELECT id_torneo, estado FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (!torneo) return res.status(404).json({ error: 'Torneo no encontrado.' });
    const participaciones = (await participacionesDe(req.params.id, rut))
      .filter((p) => p.nombre_equipo.trim().toLowerCase() === club);
    // Super admin: entra a cualquier club, pero con su contraseña de la app
    // (solo el RUT sería adivinable y daría control del plantel de todos).
    const superAdmin = participaciones.length === 0 ? await cuentaSuperAdminActiva(rut) : null;
    if (superAdmin) {
      const clave = String(req.body?.clave || '');
      if (!clave) return res.status(403).json({ error: 'Ingresa tu contraseña de la app del club.', code: 'REQUIERE_CLAVE' });
      const minBloqueo = await minutosBloqueoRestantes(superAdmin.id);
      if (minBloqueo) return res.status(429).json({ error: mensajeBloqueo(minBloqueo), code: 'CUENTA_BLOQUEADA' });
      if (!(await verifyPassword(clave, superAdmin.password)).valid) {
        const { bloqueada, restantes } = await registrarFalloClave(superAdmin.id);
        return res.status(bloqueada ? 429 : 403).json({ error: bloqueada ? mensajeBloqueo(MINUTOS_BLOQUEO_CLAVE) : `Contraseña incorrecta. Te quedan ${restantes} intento(s).`, code: bloqueada ? 'CUENTA_BLOQUEADA' : 'REQUIERE_CLAVE' });
      }
      await reiniciarFallosClave(superAdmin.id);
      const comoStaff = await participacionesSuperAdmin(req.params.id, rut, club);
      if (comoStaff.length === 0) return res.status(404).json({ error: 'Ese club no está en el torneo.' });
      return res.json({ token: firmarTokenTorneo(req.params.id, rut, club), nombre: 'Super admin', participaciones: comoStaff });
    }
    if (participaciones.length === 0) {
      return res.status(403).json({ error: 'Ese RUT no está en el plantel de ese club. Pide a tu entrenador o al club que te agregue.' });
    }
    res.json({ token: firmarTokenTorneo(req.params.id, rut), nombre: participaciones[0].nombre, participaciones });
  } catch (err) {
    console.error('[POST /api/torneos/:id/acceso]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/torneos/:id/mi-sesion', authTorneo, (req, res) => res.json(req.participante));

// El participante sube la foto de su pase (queda en todas sus categorías del torneo).
app.post('/api/torneos/:id/mi-foto', authTorneo, uploadLogoMemoria.single('archivo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Debes seleccionar una foto.' });
  if (!req.participante.participaciones.some((p) => p.id)) return res.status(400).json({ error: 'Solo las personas del plantel pueden subir foto.' });
  try {
    const filename = `foto-torneo-${req.params.id}-${req.participante.rut}-${Date.now()}${path.extname(req.file.originalname).toLowerCase() || '.jpg'}`;
    await pool.query(
      `INSERT INTO logo_assets (nombre, tipo, filename, mime_type, file_data) VALUES ($1, 'foto-jugador', $2, $3, $4)`,
      [`Foto torneo ${req.participante.rut}`, filename, req.file.mimetype, req.file.buffer]
    );
    const fotoUrl = `/api/logo-assets/file/${encodeURIComponent(filename)}`;
    await pool.query('UPDATE torneo_participantes SET foto_url = $1 WHERE id_torneo = $2 AND rut = $3', [fotoUrl, req.params.id, req.participante.rut]);
    res.json({ foto_url: fotoUrl });
  } catch (err) {
    console.error('[POST /api/torneos/:id/mi-foto]', err);
    res.status(500).json({ error: err.message || 'No se pudo subir la foto.' });
  }
});

// ---------- Plantel (admin) ----------
app.get('/api/torneos/:id/participantes', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    res.json((await pool.query(
      `SELECT p.*, e.nombre_equipo, e.categoria FROM torneo_participantes p JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
       WHERE p.id_torneo = $1 ORDER BY e.categoria, e.nombre_equipo, p.tipo DESC, p.nombre`, [req.params.id]
    )).rows);
  } catch (err) {
    console.error('[GET /api/torneos/:id/participantes]', err);
    res.status(500).json({ error: err.message });
  }
});

// Importa la planilla por categoría (filas ya leídas en el navegador). Crea
// los equipos que falten; filas con RUT inválido se informan y se saltan.
app.post('/api/torneos/:id/importar-participantes', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { filas, reemplazar } = req.body;
  if (!Array.isArray(filas) || filas.length === 0 || filas.length > 2000) return res.status(400).json({ error: 'No hay filas para importar.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!(await client.query('SELECT 1 FROM torneos WHERE id_torneo = $1', [req.params.id])).rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Torneo no encontrado.' });
    }
    if (reemplazar) await client.query('DELETE FROM torneo_participantes WHERE id_torneo = $1', [req.params.id]);
    const equipos = new Map((await client.query('SELECT * FROM torneo_equipos WHERE id_torneo = $1', [req.params.id])).rows
      .map((e) => [`${e.categoria}|${e.nombre_equipo.toLowerCase()}`, e]));
    const errores = [];
    let importados = 0;
    for (const [i, f] of filas.entries()) {
      const categoria = String(f.categoria || '').trim();
      const nombreEquipo = String(f.equipo || '').trim();
      if (!nombreEquipo) { errores.push(`Fila ${f.fila || i + 1}: falta el equipo.`); continue; }
      const k = `${categoria}|${nombreEquipo.toLowerCase()}`;
      if (!equipos.has(k)) {
        equipos.set(k, (await client.query(
          `INSERT INTO torneo_equipos (id_torneo, nombre_equipo, categoria, es_del_club) VALUES ($1, $2, $3, $4) RETURNING *`,
          [req.params.id, nombreEquipo, categoria, esNuestroClubServidor(nombreEquipo)]
        )).rows[0]);
      }
      try {
        await client.query('SAVEPOINT fila');
        await guardarParticipante(client, req.params.id, equipos.get(k).id_equipo, f);
        await client.query('RELEASE SAVEPOINT fila');
        importados += 1;
      } catch (e) {
        await client.query('ROLLBACK TO SAVEPOINT fila');
        if (!e.status) throw e;
        errores.push(`${f.hoja ? `${f.hoja} ` : ''}fila ${f.fila || i + 1}: ${e.message}`);
      }
    }
    await client.query('COMMIT');
    res.json({ ok: true, importados, errores });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/torneos/:id/importar-participantes]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/torneos/:id/participantes', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    const equipo = (await pool.query('SELECT id_equipo FROM torneo_equipos WHERE id_equipo = $1 AND id_torneo = $2', [req.body.id_equipo, req.params.id])).rows[0];
    if (!equipo) return res.status(404).json({ error: 'Equipo no encontrado en este torneo.' });
    res.status(201).json(await guardarParticipante(pool, req.params.id, equipo.id_equipo, req.body));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/torneos/:id/participantes]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torneos/:id/participantes/:idPart', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    await pool.query('DELETE FROM torneo_participantes WHERE id = $1 AND id_torneo = $2', [req.params.idPart, req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/torneos/:id/participantes/:idPart]', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- Planilla del propio equipo (staff del torneo) ----------
const equiposDondeEsStaff = (req) => new Set(req.participante.participaciones.filter((p) => p.tipo === 'staff').map((p) => p.id_equipo));

app.get('/api/torneos/:id/mi-equipo', authTorneo, async (req, res) => {
  try {
    const ids = [...new Set(req.participante.participaciones.map((p) => p.id_equipo))];
    const staff = equiposDondeEsStaff(req);
    // El plantel (con RUT) solo lo ve el staff; la deportista ve nombres y números.
    const filas = (await pool.query(
      `SELECT p.id, p.id_equipo, p.rut, p.nombre, p.tipo, p.numero, p.posicion, p.cargo, e.nombre_equipo, e.categoria
       FROM torneo_participantes p JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
       WHERE p.id_torneo = $1 AND p.id_equipo = ANY($2::int[]) ORDER BY e.categoria, p.tipo DESC, p.numero NULLS LAST, p.nombre`,
      [req.params.id, ids]
    )).rows.map((f) => (staff.has(f.id_equipo) ? f : { ...f, rut: undefined }));
    res.json(filas);
  } catch (err) {
    console.error('[GET /api/torneos/:id/mi-equipo]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/torneos/:id/mi-equipo/:idEquipo', authTorneo, async (req, res) => {
  if (!equiposDondeEsStaff(req).has(Number(req.params.idEquipo))) return res.status(403).json({ error: 'Solo el staff de este equipo puede editar su planilla.' });
  try {
    res.status(201).json(await guardarParticipante(pool, req.params.id, Number(req.params.idEquipo), req.body));
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/torneos/:id/mi-equipo/:idEquipo]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torneos/:id/mi-equipo/:idEquipo/:idPart', authTorneo, async (req, res) => {
  if (!equiposDondeEsStaff(req).has(Number(req.params.idEquipo))) return res.status(403).json({ error: 'Solo el staff de este equipo puede editar su planilla.' });
  try {
    const borrado = await pool.query(
      `DELETE FROM torneo_participantes WHERE id = $1 AND id_equipo = $2 AND id_torneo = $3 AND rut <> $4 RETURNING id`,
      [req.params.idPart, req.params.idEquipo, req.params.id, req.participante.rut]
    );
    if (!borrado.rowCount) return res.status(404).json({ error: 'No se encontró (no puedes quitarte a ti mismo).' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/torneos/:id/mi-equipo]', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- Pronóstico "¿quién gana?" ----------
// Votan participantes (por RUT) y público (por un id de dispositivo); se
// puede cambiar hasta que el partido empiece.
app.post('/api/torneos/:id/partidos/:idPartido/pronostico', pronosticoRateLimiter, async (req, res) => {
  const lado = req.body?.lado === 'visita' ? 'visita' : req.body?.lado === 'local' ? 'local' : null;
  const sesion = leerTokenTorneo(req);
  const dispositivo = String(req.body?.dispositivo || '');
  const votante = sesion && String(sesion.t) === String(req.params.id)
    ? `rut:${sesion.rut}`
    : (/^[a-z0-9-]{16,64}$/i.test(dispositivo) ? `disp:${dispositivo}` : null);
  if (!lado || !votante) return res.status(400).json({ error: 'Voto inválido.' });
  try {
    const partido = (await pool.query('SELECT estado_juego FROM partidos_live WHERE id_partido = $1 AND id_torneo = $2', [req.params.idPartido, req.params.id])).rows[0];
    if (!partido) return res.status(404).json({ error: 'Partido no encontrado.' });
    if ((partido.estado_juego || 'pendiente') !== 'pendiente') return res.status(409).json({ error: 'El partido ya empezó: los pronósticos están cerrados.' });
    await pool.query(
      `INSERT INTO torneo_pronosticos (id_partido, votante, lado) VALUES ($1, $2, $3)
       ON CONFLICT (id_partido, votante) DO UPDATE SET lado = EXCLUDED.lado, created_at = NOW()`,
      [req.params.idPartido, votante, lado]
    );
    const conteo = (await pool.query('SELECT lado, COUNT(*)::int AS n FROM torneo_pronosticos WHERE id_partido = $1 GROUP BY lado', [req.params.idPartido])).rows
      .reduce((acc, r) => ({ ...acc, [r.lado]: r.n }), { local: 0, visita: 0 });
    res.json(conteo);
  } catch (err) {
    console.error('[POST pronostico]', err);
    res.status(500).json({ error: err.message });
  }
});

// Ranking de pronosticadores: solo quienes entraron con su RUT (los votos
// anónimos por dispositivo cuentan en el porcentaje, no en el ranking).
app.get('/api/torneos/:id/ranking-pronosticos', authTorneo, async (req, res) => {
  try {
    const votos = (await pool.query(
      `SELECT pr.votante, pr.lado, pl.pts_local, pl.pts_visitante
       FROM torneo_pronosticos pr JOIN partidos_live pl ON pl.id_partido = pr.id_partido
       WHERE pl.id_torneo = $1 AND pl.estado_juego = 'finalizado' AND pr.votante LIKE 'rut:%'`, [req.params.id]
    )).rows;
    const ranking = rankingPronosticos(votos);
    const ruts = ranking.map((r) => r.votante.slice(4));
    const personas = ruts.length ? (await pool.query(
      `SELECT DISTINCT ON (p.rut) p.rut, p.nombre, e.nombre_equipo FROM torneo_participantes p
       JOIN torneo_equipos e ON e.id_equipo = p.id_equipo WHERE p.id_torneo = $1 AND p.rut = ANY($2::text[]) ORDER BY p.rut, e.categoria`,
      [req.params.id, ruts]
    )).rows : [];
    const porRut = new Map(personas.map((p) => [p.rut, p]));
    const filas = ranking.map((r) => {
      const persona = porRut.get(r.votante.slice(4));
      return { aciertos: r.aciertos, jugados: r.jugados, nombre: persona?.nombre || 'Participante', equipo: persona?.nombre_equipo || '', yo: r.votante === `rut:${req.participante.rut}` };
    }).filter((f) => f.nombre !== 'Participante');
    res.json({ top: filas.slice(0, 15), yo: filas.find((f) => f.yo) || null, posicion: filas.findIndex((f) => f.yo) + 1 || null });
  } catch (err) {
    console.error('[GET ranking-pronosticos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- Quinteto ideal + MVP (vota el staff, nunca a su propio equipo) ----------
app.get('/api/torneos/:id/votacion', authTorneo, async (req, res) => {
  try {
    const categorias = [...new Set(req.participante.participaciones.filter((p) => p.tipo === 'staff').map((p) => p.categoria))];
    const salida = [];
    for (const categoria of categorias) {
      const propios = req.participante.participaciones.filter((p) => p.categoria === categoria).map((p) => p.id_equipo);
      const elegibles = (await pool.query(
        `SELECT p.id, p.nombre, p.numero, p.posicion, e.nombre_equipo FROM torneo_participantes p
         JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
         WHERE p.id_torneo = $1 AND e.categoria = $2 AND p.tipo = 'jugador' AND NOT (p.id_equipo = ANY($3::int[]))
         ORDER BY e.nombre_equipo, p.nombre`, [req.params.id, categoria, propios]
      )).rows;
      const mio = (await pool.query('SELECT votos FROM torneo_votos WHERE id_torneo = $1 AND categoria = $2 AND rut_votante = $3', [req.params.id, categoria, req.participante.rut])).rows[0];
      salida.push({ categoria, elegibles, votos: mio?.votos || {} });
    }
    res.json(salida);
  } catch (err) {
    console.error('[GET votacion]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/torneos/:id/votacion', authTorneo, async (req, res) => {
  const categoria = String(req.body?.categoria || '');
  const votosIn = req.body?.votos || {};
  const propias = req.participante.participaciones.filter((p) => p.categoria === categoria);
  if (!propias.some((p) => p.tipo === 'staff')) return res.status(403).json({ error: 'Solo el staff de un equipo de esta categoría puede votar.' });
  try {
    const torneo = (await pool.query('SELECT quinteto_publicado FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (torneo?.quinteto_publicado) return res.status(409).json({ error: 'La votación ya cerró: el quinteto fue publicado.' });
    const ids = CAMPOS_VOTO.map((c) => Number(votosIn[c]) || null);
    const quinteto = ids.slice(0, POSICIONES_QUINTETO.length).filter(Boolean);
    if (new Set(quinteto).size !== quinteto.length) return res.status(400).json({ error: 'No puedes repetir una jugadora en dos posiciones.' });
    const validos = new Set((await pool.query(
      `SELECT p.id FROM torneo_participantes p JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
       WHERE p.id_torneo = $1 AND e.categoria = $2 AND p.tipo = 'jugador' AND p.id = ANY($3::int[]) AND NOT (p.id_equipo = ANY($4::int[]))`,
      [req.params.id, categoria, ids.filter(Boolean), propias.map((p) => p.id_equipo)]
    )).rows.map((r) => r.id));
    if (ids.some((id) => id && !validos.has(id))) return res.status(400).json({ error: 'Solo puedes votar por jugadoras de otros equipos de tu categoría.' });
    const votos = Object.fromEntries(CAMPOS_VOTO.map((c, i) => [c, ids[i]]).filter(([, id]) => id));
    await pool.query(
      `INSERT INTO torneo_votos (id_torneo, categoria, rut_votante, votos) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id_torneo, categoria, rut_votante) DO UPDATE SET votos = EXCLUDED.votos, updated_at = NOW()`,
      [req.params.id, categoria, req.participante.rut, JSON.stringify(votos)]
    );
    res.json({ ok: true, votos });
  } catch (err) {
    console.error('[POST votacion]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/torneos/:id/votacion/resultados', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    res.json(await quintetoConNombres(req.params.id));
  } catch (err) {
    console.error('[GET votacion/resultados]', err);
    res.status(500).json({ error: err.message });
  }
});

// Fotos por jornada: una imagen subida (assets) o un enlace a un álbum
// (Drive/Google Fotos) para descargar la jornada completa.
app.post('/api/torneos/:id/fotos', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { jornada, titulo, url } = req.body;
  if (!/^(https?:\/\/|\/api\/logo-assets\/file\/)/i.test(String(url || '').trim())) {
    return res.status(400).json({ error: 'Falta la foto o el enlace (debe empezar con https://).' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO torneo_fotos (id_torneo, jornada, titulo, url) VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.params.id, String(jornada || '').trim() || null, String(titulo || '').trim() || null, String(url).trim()]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/torneos/:id/fotos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- Avisos del torneo (los publica quien gestiona torneos) ----------
app.post('/api/torneos/:id/avisos', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const texto = String(req.body?.texto || '').trim().slice(0, 500);
  if (!texto) return res.status(400).json({ error: 'Escribe el aviso.' });
  try {
    const r = await pool.query(
      'INSERT INTO torneo_avisos (id_torneo, texto, importante, autor) VALUES ($1, $2, $3, $4) RETURNING id, texto, importante, created_at',
      [req.params.id, texto, req.body?.importante === true, req.actor?.rut || null]
    );
    res.status(201).json(r.rows[0]);
  } catch (err) {
    console.error('[POST avisos torneo]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torneos/:id/avisos/:idAviso', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    const r = await pool.query('DELETE FROM torneo_avisos WHERE id = $1 AND id_torneo = $2', [req.params.idAviso, req.params.id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Aviso no encontrado.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE avisos torneo]', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------- "Jugadora del partido": votan quienes entraron con su RUT ----------
// Candidatas: jugadoras de los dos equipos del partido (por nombre + categoría).
const candidatasMvpPartido = async (idTorneo, idPartido) => {
  const partido = (await pool.query(
    'SELECT id_partido, estado_juego, categoria, equipo_local, equipo_visitante FROM partidos_live WHERE id_partido = $1 AND id_torneo = $2',
    [idPartido, idTorneo]
  )).rows[0];
  if (!partido) return { partido: null, candidatas: [] };
  const candidatas = (await pool.query(
    `SELECT p.id, p.rut, p.nombre, p.numero, e.nombre_equipo FROM torneo_participantes p JOIN torneo_equipos e ON e.id_equipo = p.id_equipo
     WHERE p.id_torneo = $1 AND p.tipo = 'jugador'
       AND LOWER(TRIM(e.categoria)) = LOWER(TRIM(COALESCE($2, e.categoria)))
       AND LOWER(TRIM(e.nombre_equipo)) IN (LOWER(TRIM($3)), LOWER(TRIM($4)))
     ORDER BY e.nombre_equipo, p.numero NULLS LAST, p.nombre`,
    [idTorneo, partido.categoria || null, partido.equipo_local, partido.equipo_visitante]
  )).rows;
  return { partido, candidatas };
};

app.get('/api/torneos/:id/partidos/:idPartido/mvp', authTorneo, async (req, res) => {
  try {
    const { partido, candidatas } = await candidatasMvpPartido(req.params.id, req.params.idPartido);
    if (!partido) return res.status(404).json({ error: 'Partido no encontrado.' });
    const mio = (await pool.query('SELECT id_participante FROM torneo_mvp_partido WHERE id_partido = $1 AND rut_votante = $2', [req.params.idPartido, req.participante.rut])).rows[0];
    res.json({
      candidatas: candidatas.filter((c) => c.rut !== req.participante.rut).map(({ rut, ...c }) => c),
      mi_voto: mio?.id_participante || null,
    });
  } catch (err) {
    console.error('[GET mvp partido]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/torneos/:id/partidos/:idPartido/mvp', authTorneo, async (req, res) => {
  try {
    const { partido, candidatas } = await candidatasMvpPartido(req.params.id, req.params.idPartido);
    if (!partido) return res.status(404).json({ error: 'Partido no encontrado.' });
    if (partido.estado_juego !== 'finalizado') return res.status(409).json({ error: 'Se vota cuando el partido termina.' });
    const elegida = candidatas.find((c) => String(c.id) === String(req.body?.id_participante));
    if (!elegida) return res.status(400).json({ error: 'Elige una jugadora de este partido.' });
    if (elegida.rut === req.participante.rut) return res.status(400).json({ error: 'No puedes votar por ti misma.' });
    await pool.query(
      `INSERT INTO torneo_mvp_partido (id_partido, rut_votante, id_participante) VALUES ($1, $2, $3)
       ON CONFLICT (id_partido, rut_votante) DO UPDATE SET id_participante = EXCLUDED.id_participante, created_at = NOW()`,
      [req.params.idPartido, req.participante.rut, elegida.id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[POST mvp partido]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/torneos/:id/fotos/:idFoto', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    await pool.query(`DELETE FROM torneo_fotos WHERE id = $1 AND id_torneo = $2`, [req.params.idFoto, req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/torneos/:id/fotos/:idFoto]', err);
    res.status(500).json({ error: err.message });
  }
});

// Importa el fixture (filas ya leídas del Excel en el navegador). Crea los
// equipos que falten por categoría y agrega los partidos, todo o nada.
// reemplazar=true borra antes los partidos aún no jugados del torneo.
app.post('/api/torneos/:id/importar-fixture', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { partidos, reemplazar } = req.body;
  if (!Array.isArray(partidos) || partidos.length === 0 || partidos.length > 500) {
    return res.status(400).json({ error: 'No hay partidos para importar.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const torneo = (await client.query('SELECT * FROM torneos WHERE id_torneo = $1', [req.params.id])).rows[0];
    if (!torneo) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Torneo no encontrado.' });
    }
    if (reemplazar) {
      await client.query(`DELETE FROM partidos_live WHERE id_torneo = $1 AND COALESCE(estado_juego, 'pendiente') <> 'finalizado'`, [req.params.id]);
    }
    const equipos = new Map((await client.query('SELECT * FROM torneo_equipos WHERE id_torneo = $1', [req.params.id])).rows
      .map((e) => [`${e.categoria}|${e.nombre_equipo.toLowerCase()}`, e]));
    // Los cruces de definición ("1° U-13") se completan al cerrar la fase: no son equipos reales.
    const esPlaceholder = (n) => /^\d+\s*°/.test(n);
    const equipoDe = async (nombre, categoria) => {
      if (!nombre || esPlaceholder(nombre)) return null;
      const k = `${categoria}|${nombre.toLowerCase()}`;
      if (!equipos.has(k)) {
        const fila = (await client.query(
          `INSERT INTO torneo_equipos (id_torneo, nombre_equipo, categoria, es_del_club) VALUES ($1, $2, $3, $4) RETURNING *`,
          [req.params.id, nombre, categoria, esNuestroClubServidor(nombre)]
        )).rows[0];
        equipos.set(k, fila);
      }
      return equipos.get(k);
    };
    let creados = 0;
    for (const p of partidos) {
      const categoria = String(p.categoria || torneo.categoria || '').trim();
      const local = String(p.equipo_local || '').trim();
      const visita = String(p.equipo_visitante || '').trim();
      if (!local || !visita) continue;
      const eqL = await equipoDe(local, categoria);
      const eqV = await equipoDe(visita, categoria);
      const jugado = Number.isFinite(Number(p.pts_local)) && Number.isFinite(Number(p.pts_visitante)) && p.pts_local !== '' && p.pts_visitante !== '' && p.pts_local != null && p.pts_visitante != null;
      await client.query(
        `INSERT INTO partidos_live
          (id_torneo, torneo_nombre, torneo_logo_url, fecha_hora, hora_partido, cancha_sede, rama, categoria, categoria_rama, jornada,
           equipo_local, equipo_visitante, logo_local_url, logo_visitante_url, id_equipo_local, id_equipo_visitante,
           estado_juego, pts_local, pts_visitante, link_transmision_vivo, publicado)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,true)`,
        [
          req.params.id, torneo.nombre_torneo, torneo.logo_url || null,
          p.fecha_hora || null, p.hora_partido || null, p.cancha_sede || torneo.ubicacion || null,
          torneo.rama || 'Mixta', categoria, `${torneo.rama || 'Mixta'}-${categoria}`, String(p.jornada || '').trim() || null,
          local, visita, eqL?.logo_url || null, eqV?.logo_url || null, eqL?.id_equipo || null, eqV?.id_equipo || null,
          jugado ? 'finalizado' : 'pendiente', jugado ? Number(p.pts_local) : 0, jugado ? Number(p.pts_visitante) : 0,
          p.link_transmision_vivo || null,
        ]
      );
      creados += 1;
    }
    await client.query('COMMIT');
    res.json({ ok: true, partidos: creados, equipos: equipos.size });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[POST /api/torneos/:id/importar-fixture]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// GET: tabla de posiciones de un torneo, calculada desde los partidos
// finalizados asignados a él. Básquetbol no tiene empates: se ordena por
// victorias, luego % de victorias (por si no todos jugaron la misma
// cantidad de partidos), luego diferencia de puntos. Pública, igual que
// GET /api/torneos.
app.get('/api/torneos/:id/tabla-posiciones', async (req, res) => {
  try {
    const partidos = (await pool.query(
      `SELECT id_partido, equipo_local, equipo_visitante, pts_local, pts_visitante, fecha_hora, cancha_sede,
              logo_local_url, logo_visitante_url, ronda_bracket, posicion_bracket
       FROM partidos_live
       WHERE id_torneo = $1 AND estado_juego = 'finalizado'
       ORDER BY fecha_hora ASC`,
      [req.params.id]
    )).rows;

    const partidosPendientes = (await pool.query(
      `SELECT id_partido, equipo_local, equipo_visitante, fecha_hora, cancha_sede, estado_juego,
              logo_local_url, logo_visitante_url, ronda_bracket, posicion_bracket
       FROM partidos_live
       WHERE id_torneo = $1 AND estado_juego != 'finalizado'
       ORDER BY fecha_hora ASC`,
      [req.params.id]
    )).rows;

    const normalizar = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const tabla = new Map();
    const upsert = (nombre, pf, pc, resultado, logoUrl) => {
      const key = normalizar(nombre);
      if (!key) return;
      const fila = tabla.get(key) || { nombre: String(nombre || '').trim(), logoUrl: '', pj: 0, pg: 0, pp: 0, pf: 0, pc: 0 };
      fila.pj += 1;
      fila.pf += Number(pf) || 0;
      fila.pc += Number(pc) || 0;
      if (!fila.logoUrl && logoUrl) fila.logoUrl = logoUrl;
      if (resultado === 'W') fila.pg += 1;
      else if (resultado === 'L') fila.pp += 1;
      tabla.set(key, fila);
    };

    for (const p of partidos) {
      const ptsLocal = Number(p.pts_local) || 0;
      const ptsVisitante = Number(p.pts_visitante) || 0;
      const empate = ptsLocal === ptsVisitante;
      upsert(p.equipo_local, ptsLocal, ptsVisitante, empate ? null : (ptsLocal > ptsVisitante ? 'W' : 'L'), p.logo_local_url);
      upsert(p.equipo_visitante, ptsVisitante, ptsLocal, empate ? null : (ptsVisitante > ptsLocal ? 'W' : 'L'), p.logo_visitante_url);
    }

    const posiciones = [...tabla.values()]
      .map((fila) => ({ ...fila, dif: fila.pf - fila.pc, pct: fila.pj ? fila.pg / fila.pj : 0 }))
      .sort((a, b) => b.pg - a.pg || b.pct - a.pct || b.dif - a.dif)
      .map((fila, idx) => ({ ...fila, posicion: idx + 1 }));

    res.json({ posiciones, partidos, partidosPendientes });
  } catch (err) {
    console.error('[GET /api/torneos/:id/tabla-posiciones]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 27. ENDPOINTS: CAJA EVENTO (FASE 3)
// ==========================================

app.get('/api/caja-evento/:eventoId', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM caja_evento_kiosco WHERE id_evento = $1 ORDER BY fecha_movimiento DESC`,
      [req.params.eventoId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/caja-evento/:eventoId]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/caja-evento', authenticate, requireModule('kiosco'), async (req, res) => {
  const { id_evento, tipo_movimiento, concepto, monto_ingreso, monto_egreso, metodo_pago, responsable } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO caja_evento_kiosco (id_evento, tipo_movimiento, concepto, monto_ingreso, monto_egreso, metodo_pago, responsable)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [id_evento, tipo_movimiento, concepto, monto_ingreso || 0, monto_egreso || 0, metodo_pago, responsable]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/caja-evento]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 28. ENDPOINTS: INVENTARIO (FASE 3)
// ==========================================

app.get('/api/inventario', authenticate, requireAnyModule('kiosco', 'inventario'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM catalogo_inventario ORDER BY nombre_articulo ASC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/inventario]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/inventario', authenticate, requireAnyModule('kiosco', 'inventario'), async (req, res) => {
  const { codigo_articulo, nombre_articulo, categoria, cantidad_total, precio_unitario, ubicacion, proveedor } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO catalogo_inventario (codigo_articulo, nombre_articulo, categoria, cantidad_total, cantidad_disponible, precio_unitario, fecha_ingreso, ubicacion, proveedor)
       VALUES ($1, $2, $3, $4, $4, $5, CURRENT_DATE, $6, $7)
       RETURNING *`,
      [codigo_articulo, nombre_articulo, categoria, cantidad_total, precio_unitario, ubicacion, proveedor]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/inventario]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 29. ENDPOINTS: EGRESOS (FASE 3)
// ==========================================

app.get('/api/egresos', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM egresos ORDER BY fecha_egreso DESC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/egresos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/egresos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { concepto, categoria, monto_egreso, responsable, observaciones } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO egresos (fecha_egreso, concepto, categoria, monto_egreso, responsable, estado, observaciones)
       VALUES (CURRENT_DATE, $1, $2, $3, $4, 'pendiente', $5)
       RETURNING *`,
      [concepto, categoria, monto_egreso, responsable, observaciones]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/egresos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 29B. ENDPOINTS: KIOSCO POS (persistencia real de turnos/ventas/fiados)
// ==========================================

app.get('/api/kiosco-productos', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM kiosco_productos WHERE activo = true ORDER BY nombre ASC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/kiosco-productos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kiosco-productos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { nombre, emoji, categoria, costo, precio, stock, talla } = req.body;
  if (!nombre || precio == null) {
    return res.status(400).json({ error: 'Nombre y precio son obligatorios.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO kiosco_productos (nombre, emoji, categoria, costo, precio, stock, talla)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [nombre, emoji || '📦', categoria || 'General', costo || 0, precio, stock || 0, talla || null]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/kiosco-productos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/kiosco-productos/:id', authenticate, requireModule('kiosco'), async (req, res) => {
  const camposPermitidos = ['nombre', 'emoji', 'categoria', 'costo', 'precio', 'stock', 'activo', 'talla'];
  const columnas = [];
  const valores = [];
  camposPermitidos.forEach((campo) => {
    if (req.body[campo] !== undefined) {
      columnas.push(`${campo} = $${columnas.length + 1}`);
      valores.push(req.body[campo]);
    }
  });
  if (columnas.length === 0) {
    return res.status(400).json({ error: 'No hay campos para actualizar.' });
  }
  valores.push(req.params.id);
  try {
    const result = await pool.query(
      `UPDATE kiosco_productos SET ${columnas.join(', ')}, updated_at = NOW() WHERE id = $${valores.length} RETURNING *`,
      valores
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/kiosco-productos/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// Baja lógica (activo=false) en vez de DELETE físico: conserva la trazabilidad
// de kiosco_ventas.producto_id de ventas históricas de ese producto.
app.delete('/api/kiosco-productos/:id', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(
      `UPDATE kiosco_productos SET activo = false, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Producto no encontrado.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/kiosco-productos/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/kiosco-turnos/actual', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM kiosco_turnos WHERE estado = 'abierto' ORDER BY fecha_apertura DESC LIMIT 1`
    );
    res.json(result.rows[0] || null);
  } catch (err) {
    console.error('[GET /api/kiosco-turnos/actual]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/kiosco-turnos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { desde, hasta, estado } = req.query;
  try {
    const condiciones = [];
    const valores = [];
    if (estado) {
      valores.push(estado);
      condiciones.push(`estado = $${valores.length}`);
    }
    if (desde) {
      valores.push(desde);
      condiciones.push(`dia >= $${valores.length}`);
    }
    if (hasta) {
      valores.push(hasta);
      condiciones.push(`dia <= $${valores.length}`);
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT * FROM kiosco_turnos ${where} ORDER BY fecha_apertura DESC LIMIT 200`,
      valores
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/kiosco-turnos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kiosco-turnos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { responsable, dia, monto_inicial } = req.body;
  if (!responsable || !dia) {
    return res.status(400).json({ error: 'Responsable y día son obligatorios.' });
  }
  try {
    const abierto = await pool.query(`SELECT id FROM kiosco_turnos WHERE estado = 'abierto' LIMIT 1`);
    if (abierto.rows.length > 0) {
      return res.status(409).json({ error: 'Ya hay un turno abierto. Ciérralo antes de abrir uno nuevo.' });
    }
    const result = await pool.query(
      `INSERT INTO kiosco_turnos (responsable, dia, monto_inicial, estado)
       VALUES ($1, $2, $3, 'abierto')
       RETURNING *`,
      [responsable, dia, monto_inicial || 0]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/kiosco-turnos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/kiosco-turnos/:id/cerrar', authenticate, requireModule('kiosco'), async (req, res) => {
  const {
    total_efectivo_ventas,
    total_transferencia_ventas,
    total_egresos,
    total_pendientes,
    caja_neta_final,
    firma_base64,
    cerrado_por,
    ticket_final,
  } = req.body;
  try {
    const result = await pool.query(
      `UPDATE kiosco_turnos SET
         estado = 'cerrado',
         fecha_cierre = NOW(),
         total_efectivo_ventas = $1,
         total_transferencia_ventas = $2,
         total_egresos = $3,
         total_pendientes = $4,
         caja_neta_final = $5,
         firma_base64 = $6,
         cerrado_por = $7,
         ticket_final = $8
       WHERE id = $9 AND estado = 'abierto'
       RETURNING *`,
      [
        total_efectivo_ventas || 0,
        total_transferencia_ventas || 0,
        total_egresos || 0,
        total_pendientes || 0,
        caja_neta_final || 0,
        firma_base64 || null,
        cerrado_por || null,
        ticket_final || 0,
        req.params.id,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Turno no encontrado o ya estaba cerrado.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/kiosco-turnos/:id/cerrar]', err);
    res.status(500).json({ error: err.message });
  }
});

// Solo permite borrar turnos ya cerrados (el actual/abierto no se puede eliminar
// desde el historial). Las ventas/egresos asociados no se borran: quedan con
// turno_id en null (ON DELETE SET NULL), preservando el registro de cada venta.
app.delete('/api/kiosco-turnos/:id', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    const result = await pool.query(
      `DELETE FROM kiosco_turnos WHERE id = $1 AND estado = 'cerrado' RETURNING id`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Turno no encontrado o no está cerrado (no se puede borrar el turno activo).' });
    }
    res.json({ ok: true, deleted: { id: result.rows[0].id } });
  } catch (err) {
    console.error('[DELETE /api/kiosco-turnos/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/kiosco-ventas', authenticate, requireModule('kiosco'), async (req, res) => {
  const { turno_id, desde, hasta } = req.query;
  try {
    const condiciones = [];
    const valores = [];
    if (turno_id) {
      valores.push(turno_id);
      condiciones.push(`turno_id = $${valores.length}`);
    }
    if (desde) {
      valores.push(desde);
      condiciones.push(`fecha >= $${valores.length}`);
    }
    if (hasta) {
      valores.push(`${hasta} 23:59:59`);
      condiciones.push(`fecha <= $${valores.length}`);
    }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT * FROM kiosco_ventas ${where} ORDER BY fecha DESC LIMIT 2000`,
      valores
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/kiosco-ventas]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kiosco-ventas', authenticate, requireModule('kiosco'), async (req, res) => {
  const { turno_id, ticket_numero, producto_id, producto_nombre, cantidad, precio_unitario, subtotal, metodo_pago } = req.body;
  if (!producto_nombre || !cantidad || !metodo_pago) {
    return res.status(400).json({ error: 'Producto, cantidad y método de pago son obligatorios.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (producto_id) {
      const stockActual = await client.query('SELECT stock FROM kiosco_productos WHERE id = $1 FOR UPDATE', [producto_id]);
      const stockDisponible = Number(stockActual.rows[0]?.stock ?? 0);
      if (stockActual.rows.length > 0 && stockDisponible < cantidad) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: `Stock insuficiente: quedan ${stockDisponible} unidades.` });
      }
      await client.query('UPDATE kiosco_productos SET stock = GREATEST(0, stock - $1), updated_at = NOW() WHERE id = $2', [cantidad, producto_id]);
    }

    const venta = await client.query(
      `INSERT INTO kiosco_ventas (turno_id, ticket_numero, producto_id, producto_nombre, cantidad, precio_unitario, subtotal, metodo_pago)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [turno_id || null, ticket_numero || null, producto_id || null, producto_nombre, cantidad, precio_unitario || 0, subtotal || 0, metodo_pago]
    );

    await client.query('COMMIT');
    res.json(venta.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST /api/kiosco-ventas]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.delete('/api/kiosco-ventas', authenticate, requireModule('kiosco'), async (req, res) => {
  try {
    await pool.query('DELETE FROM kiosco_ventas');
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/kiosco-ventas]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/kiosco-fiados', authenticate, requireModule('kiosco'), async (req, res) => {
  const { estado } = req.query;
  try {
    const where = estado ? `WHERE estado = $1` : '';
    const result = await pool.query(
      `SELECT * FROM kiosco_fiados ${where} ORDER BY fecha_ultimo_movimiento DESC LIMIT 500`,
      estado ? [estado] : []
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/kiosco-fiados]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kiosco-fiados/cargo', authenticate, requireModule('kiosco'), async (req, res) => {
  const { fiado_id, nombre, detalle, monto, turno_id, ticket_numero } = req.body;
  if (!monto || Number(monto) <= 0) {
    return res.status(400).json({ error: 'El monto debe ser mayor a 0.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let fiado;

    if (fiado_id) {
      const actualizado = await client.query(
        `UPDATE kiosco_fiados SET monto_total = monto_total + $1, estado = 'abierto', fecha_ultimo_movimiento = NOW()
         WHERE id = $2 RETURNING *`,
        [monto, fiado_id]
      );
      if (actualizado.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Cuenta pendiente no encontrada.' });
      }
      fiado = actualizado.rows[0];
    } else {
      if (!nombre) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'El nombre es obligatorio para una cuenta nueva.' });
      }
      const creado = await client.query(
        `INSERT INTO kiosco_fiados (nombre, detalle, monto_total, estado)
         VALUES ($1, $2, $3, 'abierto')
         RETURNING *`,
        [nombre, detalle || '', monto]
      );
      fiado = creado.rows[0];
    }

    await client.query(
      `INSERT INTO kiosco_fiados_movimientos (fiado_id, tipo, monto, turno_id, ticket_numero)
       VALUES ($1, 'cargo', $2, $3, $4)`,
      [fiado.id, monto, turno_id || null, ticket_numero || null]
    );

    await client.query('COMMIT');
    res.json(fiado);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST /api/kiosco-fiados/cargo]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.post('/api/kiosco-fiados/:id/pago', authenticate, requireModule('kiosco'), async (req, res) => {
  const { monto, metodo_pago, turno_id } = req.body;
  if (!monto || Number(monto) <= 0) {
    return res.status(400).json({ error: 'El monto debe ser mayor a 0.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const actual = await client.query('SELECT * FROM kiosco_fiados WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (actual.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cuenta pendiente no encontrada.' });
    }
    const nuevoMonto = Math.max(0, Number(actual.rows[0].monto_total) - Number(monto));
    const actualizado = await client.query(
      `UPDATE kiosco_fiados SET monto_total = $1, estado = $2, fecha_ultimo_movimiento = NOW()
       WHERE id = $3 RETURNING *`,
      [nuevoMonto, nuevoMonto <= 0 ? 'pagado' : 'abierto', req.params.id]
    );

    await client.query(
      `INSERT INTO kiosco_fiados_movimientos (fiado_id, tipo, monto, metodo_pago, turno_id)
       VALUES ($1, 'pago', $2, $3, $4)`,
      [req.params.id, monto, metodo_pago || 'efectivo', turno_id || null]
    );

    await client.query('COMMIT');
    res.json(actualizado.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[POST /api/kiosco-fiados/:id/pago]', err);
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

app.get('/api/kiosco-egresos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { turno_id } = req.query;
  try {
    const where = turno_id ? `WHERE turno_id = $1` : '';
    const result = await pool.query(
      `SELECT * FROM kiosco_egresos ${where} ORDER BY fecha DESC LIMIT 500`,
      turno_id ? [turno_id] : []
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/kiosco-egresos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/kiosco-egresos', authenticate, requireModule('kiosco'), async (req, res) => {
  const { turno_id, descripcion, monto, nombre_receptor, apellido_receptor, rut_receptor, firma_receptor } = req.body;
  if (!descripcion || !monto) {
    return res.status(400).json({ error: 'Descripción y monto son obligatorios.' });
  }
  if (!String(nombre_receptor || '').trim() || !String(apellido_receptor || '').trim() || !String(rut_receptor || '').trim() || !firma_receptor) {
    return res.status(400).json({ error: 'Para registrar un egreso se requiere nombre, apellido, RUT y firma de quien recibe.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO kiosco_egresos (turno_id, descripcion, monto, nombre_receptor, apellido_receptor, rut_receptor, firma_receptor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [turno_id || null, descripcion, monto, nombre_receptor.trim(), apellido_receptor.trim(), rut_receptor.trim(), firma_receptor]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/kiosco-egresos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 30. ENDPOINTS: CLUBES (FASE 3)
// ==========================================

app.get('/api/clubes', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM clubes WHERE activo = true ORDER BY nombre_club ASC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/clubes]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/clubes', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { nombre_club, ciudad, rama, contacto_principal, telefono_contacto, email_club, logo_url, color_hex } = req.body;
  if (!String(nombre_club || '').trim()) {
    return res.status(400).json({ error: 'Falta el nombre del club.' });
  }
  try {
    const result = await pool.query(
      `INSERT INTO clubes (nombre_club, ciudad, rama, contacto_principal, telefono_contacto, email_club, logo_url, color_hex, fecha_registro)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, CURRENT_DATE)
       RETURNING *`,
      [nombre_club, ciudad || null, rama || null, contacto_principal || null, telefono_contacto || null, email_club || null, logo_url || null, color_hex || null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/clubes]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/clubes/:id_club', authenticate, requireAnyModule('scoreboard_live', 'admin_dashboard', 'torneos'), async (req, res) => {
  const { nombre_club, ciudad, rama, contacto_principal, telefono_contacto, email_club, logo_url, color_hex } = req.body;
  try {
    const result = await pool.query(
      `UPDATE clubes SET
        nombre_club = COALESCE($1, nombre_club), ciudad = COALESCE($2, ciudad), rama = COALESCE($3, rama),
        contacto_principal = COALESCE($4, contacto_principal), telefono_contacto = COALESCE($5, telefono_contacto),
        email_club = COALESCE($6, email_club), logo_url = COALESCE($7, logo_url), color_hex = COALESCE($8, color_hex)
       WHERE id_club = $9 RETURNING *`,
      [nombre_club || null, ciudad || null, rama || null, contacto_principal || null, telefono_contacto || null, email_club || null, logo_url || null, color_hex || null, req.params.id_club]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Club no encontrado.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/clubes/:id_club]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 31. ENDPOINTS: LESIONES (FASE 3)
// ==========================================

app.get('/api/lesiones', authenticate, requireAnyModule('evaluacion_staff', 'asistencia_staff'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT l.*, j.nombres, j.apellido_paterno
       FROM lesiones l
       LEFT JOIN jugadores j ON l.rut_jugador = j.rut_jugador
       ORDER BY l.fecha_lesion DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/lesiones]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/lesiones', authenticate, requireAnyModule('evaluacion_staff', 'asistencia_staff'), async (req, res) => {
  const { rut_jugador, tipo_lesion, descripcion, fecha_recuperacion_estimada, medico_tratante } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO lesiones (rut_jugador, tipo_lesion, descripcion, fecha_lesion, fecha_recuperacion_estimada, medico_tratante, estado_lesion)
       VALUES ($1, $2, $3, CURRENT_DATE, $4, $5, 'activa')
       RETURNING *`,
      [rut_jugador, tipo_lesion, descripcion, fecha_recuperacion_estimada, medico_tratante]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/lesiones]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 32. ENDPOINTS: DISCIPLINA (FASE 3)
// ==========================================

app.get('/api/disciplina', authenticate, requireAnyModule('evaluacion_staff', 'asistencia_staff'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT d.*, j.nombres, j.apellido_paterno
       FROM disciplina d
       LEFT JOIN jugadores j ON d.rut_jugador = j.rut_jugador
       ORDER BY d.fecha_sancion DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/disciplina]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/disciplina', authenticate, requireAnyModule('evaluacion_staff', 'asistencia_staff'), async (req, res) => {
  const { rut_jugador, tipo_sancion, razon_sancion, duracion_dias, multa_aplicada, aplicada_por } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO disciplina (rut_jugador, tipo_sancion, razon_sancion, fecha_sancion, duracion_dias, multa_aplicada, aplicada_por, estado)
       VALUES ($1, $2, $3, CURRENT_DATE, $4, $5, $6, 'activa')
       RETURNING *`,
      [rut_jugador, tipo_sancion, razon_sancion, duracion_dias, multa_aplicada || 0, aplicada_por]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/disciplina]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 33. ENDPOINTS: ENTRENAMIENTOS (FASE 3)
// ==========================================

app.get('/api/entrenamientos', authenticate, requireAnyModule('asistencia_staff', 'evaluacion_staff', 'academia'), async (req, res) => {
  try {
    const result = await pool.query(`SELECT * FROM entrenamientos ORDER BY fecha_entrenamiento DESC`);
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/entrenamientos]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/entrenamientos', authenticate, requireAnyModule('asistencia_staff', 'evaluacion_staff'), async (req, res) => {
  const { rama, categoria, fecha_entrenamiento, hora_inicio, hora_fin, lugar, entrenador_a_cargo, tema_entrenamiento, capacidad } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO entrenamientos (rama, categoria, fecha_entrenamiento, hora_inicio, hora_fin, lugar, entrenador_a_cargo, tema_entrenamiento, capacidad)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [rama, categoria, fecha_entrenamiento, hora_inicio, hora_fin, lugar, entrenador_a_cargo, tema_entrenamiento, capacidad]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/entrenamientos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 34. ENDPOINTS: ENCUESTAS RESPUESTAS (FASE 3)
// ==========================================

app.get('/api/encuestas/:encuestaId/respuestas', authenticate, requireModule('admin_dashboard'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM encuestas_respuestas WHERE id_encuesta = $1 ORDER BY fecha_respuesta DESC`,
      [req.params.encuestaId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/encuestas/:encuestaId/respuestas]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/encuestas/:encuestaId/respuesta', authenticate, requireModule('comunicaciones'), async (req, res) => {
  const { rut_respondente, opcion_seleccionada, comentario_adicional } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO encuestas_respuestas (id_encuesta, rut_respondente, opcion_seleccionada, comentario_adicional)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [req.params.encuestaId, rut_respondente, opcion_seleccionada, comentario_adicional]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/encuestas/:encuestaId/respuesta]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 35. ENDPOINTS: ASISTENCIA EVENTOS DETALLE (FASE 3)
// ==========================================

app.get('/api/asistencia-eventos/:eventoId', authenticate, requireModule('citaciones'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM asistencia_eventos_detalle WHERE id_evento = $1 ORDER BY fecha_confirmacion DESC`,
      [req.params.eventoId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/asistencia-eventos/:eventoId]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/asistencia-eventos', authenticate, requireModule('citaciones'), async (req, res) => {
  const { id_evento, rut_persona, tipo_persona, estado_confirmacion, transporte_requerido } = req.body;
  try {
    const result = await pool.query(
      `INSERT INTO asistencia_eventos_detalle (id_evento, rut_persona, tipo_persona, estado_confirmacion, transporte_requerido, fecha_confirmacion)
       VALUES ($1, $2, $3, $4, $5, NOW())
       RETURNING *`,
      [id_evento, rut_persona, tipo_persona, estado_confirmacion, transporte_requerido || false]
    );
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/asistencia-eventos]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 36. ENDPOINTS: ARRIENDO CANCHA
// ==========================================

// Choca con cualquier reserva activa (no anulada) del mismo día cuyo rango
// horario se solape — condición estándar de solapamiento de intervalos.
// excluirId se usa al editar/reprogramar, para no chocar contra sí misma.
const buscarChoqueArriendoCancha = async (fecha, horaInicio, horaFin, excluirId = null) => {
  const params = [fecha, horaFin, horaInicio];
  let query = `
    SELECT id_arriendo, nombre_arrendatario, hora_inicio, hora_fin
    FROM arriendos_cancha
    WHERE fecha = $1 AND estado_pago != 'anulado'
      AND hora_inicio < $2 AND hora_fin > $3
  `;
  if (excluirId) {
    params.push(excluirId);
    query += ` AND id_arriendo != $4`;
  }
  const result = await pool.query(query, params);
  return result.rows[0] || null;
};

// Choca contra el horario de entrenamiento de esa fecha exacta (expande el
// patrón recurrente para un solo día, reusando expandirHorariosEnRango de la
// sección 37 — no se referencia hasta que llega un request, momento en el
// que ya está definida más abajo en el archivo).
const buscarChoqueEntrenamiento = async (fecha, horaInicio, horaFin) => {
  const instancias = await expandirHorariosEnRango(fecha, fecha);
  return instancias.find((i) => i.hora_inicio < horaFin && i.hora_fin > horaInicio) || null;
};

// Compone ambos choques: primero arriendo-vs-arriendo (comportamiento actual
// sin cambios), después arriendo-vs-entrenamiento. Un arriendo no puede
// coexistir con ninguno de los dos en la misma franja horaria.
const buscarConflictoCanchaEnFecha = async (fecha, horaInicio, horaFin, excluirIdArriendo = null) => {
  const choqueArriendo = await buscarChoqueArriendoCancha(fecha, horaInicio, horaFin, excluirIdArriendo);
  if (choqueArriendo) return { origen: 'arriendo', ...choqueArriendo };
  const choqueEntrenamiento = await buscarChoqueEntrenamiento(fecha, horaInicio, horaFin);
  if (choqueEntrenamiento) return { origen: 'entrenamiento', ...choqueEntrenamiento };
  return null;
};

const mensajeConflictoCancha = (conflicto) => {
  if (conflicto.origen === 'entrenamiento') {
    const categorias = Array.isArray(conflicto.categorias) ? conflicto.categorias.join('/') : '';
    return `La cancha ya tiene entrenamiento ese horario (${conflicto.rama} ${categorias}, ${conflicto.hora_inicio}-${conflicto.hora_fin}).`;
  }
  return `La cancha ya está arrendada ese horario (${conflicto.nombre_arrendatario}, ${conflicto.hora_inicio}-${conflicto.hora_fin}).`;
};

app.get('/api/arriendos-cancha', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  const { desde, hasta, estado_pago } = req.query;
  try {
    const condiciones = [];
    const params = [];
    if (desde) { params.push(desde); condiciones.push(`fecha >= $${params.length}`); }
    if (hasta) { params.push(hasta); condiciones.push(`fecha <= $${params.length}`); }
    if (estado_pago) { params.push(estado_pago); condiciones.push(`estado_pago = $${params.length}`); }
    const where = condiciones.length ? `WHERE ${condiciones.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT * FROM arriendos_cancha ${where} ORDER BY fecha ASC, hora_inicio ASC`,
      params
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/arriendos-cancha]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/arriendos-cancha', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  const {
    nombre_arrendatario, telefono_contacto, email_contacto,
    fecha, hora_inicio, hora_fin, valor_arriendo,
    estado_pago, metodo_pago, observaciones, registrado_por,
  } = req.body;

  if (!String(nombre_arrendatario || '').trim()) {
    return res.status(400).json({ error: 'Falta el nombre de quien arrienda.' });
  }
  if (!fecha || !hora_inicio || !hora_fin) {
    return res.status(400).json({ error: 'Falta fecha, hora de inicio o hora de término.' });
  }
  if (hora_fin <= hora_inicio) {
    return res.status(400).json({ error: 'La hora de término debe ser posterior a la hora de inicio.' });
  }

  try {
    const conflicto = await buscarConflictoCanchaEnFecha(fecha, hora_inicio, hora_fin);
    if (conflicto) {
      return res.status(409).json({ error: mensajeConflictoCancha(conflicto), conflicto });
    }

    const result = await pool.query(
      `INSERT INTO arriendos_cancha
       (nombre_arrendatario, telefono_contacto, email_contacto, fecha, hora_inicio, hora_fin,
        valor_arriendo, estado_pago, metodo_pago, observaciones, registrado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [
        nombre_arrendatario.trim(), telefono_contacto || null, email_contacto || null,
        fecha, hora_inicio, hora_fin, valor_arriendo || 0,
        estado_pago || 'pendiente', metodo_pago || null, observaciones || null, registrado_por || null,
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/arriendos-cancha]', err);
    res.status(500).json({ error: err.message });
  }
});

// Recibe una lista explícita de fechas (elegidas a mano una por una, o
// generadas por el frontend con un patrón diaria/semanal/mensual, o una
// mezcla de ambas) — el backend ya no necesita saber cómo se armó la lista,
// solo insertar lo que no choque. Reemplaza el viejo endpoint /serie
// (que solo aceptaba un patrón fijo) para que "reserva única" y "varias
// fechas" sean el mismo flujo del lado del formulario.
app.post('/api/arriendos-cancha/lote', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  const {
    nombre_arrendatario, telefono_contacto, email_contacto,
    fechas, hora_inicio, hora_fin,
    valor_arriendo, estado_pago, metodo_pago, observaciones, registrado_por,
  } = req.body;

  if (!String(nombre_arrendatario || '').trim()) {
    return res.status(400).json({ error: 'Falta el nombre de quien arrienda.' });
  }
  if (!Array.isArray(fechas) || fechas.length === 0) {
    return res.status(400).json({ error: 'Elige al menos una fecha.' });
  }
  if (fechas.length > 366) {
    return res.status(400).json({ error: 'Elige como máximo 366 fechas por reserva.' });
  }
  if (!hora_inicio || !hora_fin) {
    return res.status(400).json({ error: 'Falta hora de inicio u hora de término.' });
  }
  if (hora_fin <= hora_inicio) {
    return res.status(400).json({ error: 'La hora de término debe ser posterior a la hora de inicio.' });
  }

  try {
    const fechasUnicas = [...new Set(fechas)].sort();
    const serieId = fechasUnicas.length > 1 ? crypto.randomUUID() : null;
    const creados = [];
    const omitidos = [];

    // Una sola expansión para todo el rango del lote (no una query de
    // entrenamientos por fecha dentro del loop, que sería N+1 hasta 366
    // veces) — se agrupa por fecha para chequear cada una en memoria.
    const instanciasEnRango = await expandirHorariosEnRango(fechasUnicas[0], fechasUnicas[fechasUnicas.length - 1]);
    const instanciasPorFecha = new Map();
    instanciasEnRango.forEach((i) => {
      if (!instanciasPorFecha.has(i.fecha)) instanciasPorFecha.set(i.fecha, []);
      instanciasPorFecha.get(i.fecha).push(i);
    });

    for (const fechaStr of fechasUnicas) {
      const choque = await buscarChoqueArriendoCancha(fechaStr, hora_inicio, hora_fin);
      if (choque) {
        omitidos.push({ fecha: fechaStr, motivo: `Choca con ${choque.nombre_arrendatario} (${choque.hora_inicio}-${choque.hora_fin})` });
        continue;
      }
      const choqueEntrenamiento = (instanciasPorFecha.get(fechaStr) || [])
        .find((i) => i.hora_inicio < hora_fin && i.hora_fin > hora_inicio);
      if (choqueEntrenamiento) {
        const categorias = Array.isArray(choqueEntrenamiento.categorias) ? choqueEntrenamiento.categorias.join('/') : '';
        omitidos.push({ fecha: fechaStr, motivo: `Choca con entrenamiento ${choqueEntrenamiento.rama} ${categorias} (${choqueEntrenamiento.hora_inicio}-${choqueEntrenamiento.hora_fin})` });
        continue;
      }

      const result = await pool.query(
        `INSERT INTO arriendos_cancha
         (nombre_arrendatario, telefono_contacto, email_contacto, fecha, hora_inicio, hora_fin,
          valor_arriendo, estado_pago, metodo_pago, observaciones, serie_id, serie_tipo, registrado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *`,
        [
          nombre_arrendatario.trim(), telefono_contacto || null, email_contacto || null,
          fechaStr, hora_inicio, hora_fin, valor_arriendo || 0,
          estado_pago || 'pendiente', metodo_pago || null, observaciones || null,
          serieId, serieId ? 'manual' : null, registrado_por || null,
        ]
      );
      creados.push(result.rows[0]);
    }

    res.status(201).json({ serieId, creados, omitidos });
  } catch (err) {
    console.error('[POST /api/arriendos-cancha/lote]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/arriendos-cancha/:id', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  const {
    nombre_arrendatario, telefono_contacto, email_contacto,
    fecha, hora_inicio, hora_fin, valor_arriendo,
    estado_pago, metodo_pago, observaciones, monto_pagado,
  } = req.body;

  try {
    if (fecha && hora_inicio && hora_fin) {
      if (hora_fin <= hora_inicio) {
        return res.status(400).json({ error: 'La hora de término debe ser posterior a la hora de inicio.' });
      }
      const conflicto = await buscarConflictoCanchaEnFecha(fecha, hora_inicio, hora_fin, req.params.id);
      if (conflicto) {
        return res.status(409).json({ error: mensajeConflictoCancha(conflicto), conflicto });
      }
    }

    // Si mandan monto_pagado y/o valor_arriendo sin estado_pago explícito, el
    // estado se deriva acá (pendiente/parcial/pagado) — así "Anular"/
    // "Reactivar" (que solo mandan estado_pago) siguen pisando el estado sin
    // que un monto_pagado viejo los contradiga. Editar el valor de una
    // reserva ya pagada (ej. corregir un precio) también recalcula el
    // estado contra el monto_pagado existente, sin tratarlo como sobrepago
    // — esa validación solo aplica cuando se está registrando un pago nuevo.
    let estadoFinal = estado_pago || null;
    const registrandoPago = monto_pagado !== undefined && monto_pagado !== null;
    if (!estado_pago && (registrandoPago || valor_arriendo != null)) {
      const filaActual = (!registrandoPago || valor_arriendo == null)
        ? (await pool.query('SELECT valor_arriendo, monto_pagado FROM arriendos_cancha WHERE id_arriendo = $1', [req.params.id])).rows[0]
        : null;
      const valorRef = valor_arriendo != null ? Number(valor_arriendo) : Number(filaActual?.valor_arriendo || 0);
      let montoRef;
      if (registrandoPago) {
        montoRef = Number(monto_pagado);
        if (Number.isNaN(montoRef) || montoRef < 0) {
          return res.status(400).json({ error: 'El monto pagado no puede ser negativo.' });
        }
        if (montoRef > valorRef) {
          return res.status(400).json({ error: `El monto pagado no puede superar el valor del arriendo ($${valorRef.toLocaleString('es-CL')}).` });
        }
      } else {
        montoRef = Number(filaActual?.monto_pagado || 0);
      }
      estadoFinal = montoRef <= 0 ? 'pendiente' : montoRef >= valorRef ? 'pagado' : 'parcial';
    }

    const result = await pool.query(
      `UPDATE arriendos_cancha SET
        nombre_arrendatario = COALESCE($1, nombre_arrendatario),
        telefono_contacto = COALESCE($2, telefono_contacto),
        email_contacto = COALESCE($3, email_contacto),
        fecha = COALESCE($4, fecha),
        hora_inicio = COALESCE($5, hora_inicio),
        hora_fin = COALESCE($6, hora_fin),
        valor_arriendo = COALESCE($7, valor_arriendo),
        estado_pago = COALESCE($8, estado_pago),
        metodo_pago = COALESCE($9, metodo_pago),
        observaciones = COALESCE($10, observaciones),
        monto_pagado = COALESCE($11, monto_pagado),
        updated_at = NOW()
       WHERE id_arriendo = $12
       RETURNING *`,
      [
        nombre_arrendatario || null, telefono_contacto || null, email_contacto || null,
        fecha || null, hora_inicio || null, hora_fin || null, valor_arriendo ?? null,
        estadoFinal, metodo_pago || null, observaciones || null,
        monto_pagado ?? null, req.params.id,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Arriendo no encontrado.' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error('[PUT /api/arriendos-cancha/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/arriendos-cancha/:id', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  try {
    const result = await pool.query(`DELETE FROM arriendos_cancha WHERE id_arriendo = $1 RETURNING id_arriendo`, [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Arriendo no encontrado.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/arriendos-cancha/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/arriendos-cancha/serie/:serieId', authenticate, requireModule('cancha_arriendo'), async (req, res) => {
  try {
    const result = await pool.query(`DELETE FROM arriendos_cancha WHERE serie_id = $1 RETURNING id_arriendo`, [req.params.serieId]);
    res.json({ ok: true, borrados: result.rows.length });
  } catch (err) {
    console.error('[DELETE /api/arriendos-cancha/serie/:serieId]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// 37. ENDPOINTS: HORARIOS DE ENTRENAMIENTO
// ==========================================

// Puro, sin DB: fechas ISO dentro de [desdeISO,hastaISO] donde aplica el
// patrón de recurrencia de UN horario (acota por vigencia si tiene, y
// chequea dias_mes o dias_semana según tipo_recurrencia). Reusado por
// expandirHorariosEnRango (horarios ya guardados) y por
// calcularAdvertenciasChoqueHorario (horario candidato, aún no insertado) —
// evita triplicar este loop día-por-día en el archivo.
const expandirPatronEnRango = (horario, desdeISO, hastaISO) => {
  const inicioVigencia = horario.fecha_inicio ? new Date(horario.fecha_inicio).toISOString().slice(0, 10) : null;
  const finVigencia = horario.fecha_fin ? new Date(horario.fecha_fin).toISOString().slice(0, 10) : null;
  const desdeEfectivo = inicioVigencia && inicioVigencia > desdeISO ? inicioVigencia : desdeISO;
  const hastaEfectivo = finVigencia && finVigencia < hastaISO ? finVigencia : hastaISO;

  const fechas = [];
  const inicio = new Date(`${desdeEfectivo}T00:00:00`);
  const fin = new Date(`${hastaEfectivo}T00:00:00`);
  for (let d = new Date(inicio); d <= fin; d.setDate(d.getDate() + 1)) {
    const coincide = horario.tipo_recurrencia === 'mensual'
      ? Array.isArray(horario.dias_mes) && horario.dias_mes.includes(d.getDate())
      : Array.isArray(horario.dias_semana) && horario.dias_semana.includes(d.getDay());
    if (coincide) fechas.push(d.toISOString().slice(0, 10));
  }
  return fechas;
};

// Expande horarios activos (o una lista ya cargada, para no repetir el
// SELECT) + sus excepciones en instancias concretas dentro de [desde,hasta].
const expandirHorariosEnRango = async (desde, hasta, horariosDados = null) => {
  const horarios = horariosDados || (await pool.query(`SELECT * FROM horarios_entrenamiento WHERE activo = true`)).rows;
  if (horarios.length === 0) return [];

  const excepciones = (await pool.query(
    `SELECT * FROM horarios_entrenamiento_excepciones WHERE fecha BETWEEN $1 AND $2`,
    [desde, hasta]
  )).rows;
  const excepcionesPorHorarioFecha = new Map(
    excepciones.map((e) => [`${e.id_horario}_${e.fecha.toISOString().slice(0, 10)}`, e])
  );

  const instancias = [];
  horarios.forEach((h) => {
    expandirPatronEnRango(h, desde, hasta).forEach((fechaStr) => {
      const excepcion = excepcionesPorHorarioFecha.get(`${h.id_horario}_${fechaStr}`);
      if (excepcion?.tipo === 'cancelado') return;
      instancias.push({
        id_horario: h.id_horario,
        fecha: fechaStr,
        rama: h.rama,
        categorias: h.categorias || [],
        hora_inicio: excepcion?.hora_inicio_nueva || h.hora_inicio,
        hora_fin: excepcion?.hora_fin_nueva || h.hora_fin,
        lugar: excepcion?.lugar_nuevo || h.lugar,
        entrenadores: h.entrenadores || [],
        es_reprogramado: excepcion?.tipo === 'reprogramado',
      });
    });
  });
  instancias.sort((a, b) => (a.fecha + a.hora_inicio).localeCompare(b.fecha + b.hora_inicio));
  return instancias;
};

app.get('/api/horarios-entrenamiento', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  try {
    const incluirInactivos = String(req.query.incluirInactivos || '').toLowerCase() === 'true';
    const where = incluirInactivos ? '' : 'WHERE activo = true';
    const result = await pool.query(
      `SELECT * FROM horarios_entrenamiento ${where} ORDER BY rama, hora_inicio`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/horarios-entrenamiento]', err);
    res.status(500).json({ error: err.message });
  }
});

// Pública (sin exigir el módulo de gestión): lista cruda de horarios activos
// para el widget del Muro, que necesita el horario base agrupado por
// categoría ("Martes y Jueves 18:00" o "Días 1 y 15 de cada mes"), no fechas
// concretas expandidas.
app.get('/api/horarios-entrenamiento/publico', authenticateOpcional, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id_horario, rama, categorias, tipo_recurrencia, dias_semana, dias_mes, fecha_inicio, fecha_fin, hora_inicio, hora_fin, lugar, entrenadores
       FROM horarios_entrenamiento WHERE activo = true
       ORDER BY rama, hora_inicio`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/horarios-entrenamiento/publico]', err);
    res.status(500).json({ error: err.message });
  }
});

// Expande el horario recurrente + excepciones en instancias concretas dentro
// de un rango de fechas — pública porque la usa tanto el calendario de
// gestión (con módulo) como la grilla de Arriendo de Cancha (que solo
// necesita cancha_arriendo, no horarios_entrenamiento) para mostrar ambas
// capas juntas.
app.get('/api/horarios-entrenamiento/instancias', authenticateOpcional, async (req, res) => {
  const { desde, hasta } = req.query;
  if (!desde || !hasta) {
    return res.status(400).json({ error: 'Falta desde/hasta.' });
  }
  try {
    const instancias = await expandirHorariosEnRango(desde, hasta);
    res.json(instancias);
  } catch (err) {
    console.error('[GET /api/horarios-entrenamiento/instancias]', err);
    res.status(500).json({ error: err.message });
  }
});

// Filtra un arreglo de números crudo (del body) a enteros dentro de [min,max], sin duplicados.
const limpiarDiasArray = (valores, min, max) => {
  if (!Array.isArray(valores)) return [];
  const set = new Set(
    valores.map(Number).filter((n) => Number.isInteger(n) && n >= min && n <= max)
  );
  return [...set].sort((a, b) => a - b);
};

// Igual idea para arreglos de texto (categorías, entrenadores): trim,
// descarta vacíos, dedupe, cap de largo y cantidad.
const limpiarTextoArray = (valores, maxLen = 255, maxItems = 20) => {
  if (!Array.isArray(valores)) return [];
  const set = new Set(
    valores.map((v) => String(v || '').trim().slice(0, maxLen)).filter(Boolean)
  );
  return [...set].slice(0, maxItems);
};

const DIAS_VENTANA_ADVERTENCIA_DEFECTO = 90;

// Advertencia (no bloqueante) de que un horario recién creado/editado choca
// con arriendos ya reservados dentro de su vigencia (o los próximos 90 días
// si no tiene fecha_fin, sin advertir sobre fechas pasadas). Una sola query
// de rango + cruce en memoria contra expandirPatronEnRango, para no lanzar
// una query por fecha del patrón.
const calcularAdvertenciasChoqueHorario = async (horario) => {
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const inicioVigencia = horario.fecha_inicio ? new Date(horario.fecha_inicio) : null;
  const desde = inicioVigencia && inicioVigencia > hoy ? inicioVigencia : hoy;
  const hasta = horario.fecha_fin
    ? new Date(horario.fecha_fin)
    : new Date(desde.getTime() + DIAS_VENTANA_ADVERTENCIA_DEFECTO * 86400000);
  if (hasta < desde) return [];

  const desdeISO = desde.toISOString().slice(0, 10);
  const hastaISO = hasta.toISOString().slice(0, 10);
  const fechasPatron = new Set(expandirPatronEnRango(horario, desdeISO, hastaISO));
  if (fechasPatron.size === 0) return [];

  const { rows: arriendosEnVentana } = await pool.query(
    `SELECT id_arriendo, nombre_arrendatario, fecha, hora_inicio, hora_fin FROM arriendos_cancha
     WHERE fecha BETWEEN $1 AND $2 AND estado_pago != 'anulado'
       AND hora_inicio < $3 AND hora_fin > $4`,
    [desdeISO, hastaISO, horario.hora_fin, horario.hora_inicio]
  );
  return arriendosEnVentana
    .filter((a) => fechasPatron.has(a.fecha.toISOString().slice(0, 10)))
    .map((a) => ({ fecha: a.fecha.toISOString().slice(0, 10), nombre_arrendatario: a.nombre_arrendatario, hora_inicio: a.hora_inicio, hora_fin: a.hora_fin }));
};

app.post('/api/horarios-entrenamiento', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  const { rama, categorias, tipo_recurrencia, dias_semana, dias_mes, fecha_inicio, fecha_fin, hora_inicio, hora_fin, lugar, entrenadores, registrado_por } = req.body;

  if (!String(rama || '').trim()) {
    return res.status(400).json({ error: 'Falta la rama.' });
  }
  const categoriasFinal = limpiarTextoArray(categorias, 50);
  if (categoriasFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos una categoría.' });
  }
  const entrenadoresFinal = limpiarTextoArray(entrenadores, 255);
  const tipoFinal = tipo_recurrencia === 'mensual' ? 'mensual' : 'semanal';
  const diasSemanaFinal = tipoFinal === 'semanal' ? limpiarDiasArray(dias_semana, 0, 6) : [];
  const diasMesFinal = tipoFinal === 'mensual' ? limpiarDiasArray(dias_mes, 1, 31) : [];
  if (tipoFinal === 'semanal' && diasSemanaFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos un día de la semana.' });
  }
  if (tipoFinal === 'mensual' && diasMesFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos un día del mes (1-31).' });
  }
  if (!hora_inicio || !hora_fin) {
    return res.status(400).json({ error: 'Falta hora de inicio u hora de término.' });
  }
  if (hora_fin <= hora_inicio) {
    return res.status(400).json({ error: 'La hora de término debe ser posterior a la hora de inicio.' });
  }
  if (fecha_inicio && fecha_fin && fecha_fin < fecha_inicio) {
    return res.status(400).json({ error: 'La fecha de término de vigencia debe ser posterior a la de inicio.' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO horarios_entrenamiento (rama, categorias, tipo_recurrencia, dias_semana, dias_mes, fecha_inicio, fecha_fin, hora_inicio, hora_fin, lugar, entrenadores, registrado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        rama.trim(), categoriasFinal, tipoFinal, diasSemanaFinal, diasMesFinal,
        fecha_inicio || null, fecha_fin || null, hora_inicio, hora_fin,
        lugar || null, entrenadoresFinal, registrado_por || null,
      ]
    );
    const horarioCreado = result.rows[0];
    const advertenciasChoque = await calcularAdvertenciasChoqueHorario(horarioCreado);
    res.status(201).json({ ...horarioCreado, advertenciasChoque });
  } catch (err) {
    console.error('[POST /api/horarios-entrenamiento]', err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/horarios-entrenamiento/:id', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  const { rama, categorias, tipo_recurrencia, dias_semana, dias_mes, fecha_inicio, fecha_fin, hora_inicio, hora_fin, lugar, entrenadores, activo } = req.body;

  if (hora_inicio && hora_fin && hora_fin <= hora_inicio) {
    return res.status(400).json({ error: 'La hora de término debe ser posterior a la hora de inicio.' });
  }
  if (fecha_inicio && fecha_fin && fecha_fin < fecha_inicio) {
    return res.status(400).json({ error: 'La fecha de término de vigencia debe ser posterior a la de inicio.' });
  }

  const categoriasFinal = categorias !== undefined ? limpiarTextoArray(categorias, 50) : null;
  if (categorias !== undefined && categoriasFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos una categoría.' });
  }
  const entrenadoresFinal = entrenadores !== undefined ? limpiarTextoArray(entrenadores, 255) : null;
  const tipoFinal = tipo_recurrencia === 'mensual' || tipo_recurrencia === 'semanal' ? tipo_recurrencia : null;
  const diasSemanaFinal = tipoFinal === 'semanal' ? limpiarDiasArray(dias_semana, 0, 6) : (tipoFinal ? [] : null);
  const diasMesFinal = tipoFinal === 'mensual' ? limpiarDiasArray(dias_mes, 1, 31) : (tipoFinal ? [] : null);
  if (tipoFinal === 'semanal' && diasSemanaFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos un día de la semana.' });
  }
  if (tipoFinal === 'mensual' && diasMesFinal.length === 0) {
    return res.status(400).json({ error: 'Elige al menos un día del mes (1-31).' });
  }

  try {
    const result = await pool.query(
      `UPDATE horarios_entrenamiento SET
        rama = COALESCE($1, rama),
        categorias = COALESCE($2, categorias),
        tipo_recurrencia = COALESCE($3, tipo_recurrencia),
        dias_semana = COALESCE($4, dias_semana),
        dias_mes = COALESCE($5, dias_mes),
        fecha_inicio = $6,
        fecha_fin = $7,
        hora_inicio = COALESCE($8, hora_inicio),
        hora_fin = COALESCE($9, hora_fin),
        lugar = COALESCE($10, lugar),
        entrenadores = COALESCE($11, entrenadores),
        activo = COALESCE($12, activo),
        updated_at = NOW()
       WHERE id_horario = $13
       RETURNING *`,
      [
        rama || null, categoriasFinal, tipoFinal, diasSemanaFinal, diasMesFinal,
        fecha_inicio || null, fecha_fin || null,
        hora_inicio || null, hora_fin || null, lugar || null, entrenadoresFinal,
        activo === undefined ? null : Boolean(activo),
        req.params.id,
      ]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Horario no encontrado.' });
    }
    const horarioActualizado = result.rows[0];
    const advertenciasChoque = await calcularAdvertenciasChoqueHorario(horarioActualizado);
    res.json({ ...horarioActualizado, advertenciasChoque });
  } catch (err) {
    console.error('[PUT /api/horarios-entrenamiento/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/horarios-entrenamiento/:id', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  try {
    const result = await pool.query(`DELETE FROM horarios_entrenamiento WHERE id_horario = $1 RETURNING id_horario`, [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Horario no encontrado.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/horarios-entrenamiento/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/horarios-entrenamiento/:id/excepciones', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT * FROM horarios_entrenamiento_excepciones WHERE id_horario = $1 ORDER BY fecha ASC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('[GET /api/horarios-entrenamiento/:id/excepciones]', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/horarios-entrenamiento/:id/excepciones', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  const { fecha, tipo, hora_inicio_nueva, hora_fin_nueva, lugar_nuevo, motivo, registrado_por } = req.body;
  const tipoFinal = tipo === 'reprogramado' ? 'reprogramado' : 'cancelado';

  if (!fecha) {
    return res.status(400).json({ error: 'Falta la fecha de la excepción.' });
  }
  if (tipoFinal === 'reprogramado' && (!hora_inicio_nueva || !hora_fin_nueva)) {
    return res.status(400).json({ error: 'Para reprogramar, indica la nueva hora de inicio y término.' });
  }

  try {
    const result = await pool.query(
      `INSERT INTO horarios_entrenamiento_excepciones
       (id_horario, fecha, tipo, hora_inicio_nueva, hora_fin_nueva, lugar_nuevo, motivo, registrado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id_horario, fecha) DO UPDATE SET
         tipo = EXCLUDED.tipo,
         hora_inicio_nueva = EXCLUDED.hora_inicio_nueva,
         hora_fin_nueva = EXCLUDED.hora_fin_nueva,
         lugar_nuevo = EXCLUDED.lugar_nuevo,
         motivo = EXCLUDED.motivo
       RETURNING *`,
      [
        req.params.id, fecha, tipoFinal,
        tipoFinal === 'reprogramado' ? hora_inicio_nueva : null,
        tipoFinal === 'reprogramado' ? hora_fin_nueva : null,
        lugar_nuevo || null, motivo || null, registrado_por || null,
      ]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('[POST /api/horarios-entrenamiento/:id/excepciones]', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/horarios-entrenamiento-excepciones/:id', authenticate, requireModule('horarios_entrenamiento'), async (req, res) => {
  try {
    const result = await pool.query(`DELETE FROM horarios_entrenamiento_excepciones WHERE id_excepcion = $1 RETURNING id_excepcion`, [req.params.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Excepción no encontrada.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/horarios-entrenamiento-excepciones/:id]', err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ERROR HANDLING
// ==========================================

app.use((err, req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Error interno del servidor' });
});

// ==========================================
// START SERVER
// ==========================================

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`\n🚀 Servidor corriendo en puerto ${PORT}`);
  console.log(`📍 URL: http://localhost:${PORT}`);
  console.log(`📊 Health check: http://localhost:${PORT}/api/health`);
  console.log(`🗄️  Base de datos: ${process.env.DATABASE_URL ? 'Conectada ✓' : 'No configurada ✗'}\n`);

  ensureCuentasExtendedColumns().catch((error) => {
    console.error('❌ Error verificando columnas extendidas de cuentas:', error.message);
  });

  ensureJugadoresExtendedColumns().catch((error) => {
    console.error('❌ Error verificando columnas extendidas de jugadores:', error.message);
  });

  ensureJugadoresBecaNumerica().catch((error) => {
    console.error('❌ Error migrando columna beca a porcentaje:', error.message);
  });

  ensureBecaRevisionesTable().catch((error) => {
    console.error('❌ Error verificando tabla beca_revisiones:', error.message);
  });

  hashearClavesEnTextoPlano().catch((error) => {
    console.error('❌ Error hasheando contraseñas en texto plano:', error.message);
  });

  ensureConsentimientoDatos().catch((error) => {
    console.error('❌ Error verificando tablas de consentimiento:', error.message);
  });

  ensureCodigosAccesoTable().catch((error) => {
    console.error('❌ Error verificando tabla codigos_acceso:', error.message);
  });

  limpiarAuditoriaSensible().catch((error) => {
    console.error('❌ Error limpiando datos sensibles de auditoría:', error.message);
  });

  ensureBecaHistorialTable().catch((error) => {
    console.error('❌ Error verificando tabla beca_historial:', error.message);
  });

  ensureComunicacionesExtendedColumns().catch((error) => {
    console.error('❌ Error verificando columnas extendidas de comunicaciones:', error.message);
  });

  ensureQuizExtendedColumns().catch((error) => {
    console.error('❌ Error verificando columnas extendidas de quiz_preguntas:', error.message);
  });

  ensureEvaluacionesTable().catch((error) => {
    console.error('❌ Error verificando tabla evaluaciones:', error.message);
  });

  ensureGamificacionPuntosTable().catch((error) => {
    console.error('❌ Error verificando tabla gamificacion_puntos:', error.message);
  });

  ensureQuizRespuestasTable().catch((error) => {
    console.error('❌ Error verificando tabla quiz_respuestas:', error.message);
  });

  ensureAcademiaInteraccionesTable().catch((error) => {
    console.error('❌ Error verificando tabla academia_material_interacciones:', error.message);
  });

  ensureAsistenciaExtendedColumns().catch((error) => {
    console.error('❌ Error verificando columnas extendidas de asistencia:', error.message);
  });

  ensurePartidosLiveCoreColumns().catch((error) => {
    console.error('❌ Error verificando columnas base partidos_live:', error.message);
  });

  ensurePartidosLiveMesaColumns().catch((error) => {
    console.error('❌ Error verificando columnas avanzadas de mesa:', error.message);
  });

  ensureTorneosTable().catch((error) => {
    console.error('❌ Error verificando tabla torneos:', error.message);
  });

  ensureTorneoEquiposTable().catch((error) => {
    console.error('❌ Error verificando tabla torneo_equipos:', error.message);
  });

  ensurePartidosLiveTorneoEquiposColumns().catch((error) => {
    console.error('❌ Error verificando columnas de equipos en partidos_live:', error.message);
  });

  ensureClubesLogoColumn().catch((error) => {
    console.error('❌ Error verificando columna logo_url de clubes:', error.message);
  });

  ensureCuentasMesInicioCobroColumn().catch((error) => {
    console.error('❌ Error verificando columna mes_inicio_cobro de cuentas:', error.message);
  });

  ensurePartidosLiveLogos().catch((error) => {
    console.error('❌ Error verificando columnas de logos partidos_live:', error.message);
  });

  ensurePagosMensualidadesColumns().catch((error) => {
    console.error('❌ Error verificando columnas pagos_mensualidades:', error.message);
  });

  ensureLogoAssetsTable().catch((error) => {
    console.error('❌ Error verificando tabla logo_assets:', error.message);
  });

  ensureAcademiaVideosTable().catch((error) => {
    console.error('❌ Error verificando tabla academia_videos:', error.message);
  });

  ensureAcademiaPizarrasTable().catch((error) => {
    console.error('❌ Error verificando tabla academia_pizarras:', error.message);
  });

  ensureKioscoTables().catch((error) => {
    console.error('❌ Error verificando tablas de kiosco:', error.message);
  });

  ensureArriendosCanchaTable().catch((error) => {
    console.error('❌ Error verificando tabla arriendos_cancha:', error.message);
  });

  ensureHorariosEntrenamientoTable().catch((error) => {
    console.error('❌ Error verificando tabla horarios_entrenamiento:', error.message);
  });

  ensureHorariosEntrenamientoExcepcionesTable().catch((error) => {
    console.error('❌ Error verificando tabla horarios_entrenamiento_excepciones:', error.message);
  });

  realinearSecuenciasAtrasadas().catch((error) => {
    console.error('❌ Error realineando secuencias:', error.message);
  });

  ensureCertificadosRecursosTable().catch((error) => {
    console.error('❌ Error verificando tabla certificados_recursos:', error.message);
  });

  ensureCertificadosTable().catch((error) => {
    console.error('❌ Error verificando tabla certificados:', error.message);
  });

  ensureSolicitudesJugadorTable().catch((error) => {
    console.error('❌ Error verificando tabla solicitudes_jugador:', error.message);
  });

  ensureSolicitudesBajaTable().catch((error) => {
    console.error('❌ Error verificando tabla solicitudes_baja_jugador:', error.message);
  });

  ensureSolicitudesAccesoTable().catch((error) => {
    console.error('❌ Error verificando tabla solicitudes_acceso:', error.message);
  });

  ensureStaffTable().then(ensureMayusculasPersonas).catch((error) => {
    console.error('❌ Error verificando tabla staff / mayúsculas:', error.message);
  });

  ensureCitacionesTables().catch((error) => {
    console.error('❌ Error verificando tablas de citaciones:', error.message);
  });

  ensureComunicacionReaccionesTable().catch((error) => {
    console.error('❌ Error verificando tabla comunicacion_reacciones:', error.message);
  });

  ensurePushSuscripcionesTable().catch((error) => {
    console.error('❌ Error verificando tabla push_suscripciones:', error.message);
  });

  ensureNotificacionesAppTable().catch((error) => {
    console.error('❌ Error verificando tabla notificaciones_app:', error.message);
  });

  refirmarUrlsAcademiaVideo().catch((error) => {
    console.error('❌ Error re-firmando URLs de video de Academia:', error.message);
  });

  ensureTarjetasColeccionadasTable().catch((error) => {
    console.error('❌ Error verificando tabla tarjetas_coleccionadas:', error.message);
  });

  ensureAusenciasJugadorTable().catch((error) => {
    console.error('❌ Error verificando tabla ausencias_jugador:', error.message);
  });

  ensureSuperAdminAccount().catch((error) => {
    console.error('❌ Error asegurando super admin:', error.message);
  });

  ensureUtmMensualTable()
    .then(() => recalcularUtmHistoricaAnioActual())
    .then(() => console.log('📅 UTM histórica recalculada al arrancar.'))
    .catch((error) => {
      console.error('❌ Error verificando/recalculando UTM histórica:', error.message);
    });

  recalcularCategoriasTemporada().catch((error) => {
    console.error('❌ Error recalculando categorías de la temporada:', error.message);
  });

  scheduleAutomaticBackups();
});

module.exports = app;
