const { Pool } = require('pg');
require('dotenv').config();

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

const createSchema = async () => {
  try {
    console.log('📊 Creando esquema de base de datos...\n');

    // Tabla: usuarios
    await pool.query(`
      CREATE TABLE IF NOT EXISTS usuarios (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE,
        telefono VARCHAR(20),
        rol VARCHAR(50) DEFAULT 'jugador',
        activo BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla usuarios creada');

    // Tabla: comunicaciones
    await pool.query(`
      CREATE TABLE IF NOT EXISTS comunicaciones (
        id SERIAL PRIMARY KEY,
        titulo VARCHAR(255) NOT NULL,
        cuerpo_texto TEXT,
        tipo VARCHAR(50),
        rama VARCHAR(50),
        categoria VARCHAR(50),
        urgencia VARCHAR(50) DEFAULT 'Baja',
        solicita_asistencia BOOLEAN DEFAULT false,
        reacciones JSONB DEFAULT '{}',
        asistencias JSONB DEFAULT '[]',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla comunicaciones creada');

    // Tabla: reacciones del Muro (una por persona y publicación)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS comunicacion_reacciones (
        comunicacion_id INT NOT NULL REFERENCES comunicaciones(id) ON DELETE CASCADE,
        rut_norm VARCHAR(20) NOT NULL,
        tipo VARCHAR(20) NOT NULL,
        creado_en TIMESTAMP DEFAULT NOW(),
        PRIMARY KEY (comunicacion_id, rut_norm)
      )
    `);

    // Tabla: comentarios
    await pool.query(`
      CREATE TABLE IF NOT EXISTS comentarios (
        id SERIAL PRIMARY KEY,
        comunicacion_id INT REFERENCES comunicaciones(id) ON DELETE CASCADE,
        usuario_id INT REFERENCES usuarios(id) ON DELETE SET NULL,
        texto TEXT NOT NULL,
        parent_id INT REFERENCES comentarios(id) ON DELETE CASCADE,
        likes INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla comentarios creada');

    // Tabla: pagos
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pagos (
        id SERIAL PRIMARY KEY,
        usuario_id INT REFERENCES usuarios(id),
        monto DECIMAL(10,2) NOT NULL,
        tipo VARCHAR(50),
        estado VARCHAR(50) DEFAULT 'pendiente',
        comprobante VARCHAR(255),
        fecha_pago TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla pagos creada');

    // Tabla: encuestas
    await pool.query(`
      CREATE TABLE IF NOT EXISTS encuestas (
        id SERIAL PRIMARY KEY,
        pregunta TEXT NOT NULL,
        opciones JSONB,
        votos JSONB DEFAULT '{}',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla encuestas creada');

    // Tabla: contactos_whatsapp
    await pool.query(`
      CREATE TABLE IF NOT EXISTS contactos_whatsapp (
        id SERIAL PRIMARY KEY,
        nombre VARCHAR(255) NOT NULL,
        numero VARCHAR(20) UNIQUE NOT NULL,
        activo BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla contactos_whatsapp creada');

    // Tabla: historial_whatsapp
    await pool.query(`
      CREATE TABLE IF NOT EXISTS historial_whatsapp (
        id SERIAL PRIMARY KEY,
        numero VARCHAR(20),
        mensaje TEXT,
        tipo VARCHAR(50),
        estado VARCHAR(50) DEFAULT 'enviado',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla historial_whatsapp creada');

    // Tabla: notificaciones
    await pool.query(`
      CREATE TABLE IF NOT EXISTS notificaciones (
        id SERIAL PRIMARY KEY,
        usuario_id INT REFERENCES usuarios(id),
        tipo VARCHAR(50),
        titulo VARCHAR(255),
        descripcion TEXT,
        leida BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla notificaciones creada');

    // ========== TABLAS FASE 1: CRÍTICAS ==========

    // Tabla: jugadores
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jugadores (
        rut_jugador VARCHAR(20) PRIMARY KEY,
        correo_apoderado VARCHAR(255),
        correo_jugador VARCHAR(255),
        password_jugador VARCHAR(255),
        forzar_clave_jugador BOOLEAN DEFAULT false,
        parentesco_apoderado VARCHAR(50),
        nombres VARCHAR(255),
        apellido_paterno VARCHAR(255),
        apellido_materno VARCHAR(255),
        fecha_nacimiento DATE,
        año_nacimiento INT,
        colegio VARCHAR(255),
        rama VARCHAR(50),
        categoria VARCHAR(50),
        posicion_de_juego VARCHAR(50),
        estatura DECIMAL(5,2),
        peso DECIMAL(5,2),
        mano_habil VARCHAR(20),
        numero_camiseta INT,
        club_anterior VARCHAR(255),
        fecha_ingreso DATE,
        mes_inicio_cobro VARCHAR(50),
        beca BOOLEAN DEFAULT false,
        valor_mensualidad DECIMAL(10,2),
        matricula_pagada BOOLEAN DEFAULT false,
        talla_camiseta VARCHAR(10),
        talla_short VARCHAR(10),
        polera_entregada BOOLEAN DEFAULT false,
        poleron_entregado BOOLEAN DEFAULT false,
        derechos_imagen BOOLEAN DEFAULT false,
        prevision VARCHAR(50),
        tipo_sangre VARCHAR(10),
        alergias TEXT,
        nombre_emergencia VARCHAR(255),
        parentesco_emergencia VARCHAR(50),
        num_emergencia VARCHAR(20),
        estado VARCHAR(50) DEFAULT 'activo',
        foto_jugador VARCHAR(255),
        estado_deportivo VARCHAR(50),
        fecha_inicio_baja DATE,
        fecha_fin_baja DATE,
        xp_puntos INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla jugadores creada');

    await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS foto_jugador VARCHAR(255)`);
    console.log('✅ Columna foto_jugador verificada en jugadores');

    // Tabla: cuentas (Apoderados + Staff)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cuentas (
        id SERIAL PRIMARY KEY,
        correo VARCHAR(255) UNIQUE NOT NULL,
        rut VARCHAR(20) UNIQUE NOT NULL,
        password VARCHAR(255),
        nombres VARCHAR(255),
        apellido_paterno VARCHAR(255),
        apellido_materno VARCHAR(255),
        fecha_nacimiento DATE,
        estado_civil VARCHAR(50),
        direccion VARCHAR(255),
        comuna VARCHAR(100),
        prefijo_tel VARCHAR(10),
        telefono VARCHAR(20),
        profesion_oficio VARCHAR(100),
        nombre_segundo_contacto VARCHAR(255),
        parentesco_segundo_contacto VARCHAR(50),
        num_segundo_contacto VARCHAR(20),
        es_socio BOOLEAN DEFAULT false,
        fecha_ingreso_socio DATE,
        rol VARCHAR(50),
        forzar_clave BOOLEAN DEFAULT false,
        foto_perfil_url VARCHAR(255),
        estado VARCHAR(50) DEFAULT 'activo',
        autorizacion_imagen BOOLEAN DEFAULT false,
        dia_pago_acordado INT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla cuentas creada');

    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS logo_url VARCHAR(255)`);
    console.log('✅ Columna logo_url verificada en cuentas');

    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS perfil_principal VARCHAR(50) DEFAULT 'apoderado'`);
    // Cuenta sin perfil indicado = apoderado (igual que perfil_principal).
    await pool.query(`ALTER TABLE cuentas ALTER COLUMN rol SET DEFAULT 'apoderado'`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS cargo_directiva VARCHAR(50)`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS socio_admin BOOLEAN DEFAULT false`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS aprobado_superadmin BOOLEAN DEFAULT false`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS acceso_nivel VARCHAR(30) DEFAULT 'estandar'`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS utm_valor_referencia DECIMAL(12,2)`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS monto_mensual_base DECIMAL(12,2)`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS monto_mensual_override DECIMAL(12,2)`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS condiciones_pago TEXT`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS fecha_corte_utm DATE`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS permisos_override JSONB DEFAULT '{}'::jsonb`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS requiere_foto_perfil BOOLEAN DEFAULT false`);
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS categorias_asignadas JSONB DEFAULT '[]'::jsonb`);
    // Donaciones y auspicios del formulario público de Conócenos (server.js: asegurarTablaAportes).
    await pool.query(`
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
    `);
    // Certificados del club (ver backend/lib/certificados.js).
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
    await pool.query(`
      CREATE TABLE IF NOT EXISTS certificados_recursos (
        clave VARCHAR(40) PRIMARY KEY,
        mime_type VARCHAR(40) NOT NULL,
        data BYTEA NOT NULL,
        actualizado_por VARCHAR(20),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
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
    await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS ux_solicitudes_acceso_pendiente ON solicitudes_acceso (rut) WHERE estado = 'pendiente'");
    console.log('✅ Columnas extendidas de perfiles y mensualidad verificadas en cuentas');

    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS logo_local_url VARCHAR(255)`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS hora_partido VARCHAR(5)`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS afiche_url TEXT`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS audiencia JSONB`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS logo_visitante_url VARCHAR(255)`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS torneo_nombre VARCHAR(255)`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS torneo_logo_url VARCHAR(255)`);
    console.log('✅ Columnas de logos en partidos_live verificadas');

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
    console.log('✅ Tabla logo_assets creada/verificada');

    // Tabla: pagos_mensualidades (Mejorada)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pagos_mensualidades (
        id SERIAL PRIMARY KEY,
        fecha_registro TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        correo_apoderado VARCHAR(255),
        rut_pagos VARCHAR(20),
        concepto_pago VARCHAR(100),
        cantidad_meses_pagados INT,
        meses_correspondientes VARCHAR(500),
        monto_total_pagado DECIMAL(10,2),
        comprobante_url VARCHAR(255),
        estado_pago VARCHAR(50) DEFAULT 'pendiente',
        fecha_aprobacion TIMESTAMP,
        notas_tesoreria TEXT,
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla pagos_mensualidades creada');

    await pool.query(`ALTER TABLE pagos_mensualidades ADD COLUMN IF NOT EXISTS rut_pagos VARCHAR(20)`);
    await pool.query(`ALTER TABLE pagos_mensualidades ADD COLUMN IF NOT EXISTS comprobantes_adicionales JSONB NOT NULL DEFAULT '[]'::jsonb`);
    console.log('✅ Columna rut_pagos verificada en pagos_mensualidades');

    // Tabla: convocatorias (Citaciones)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS convocatorias (
        id_conv SERIAL PRIMARY KEY,
        fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        rama VARCHAR(50),
        categoria VARCHAR(50),
        competencia VARCHAR(255),
        dia_partido DATE,
        hora_citacion TIME,
        hora_partido TIME,
        lugar VARCHAR(255),
        titulares TEXT,
        reservas TEXT,
        entrenador VARCHAR(255),
        estado VARCHAR(50) DEFAULT 'activa',
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla convocatorias creada');

    // Tabla: eventos
    await pool.query(`
      CREATE TABLE IF NOT EXISTS eventos (
        id_evento SERIAL PRIMARY KEY,
        fecha DATE,
        hora TIME,
        titulo VARCHAR(255),
        lugar VARCHAR(255),
        descripcion TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla eventos creada');

    // Tabla: asistencia
    await pool.query(`
      CREATE TABLE IF NOT EXISTS asistencia (
        id_asistencia SERIAL PRIMARY KEY,
        fecha DATE,
        rama VARCHAR(50),
        categoria VARCHAR(50),
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        estado_asistencia VARCHAR(50),
        observacion TEXT,
        entrenador_cargo VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla asistencia creada');

    // Tabla: asistencia_eventos
    await pool.query(`
      CREATE TABLE IF NOT EXISTS asistencia_eventos (
        id SERIAL PRIMARY KEY,
        id_asistencia INT,
        id_evento INT REFERENCES eventos(id_evento),
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        estado_confirmacion VARCHAR(50),
        motivo_ausencia TEXT,
        necesita_transporte BOOLEAN DEFAULT false,
        cupos_autos_ofrecidos INT DEFAULT 0,
        reserva_bus_acompañante BOOLEAN DEFAULT false,
        asistencia_real_cancha BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla asistencia_eventos creada');

    // Tabla: partidos_live
    await pool.query(`
      CREATE TABLE IF NOT EXISTS partidos_live (
        id_partido SERIAL PRIMARY KEY,
        id_torneo INT,
        fecha_hora TIMESTAMP,
        cancha_sede VARCHAR(255),
        categoria_rama VARCHAR(50),
        equipo_local VARCHAR(255),
        equipo_visitante VARCHAR(255),
        modo_estadistica VARCHAR(50),
        periodo_actual INT,
        pts_local INT DEFAULT 0,
        pts_visitante INT DEFAULT 0,
        faltas_local_cuarto INT DEFAULT 0,
        faltas_visita_cuarto INT DEFAULT 0,
        tiempos_muertos_local INT DEFAULT 3,
        tiempos_muertos_visita INT DEFAULT 3,
        estado_juego VARCHAR(50),
        link_transmision_vivo VARCHAR(255),
        rut_planillero VARCHAR(20),
        flecha_posesion VARCHAR(50),
        bonus_local INT DEFAULT 0,
        bonus_visitante INT DEFAULT 0,
        reloj_partido VARCHAR(10),
        arbitro_principal VARCHAR(255),
        arbitro_asistente VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla partidos_live creada');

    // Agregar columnas rama y categoria a partidos_live si no existen
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS rama VARCHAR(50) DEFAULT 'Mixta'
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS categoria VARCHAR(50) DEFAULT 'SUB-13'
    `);
    console.log('✅ Columnas rama y categoria agregadas a partidos_live');

    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS competencia_nombre VARCHAR(255)
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS competencia_logo_url VARCHAR(255)
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS mesa_payload JSONB DEFAULT '{}'::jsonb
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS play_by_play_json JSONB DEFAULT '[]'::jsonb
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS eventos_json JSONB DEFAULT '[]'::jsonb
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS operadores_json JSONB DEFAULT '{}'::jsonb
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS analisis_json JSONB DEFAULT '{}'::jsonb
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS iniciado_at TIMESTAMP
    `);
    await pool.query(`
      ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS finalizado_at TIMESTAMP
    `);
    console.log('✅ Columnas avanzadas de mesa agregadas a partidos_live');

    // Tabla: alertas
    await pool.query(`
      CREATE TABLE IF NOT EXISTS alertas (
        id_alerta SERIAL PRIMARY KEY,
        fecha_emision TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        tipo VARCHAR(50),
        fecha_afectada DATE,
        hora_afectada TIME,
        categoria_destino VARCHAR(50),
        mensaje TEXT,
        entrenador_autor VARCHAR(255)
      )
    `);
    console.log('✅ Tabla alertas creada');

    // ==================== FASE 2: TABLAS ADICIONALES ====================

    // Tabla: estadisticas (Stats de partidos y jugadores)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS estadisticas (
        id_estadistica SERIAL PRIMARY KEY,
        id_partido INT REFERENCES partidos_live(id_partido),
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        puntos INT DEFAULT 0,
        rebotes INT DEFAULT 0,
        asistencias INT DEFAULT 0,
        robos INT DEFAULT 0,
        tapones INT DEFAULT 0,
        faltas_cometidas INT DEFAULT 0,
        dobles_faltas INT DEFAULT 0,
        porcentaje_efectividad DECIMAL(5,2) DEFAULT 0,
        minutos_jugados INT DEFAULT 0,
        valoracion INT DEFAULT 0,
        notas TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla estadisticas creada');

    // Tabla: evaluaciones (Evaluaciones de jugadores)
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
        comentarios TEXT,
        recomendaciones TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla evaluaciones creada');

    // Tabla: gamificacion_puntos (Sistema de puntos/logros)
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
    console.log('✅ Tabla gamificacion_puntos creada');

    // Tabla: marcas_tiempo (Récords y marcas)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS marcas_tiempo (
        id_marca SERIAL PRIMARY KEY,
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        categoria VARCHAR(50),
        tipo_marca VARCHAR(100),
        valor_marca DECIMAL(10,2),
        unidad VARCHAR(20),
        fecha_marca DATE,
        id_partido INT REFERENCES partidos_live(id_partido),
        validado BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla marcas_tiempo creada');

    // Tabla: resultados (Resultados finales de partidos)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS resultados (
        id_resultado SERIAL PRIMARY KEY,
        id_partido INT REFERENCES partidos_live(id_partido),
        equipo_ganador VARCHAR(255),
        puntos_local INT,
        puntos_visitante INT,
        diferencia_puntos INT,
        fecha_resultado TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        validado_por VARCHAR(255),
        acta_url VARCHAR(255),
        observaciones TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla resultados creada');

    // Tabla: quiz_preguntas (Preguntas de tests/evaluaciones)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS quiz_preguntas (
        id_pregunta SERIAL PRIMARY KEY,
        titulo VARCHAR(255),
        tipo_quiz VARCHAR(50),
        rama VARCHAR(50),
        categoria VARCHAR(50),
        pregunta TEXT,
        opciones_json JSON,
        respuesta_correcta VARCHAR(255),
        puntos_valor INT DEFAULT 10,
        dificultad VARCHAR(20),
        activo BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla quiz_preguntas creada');

    // Tabla: pizarra_tactica (Tácticas y anotaciones)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS pizarra_tactica (
        id_tactica SERIAL PRIMARY KEY,
        id_partido INT REFERENCES partidos_live(id_partido),
        entrenador_rut VARCHAR(20),
        nombre_tactica VARCHAR(255),
        descripcion TEXT,
        dibujo_url VARCHAR(255),
        formacion VARCHAR(50),
        zona_defensa VARCHAR(50),
        zona_ataque VARCHAR(50),
        video_url VARCHAR(255),
        efectividad INT,
        fecha_tactica TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla pizarra_tactica creada');

    // Tabla: migracion_pagos (Registro histórico de pagos antiguos)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS migracion_pagos (
        id_migracion SERIAL PRIMARY KEY,
        rut_jugador VARCHAR(20),
        nombre_jugador VARCHAR(255),
        mes_pago VARCHAR(20),
        año_pago INT,
        monto_pago DECIMAL(10,2),
        estado_pago VARCHAR(50),
        fecha_registro_original DATE,
        metodo_pago VARCHAR(50),
        comprobante_antiguo VARCHAR(255),
        observaciones TEXT,
        migrado_desde VARCHAR(50),
        fecha_migracion TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla migracion_pagos creada');

    // Tabla: jugadores_visita (Jugadores visitantes/pruebas)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS jugadores_visita (
        id_visita SERIAL PRIMARY KEY,
        rut_visita VARCHAR(20),
        nombres VARCHAR(255),
        apellido_paterno VARCHAR(255),
        apellido_materno VARCHAR(255),
        club_procedencia VARCHAR(255),
        rama VARCHAR(50),
        categoria VARCHAR(50),
        posicion VARCHAR(50),
        contacto_apoderado VARCHAR(255),
        telefono_contacto VARCHAR(20),
        fecha_visita DATE,
        prueba_realizada BOOLEAN DEFAULT false,
        observaciones TEXT,
        resultado_prueba VARCHAR(255),
        reclutado BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla jugadores_visita creada');

    await pool.query(`ALTER TABLE jugadores_visita ADD COLUMN IF NOT EXISTS club_logo_url VARCHAR(255)`);
    console.log('✅ Columna club_logo_url verificada en jugadores_visita');

    // ==================== FASE 3: TABLAS ADMINISTRATIVAS ====================

    // Tabla: auditoria (Log de todas las acciones)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS auditoria (
        id_auditoria SERIAL PRIMARY KEY,
        usuario_id INT,
        tabla_afectada VARCHAR(100),
        tipo_accion VARCHAR(50),
        registro_id INT,
        valores_anteriores JSON,
        valores_nuevos JSON,
        fecha_accion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        ip_usuario VARCHAR(45),
        descripcion TEXT
      )
    `);
    console.log('✅ Tabla auditoria creada');

    // Tabla: staff (Personal del club)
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
    console.log('✅ Tabla staff creada');

    // Tabla: torneos (Torneos y competiciones)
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
    console.log('✅ Tabla torneos creada');
    // Torneo con portada, logo, varias categorías y costos (el resto: ensureTorneoEquiposTable en server.js).
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS logo_url TEXT`);
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS categorias TEXT`);
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS mostrar_en_portada BOOLEAN NOT NULL DEFAULT false`);
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS quinteto_publicado BOOLEAN NOT NULL DEFAULT false`);
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS equipos_esperados JSONB`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS cuartos JSONB`);
    await pool.query(`ALTER TABLE torneos ADD COLUMN IF NOT EXISTS costos JSONB`);
    await pool.query(`ALTER TABLE partidos_live ADD COLUMN IF NOT EXISTS jornada VARCHAR(60)`);

    // Tabla: caja_evento_kiosco (Movimientos de caja en eventos)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS caja_evento_kiosco (
        id_caja SERIAL PRIMARY KEY,
        id_evento INT REFERENCES eventos(id_evento),
        tipo_movimiento VARCHAR(50),
        concepto VARCHAR(255),
        monto_ingreso DECIMAL(10,2) DEFAULT 0,
        monto_egreso DECIMAL(10,2) DEFAULT 0,
        metodo_pago VARCHAR(50),
        responsable VARCHAR(255),
        observaciones TEXT,
        fecha_movimiento TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla caja_evento_kiosco creada');

    // Tabla: catalogo_inventario (Inventario del club)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS catalogo_inventario (
        id_articulo SERIAL PRIMARY KEY,
        codigo_articulo VARCHAR(50) UNIQUE,
        nombre_articulo VARCHAR(255),
        categoria VARCHAR(100),
        descripcion TEXT,
        cantidad_total INT DEFAULT 0,
        cantidad_disponible INT DEFAULT 0,
        cantidad_dañado INT DEFAULT 0,
        precio_unitario DECIMAL(10,2),
        fecha_ingreso DATE,
        fecha_ultimo_movimiento DATE,
        ubicacion VARCHAR(100),
        proveedor VARCHAR(255),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla catalogo_inventario creada');

    // Tabla: egresos (Gastos/Egresos del club)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS egresos (
        id_egreso SERIAL PRIMARY KEY,
        fecha_egreso DATE,
        concepto VARCHAR(255),
        categoria VARCHAR(100),
        monto_egreso DECIMAL(10,2),
        responsable VARCHAR(255),
        comprobante_url VARCHAR(255),
        estado VARCHAR(50),
        aprobado_por VARCHAR(255),
        observaciones TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla egresos creada');

    // Tabla: clubes (Otros clubes/rivales)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS clubes (
        id_club SERIAL PRIMARY KEY,
        nombre_club VARCHAR(255),
        ciudad VARCHAR(100),
        rama VARCHAR(50),
        contacto_principal VARCHAR(255),
        telefono_contacto VARCHAR(20),
        email_club VARCHAR(255),
        sitio_web VARCHAR(255),
        representante_legal VARCHAR(255),
        fecha_registro DATE,
        activo BOOLEAN DEFAULT true,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla clubes creada');

    // Tabla: encuestas_respuestas (Respuestas a encuestas)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS encuestas_respuestas (
        id_respuesta SERIAL PRIMARY KEY,
        id_encuesta INT REFERENCES encuestas(id),
        rut_respondente VARCHAR(20),
        opcion_seleccionada VARCHAR(255),
        comentario_adicional TEXT,
        fecha_respuesta TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla encuestas_respuestas creada');

    // Tabla: asistencia_eventos_detalle (Detalle de asistencia a eventos)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS asistencia_eventos_detalle (
        id_detalle SERIAL PRIMARY KEY,
        id_evento INT REFERENCES eventos(id_evento),
        rut_persona VARCHAR(20),
        tipo_persona VARCHAR(50),
        estado_confirmacion VARCHAR(50),
        transporte_requerido BOOLEAN DEFAULT false,
        observaciones TEXT,
        fecha_confirmacion TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla asistencia_eventos_detalle creada');

    // Tabla: lesiones (Control de lesiones de jugadores)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS lesiones (
        id_lesion SERIAL PRIMARY KEY,
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        tipo_lesion VARCHAR(100),
        descripcion TEXT,
        fecha_lesion DATE,
        fecha_recuperacion_estimada DATE,
        fecha_recuperacion_real DATE,
        diagnostico_medico TEXT,
        medico_tratante VARCHAR(255),
        estado_lesion VARCHAR(50),
        notas_seguimiento TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla lesiones creada');

    // Tabla: disciplina (Sanciones/Disciplina de jugadores)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS disciplina (
        id_sancion SERIAL PRIMARY KEY,
        rut_jugador VARCHAR(20) REFERENCES jugadores(rut_jugador),
        tipo_sancion VARCHAR(100),
        razon_sancion TEXT,
        fecha_sancion DATE,
        duracion_dias INT,
        fecha_levantamiento DATE,
        multa_aplicada DECIMAL(10,2) DEFAULT 0,
        aplicada_por VARCHAR(255),
        estado VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla disciplina creada');

    // Tabla: entrenamientos (Sesiones de entrenamiento)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS entrenamientos (
        id_entrenamiento SERIAL PRIMARY KEY,
        rama VARCHAR(50),
        categoria VARCHAR(50),
        fecha_entrenamiento DATE,
        hora_inicio TIME,
        hora_fin TIME,
        lugar VARCHAR(255),
        entrenador_a_cargo VARCHAR(255),
        tema_entrenamiento VARCHAR(255),
        capacidad INT,
        asistencia INT,
        observaciones TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('✅ Tabla entrenamientos creada');

    // Consentimiento de datos personales (Ley 19.628 / 21.719) y códigos de
    // acceso (correo / activación por WhatsApp). server.js también los asegura
    // al arrancar (ensureConsentimientoDatos / ensureCodigosAccesoTable).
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
    await pool.query("ALTER TABLE consentimientos_datos ADD COLUMN IF NOT EXISTS tipo_registro VARCHAR(30) NOT NULL DEFAULT 'consentimiento'");
    await pool.query('ALTER TABLE consentimientos_datos ADD COLUMN IF NOT EXISTS edad_titular INTEGER');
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
    await pool.query("ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS proposito VARCHAR(30) NOT NULL DEFAULT 'acceso'");
    await pool.query('ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS correo_destino TEXT');
    await pool.query('ALTER TABLE codigos_acceso ADD COLUMN IF NOT EXISTS creado_por INTEGER');
    console.log('✅ Tablas de consentimiento y códigos de acceso verificadas');

    // Configuración del sistema (clave/valor), p. ej. la carga automática de
    // la planilla de pagos (server.js también la crea al usarla).
    await pool.query(`
      CREATE TABLE IF NOT EXISTS configuracion_sistema (
        clave VARCHAR(100) PRIMARY KEY,
        valor JSONB NOT NULL DEFAULT '{}'::jsonb,
        actualizado_por VARCHAR(50),
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `);
    console.log('✅ Tabla configuracion_sistema verificada');

    // Pupilo de socio (tarifa rebajada) aunque la ficha no esté vinculada a
    // la cuenta del apoderado.
    await pool.query('ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS apoderado_socio BOOLEAN DEFAULT false');

    // Hermanos marcados a mano aunque todavía no tengan apoderado asignado:
    // fichas con el mismo grupo_familiar se tratan como una familia.
    await pool.query('ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS grupo_familiar TEXT');

    // Motivo de baja (interno, no lo ven las familias) e historial de cada
    // activación/desactivación: informe de altas y bajas por mes.
    await pool.query('ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS motivo_baja TEXT');
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS motivo_baja TEXT');
    await pool.query(`ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS ramas_asignadas JSONB DEFAULT '[]'::jsonb`);
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS nivel_entrenador TEXT');
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS grupo_familiar TEXT');
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS intentos_fallidos INTEGER NOT NULL DEFAULT 0');
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS ultimo_fallo_clave TIMESTAMPTZ');
    await pool.query('ALTER TABLE cuentas ADD COLUMN IF NOT EXISTS bloqueado_hasta TIMESTAMPTZ');
    await pool.query(`ALTER TABLE jugadores ADD COLUMN IF NOT EXISTS cuotas_por_mes JSONB DEFAULT '{}'::jsonb`);
    // Rama en una sola forma (mayúsculas); ver server.js.
    await pool.query('UPDATE jugadores SET rama = UPPER(TRIM(rama)) WHERE rama IS NOT NULL AND rama <> UPPER(TRIM(rama))');
    await pool.query(`
    CREATE TABLE IF NOT EXISTS historial_estado_personas (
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
    )
    `);

    // Errores reportados por los navegadores (Panel → Errores recientes).
    await pool.query(`
    CREATE TABLE IF NOT EXISTS errores_app (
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
    )
    `);

    console.log('\n✅ ¡Esquema completo creado exitosamente!');
    process.exit(0);
  } catch (err) {
    console.error('❌ Error:', err);
    process.exit(1);
  }
};

createSchema();
