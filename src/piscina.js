const express = require('express');
const router = express.Router();
const pool = require('./db'); // Importa el pool de MySQL
const path = require('path'); 


router.post('/inscripciones', async (req, res) => {
  const {
    nombre_alumno,
    edad_alumno,
    fecha_nacimiento,
    cedula_alumno,
    direccion,
    patologia,
    es_menor_edad,
    nombre_representante,
    cedula_representante,
    telefono_representante,
    nivel,
    horario_asignado,
    foto_url // 👈 1. Recibimos foto_url desde React
  } = req.body;

  if (!nombre_alumno || !edad_alumno || !direccion || !cedula_representante || !telefono_representante || !nivel || !horario_asignado) {
    return res.status(400).json({ 
      error: 'Error: Faltan campos obligatorios para procesar la inscripción.' 
    });
  }

  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    const [filasMax] = await conexion.query('SELECT COALESCE(MAX(id), 0) + 1 AS siguienteId FROM alumnos FOR UPDATE');
    const siguienteId = Number(filasMax[0]?.siguienteId || 1);

    // 👈 2. Agregamos `foto_url` en la lista de columnas y un `?` adicional en VALUES
    const queryText = `
      INSERT INTO alumnos (
        id,
        nombre_alumno, 
        edad_alumno, 
        fecha_nacimiento,
        cedula_alumno,
        direccion, 
        patologia,
        es_menor_edad, 
        nombre_representante, 
        cedula_representante, 
        telefono_representante, 
        nivel, 
        horario_asignado,
        foto_url,
        registrado_el
      ) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW());
    `;

    const values = [
      siguienteId,
      nombre_alumno,
      parseInt(edad_alumno, 10),
      fecha_nacimiento || null,
      cedula_alumno || 'N/A',
      direccion,
      patologia || 'Ninguna',
      es_menor_edad ? 1 : 0,
      nombre_representante,
      cedula_representante,
      telefono_representante,
      nivel,
      horario_asignado,
      foto_url || null // 👈 3. Guardamos el enlace de Supabase en la base de datos
    ];

    await conexion.query(queryText, values);
    await conexion.commit();

    return res.status(201).json({
      mensaje: '¡Alumno registrado en la nube con éxito!',
      id: siguienteId
    });

  } catch (error) {
    await conexion.rollback();
    console.error('❌ Error al insertar en MySQL (Piscina):', error);
    return res.status(500).json({ 
      error: 'Error interno en el servidor al guardar la matrícula.' 
    });
  } finally {
    conexion.release();
  }
});

// GET: Panel de control con cálculo de morosidad por mes vencido y beneficio del día 16
router.get('/dashboard', async (req, res) => {
  try {
    // 1. Obtener todos los alumnos y pagos de Aiven MySQL
    const [alumnos] = await pool.query('SELECT * FROM alumnos ORDER BY registrado_el DESC');
    const [pagos] = await pool.query('SELECT alumno_id, mes_pagado FROM pagos');

    const hoy = new Date();
    const anoActual = hoy.getFullYear();
    const mesActual = hoy.getMonth(); 

    const listaMorosos = [];
    // NUEVO: Inicializamos los arreglos para los otros dos estatus sin tocar lo anterior
    const listaPendientes = [];
    const listaSolventes = [];
    
    //  Y PEGA TUS TURNOS REALES EXACTAMENTE COMO LOS GUARDA EL FORMULARIO:
    let turnosMañanaCount = { 
      'Sábados y Domingos: 09:00 AM - 10:00 AM': 0 
    };
    
    let turnosTardeCount = { 
      'Martes a Jueves: 01:00 PM - 02:00 PM': 0, 
      'Martes a Jueves: 02:00 PM - 03:00 PM': 0, 
      'Martes a Jueves: 03:00 PM - 04:00 PM': 0, 
      'Martes a Jueves: 04:00 PM - 05:00 PM': 0, 
      'Martes a Jueves: 05:00 PM - 06:00 PM': 0, 
      'Martes a Jueves: 06:00 PM - 07:00 PM': 0, 
      'Martes a Jueves: 07:00 PM - 08:00 PM': 0 
    };

    alumnos.forEach(alumno => {
      // Contabilizar alumnos en los turnos
      if (turnosMañanaCount[alumno.horario_asignado] !== undefined) turnosMañanaCount[alumno.horario_asignado]++;
      if (turnosTardeCount[alumno.horario_asignado] !== undefined) turnosTardeCount[alumno.horario_asignado]++;

      const fechaReg = new Date(alumno.registrado_el);
      let anoInicioDeuda = fechaReg.getFullYear();
      let mesInicioDeuda = fechaReg.getMonth();
      const diaReg = fechaReg.getDate();

      // Calculamos cuántos meses han transcurrido desde su mes de inicio exigible hasta el mes ACTUAL
      const mesesTranscurridos = (anoActual - anoInicioDeuda) * 12 + (mesActual - mesInicioDeuda) + 1;

      // REGLA DE MOROSIDAD AMIGABLE: El mes en curso NO cuenta como deuda pendiente para la lista de morosos.
      const mesesExigiblesVencidos = mesesTranscurridos - 1;

      // NUEVO BLINDAJE: Buscamos si en la base de datos ya pagó el mes actual compacto (Ej: "2026-10")
      const pagosAlumno = pagos.filter(p => p.alumno_id === alumno.id);
      const mesActualFormato = `${anoActual}-${String(mesActual + 1).padStart(2, '0')}`;
      const yaPagoMesActual = pagosAlumno.some(p => p.mes_pagado === mesActualFormato);

      // Si el alumno es nuevo y no tiene meses exigibles vencidos aún
      if (mesesExigiblesVencidos <= 0) {
        // Evaluamos si ya abonó el mes en curso o si queda pendiente
        if (yaPagoMesActual) {
          listaSolventes.push(alumno);
        } else {
          listaPendientes.push(alumno);
        }
        return; 
      }

      // Buscar qué meses ha pagado el alumno en la base de datos
      const mesesPagados = pagosAlumno.length;

      // La deuda real son los meses del pasado que ya cerraron y que aún no ha pagado
      const mesesDeuda = mesesExigiblesVencidos - mesesPagados;

      if (mesesDeuda > 0) {
        listaMorosos.push({
          ...alumno,
          mesesDeuda: mesesDeuda,
          montoDolares: mesesDeuda * 20, 
          alertaCritica: mesesDeuda > 1 
        });
      } else {
        // NUEVO: Si no debe meses del pasado, revisamos si ya pagó el mes actual o si está pendiente
        if (yaPagoMesActual) {
          listaSolventes.push(alumno);
        } else {
          listaPendientes.push(alumno);
        }
      }
    });
    // Mapear los contadores al formato que espera el componente de React asignando niveles reales
    const turnos_manana = Object.keys(turnosMañanaCount).map(h => ({ 
      horario: '09:00 AM - 10:00 AM', 
      nivel: 'Módulo Único / General', 
      alumnos: turnosMañanaCount[h] 
    }));

const turnos_tarde = Object.keys(turnosTardeCount).map(h => {
  let nivelAsignado = 'Iniciación / Adaptación';
  if (h.includes('03:00 PM') || h.includes('04:00 PM')) nivelAsignado = 'Infantil / Estilos';
  if (h.includes('05:00 PM') || h.includes('06:00 PM') || h.includes('07:00 PM')) nivelAsignado = 'Juvenil y Adultos / Avanzado';

  const horarioLimpio = h.replace('Martes a Jueves: ', '');

  return { 
    horario: horarioLimpio, 
    nivel: nivelAsignado, 
    alumnos: turnosTardeCount[h] 
  };
});


    // RETORNO: Agregamos de manera limpia las nuevas variables al objeto JSON de salida
    return res.status(200).json({
      total_activos: alumnos.length,
      total_morosos: listaMorosos.length,
      total_pendientes: listaPendientes.length,  // <-- NUEVO
      total_solventes: listaSolventes.length,    // <-- NUEVO
      monto_por_recaudar: listaMorosos.reduce((sum, m) => sum + m.montoDolares, 0),
      morosos: listaMorosos,
      pendientes: listaPendientes,                 // <-- NUEVO
      solventes: listaSolventes,                   // <-- NUEVO
      turnos_manana,
      turnos_tarde
    });

  } catch (error) {
    console.error('Error en el cálculo de morosidad amigable:', error);
    return res.status(500).json({ error: 'Error al procesar el reporte de caja.' });
  }
});
router.get('/reporte-general', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const { inicio, fin } = req.query;
  
  try {
    // 1. Consulta apuntando estrictamente a alumnos_futbol
    let querySQL = `
      SELECT 
        p.*, 
        a.nombre_alumno, 
        a.cedula_representante 
      FROM pagos p
      INNER JOIN alumnos a ON p.alumno_id = a.id
    `;
    
    const queryParams = [];

    if (inicio && fin) {
      querySQL += ` WHERE p.fecha_registro BETWEEN ? AND ? `;
      queryParams.push(`${inicio} 00:00:00`, `${fin} 23:59:59`);
    } else if (inicio) {
      querySQL += ` WHERE p.fecha_registro >= ? `;
      queryParams.push(`${inicio} 00:00:00`);
    } else if (fin) {
      querySQL += ` WHERE p.fecha_registro <= ? `;
      queryParams.push(`${fin} 23:59:59`);
    }

    querySQL += ` ORDER BY p.fecha_registro DESC `;
    const [rows] = await pool.query(querySQL, queryParams);
    
    // 2. Calcular Totales Consolidados
    let totalDolaresEfectivo = 0;
    let totalBolivaresBancos = 0;
    const totalTransacciones = rows.length;

    rows.forEach(pago => {
      const metodo = pago.metodo_pago ? pago.metodo_pago.toLowerCase().trim() : '';
      if (metodo === 'efectivo') {
        totalDolaresEfectivo += parseFloat(pago.monto_dolares || 0);
      } else {
        totalBolivaresBancos += parseFloat(pago.monto_bolivares || 0);
      }
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename=Balance_General_Caja_Piscina.pdf');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 40 });
    doc.pipe(res);

    // Banner Principal (Verde oscuro corporativo de fútbol)
    let subTextoRango = `Consolidado Completo - Piscina`;
    if (inicio && fin) subTextoRango = `Balance Cronológico desde ${inicio} hasta ${fin}`;
    
    doc.rect(40, 40, 712, 50).fill('#064e3b');
    doc.fillColor('#ffffff').fontSize(14).font('Helvetica-Bold').text('REPORTE GENERAL DE INGRESOS Y AUDITORÍA DE CAJA (Piscina)', 55, 50);
    doc.fontSize(8).font('Helvetica-Oblique').text(`${subTextoRango} | Generado: ${new Date().toLocaleString('es-VE')}`, 55, 68);

    // Tarjetas Informativas Dinámicas
    let boxWidth = 224;
    let boxY = 105;

    doc.rect(40, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('TOTAL DIVISAS EN EFECTIVO (USD)', 50, boxY + 10);
    doc.fillColor('#0f172a').fontSize(14).font('Helvetica-Bold').text(`$ ${totalDolaresEfectivo.toFixed(2)}`, 50, boxY + 22);

    doc.rect(40 + boxWidth + 20, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#059669').fontSize(7).font('Helvetica-Bold').text('TOTAL RECAUDADO EN BOLÍVARES (VES)', 40 + boxWidth + 30, boxY + 10);
    doc.fillColor('#047857').fontSize(14).font('Helvetica-Bold').text(`${totalBolivaresBancos.toFixed(2)} VES`, 40 + boxWidth + 30, boxY + 22);

    doc.rect(40 + (boxWidth * 2) + 40, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('COMPROBANTES TOTALES EMITIDOS', 40 + (boxWidth * 2) + 50, boxY + 10);
    doc.fillColor('#0f172a').fontSize(14).font('Helvetica-Bold').text(`${totalTransacciones} Transacciones`, 40 + (boxWidth * 2) + 50, boxY + 18);

    // --- Tabla General (Sin columna Origen, con anchos redistribuidos) ---
    let y = 170;
    doc.fillColor('#1e293b').fontSize(10).font('Helvetica-Bold').text('DETALLE INDIVIDUAL DE MOVIMIENTOS A CAJA', 40, y);
    y += 15;

    doc.rect(40, y, 712, 20).fill('#e2e8f0');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8);
    doc.text('ID', 45, y + 6, { width: 40 });
    doc.text('Atleta', 90, y + 6, { width: 165 });
    doc.text('Cédula Rep.', 265, y + 6, { width: 75 });
    doc.text('Mes Cobro', 350, y + 6, { width: 85 }); // Más ancho para el mes en letras
    doc.text('Fecha Pago', 445, y + 6, { width: 65 });
    doc.text('Método', 520, y + 6, { width: 70 });
    doc.text('Monto ($)', 600, y + 6, { width: 60, align: 'right' });
    doc.text('Monto (Bs.)', 670, y + 6, { width: 75, align: 'right' });
    
    y += 20;
    doc.font('Helvetica').fontSize(8).fillColor('#0f172a');

    // Diccionario para traducir "2026-11" a letras
    const mesesDiccionario = {
      '01': 'ENERO', '02': 'FEBRERO', '03': 'MARZO', '04': 'ABRIL',
      '05': 'MAYO', '06': 'JUNIO', '07': 'JULIO', '08': 'AGOSTO',
      '09': 'SEPTIEMBRE', '10': 'OCTUBRE', '11': 'NOVIEMBRE', '12': 'DICIEMBRE'
    };
    
    rows.forEach((pago, index) => {
      if (y > 490) { 
        doc.addPage({ size: 'LETTER', layout: 'landscape', margin: 40 }); 
        y = 40; 
      }

      if (index % 2 === 0) {
        doc.rect(40, y, 712, 18).fill('#f8fafc');
        doc.fillColor('#0f172a');
      }

      // Conversión del mes numérico a texto legible
      let mesTexto = (pago.mes_pagado || '').toUpperCase();
      if (pago.mes_pagado && pago.mes_pagado.includes('-')) {
        const [ano, mesNum] = pago.mes_pagado.split('-');
        const nombreMes = mesesDiccionario[mesNum] || mesNum;
        mesTexto = `${nombreMes} ${ano}`;
      }

      const fechaFormateada = new Date(pago.fecha_registro).toLocaleDateString('es-VE');
      const metodoTexto = pago.metodo_pago ? pago.metodo_pago.toUpperCase() : '';
      const montoBsTexto = metodoTexto === 'EFECTIVO' 
        ? 'N/A' 
        : `${parseFloat(pago.monto_bolivares || 0).toFixed(2)}`;

      doc.text(`#${pago.id}`, 45, y + 5, { width: 40 });
      doc.text(pago.nombre_alumno, 90, y + 5, { width: 165, ellipsis: true });
      doc.text(pago.cedula_representante || 'N/P', 265, y + 5, { width: 75 });
      doc.text(mesTexto, 350, y + 5, { width: 85 }); // Imprime ej: "NOVIEMBRE 2026"
      doc.text(fechaFormateada, 445, y + 5, { width: 65 });
      doc.text(metodoTexto, 520, y + 5, { width: 70 });
      doc.text(`$${parseFloat(pago.monto_dolares || 0).toFixed(2)}`, 600, y + 5, { width: 60, align: 'right' });
      doc.text(montoBsTexto, 670, y + 5, { width: 75, align: 'right' });

      doc.strokeColor('#f1f5f9').lineWidth(0.5).moveTo(40, y + 18).lineTo(752, y + 18).stroke();
      y += 18;
    });

    doc.options.autoPageBreak = false;
    doc.strokeColor('#064e3b').lineWidth(1).moveTo(40, 540).lineTo(752, 540).stroke();
    doc.fillColor('#94a3b8').fontSize(7).text('Reporte de Auditoría Central Interno - Academia de Fútbol Base Los Pinos.', 40, 550);
    doc.options.autoPageBreak = true;

    doc.end();

  } catch (error) {
    console.error('❌ Error crítico en generación del PDF:', error);
    if (!res.headersSent) {
      return res.status(500).send('Error interno del servidor.');
    }
  }
});

// =========================================================================
// 📊 NUEVO ENDPOINT: Generar y descargar el reporte general de asistencia
// =========================================================================
router.get('/reporte-asistencia', async (req, res) => {
  const PDFDocument = require('pdfkit');
  const { inicio, fin } = req.query; // Interceptamos los filtros opcionales de fecha

  try {
    // 1. CONSULTA SQL: Agrupa por alumno y calcula totales en una sola pasada
  
        // 1. CONSULTA SQL ULTRA-OPTIMIZADA CRONOLÓGICA: 
    // Agrupa por alumno y ordena estrictamente por la hora del bloque asignado
    let querySQL = `
      SELECT 
        a.id AS alumno_id,
        a.nombre_alumno,
        a.horario_asignado,
        COUNT(asi.id) AS clases_totales,
        SUM(CASE WHEN asi.asistio = 1 THEN 1 ELSE 0 END) AS total_asistencias,
        SUM(CASE WHEN asi.asistio = 0 THEN 1 ELSE 0 END) AS total_inasistencias
      FROM alumnos a
      LEFT JOIN asistencias asi ON a.id = asi.alumno_id
    `;
    
    const queryParams = [];

    // Evaluadores de filtros de rango de fechas si aplican
    if (inicio && fin) {
      querySQL += ` WHERE asi.fecha BETWEEN ? AND ? `;
      queryParams.push(inicio, fin);
    } else if (inicio) {
      querySQL += ` WHERE asi.fecha >= ? `;
      queryParams.push(inicio);
    } else if (fin) {
      querySQL += ` WHERE asi.fecha <= ? `;
      queryParams.push(fin);
    }

    // 🌟 ENGRANAJE DE ORDENAMIENTO MILITAR CRONOLÓGICO:
    // Agrupamos y le ordenamos a MySQL extraer la hora del string:
    // 1. Prioriza "Martes a Jueves" sobre el fin de semana.
    // 2. Convierte el formato "12 AM/PM" a peso numérico para apilar 1:00 PM antes de las 2:00 PM de forma exacta.
    querySQL += ` 
      GROUP BY a.id, a.nombre_alumno, a.horario_asignado
      ORDER BY 
        CASE 
          WHEN a.horario_asignado LIKE 'Martes%' THEN 1
          WHEN a.horario_asignado LIKE 'Sábados%' THEN 2
          ELSE 3
        END ASC,
        CASE
          WHEN a.horario_asignado LIKE '%12:00 AM%' THEN 0
          WHEN a.horario_asignado LIKE '%01:00 PM%' THEN 13
          WHEN a.horario_asignado LIKE '%02:00 PM%' THEN 14
          WHEN a.horario_asignado LIKE '%03:00 PM%' THEN 15
          WHEN a.horario_asignado LIKE '%04:00 PM%' THEN 16
          WHEN a.horario_asignado LIKE '%05:00 PM%' THEN 17
          WHEN a.horario_asignado LIKE '%06:00 PM%' THEN 18
          WHEN a.horario_asignado LIKE '%09:00 AM%' THEN 9
          ELSE 99
        END ASC,
        a.nombre_alumno ASC
    `;
    
    const [rows] = await pool.query(querySQL, queryParams);


    // 2. Calcular métricas globales de la academia para las tarjetas
    let globalClasesDictadas = 0;
    let globalAsistencias = 0;
    let totalAtletasEvaluados = rows.length;

    rows.forEach(row => {
      globalClasesDictadas += parseInt(row.clases_totales || 0);
      globalAsistencias += parseInt(row.total_asistencias || 0);
    });

    const porcentajeGlobal = globalClasesDictadas > 0 
      ? ((globalAsistencias / globalClasesDictadas) * 100).toFixed(1) 
      : "0.0";

    // 3. Cabeceras HTTP óptimas para apertura nativa e inmunes al caché móvil
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename=Reporte_General_Asistencia_Piscina.pdf');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Inicializamos lienzo horizontal (Landscape)
    const doc = new PDFDocument({ size: 'LETTER', layout: 'landscape', margin: 40 });
    doc.pipe(res);

    // Banner Principal
    let subTexto = `Métricas de Rendimiento y Permanencia de Atletas`;
    if (inicio && fin) subTexto = `Periodo evaluado: Desde ${inicio} hasta ${fin}`;

    doc.rect(40, 40, 712, 50).fill('#0f172a');
    doc.fillColor('#ffffff').fontSize(14).font('Helvetica-Bold').text('AUDITORÍA Y REPORTE GENERAL DE ASISTENCIA', 55, 50);
    doc.fontSize(8).font('Helvetica-Oblique').text(`${subTexto} | Generado: ${new Date().toLocaleString()}`, 55, 68);

    // --- Tarjetas de Resumen Estadístico ---
    let boxWidth = 224;
    let boxY = 105;

    doc.rect(40, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('NÓMINA DE ATLETAS EVALUADOS', 50, boxY + 10);
    doc.fillColor('#0f172a').fontSize(14).font('Helvetica-Bold').text(`${totalAtletasEvaluados} Alumnos`, 50, boxY + 22);

    doc.rect(40 + boxWidth + 20, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#0284c7').fontSize(7).font('Helvetica-Bold').text('PORCENTAJE DE ASISTENCIA GLOBAL', 40 + boxWidth + 30, boxY + 10);
    doc.fillColor('#0369a1').fontSize(14).font('Helvetica-Bold').text(`${porcentajeGlobal} %`, 40 + boxWidth + 30, boxY + 22);

    doc.rect(40 + (boxWidth * 2) + 40, boxY, boxWidth, 45).fill('#f8fafc').stroke('#e2e8f0');
    doc.fillColor('#475569').fontSize(7).font('Helvetica-Bold').text('TOTAL INTERACCIONES CONTROLADAS (CHECKS)', 40 + (boxWidth * 2) + 50, boxY + 10);
    doc.fillColor('#0f172a').fontSize(14).font('Helvetica-Bold').text(`${globalClasesDictadas} Fichas`, 40 + (boxWidth * 2) + 50, boxY + 22);

    // --- Tabla General de Rendimiento ---
    let y = 170;
    doc.fillColor('#1e293b').fontSize(10).font('Helvetica-Bold').text('MÉTRICAS DE RENDIMIENTO INDIVIDUAL POR ATLETA', 40, y);
    y += 15;
    doc.rect(40, y, 712, 20).fill('#e2e8f0');
    doc.fillColor('#334155').font('Helvetica-Bold').fontSize(8);
    // 🗑️ Eliminado 'ID Alumno' y redistribuido el espacio
    doc.text('Nombre Completo del Atleta', 45, y + 6, { width: 220 });
    doc.text('Horario Asignado en Lista', 275, y + 6, { width: 210 });
    doc.text('Clases Dictadas', 490, y + 6, { width: 65, align: 'center' });
    doc.text('Asistencias (✅)', 560, y + 6, { width: 65, align: 'center' });
    doc.text('Faltas (❌)', 630, y + 6, { width: 55, align: 'center' });
    doc.text('% Efectividad', 690, y + 6, { width: 55, align: 'right' });
    
    y += 20;
    doc.font('Helvetica').fontSize(8).fillColor('#0f172a');
    
    rows.forEach((row, index) => {
      if (y > 490) { 
        doc.addPage({ size: 'LETTER', layout: 'landscape', margin: 40 }); 
        y = 40; 
      }

      if (index % 2 === 0) {
        doc.rect(40, y, 712, 18).fill('#f8fafc');
        doc.fillColor('#0f172a');
      }

      const totalClases = parseInt(row.clases_totales || 0);
      const asistio = parseInt(row.total_asistencias || 0);
      const falto = parseInt(row.total_inasistencias || 0);
      
      const porcentajeIndividual = totalClases > 0 
        ? ((asistio / totalClases) * 100).toFixed(0) 
        : "0";

      // 🗑️ Eliminada la impresión de row.alumno_id
      doc.text(row.nombre_alumno, 45, y + 5, { width: 220, ellipsis: true });
      doc.text(row.horario_asignado || 'Sin Horario', 275, y + 5, { width: 210, ellipsis: true });
      doc.text(totalClases.toString(), 490, y + 5, { width: 65, align: 'center' });
      doc.text(asistio.toString(), 560, y + 5, { width: 65, align: 'center' });
      doc.text(falto.toString(), 630, y + 5, { width: 55, align: 'center' });
      
      doc.font('Helvetica-Bold').text(`${porcentajeIndividual}%`, 690, y + 5, { width: 55, align: 'right' });
      doc.font('Helvetica');

      doc.strokeColor('#f1f5f9').lineWidth(0.5).moveTo(40, y + 18).lineTo(752, y + 18).stroke();
      y += 18;
    });

    doc.options.autoPageBreak = false;
    doc.strokeColor('#0f172a').lineWidth(1).moveTo(40, 540).lineTo(752, 540).stroke();
    doc.fillColor('#94a3b8').fontSize(7).text('Reporte Estadístico de Asistencias Central - Complejo Deportivo Los Pinos.', 40, 550);
    doc.options.autoPageBreak = true;

    doc.end();

  } catch (error) {
    console.error('❌ Error crítico en generación del PDF de Asistencia:', error);
    if (!res.headersSent) {
      return res.status(500).send('Error interno del servidor.');
    }
  }
});

// GET: Generar y mostrar vista previa del recibo digital de piscina en PDF
router.get('/alumnos/:id/recibo-pdf', async (req, res) => {
  const { id } = req.params;

  try {
    // 1. Consultar los datos en la tabla 'alumnos' de piscina
    const [alumnos] = await pool.query('SELECT * FROM alumnos WHERE id = ?', [id]);
    if (alumnos.length === 0) {
      return res.status(404).send('Alumno no encontrado en el sistema.');
    }
    const alumno = alumnos[0];

    // 2. Agrupar todos los pagos de piscina realizados en la última transacción
    const [pagos] = await pool.query(`
      SELECT 
        MAX(id) AS id,
        alumno_id,
        GROUP_CONCAT(mes_pagado ORDER BY mes_pagado ASC SEPARATOR ', ') AS meses_agrupados,
        metodo_pago,
        tasa_bcv,
        SUM(monto_dolares) AS total_dolares,
        SUM(monto_bolivares) AS total_bolivares,
        fecha_registro
      FROM pagos 
      WHERE alumno_id = ? 
        AND fecha_registro = (SELECT MAX(fecha_registro) FROM pagos WHERE alumno_id = ?)
      GROUP BY fecha_registro, alumno_id, metodo_pago, tasa_bcv
    `, [id, id]);

    if (pagos.length === 0) {
      return res.status(404).send('Este alumno no registra pagos cargados en el sistema.');
    }
    const pago = pagos[0];

    // 3. Traducir formato "2026-11" a "NOVIEMBRE 2026"
    const mesesDiccionario = {
      '01': 'ENERO', '02': 'FEBRERO', '03': 'MARZO', '04': 'ABRIL',
      '05': 'MAYO', '06': 'JUNIO', '07': 'JULIO', '08': 'AGOSTO',
      '09': 'SEPTIEMBRE', '10': 'OCTUBRE', '11': 'NOVIEMBRE', '12': 'DICIEMBRE'
    };

    const mesesLegiblesArray = pago.meses_agrupados.split(', ').map(mesRaw => {
      if (mesRaw.includes('-')) {
        const [ano, mesNum] = mesRaw.split('-');
        const nombreMes = mesesDiccionario[mesNum] || mesNum;
        return `${nombreMes} ${ano}`;
      }
      return mesRaw.toUpperCase();
    });
    
    const mesesLiquidadosFinal = mesesLegiblesArray.join(' / ');

    // 4. Configurar respuesta HTTP como vista previa inline
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Recibo_Piscina_LosPinos_ID_${id}.pdf`);

    const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
    doc.pipe(res);

    // Marco perimetral
    doc.rect(20, 20, 572, 752).stroke('#cbd5e1');

    // Cintillo superior
    try {
      const rutaCintillo = path.join(__dirname, 'public', 'cintillo_pago_mensualidad_piscina.png');
      doc.image(rutaCintillo, 40, 35, { width: 532, height: 65 });
    } catch (imgError) {
      doc.fillColor('#1d4ed8').font('Helvetica-Bold').fontSize(22).text('COMPLEJO DEPORTIVO LOS PINOS', 40, 50);
    }
    
    doc.moveTo(40, 115).lineTo(550, 115).stroke('#e2e8f0');

    // Datos de control interno (Azul corporativo para piscina)
    doc.fillColor('#475569').font('Helvetica').fontSize(10);
    doc.text(`Nro. Recibo: #PIS-${pago.id.toString().padStart(5, '0')}`, 400, 125, { align: 'right' });
    doc.text(`Fecha Emisión: ${new Date(pago.fecha_registro).toLocaleDateString('es-VE')}`, 400, 140, { align: 'right' });
    doc.text('Estatus: ORIGINAL / APROBADO ✅', 400, 155, { align: 'right' });

    // Sección 1: Identificación del Alumno
    doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(12).text('1. INFORMACIÓN DEL ALUMNO - ÁREA PISCINA', 40, 185);
    doc.moveTo(40, 200).lineTo(550, 200).stroke('#f1f5f9');

    doc.fillColor('#1e293b').font('Helvetica').fontSize(10);
    doc.text(`Alumno: ${alumno.nombre_alumno}`, 40, 215);
    doc.text(`Edad: ${alumno.edad_alumno} años`, 40, 230);
    doc.text(`Nivel: ${alumno.nivel.toUpperCase()}`, 40, 245);
    doc.text(`Horario: ${alumno.horario_asignado}`, 40, 260);

    doc.text(`Representante / Titular: ${alumno.nombre_representante || alumno.nombre_alumno}`, 300, 215);
    doc.text(`Cédula: ${alumno.cedula_representante}`, 300, 230);
    doc.text(`Teléfono: ${alumno.telefono_representante}`, 300, 245);

    // Sección 2: Detalles de Facturación
    doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(12).text('2. DETALLES DE FACTURACIÓN', 40, 295);
    doc.moveTo(40, 310).lineTo(550, 310).stroke('#f1f5f9');

    doc.fillColor('#1e293b').font('Helvetica');
    doc.text(`Meses Liquidados: ${mesesLiquidadosFinal}`, 40, 325); 
    doc.text(`Canal de Pago: ${pago.metodo_pago.toUpperCase()}`, 40, 340);
    doc.text(`Referencia Bancaria: N/A`, 40, 355);
    // TABLA O CUADRO RESUMEN DE IMPORTES (PISCINA - AZUL INSTITUCIONAL)
    doc.roundedRect(40, 390, 510, 60, 8).fill('#f8fafc');
    
    // Columna Izquierda: Total en Dólares ($20.00 / $40.00 / etc.)
    doc.fillColor('#475569').font('Helvetica-Bold').fontSize(10).text('TOTAL PROCESADO (USD):', 55, 405);
    doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(15).text(`$${parseFloat(pago.total_dolares).toFixed(2)}`, 55, 422); 

    // Columna Derecha: Monto Manual en Bolívares o N/A si fue en Efectivo
    const montoBsPiscina = Number(pago.total_bolivares ?? pago.monto_bolivares ?? 0);
    const montoBsTexto = montoBsPiscina > 0 
      ? `${montoBsPiscina.toFixed(2)} Bs.` 
      : 'N/A (Efectivo USD)';

    doc.fillColor('#475569').font('Helvetica-Bold').fontSize(10).text('MTO. EQUIVALENTE (VES):', 300, 405);
    doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(15).text(montoBsTexto, 300, 422);

    doc.moveTo(40, 680).lineTo(550, 680).stroke('#cbd5e1');
    doc.fillColor('#94a3b8').font('Helvetica-Oblique').fontSize(8);
    doc.text('Este documento digital sirve como comprobante legal de pago para la Piscina del Complejo Deportivo Los Pinos.', 40, 695, { align: 'center' });
    doc.text('Generado automáticamente por el Sistema Administrativo de Control y Caja Los Pinos.', 40, 708, { align: 'center' });

    doc.end();

  } catch (error) {
    console.error('Error generando PDF de piscina:', error);
    if (!res.headersSent) {
      res.status(500).send('Error interno del servidor al procesar el archivo PDF.');
    }
  }
});

// POST: Registrar pagos de mensualidades de forma individual o masiva (ID CONSECUTIVO + MONTO BS MANUAL)
router.post('/pagos', async (req, res) => {
  const { 
    alumno_id, 
    monto_dolares, 
    tasa_bcv, 
    monto_bolivares, 
    metodo_pago, 
    referencia, 
    mes_pagado, 
    fecha_registro 
  } = req.body;

  if (!alumno_id || !monto_dolares || !metodo_pago || !mes_pagado) {
    return res.status(400).json({ error: 'Faltan campos obligatorios para procesar el pago.' });
  }

  const metodoPagoFinal = referencia && referencia !== 'N/A' ? `${metodo_pago} (Ref: ${referencia})` : metodo_pago;
  const estado = 'aprobado'; 
  const guardado_offline = 0; 
  const creado_por = 'Admin'; 

  // ✅ Incluimos explícitamente la columna `id` en el INSERT
  const query = `
    INSERT INTO pagos 
    (id, alumno_id, monto_dolares, tasa_bcv, monto_bolivares, metodo_pago, estado, guardado_offline, creado_por, mes_pagado, fecha_registro) 
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    // 1. Consultamos el último ID real de `pagos` bloqueando la lectura por milisegundos
    const [filasMax] = await conexion.query('SELECT COALESCE(MAX(id), 0) + 1 AS siguienteId FROM pagos FOR UPDATE');
    let idActual = filasMax[0].siguienteId;

    const hoy = new Date();
    const mesActualIndex = hoy.getMonth(); 
    const anoActual = hoy.getFullYear();
    const mesActualFormato = `${anoActual}-${String(mesActualIndex + 1).padStart(2, '0')}`;

    const fechaLimpiaMySQL = fecha_registro 
      ? fecha_registro.replace('T', ' ').substring(0, 19) 
      : hoy.toISOString().replace('T', ' ').substring(0, 19);

    const tasaSegura = parseFloat(tasa_bcv) || 1;
    const bsTotalManual = parseFloat(monto_bolivares) || 0;

    // --- LÓGICA DE DETECCIÓN FINANCIERA ---
    
    // CASO 1: Pagar deuda acumulada + mes actual ("Ponerse al Día Total")
    if (mes_pagado === "Ponerse al Día Total") {
      const cantidadTotalFilas = Math.max(1, Math.round(monto_dolares / 20));
      const mesesDeDeudaViejos = cantidadTotalFilas - 1; 
      const bsPorMes = bsTotalManual > 0 ? (bsTotalManual / cantidadTotalFilas).toFixed(2) : 0;

      // Insertamos los meses viejos de la deuda hacia atrás incrementando idActual++
      for (let i = 0; i < mesesDeDeudaViejos; i++) {
        let targetMesIndex = mesActualIndex - 1 - i;
        let targetAno = anoActual;
        while (targetMesIndex < 0) { targetMesIndex += 12; targetAno--; }
        
        const mesFormateadoCorto = `${targetAno}-${String(targetMesIndex + 1).padStart(2, '0')}`;
        await conexion.query(query, [
          idActual++, parseInt(alumno_id, 10), 20.00, tasaSegura, bsPorMes, 
          metodoPagoFinal, estado, guardado_offline, creado_por, mesFormateadoCorto, fechaLimpiaMySQL
        ]);
      }

      // Insertamos la fila del mes actual
      await conexion.query(query, [
        idActual, parseInt(alumno_id, 10), 20.00, tasaSegura, bsPorMes, 
        metodoPagoFinal, estado, guardado_offline, creado_por, mesActualFormato, fechaLimpiaMySQL
      ]);

      await conexion.commit();
      return res.status(201).json({ mensaje: '¡Cuenta liquidada por completo! El alumno ahora es Solvente.' });
    }

    // CASO 2: Abonar meses de la deuda sin incluir el mes actual
    if (mes_pagado.includes("Abonar 1 Mes") || mes_pagado.includes("Pagar 2 Meses") || mes_pagado.includes("Pagar Toda la Deuda")) {
      const mesesViejosAPagar = Math.max(1, Math.round(monto_dolares / 20));
      const bsPorMes = bsTotalManual > 0 ? (bsTotalManual / mesesViejosAPagar).toFixed(2) : 0;

      for (let i = 0; i < mesesViejosAPagar; i++) {
        let targetMesIndex = mesActualIndex - 1 - i;
        let targetAno = anoActual;
        while (targetMesIndex < 0) { targetMesIndex += 12; targetAno--; }
        
        const mesFormateadoCorto = `${targetAno}-${String(targetMesIndex + 1).padStart(2, '0')}`;
        await conexion.query(query, [
          idActual++, parseInt(alumno_id, 10), 20.00, tasaSegura, bsPorMes, 
          metodoPagoFinal, estado, guardado_offline, creado_por, mesFormateadoCorto, fechaLimpiaMySQL
        ]);
      }

      await conexion.commit();
      return res.status(201).json({ mensaje: 'Abono a la deuda registrado. El alumno pasará a estado Pendiente.' });
    }

    // CASO 3: Mensualidad regular del mes actual
    await conexion.query(query, [
      idActual,
      parseInt(alumno_id, 10), 
      parseFloat(monto_dolares), 
      tasaSegura, 
      bsTotalManual, 
      metodoPagoFinal, 
      estado, 
      guardado_offline, 
      creado_por, 
      mesActualFormato, 
      fechaLimpiaMySQL
    ]);

    await conexion.commit();
    return res.status(201).json({ mensaje: 'Mensualidad regular asentada con éxito.', pagoId: idActual });

  } catch (error) {
    await conexion.rollback();
    console.error('❌ Error crítico en la inserción SQL de pagos:', error);
    return res.status(500).json({ error: 'Error interno en el servidor.', detallesSQL: error.message });
  } finally {
    conexion.release();
  }
});



router.get('/alumnos-lista', async (req, res) => {
  try {
    // 1. Consultamos la base de datos de Aiven MySQL
    const [alumnos] = await pool.query('SELECT * FROM alumnos ORDER BY horario_asignado ASC, nombre_alumno ASC');
    
    // 2. CORREGIDO: Devolvemos UNICAMENTE el arreglo puro de alumnos.
    // Esto es lo que tu Frontend espera recibir para pintar la tabla completa.
    return res.status(200).json(alumnos);

  } catch (error) {
    console.error('Error al obtener lista de alumnos:', error);
    return res.status(500).json({ error: 'Error al cargar la nómina de alumnos.' });
  }
});
// ENDPOINT: Consultar la tasa oficial BCV e impactar la tabla de ajustes automáticamente
router.get('/tasa-bcv', async (req, res) => {
  const urlCotizave = 'https://api.cotizave.com/v1/fx/rates/reference';

  const configuracionHeaders = {
    'X-API-Key': 'ctz_live_0RkBOtMcDmSZQquuI2t2mNuhGAZy0BbSCtN8dY',
    'Accept': 'application/json',
    'User-Agent': 'AdminPiscinaLosPinos/1.0'
  };

  try {
    // ---- INTENTO 1: CONSULTAR API EN VIVO ----
    const respuesta = await fetch(urlCotizave, { 
      method: 'GET',
      headers: configuracionHeaders,
      timeout: 5000 
    });
    
    if (respuesta.status === 200) {
      const data = await respuesta.json();
      const tasaCalculada = parseFloat(data?.mid);
      
      if (tasaCalculada && tasaCalculada > 0) {
        console.log(`📊 Tasa extraída de Cotizave: ${tasaCalculada} VES. Actualizando MySQL...`);
        
        // 🚀 INSERCIÓN AUTOMÁTICA EN TU NUEVA TABLA:
        // Si la clave 'tasa_bcv_actual' ya existe, actualiza su valor; si no, la crea de cero.
        const queryUpsert = `
          INSERT INTO ajustes_sistema (clave, valor) 
          VALUES ('tasa_bcv_actual', ?) 
          ON DUPLICATE KEY UPDATE valor = ?, actualizado_el = CURRENT_TIMESTAMP;
        `;
        
        const stringTasa = tasaCalculada.toFixed(2);
        await pool.query(queryUpsert, [stringTasa, stringTasa]);

        return res.status(200).json({ 
          tasa: tasaCalculada, 
          origen: 'cotizave_api_live',
          status: 'guardado_en_base_de_datos',
          actualizado_el: data?.updated_at
        });
      }
    }
    throw new Error(`Cotizave denegó el acceso o devolvió estatus: ${respuesta.status}`);

  } catch (error) {
    console.warn(`⚠️ Caída de red o API bloqueada (${error.message}). Activando contingencia de base de datos local.`);
    
    try {
      // 🛡️ PLAN DE CONTINGENCIA INTELIGENTE:
      // Si no hay internet, consultamos la última tasa real que tú mismo guardaste en TablePlus
      const [registro] = await pool.query("SELECT valor FROM ajustes_sistema WHERE clave = 'tasa_bcv_actual' LIMIT 1");
      
      if (registro.length > 0) {
        const tasaHistoricaLocal = parseFloat(registro[0].valor);
        console.log(`💾 Contingencia Exitosa: Usando tasa de tu tabla ajustes_sistema: ${tasaHistoricaLocal} VES`);
        return res.status(200).json({ 
          tasa: tasaHistoricaLocal, 
          origen: 'ajustes_sistema_mysql_local',
          nota: "Sin internet. Utilizando la última tasa resguardada en la base de datos."
        });
      }
    } catch (errorSQL) {
      console.error("❌ La tabla ajustes_sistema no existe o está caída:", errorSQL.message);
    }

    // 🚨 PLAN C (El último recurso extremo si todo lo anterior colapsa):
    const tasaRespaldoEmergencia = 884.75; 
    return res.status(200).json({ 
      tasa: tasaRespaldoEmergencia, 
      origen: 'emergencia_codigo_duro',
      nota: "Fallo total de red y base de datos."
    });
  }
});

// PUT: Actualizar la ficha de un alumno por su ID
router.put('/alumnos/:id', async (req, res) => {
  const { id } = req.params; // Captura el ID de la URL
  const {
    nombre_alumno,
    edad_alumno,
    fecha_nacimiento,
    cedula_alumno,
    direccion,
    patologia,
    es_menor_edad,
    nombre_representante,
    cedula_representante,
    telefono_representante,
    nivel,
    horario_asignado,
    foto_url // 👈 NUEVO: Recibimos la URL de Supabase (o null si la quitaron)
  } = req.body;

  // Validación básica de campos requeridos del lado del servidor
  if (!nombre_alumno || !edad_alumno || !direccion || !cedula_representante || !telefono_representante || !nivel || !horario_asignado) {
    return res.status(400).json({ 
      error: 'Error: Faltan campos obligatorios para procesar la actualización.' 
    });
  }

  // Limpiamos el formato de fecha ISO ('2018-05-10T00:00:00.000Z' -> '2018-05-10') para MySQL/TiDB
  const fechaNacLimpia = fecha_nacimiento 
    ? String(fecha_nacimiento).split('T')[0] 
    : null;

  try {
    const queryText = `
      UPDATE alumnos 
      SET 
        nombre_alumno = ?, 
        edad_alumno = ?, 
        fecha_nacimiento = ?,
        cedula_alumno = ?,
        direccion = ?, 
        patologia = ?,
        es_menor_edad = ?, 
        nombre_representante = ?, 
        cedula_representante = ?, 
        telefono_representante = ?, 
        nivel = ?, 
        horario_asignado = ?,
        foto_url = ?
      WHERE id = ?;
    `; // 👈 NUEVO: Agregado foto_url = ?

    const values = [
      nombre_alumno,
      parseInt(edad_alumno, 10),
      fechaNacLimpia,
      cedula_alumno || 'N/A',
      direccion,
      patologia || 'Ninguna',
      es_menor_edad ? 1 : 0,
      es_menor_edad ? nombre_representante : '',
      cedula_representante,
      telefono_representante,
      nivel,
      horario_asignado,
      foto_url || null, // 👈 NUEVO: Guarda la URL o limpia a NULL si presionaron "Quitar"
      id // El ID va de último para el WHERE
    ];

    // Ejecuta la consulta en tu pool activo (XAMPP o TiDB Cloud)
    const [resultado] = await pool.query(queryText, values);

    if (resultado.affectedRows === 0) {
      return res.status(404).json({ error: 'El alumno especificado no existe.' });
    }

    return res.status(200).json({
      mensaje: '¡Ficha de alumno actualizada con éxito en la base de datos!'
    });

  } catch (error) {
    console.error('❌ Error al actualizar en MySQL:', error);
    return res.status(500).json({ 
      error: 'Error interno en el servidor al intentar modificar el registro.' 
    });
  }
});

const PDFDocument = require('pdfkit');

// 1. POST: Registrar una nueva reserva de alquiler de evento
router.post('/eventos', async (req, res) => {
  const {
    responsable,
    cedula_responsable,
    telefono,
    fecha,
    hora_inicio,
    hora_fin,
    monto_dolares,
    tasa_bcv,
    monto_bolivares,
    estatus,
    observaciones
  } = req.body;

  if (!responsable || !cedula_responsable || !fecha || !hora_inicio || !hora_fin || !monto_dolares) {
    return res.status(400).json({ error: 'Faltan campos obligatorios para agendar la reserva.' });
  }

  const queryInsert = `
    INSERT INTO eventos_alquiler 
    (responsable, cedula_responsable, telefono, fecha, hora_inicio, hora_fin, monto_dolares, tasa_bcv, monto_bolivares, estatus, observaciones)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
  `;

  try {
    const [resultado] = await pool.query(queryInsert, [
      responsable,
      cedula_responsable,
      telefono || 'N/A',
      fecha,
      hora_inicio,
      hora_fin,
      parseFloat(monto_dolares),
      parseFloat(tasa_bcv),
      parseFloat(monto_bolivares),
      estatus || 'Apartado',
      observaciones || ''
    ]);

    return res.status(201).json({ 
      mensaje: '¡Reserva de evento inyectada con éxito en Aiven!',
      eventoId: resultado.insertId 
    });
  } catch (error) {
    console.error('❌ Error al insertar evento en MySQL:', error);
    return res.status(500).json({ error: 'Error interno al guardar la reserva.' });
  }
});

// 2. GET: Obtener el cronograma de todos los alquileres agendados
router.get('/eventos', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM eventos_alquiler ORDER BY fecha ASC, hora_inicio ASC');
    return res.status(200).json(rows);
  } catch (error) {
    console.error('❌ Error al consultar cronograma:', error);
    return res.status(500).json({ error: 'Error al cargar la agenda de eventos.' });
  }
});

// 3. GET: Generar y descargar el contrato legal en formato PDF vectorizado
router.get('/eventos/:id/pdf', async (req, res) => {
  const { id } = req.params;

  try {
    // Buscamos el evento exacto en la base de datos de Aiven
    const [rows] = await pool.query('SELECT * FROM eventos_alquiler WHERE id = ? LIMIT 1', [id]);
    
    if (rows.length === 0) {
      return res.status(404).send('Error: El evento especificado no existe.');
    }

    const evento = rows[0];
    const fechaFormateada = new Date(evento.fecha).toISOString().substring(0, 10);

    // Configuración de cabeceras HTTP para forzar la descarga o apertura del PDF nativo
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Contrato_Alquiler_LosPinos_${id}.pdf`);

    // Inicializamos el lienzo en blanco de PDFKit con márgenes corporativos
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    doc.pipe(res); // Canaliza el flujo de bytes directo a la respuesta HTTP de Render

    // 📄 MEMBRETE INSTITUCIONAL DEL COMPLEJO
    doc.fontSize(20).font('Helvetica-Bold').fillColor('#047857').text('COMPLEJO DEPORTIVO RECREACIONAL LOS PINOS', { align: 'center' });
    doc.fontSize(9).font('Helvetica').fillColor('#475569').text('Control de Alquileres de Áreas Especiales y Piscina', { align: 'center' });
    doc.text('Mérida, Venezuela · Soporte Corporativo', { align: 'center' });
    
    doc.moveDown(1);
    doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(50, doc.y).lineTo(562, doc.y).stroke(); // Línea divisoria elegante
    doc.moveDown(1.5);

    // 📌 NÚMERO DE CONTRATO Y FECHA DE REGISTRO
    doc.fontSize(12).font('Helvetica-Bold').fillColor('#0f172a').text(`CONTRATO DE ARRENDAMIENTO DE ÁREA DE PISCINA N° 0026-${id}`, { align: 'left' });
    doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Fecha de Emisión: ${new Date().toISOString().substring(0,10)}`, { align: 'left' });
    doc.moveDown(1.5);

    // 👤 FICHA TÉCNICA DEL CONTRATANTE
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#0f172a').text('1. PARTES CONTRATANTES Y RESPONSABLE', { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Nombre del Responsable:  ${evento.responsable}`);
    doc.text(`Cédula de Identidad:          ${evento.cedula_responsable}`);
    doc.text(`Teléfono de Contacto:       ${evento.telefono}`);
    doc.text(`Área de Concesión:           Instalaciones de la Piscina Principal y Áreas Verdes Adyacentes`);
    doc.moveDown(1.5);

    // ⏱️ DATOS CRONOLÓGICOS DEL COMPROMISO
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#0f172a').text('2. VIGENCIA Y HORARIOS DEL COMPROMISO', { underline: true });
    doc.moveDown(0.5);
    doc.fontSize(10).font('Helvetica').fillColor('#334155');
    doc.text(`Fecha Agendada:     ${fechaFormateada}`);
    doc.text(`Hora de Entrada:      ${evento.hora_inicio.substring(0, 5)} (Hora exacta de entrega de instalaciones)`);
    doc.text(`Hora de Salida:       ${evento.hora_fin.substring(0, 5)} (Hora de desalojo definitivo)`);
    doc.moveDown(1.5);

    // 💵 CLÁUSULAS FINANCIERAS BIMONETARIAS
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#0f172a').text('3. CONDICIONES FINANCIERAS Y ABONOS', { underline: true });
    doc.moveDown(0.5);
    doc.text(`Canon de Arrendamiento:       $${parseFloat(evento.monto_dolares).toFixed(2)} USD`);
    doc.text(`Tasa Cambiaria BCV:               ${parseFloat(evento.tasa_bcv).toFixed(2)} VES por 1 USD`);
    doc.text(`Total en Moneda Nacional:    Bs. ${parseFloat(evento.monto_bolivares).toFixed(2)} VES`);
    doc.text(`Estatus del Pago:                     ${evento.estatus === 'Liquidado' ? ' LIQUIDADO / CANCELADO COMPLETAMENTE' : 'APARTADO (Requiere completar saldo al ingresar)'}`);
    doc.moveDown(1.5);

    // 📝 SECCIÓN DE OBSERVACIONES PARTICULARES
    if (evento.observaciones) {
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#0f172a').text('4. OBSERVACIONES Y DETALLES DEL ALQUILER', { underline: true });
      doc.moveDown(0.5);
      doc.fontSize(10).font('Helvetica-Oblique').fillColor('#475569').text(`"${evento.observaciones}"`, { width: 512, align: 'justify' });
      doc.moveDown(1.5);
    }


     // ⚖️ CLÁUSULAS LEGALES ESTÁNDAR COMPLEJO LOS PINOS (REPARADO)
    doc.fontSize(11).font('Helvetica-Bold').fillColor('#0f172a').text('5. CLÁUSULAS DE SEGURIDAD Y RESPONSABILIDAD', { underline: true });
    doc.moveDown(0.4);
    doc.fontSize(8.5).font('Helvetica').fillColor('#475569'); // Reducimos sutilmente a 8.5 para blindar el espacio
    
    const clausulas = [
      "PRIMERA: El contratante se hace enteramente responsable por el comportamiento de sus invitados y el cuidado de las instalaciones.",
      "SEGUNDA: Queda estrictamente prohibido el uso de envases de vidrio dentro o en los bordes inmediatos del área de la piscina.",
      "TERCERA: El Complejo Los Pinos no se hace responsable por pérdidas de objetos personales durante la ejecución del evento.",
      "CUARTA: Las horas extras que excedan el tiempo estipulado en la sección (2) tendrán un recargo de $30 USD por hora fraccionada."
    ];
    
    // ✅ REPARADO: Ahora imprime la variable "c" (la cláusula individual), no el arreglo completo
    clausulas.forEach(c => doc.text(c, { width: 512, align: 'justify' }).moveDown(0.2));
    
    // ✍️ BLOQUE DE FIRMAS DIGITALES DE RESGUARDO (Márgenes Blindados de Página Única)
    doc.moveDown(3.5); // Reducido de 4 a 2.5 para jalar las firmas arriba de forma segura
    const yFirma = doc.y;
    
    doc.strokeColor('#cbd5e1').lineWidth(0.5).moveTo(80, yFirma).lineTo(220, yFirma).stroke();
    doc.strokeColor('#cbd5e1').lineWidth(0.5).moveTo(340, yFirma).lineTo(480, yFirma).stroke();
    
    doc.moveDown(0.2);
    doc.fontSize(9).font('Helvetica-Bold').fillColor('#334155');
    doc.text('Por el Complejo Los Pinos', 80, yFirma + 5, { width: 140, align: 'center' });
    doc.text('Firma del Responsable', 340, yFirma + 5, { width: 140, align: 'center' });

    // Finaliza el flujo y despacha el archivo binario
    doc.end();
    
  } catch (error) {
    console.error('❌ Error crítico en generación vectorial del PDF:', error);
    return res.status(500).send('Error interno del servidor al procesar el archivo imprimible.');
  }
});
// ENDPOINT: Registrar la asistencia diaria de todo un turno en bloque masivo (ID CONSECUTIVO BLINDADO)
router.post('/asistencia-diaria', async (req, res) => {
  const { fecha, horario, bloque, registros } = req.body;

  // Validación estricta de estructura
  if (!fecha || !horario || !bloque || !registros || !Array.isArray(registros)) {
    return res.status(400).json({ error: 'Estructura de reporte incompleta o inválida.' });
  }

  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    // 1. Consultamos el último ID real de la tabla `asistencias` bloqueando la lectura por milisegundos
    const [filasMax] = await conexion.query('SELECT COALESCE(MAX(id), 0) + 1 AS siguienteId FROM asistencias FOR UPDATE');
    let idActual = filasMax[0].siguienteId;

    // 2. Incluimos `id` en el INSERT, y si el alumno ya tenía registro ese día, actualizamos sin gastar un nuevo ID
    const querySQL = `
      INSERT INTO asistencias (id, alumno_id, fecha, horario, bloque, asistio) 
      VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE 
        asistio = VALUES(asistio),
        bloque = VALUES(bloque),
        horario = VALUES(horario)
    `;

    // 3. Ejecutamos cada inserción verificando si el registro ya existía para no desperdiciar números
    for (const reg of registros) {
      const alumnoId = parseInt(reg.alumno_id, 10);
      const asistioVal = parseInt(reg.asistio, 10);

      // Verificamos si ya existe asistencia para ese alumno en esa fecha (evita consumir idActual++ si es una edición)
      const [existe] = await conexion.query(
        'SELECT id FROM asistencias WHERE alumno_id = ? AND fecha = ? LIMIT 1',
        [alumnoId, fecha]
      );

      if (existe.length > 0) {
        await conexion.query(
          'UPDATE asistencias SET asistio = ?, bloque = ?, horario = ? WHERE id = ?',
          [asistioVal, bloque, horario, existe[0].id]
        );
      } else {
        await conexion.query(querySQL, [
          idActual++,
          alumnoId,
          fecha,
          horario,
          bloque,
          asistioVal
        ]);
      }
    }

    await conexion.commit();
    console.log(`✅ ¡Asistencia guardada con éxito! Total registros asentados: ${registros.length}`);
    
    return res.status(200).json({ 
      mensaje: 'Reporte de asistencia procesado y guardado correctamente.',
      registrados: registros.length 
    });

  } catch (error) {
    await conexion.rollback();
    console.error('❌ Error crítico en transacción de asistencia:', error);
    
    return res.status(500).json({ 
      error: 'Error interno al procesar el reporte de asistencia en la base de datos.',
      detalle: error.message 
    });
  } finally {
    conexion.release();
  }
});

// 2. ENDPOINT: Precargar datos si ya se guardó la asistencia de ese día para edición en caliente
router.get('/asistencia-previa', async (req, res) => {
  const { fecha, horario } = req.query;
  try {
    const [rows] = await pool.query('SELECT alumno_id, asistio FROM asistencias WHERE fecha = ? AND horario = ?', [fecha, horario]);
    return res.status(200).json(rows);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// 3. ENDPOINT: Monitoreo Automatizado de Asistencias de la Semana Actual (Limpieza automática los Lunes)
router.get('/asistencia-resumen-semanal', async (req, res) => {
  try {
    const querySQL = `
      SELECT 
        horario,
        fecha AS fecha_iso, 
        DATE_FORMAT(fecha, '%d/%m/%Y') AS fecha_corta,
        SUM(CASE WHEN asistio = 1 THEN 1 ELSE 0 END) AS presentes,
        SUM(CASE WHEN asistio = 0 THEN 1 ELSE 0 END) AS ausentes
      FROM asistencias
      -- 🌟 ENGRANAJE ANTI-CACHÉ SEMANAL: Filtra de forma estricta los días de la semana en curso
      -- El parámetro '1' le indica a MySQL que el ciclo arranca los días Lunes.
      WHERE YEARWEEK(fecha, 1) = YEARWEEK(NOW(), 1)
      GROUP BY horario, fecha
      ORDER BY fecha DESC, horario ASC
    `;
    
    const [rows] = await pool.query(querySQL);
    
    // Cabeceras HTTP anti-caché robustas para navegadores móviles
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    return res.status(200).json(rows);
  } catch (error) {
    console.error('❌ Error al generar el historial dinámico de asistencia:', error);
    return res.status(500).json({ error: error.message });
  }
});

// POST: Registrar matrícula de alumno en la Academia de Fútbol Menor
router.post('/futbol/inscripciones', async (req, res) => {
  const {
    nombre_alumno,
    edad_alumno,
    fecha_nacimiento, // 🌟 NUEVO CAMPO CRÍTICO RECIBIDO
    cedula_alumno,
    direccion,
    nombre_representante,
    cedula_representante,
    telefono_representante,
    patologia,
    nivel,
    horario_asignado
  } = req.body;

  // 🛡️ VALIDACIÓN ESTRICTA EN EL SERVIDOR CENTRAL:
  if (
    !nombre_alumno || 
    !edad_alumno || 
    !fecha_nacimiento || // Requerido obligatorio
    !direccion || 
    !nombre_representante || 
    !cedula_representante || 
    !telefono_representante || 
    !nivel || 
    !horario_asignado
  ) {
    return res.status(400).json({ 
      error: 'Error: Faltan campos obligatorios para procesar la inscripción de fútbol.' 
    });
  }

  try {
    const queryText = `
      INSERT INTO alumnos_futbol (
        nombre_alumno, 
        edad_alumno, 
        fecha_nacimiento, -- Columna cronológica inyectada
        cedula_alumno, 
        direccion, 
        es_menor_edad, 
        nombre_representante, 
        cedula_representante, 
        telefono_representante,
        patologia,
        nivel, 
        horario_asignado,
        registrado_el
      ) 
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, NOW());
    `;

    // CONTINGENCIAS FORMALES: Evitamos celdas vacías o nulas en tu base de datos
    const cedulaAlumnoLimpia = cedula_alumno && cedula_alumno.trim() ? cedula_alumno.trim().toUpperCase() : 'N/A';
    const patologiaLimpia = patologia && patologia.trim() ? patologia.trim() : 'Ninguna';

    const values = [
      nombre_alumno.trim(),
      parseInt(edad_alumno, 10),
      fecha_nacimiento, // Se envía la cadena "YYYY-MM-DD" directamente a MySQL
      cedulaAlumnoLimpia,
      direccion.trim(),
      nombre_representante.trim(),
      cedula_representante.trim(),
      telefono_representante.trim(),
      patologiaLimpia,
      nivel.trim(),
      horario_asignado.trim()
    ];

    await pool.query(queryText, values);

    return res.status(201).json({
      mensaje: '¡Atleta de fútbol registrado en la nube de Aiven con éxito! ⚽'
    });

  } catch (error) {
    console.error('❌ Error al insertar atleta de fútbol en MySQL:', error);
    return res.status(500).json({ 
      error: 'Error interno en el servidor al guardar la matrícula de fútbol.' 
    });
  }
});

router.delete('/alumnos/:id', async (req, res) => {
  const { id } = req.params;
  const conexion = await pool.getConnection();

  try {
    await conexion.beginTransaction();

    // 1. Rescatamos la URL de la foto ANTES de borrar el registro de MySQL
    const [filas] = await conexion.query('SELECT foto_url FROM alumnos WHERE id = ?', [id]);
    const fotoUrl = filas[0]?.foto_url;

    // 2. Eliminamos registros relacionados y al alumno en TiDB
    await conexion.query('SET FOREIGN_KEY_CHECKS = 0');
    await conexion.query('DELETE FROM asistencias WHERE alumno_id = ?', [id]);
    await conexion.query('DELETE FROM pagos WHERE alumno_id = ?', [id]);
    await conexion.query('DELETE FROM alumnos WHERE id = ?', [id]);
    await conexion.query('SET FOREIGN_KEY_CHECKS = 1');

    await conexion.commit();

    // 3. Si tenía foto alojada en nuestro Supabase, la borramos del bucket 'fotos-alumnos'
    if (fotoUrl && fotoUrl.includes('/storage/v1/object/public/fotos-alumnos/')) {
      try {
        const rutaArchivo = fotoUrl.split('/storage/v1/object/public/fotos-alumnos/')[1];
        const dominioSupabase = new URL(fotoUrl).origin;
        const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (rutaArchivo && serviceKey) {
          await fetch(
            `${dominioSupabase}/storage/v1/object/fotos-alumnos/${decodeURIComponent(rutaArchivo)}`,
            {
              method: 'DELETE',
              headers: {
                Authorization: `Bearer ${serviceKey}`,
                apikey: serviceKey
              }
            }
          );
        }
      } catch (errStorage) {
        console.warn('⚠️ Alumno borrado en BD, pero no se pudo limpiar foto en Supabase:', errStorage.message);
      }
    }

    return res.status(200).json({ mensaje: 'Alumno y foto eliminados definitivamente.' });
  } catch (error) {
    await conexion.query('SET FOREIGN_KEY_CHECKS = 1').catch(() => {});
    await conexion.rollback();
    console.error('❌ Error al eliminar alumno de piscina:', error);
    return res.status(500).json({ error: 'Error interno al eliminar el alumno.', detalle: error.message });
  } finally {
    conexion.release();
  }
});

// GET: Exportar lista oficial de alumnos por turno/horario en PDF con Cintillo (Piscina)
router.get('/exportar-turno-pdf', async (req, res) => {
  const { horario } = req.query;

  if (!horario) {
    return res.status(400).send('Falta el parámetro de horario para generar la nómina.');
  }

  try {

    const horarioLimpio = horario.trim();

    const [alumnos] = await pool.query(
      `SELECT id, nombre_alumno, edad_alumno, cedula_representante, nivel, horario_asignado 
       FROM alumnos 
       WHERE horario_asignado = ? 
          OR horario_asignado LIKE ? 
       ORDER BY nombre_alumno ASC`,
      [horarioLimpio, `%${horarioLimpio}%`]
    );

    const nivelNombre = alumnos.length > 0 ? alumnos[0].nivel : 'Nivel General';


    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Nomina_Piscina_${encodeURIComponent(horario)}.pdf`);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
    doc.pipe(res);

    // 📸 1. INTEGRACIÓN DEL CINTILLO INSTITUCIONAL DE PISCINA
    try {
      // Verifica si tu archivo en public/ se llama cintillo_pago_mensualidad.png o cintillo_pago_mensualidad_piscina.png
      const rutaCintillo = path.join(__dirname, 'public', 'cintillo_b.png');
      doc.image(rutaCintillo, 40, 30, { width: 532, height: 65 });
    } catch (imgError) {
      console.warn('⚠️ Advertencia: No se encontró cintillo de piscina, usando texto de respaldo.');
      doc.fillColor('#065f46').font('Helvetica-Bold').fontSize(18)
         .text('COMPLEJO DEPORTIVO LOS PINOS — ESCUELA DE NATACIÓN', 40, 50);
    }

    // 2. BANNER DE INFORMACIÓN DEL TURNO (Azul Institucional Piscina)
    doc.roundedRect(40, 105, 532, 46, 6).fill('#065f46');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(12)
       .text('NÓMINA OFICIAL DE ALUMNOS POR TURNO', 52, 113);
    doc.font('Helvetica').fontSize(8.5)
       .text(`Nivel: ${nivelNombre}  |  Horario: ${horario}`, 52, 129);
    doc.font('Helvetica-Bold').fontSize(8.5)
       .text(`Total: ${alumnos.length} Alumnos`, 450, 113, { width: 110, align: 'right' });
    doc.font('Helvetica').fontSize(8)
       .text(`Fecha: ${new Date().toLocaleDateString('es-VE')}`, 450, 129, { width: 110, align: 'right' });

    // 3. ENCABEZADO DE LA TABLA
    let y = 165;
    doc.rect(40, y, 532, 24).fill('#e2e8f0');
    doc.fillColor('#1e293b').font('Helvetica-Bold').fontSize(8.5);
    doc.text('N°', 50, y + 8, { width: 35 });
    doc.text('Nombre Completo del Alumno', 90, y + 8, { width: 270 });
    doc.text('Cédula Rep.', 370, y + 8, { width: 120, align: 'center' });
    doc.text('Edad', 500, y + 8, { width: 60, align: 'center' });

    y += 24;
    doc.font('Helvetica').fontSize(9).fillColor('#0f172a');

    if (alumnos.length === 0) {
      doc.text('No hay alumnos registrados en este horario actualmente.', 50, y + 14);
    } else {
      alumnos.forEach((alumno, index) => {
        if (y > 700) {
          doc.addPage({ size: 'LETTER', margin: 40 });
          y = 40;
        }

        if (index % 2 === 0) {
          doc.rect(40, y, 532, 22).fill('#f8fafc');
          doc.fillColor('#0f172a');
        }

        doc.text(`${index + 1}`, 50, y + 7, { width: 35 });
        doc.font('Helvetica-Bold').text(alumno.nombre_alumno, 90, y + 7, { width: 270, ellipsis: true });
        doc.font('Helvetica').text(alumno.cedula_representante || 'N/A', 370, y + 7, { width: 120, align: 'center' });
        doc.text(`${alumno.edad_alumno} años`, 500, y + 7, { width: 60, align: 'center' });

        doc.strokeColor('#f1f5f9').lineWidth(0.5).moveTo(40, y + 22).lineTo(572, y + 22).stroke();
        y += 22;
      });
    }

    // 4. PIE DE PÁGINA INSTITUCIONAL
    doc.strokeColor('#cbd5e1').lineWidth(1).moveTo(40, 730).lineTo(572, 730).stroke();
    doc.fillColor('#94a3b8').fontSize(7.5)
       .text('Documento oficial de control interno — Complejo Deportivo Los Pinos (Mérida, Venezuela).', 40, 740, { align: 'center' });

    doc.end();
  } catch (error) {
    console.error('❌ Error al generar PDF de turno piscina:', error);
    if (!res.headersSent) {
      res.status(500).send('Error interno al generar la lista del turno.');
    }
  }
});

module.exports = router;
