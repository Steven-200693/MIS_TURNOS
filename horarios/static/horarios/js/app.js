// =====================================================================
// BLOQUE A: Constantes, elementos de la página y estado
// =====================================================================
const DIAS = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
               'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const NOVEDADES = {
  COMPENSATORIO: { texto: 'Compensatorio', clases: 'bg-emerald-200 text-emerald-900' },
  INCAPACIDAD: { texto: 'Incapacidad', clases: 'bg-rose-200 text-rose-900' },
  VACACIONES: { texto: 'Vacaciones', clases: 'bg-sky-200 text-sky-900' },
  PERMISO: { texto: 'Permiso', clases: 'bg-violet-200 text-violet-900' },
};

const COLORES_TURNO = {
  '06:00': '#fef08a',
  '09:00': '#fef08a',
  '12:00': '#fef08a',
  '13:00': '#bbf7d0',
  '16:00': '#60a5fa',
  '23:00': '#111827',
};

const $tabla = document.getElementById('tabla');
const $rango = document.getElementById('rango');
const $info = document.getElementById('info');
const $avisos = document.getElementById('avisos');
const $dashboardDescansos = document.getElementById('dashboard-descansos');
const $dashboardPeriodo = document.getElementById('dashboard-descansos-periodo');
const $actaMes = document.getElementById('acta-retribucion-mes');
const $actaAsignado = document.getElementById('acta-retribucion-asignado');
const $actaControles = document.getElementById('acta-retribucion-controles');
const $actaSupervisor = document.getElementById('acta-retribucion-supervisor');
const $actaGuardar = document.getElementById('acta-retribucion-guardar');
const $actaMensaje = document.getElementById('acta-retribucion-mensaje');
const $btnGenerar = document.getElementById('btn-generar');
const $btnDescartar = document.getElementById('btn-descartar');
const $btnLimpiar = document.getElementById('btn-limpiar');
const $btnCopiarImagen = document.getElementById('btn-copiar-imagen');
const $btnExportarExcel = document.getElementById('btn-exportar-excel');
const $btnExportarPartes = document.getElementById('btn-exportar-partes');
const $fechaParteDiario = document.getElementById('fecha-parte-diario');
const $mesPartes = document.getElementById('mes-partes');
const $distribucionTecnicos = document.getElementById('distribucion-tecnicos');
const $distribucionResumen = document.getElementById('distribucion-resumen');
const $btnGuardarDistribucion = document.getElementById('btn-guardar-distribucion');
const $leyendaFranjas = document.getElementById('leyenda-franjas');

const ES_ADMIN = document.body.dataset.admin === '1';

// Fecha que se está mostrando, como texto 'AAAA-MM-DD'
let fechaActual = aTexto(new Date());
if ($fechaParteDiario) $fechaParteDiario.value = fechaActual;
if ($mesPartes) $mesPartes.value = fechaActual.slice(0, 7);
let datosSemana = null;   // última respuesta de /api/semana/
let asignacionActa = null;
let mesAsignacionActa = null;


// =====================================================================
// BLOQUE B: Funciones de apoyo
// =====================================================================

// Date -> '2026-10-21' (usando la hora local, no UTC)
function aTexto(fecha) {
  const a = fecha.getFullYear();
  const m = String(fecha.getMonth() + 1).padStart(2, '0');
  const d = String(fecha.getDate()).padStart(2, '0');
  return `${a}-${m}-${d}`;
}

// '2026-10-21' -> Date (a medianoche local)
function desdeTexto(texto) {
  const [a, m, d] = texto.split('-').map(Number);
  return new Date(a, m - 1, d);
}

// Suma o resta días a una fecha en texto
function sumarDias(texto, n) {
  const f = desdeTexto(texto);
  f.setDate(f.getDate() + n);
  return aTexto(f);
}

// Crea un elemento HTML con clases y texto
function el(etiqueta, clases = '', texto = '') {
  const nodo = document.createElement(etiqueta);
  if (clases) nodo.className = clases;
  if (texto) nodo.textContent = texto;
  return nodo;
}

function leerCookie(nombre) {
  const par = document.cookie.split('; ').find(c => c.startsWith(nombre + '='));
  return par ? par.split('=')[1] : null;
}

// Igual que fetch, pero devuelve {ok, estado, datos} sin lanzar error
async function enviarJSON(url, cuerpo) {
  const respuesta = await fetch(url, {
    method: 'POST',
    headers: {
      'X-CSRFToken': leerCookie('csrftoken'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(cuerpo),
  });
  const datos = await respuesta.json().catch(() => ({}));
  return { ok: respuesta.ok, estado: respuesta.status, datos };
}

// Fecha en que descansa un empleado en la semana mostrada (o null)
function diaDescanso(emp) {
  return Object.keys(emp.turnos).find(d => emp.turnos[d].descanso) || null;
}

function turnoGenerado(turno) {
  return Boolean(
    turno && (
      turno.descanso
      || turno.novedad
      || turno.texto_personalizado
      || (turno.inicio && turno.fin)
    )
  );
}

function semanaTurnosCompleta(empleado) {
  return datosSemana.dias.every(fecha => {
    const turno = empleado.turnos[fecha];
    return Boolean(
      turno && (
        turno.descanso
        || turno.novedad
        || (turno.inicio && turno.fin)
      )
    );
  });
}

// '2026-10-21' -> 'Mié'
function nombreDia(fecha) {
  return DIAS[datosSemana.dias.indexOf(fecha)];
}

function normalizarRol(rol) {
  return rol.normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function colorFranja(horaInicio, rol) {
  if (normalizarRol(rol) === 'supervisor') {
    if (horaInicio === '09:00') return '#fca5a5';
    if (horaInicio === '12:00') return '#bbf7d0';
  }
  return COLORES_TURNO[horaInicio] || '#f1f5f9';
}

function empleadosDelHorario() {
  return datosSemana.empleados
    .filter(empleado => ['tecnico', 'supervisor'].includes(normalizarRol(empleado.rol)))
    .map(empleado => ({
      ...empleado,
      franjaSemana: empleado.franja || 'Sin franja',
      turnosSemana: datosSemana.dias.map(fecha => empleado.turnos[fecha] || null),
    }));
}

function textoTurno(turno) {
  if (!turno) return '';
  if (turno.texto_personalizado && (!turno.inicio || !turno.fin || turno.novedad || turno.descanso)) {
    return turno.texto_personalizado;
  }
  if (turno.novedad) return NOVEDADES[turno.novedad]?.texto || turno.novedad;
  if (turno.descanso) return 'Descanso';
  if (!turno.inicio || !turno.fin) return '';
  const cruza = turno.fin < turno.inicio;
  const remoto = turno.remoto ? ' (DS)' : '';
  return `${turno.inicio}-${turno.fin}${cruza ? ' (+1)' : ''}${remoto}`;
}

function blobDelCanvas(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob);
      else reject(new Error('No se pudo generar la imagen del horario.'));
    }, 'image/png');
  });
}

function dibujarImagenHorario() {
  const empleados = empleadosDelHorario();
  const semanaInicio = desdeTexto(datosSemana.dias[0]);
  const semanaFin = desdeTexto(datosSemana.dias[6]);
  const escala = 2;
  const rolAncho = 120;
  const nombreAncho = 220;
  const diaAncho = 150;
  const ancho = rolAncho + nombreAncho + diaAncho * 7;
  const altoTitulo = 84;
  const altoCabecera = 54;
  const altoFila = 48;
  const canvas = document.createElement('canvas');
  canvas.width = ancho * escala;
  canvas.height = (altoTitulo + altoCabecera + altoFila * empleados.length) * escala;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('El navegador no pudo preparar el lienzo de imagen.');
  ctx.scale(escala, escala);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, ancho, canvas.height / escala);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 22px Arial, sans-serif';
  ctx.fillText('Horario semanal', 16, 29);
  ctx.font = '14px Arial, sans-serif';
  ctx.fillStyle = '#475569';
  ctx.fillText(
    `${semanaInicio.getDate()}/${semanaInicio.getMonth() + 1}/${semanaInicio.getFullYear()} - ${semanaFin.getDate()}/${semanaFin.getMonth() + 1}/${semanaFin.getFullYear()}`,
    16,
    51,
  );
  const mesActa = new Intl.DateTimeFormat('es-CO', {
    month: 'long',
    year: 'numeric',
  }).format(desdeTexto(`${fechaActual.slice(0, 7)}-01`));
  ctx.font = '12px Arial, sans-serif';
  ctx.fillText(
    `Responsable del acta de retribución (${mesActa}): ${asignacionActa?.supervisor || 'Sin asignar'}`,
    16,
    73,
    ancho - 32,
  );

  const yCabecera = altoTitulo;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, yCabecera, ancho, altoCabecera);
  ctx.font = 'bold 13px Arial, sans-serif';
  ctx.fillStyle = '#1e293b';
  const titulos = [
    { texto: 'Rol', x: 0, ancho: rolAncho },
    { texto: 'Empleado', x: rolAncho, ancho: nombreAncho },
  ];
  titulos.forEach(item => {
    ctx.fillText(item.texto, item.x + 10, yCabecera + 31);
  });
  datosSemana.dias.forEach((fecha, indice) => {
    const dia = desdeTexto(fecha);
    const x = rolAncho + nombreAncho + diaAncho * indice;
    const festivo = datosSemana.festivos?.find(item => item.fecha === fecha);
    ctx.fillStyle = festivo ? '#92400e' : '#1e293b';
    ctx.fillText(
      `${DIAS[indice]} ${dia.getDate()}/${dia.getMonth() + 1}${festivo ? ' *' : ''}`,
      x + 8,
      yCabecera + 31,
    );
    if (festivo) {
      ctx.font = '10px Arial, sans-serif';
      ctx.fillText(festivo.nombre, x + 8, yCabecera + 45);
      ctx.font = 'bold 13px Arial, sans-serif';
    }
  });

  empleados.forEach((empleado, indiceEmpleado) => {
    const y = altoTitulo + altoCabecera + altoFila * indiceEmpleado;
    const colorRol = normalizarRol(empleado.rol) === 'tecnico' ? '#f8fafc' : '#f1f5f9';
    ctx.fillStyle = colorRol;
    ctx.fillRect(0, y, ancho, altoFila);
    ctx.fillStyle = '#334155';
    ctx.font = '12px Arial, sans-serif';
    ctx.fillText(empleado.rol, 10, y + 28);
    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 12px Arial, sans-serif';
    ctx.fillText(empleado.nombre, rolAncho + 10, y + 21, nombreAncho - 16);
    empleado.turnosSemana.forEach((turno, indiceDia) => {
      const x = rolAncho + nombreAncho + diaAncho * indiceDia;
      const fecha = datosSemana.dias[indiceDia];
      const festivo = datosSemana.festivos?.some(item => item.fecha === fecha);
      const franja = turno?.franja_id
        ? datosSemana.franjas.find(item => item.id === turno.franja_id)
        : null;
      const horaInicio = turno?.inicio || franja?.hora_inicio;
      let fondo = '#ffffff';
      if (turno?.novedad) {
        fondo = {
          COMPENSATORIO: '#a7f3d0',
          INCAPACIDAD: '#fecdd3',
          VACACIONES: '#bae6fd',
          PERMISO: '#ddd6fe',
        }[turno.novedad] || '#e2e8f0';
      } else if (turno?.descanso) {
        fondo = '#ffffff';
      } else if (turno?.inicio) {
        fondo = colorFranja(
          turno.inicio,
          empleado.rol,
        );
      } else if (festivo) {
        fondo = '#fffbeb';
      }
      ctx.fillStyle = fondo;
      ctx.fillRect(x, y, diaAncho, altoFila);
      ctx.fillStyle = horaInicio === '23:00' && !turno?.novedad && !turno?.descanso
        ? '#ffffff'
        : '#0f172a';
      ctx.font = '12px Arial, sans-serif';
      const contenido = textoTurno(turno);
      if (contenido) {
        ctx.fillText(contenido, x + 8, y + 27, diaAncho - 16);
      }
      if (
        turno?.texto_personalizado
        && turno.inicio
        && turno.fin
        && !turno.novedad
        && !turno.descanso
      ) {
        ctx.font = 'bold 10px Arial, sans-serif';
        ctx.fillText(
          turno.texto_personalizado,
          x + 8,
          y + 43,
          diaAncho - 16,
        );
      }
      if (festivo) {
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2;
        ctx.strokeRect(x + 1, y + 1, diaAncho - 2, altoFila - 2);
      }
    });

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y + altoFila);
    ctx.lineTo(ancho, y + altoFila);
    ctx.stroke();
  });
  return canvas;
}

async function copiarImagenHorario() {
  if (!datosSemana) {
    mostrarError('Espera a que se cargue el horario antes de copiarlo.');
    return;
  }
  if (!empleadosDelHorario().length) {
    mostrarError('No hay técnicos ni supervisores para copiar en esta semana.');
    return;
  }
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    mostrarError('Este navegador no permite copiar imágenes. Abre la aplicación en HTTPS o en localhost y prueba con un navegador actualizado.');
    return;
  }
  $btnCopiarImagen.disabled = true;
  try {
    const mesActual = fechaActual.slice(0, 7);
    if (
      !(await cargarAsignacionActa())
      || mesAsignacionActa !== mesActual
    ) {
      throw new Error('No se pudo cargar la asignación del acta de este mes.');
    }
    const canvas = dibujarImagenHorario();
    const blob = await blobDelCanvas(canvas);
    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob }),
    ]);
    mostrarOk('La imagen completa del horario semanal se copió al portapapeles.');
  } catch (error) {
    mostrarError(`No se pudo copiar la imagen: ${error.message}`);
  } finally {
    $btnCopiarImagen.disabled = false;
  }
}

async function exportarExcelHorario() {
  if (!datosSemana) {
    mostrarError('Espera a que se cargue el horario antes de exportarlo.');
    return;
  }
  $btnExportarExcel.disabled = true;
  try {
    const respuesta = await fetch(
      `/api/semana/exportar-excel/?fecha=${encodeURIComponent(fechaActual)}`
    );
    if (!respuesta.ok) {
      const error = await respuesta.json().catch(() => ({}));
      throw new Error(error.error || `El servidor respondió ${respuesta.status}`);
    }
    const archivo = await respuesta.blob();
    const url = URL.createObjectURL(archivo);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = `horario-semana-${datosSemana.lunes}.xlsx`;
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    mostrarOk('Se descargó el archivo Excel con el horario de la semana.');
  } catch (error) {
    mostrarError(`No se pudo exportar el Excel: ${error.message}`);
  } finally {
    $btnExportarExcel.disabled = false;
  }
}

async function exportarPartesPeriodo() {
  const periodo = $mesPartes.value;
  if (!periodo) {
    mostrarError('Selecciona el mes en que inicia el período.');
    return;
  }
  $btnExportarPartes.disabled = true;
  try {
    const respuesta = await fetch(
      `/api/partes/exportar-periodo/?periodo=${encodeURIComponent(periodo)}`
    );
    if (!respuesta.ok) {
      const error = await respuesta.json().catch(() => ({}));
      throw new Error(error.error || `El servidor respondió ${respuesta.status}`);
    }
    const archivo = await respuesta.blob();
    const url = URL.createObjectURL(archivo);
    const enlace = document.createElement('a');
    enlace.href = url;
    const disposition = respuesta.headers.get('Content-Disposition') || '';
    const nombre = disposition.match(/filename="([^"]+)"/);
    enlace.download = nombre ? nombre[1] : `partes-${periodo}.zip`;
    document.body.appendChild(enlace);
    enlace.click();
    enlace.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    mostrarOk('Se descargó el ZIP con un Excel por cada día del período.');
  } catch (error) {
    mostrarError(`No se pudieron exportar los partes: ${error.message}`);
  } finally {
    $btnExportarPartes.disabled = false;
  }
}

function actualizarResumenDistribucion(totalEsperado, cantidadFranjas) {
  if (!$distribucionTecnicos) return;
  const inputs = [...$distribucionTecnicos.querySelectorAll('input[data-franja-id]')];
  const cantidades = inputs.map(input => Number(input.value));
  const suma = cantidades.reduce((total, cantidad) => total + cantidad, 0);
  const valida = inputs.length === cantidadFranjas && inputs.every(input =>
    Number.isInteger(Number(input.value))
    && Number(input.value) >= Number(input.min)
  ) && suma === totalEsperado;
  $distribucionResumen.textContent =
    `Cupos seleccionados: ${suma} de ${totalEsperado} técnicos sin franja`;
  $distribucionResumen.className =
    `text-sm font-medium ${valida ? 'text-green-700' : 'text-red-700'}`;
  $btnGuardarDistribucion.disabled = !valida;
  return valida;
}

function pintarDistribucionTecnicos(distribucion) {
  if (!$distribucionTecnicos || !$distribucionResumen || !$btnGuardarDistribucion) return;
  $distribucionTecnicos.replaceChildren();
  const franjas = distribucion.franjas || [];
  const cantidadFranjas = franjas.length;
  franjas.forEach(franja => {
    const etiqueta = el('label', 'block text-sm font-medium mb-1',
      `${franja.nombre} (${franja.hora_inicio})`);
    const entrada = document.createElement('input');
    entrada.type = 'number';
    entrada.min = String(franja.cantidad_minima || 0);
    entrada.max = String(distribucion.total);
    entrada.step = '1';
    entrada.required = true;
    entrada.value = String(franja.cantidad);
    entrada.dataset.franjaId = String(franja.id);
    entrada.className = 'w-full border border-slate-300 rounded px-3 py-2';
    entrada.addEventListener('input', () =>
      actualizarResumenDistribucion(distribucion.total, cantidadFranjas));
    const campo = el('div', 'p-3 bg-slate-50 rounded');
    campo.append(etiqueta, entrada);
    $distribucionTecnicos.appendChild(campo);
  });
  const cuposValidos = actualizarResumenDistribucion(
    distribucion.total,
    cantidadFranjas,
  );
  if (distribucion.invalida && !cuposValidos) {
    $distribucionResumen.textContent =
      'La configuración anterior no coincide con el personal actual. Ajusta los cupos y guárdalos nuevamente.';
    $distribucionResumen.className = 'text-sm font-medium text-amber-700';
  }
  $btnGuardarDistribucion.disabled = !cuposValidos;
}

function pintarLeyendaFranjas(franjas) {
  if (!$leyendaFranjas) return;
  $leyendaFranjas.replaceChildren();
  franjas.forEach(franja => {
    const color = colorFranja(franja.hora_inicio, franja.rol);
    const item = el('span', 'inline-flex items-center gap-1');
    const muestra = el('span', 'inline-block w-3 h-3 rounded');
    muestra.style.backgroundColor = color;
    item.append(
      muestra,
      document.createTextNode(
        `${franja.rol} · ${franja.nombre} (${franja.hora_inicio})`
      ),
    );
    $leyendaFranjas.appendChild(item);
  });
}


// =====================================================================
// BLOQUE C: Mensajes en pantalla
// =====================================================================
function limpiarAvisos() {
  $avisos.replaceChildren();
}

function mostrarAvisos(lista) {
  limpiarAvisos();
  if (!lista || lista.length === 0) {
    $avisos.appendChild(el('p',
      'text-green-800 bg-green-100 rounded px-3 py-2 text-sm',
      'Todas las franjas están cubiertas esta semana.'));
    return;
  }
  lista.forEach(texto => {
    $avisos.appendChild(el('p',
      'text-amber-800 bg-amber-100 rounded px-3 py-1 mb-1 text-sm',
      '⚠ ' + texto));
  });
}

function mostrarOk(texto) {
  limpiarAvisos();
  $avisos.appendChild(el('p', 'text-green-800 bg-green-100 rounded px-3 py-2 text-sm', texto));
}

function mostrarError(texto) {
  limpiarAvisos();
  $avisos.appendChild(el('p',
    'text-red-800 bg-red-100 rounded px-3 py-2 text-sm', texto));
}

function tablaDescansos(rol, filas, resumen) {
  const seccion = el('div', 'mb-5 last:mb-0 rounded-xl border border-slate-200 overflow-hidden');
  const promedio = resumen?.promedio_descansos_fin_semana ?? 0;
  const promedioCompletos = resumen?.promedio_fines_semana_completos ?? 0;
  const promedioFestivos = resumen?.promedio_festivos_descanso ?? 0;
  const promedioFestivosTrabajados = resumen?.promedio_festivos_trabajados ?? 0;
  const encabezado = el('div', 'bg-slate-800 text-white px-4 py-3');
  encabezado.appendChild(el('div', 'flex flex-wrap items-center justify-between gap-2'));
  encabezado.firstElementChild.appendChild(el('h3', 'font-bold', rol));
  encabezado.firstElementChild.appendChild(el(
    'span',
    'text-xs rounded-full bg-white/10 px-2 py-1',
    `${filas.length} persona${filas.length === 1 ? '' : 's'}`,
  ));
  seccion.appendChild(encabezado);

  const promedioGrid = el('div', 'grid grid-cols-2 lg:grid-cols-4 gap-2 p-3 bg-slate-50 border-b border-slate-200');
  [
    ['Fin de semana', `${promedio} días`, 'text-indigo-700'],
    ['Fines completos', `${promedioCompletos}`, 'text-sky-700'],
    ['Festivos descansados', `${promedioFestivos}`, 'text-emerald-700'],
    ['Festivos trabajados', `${promedioFestivosTrabajados}`, 'text-amber-700'],
  ].forEach(([titulo, valor, color]) => {
    const tarjeta = el('div', 'rounded-lg border border-slate-200 bg-white p-2');
    tarjeta.appendChild(el('p', 'text-[11px] text-slate-500', titulo));
    tarjeta.appendChild(el('p', `text-lg font-bold ${color}`, valor));
    promedioGrid.appendChild(tarjeta);
  });
  seccion.appendChild(promedioGrid);

  const formatearFechas = fechas => (fechas || []).map(fecha =>
    `${fecha.slice(8, 10)}/${fecha.slice(5, 7)}`
  ).join(', ');
  const maximo = Math.max(
    1,
    ...filas.map(fila => fila.dias_descanso_fin_semana),
  );

  const filasOrdenadas = [...filas].sort((a, b) =>
    Math.abs(b.dias_descanso_fin_semana - promedio)
    - Math.abs(a.dias_descanso_fin_semana - promedio)
  );
  filasOrdenadas.forEach(fila => {
    const diferencia = Math.abs(fila.dias_descanso_fin_semana - promedio);
    const estado = diferencia <= 0.5
      ? ['En equilibrio', 'bg-emerald-100 text-emerald-800', '#10b981']
      : diferencia <= 1
        ? ['Revisar', 'bg-amber-100 text-amber-800', '#f59e0b']
        : ['Diferencia alta', 'bg-rose-100 text-rose-800', '#f43f5e'];
    const bloque = el('div', 'p-3 border-b border-slate-100 last:border-b-0');
    const filaSuperior = el('div', 'flex flex-wrap items-center justify-between gap-2');
    filaSuperior.appendChild(el('div', 'font-semibold text-slate-800', fila.nombre));
    filaSuperior.appendChild(el(
      'span',
      `text-xs font-semibold rounded-full px-2 py-1 ${estado[1]}`,
      estado[0],
    ));
    bloque.appendChild(filaSuperior);

    const metricas = el('div', 'grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3');
    [
      ['Descansos total', fila.total_descansos],
      ['Fin de semana', fila.dias_descanso_fin_semana],
      ['Fines completos', fila.fines_semana_completos],
      ['Festivos trabajados', fila.total_festivos_trabajados],
    ].forEach(([titulo, valor]) => {
      const metrica = el('div', 'rounded-lg bg-slate-50 px-2 py-2');
      metrica.appendChild(el('p', 'text-[10px] text-slate-500', titulo));
      metrica.appendChild(el('p', 'font-bold tabular-nums', String(valor)));
      metricas.appendChild(metrica);
    });
    bloque.appendChild(metricas);

    const barra = el('div', 'equidad-barra mt-3');
    const progreso = el('span');
    progreso.style.width = `${Math.round((fila.dias_descanso_fin_semana / maximo) * 100)}%`;
    progreso.style.backgroundColor = estado[2];
    barra.appendChild(progreso);
    bloque.appendChild(barra);
    const promedioLinea = el(
      'p',
      'text-[11px] text-slate-500 mt-1',
      `Promedio del rol: ${promedio} días de fin de semana`,
    );
    bloque.appendChild(promedioLinea);

    const diferenciaFinSemana = Number(
      (fila.dias_descanso_fin_semana - promedio).toFixed(1),
    );
    const diferenciaCompletos = Number(
      (fila.fines_semana_completos - promedioCompletos).toFixed(1),
    );
    let accion;
    let clasesAccion;
    if (Math.abs(diferenciaFinSemana) <= 0.5) {
      accion =
        'Mantener la rotación actual: asignarle descansos de fin de semana '
        + 'según el promedio del rol.';
      clasesAccion = 'border-emerald-200 bg-emerald-50 text-emerald-900';
    } else if (diferenciaFinSemana < 0) {
      const faltan = Math.max(1, Math.ceil(Math.abs(diferenciaFinSemana)));
      accion =
        `Para equilibrarlo, asignar aproximadamente ${faltan} día(s) adicional(es) `
        + `de descanso en fin de semana; tiene ${fila.dias_descanso_fin_semana} `
        + `frente a un promedio de ${promedio}.`;
      clasesAccion = 'border-amber-200 bg-amber-50 text-amber-900';
    } else {
      const sobran = Math.max(1, Math.ceil(diferenciaFinSemana));
      accion =
        `Para equilibrarlo, evitar asignarle ${sobran} día(s) adicional(es) de `
        + `descanso en fin de semana hasta acercarlo al promedio de ${promedio}; `
        + `actualmente tiene ${fila.dias_descanso_fin_semana}.`;
      clasesAccion = 'border-sky-200 bg-sky-50 text-sky-900';
    }
    if (Math.abs(diferenciaCompletos) > 0.5) {
      accion += diferenciaCompletos < 0
        ? ` Considerar ${Math.max(1, Math.ceil(Math.abs(diferenciaCompletos)))} fin(es) de semana completo(s) adicional(es).`
        : ` Reducir gradualmente ${Math.max(1, Math.ceil(diferenciaCompletos))} fin(es) de semana completo(s) hasta alcanzar el promedio del rol.`;
    }

    const plan = el(
      'div',
      `mt-3 rounded-lg border px-3 py-2 text-xs ${clasesAccion}`,
    );
    plan.appendChild(el('p', 'font-bold mb-1', 'Qué hacer para mantener el equilibrio'));
    plan.appendChild(el('p', '', accion));
    bloque.appendChild(plan);

    const detalle = el('details', 'mt-2');
    detalle.appendChild(el(
      'summary',
      'cursor-pointer text-xs font-semibold text-indigo-700',
      'Ver detalle de sábados, domingos y festivos',
    ));
    const detallesGrid = el('div', 'grid sm:grid-cols-2 gap-2 mt-2 text-xs');
    detallesGrid.appendChild(el(
      'p',
      'rounded bg-slate-50 p-2',
      `Sábados descansados: ${fila.sabados_descanso} · Domingos descansados: ${fila.domingos_descanso}`,
    ));
    detallesGrid.appendChild(el(
      'p',
      'rounded bg-slate-50 p-2',
      `Fines observados: ${fila.fines_semana_observados}`,
    ));
    detallesGrid.appendChild(el(
      'p',
      'rounded bg-slate-50 p-2',
      `Festivos descansados: ${fila.total_festivos_descanso}${formatearFechas(fila.festivos_descanso) ? ` (${formatearFechas(fila.festivos_descanso)})` : ''}`,
    ));
    detallesGrid.appendChild(el(
      'p',
      'rounded bg-slate-50 p-2',
      `Festivos trabajados: ${fila.total_festivos_trabajados}${formatearFechas(fila.festivos_trabajados) ? ` (${formatearFechas(fila.festivos_trabajados)})` : ''}`,
    ));
    detalle.appendChild(detallesGrid);
    bloque.appendChild(detalle);
    seccion.appendChild(bloque);
  });
  return seccion;
}

async function cargarDashboardDescansos() {
  try {
    const respuesta = await fetch('/api/dashboard/descansos/', {
      cache: 'no-store',
    });
    const datos = await respuesta.json();
    if (!respuesta.ok) {
      throw new Error(datos.error || `El servidor respondió ${respuesta.status}`);
    }
    $dashboardDescansos.replaceChildren();
    if (!datos.fecha_inicio || !datos.fecha_fin) {
      $dashboardPeriodo.textContent = '';
      $dashboardDescansos.appendChild(el(
        'p',
        'text-sm text-slate-500',
        'Aún no hay descansos generados para técnicos o supervisores.',
      ));
      return;
    }
    $dashboardPeriodo.textContent =
      `Periodo registrado: ${datos.fecha_inicio} a ${datos.fecha_fin}`;
    const roles = Object.keys(datos.grupos);
    if (!roles.length) {
      $dashboardDescansos.appendChild(el(
        'p',
        'text-sm text-slate-500',
        'No hay técnicos ni supervisores activos.',
      ));
      return;
    }
    const todasLasFilas = roles.flatMap(rol => datos.grupos[rol]);
    const totalDescansos = todasLasFilas.reduce(
      (total, fila) => total + fila.total_descansos,
      0,
    );
    const totalFinSemana = todasLasFilas.reduce(
      (total, fila) => total + fila.dias_descanso_fin_semana,
      0,
    );
    const totalFestivosTrabajados = todasLasFilas.reduce(
      (total, fila) => total + fila.total_festivos_trabajados,
      0,
    );
    const resumenGeneral = el(
      'div',
      'grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4',
    );
    [
      ['Personal comparado', todasLasFilas.length, 'text-slate-800'],
      ['Descansos registrados', totalDescansos, 'text-indigo-700'],
      ['Días de fin de semana', totalFinSemana, 'text-sky-700'],
      ['Festivos trabajados', totalFestivosTrabajados, 'text-amber-700'],
    ].forEach(([titulo, valor, color]) => {
      const tarjeta = el(
        'div',
        'rounded-xl border border-slate-200 bg-white p-3 shadow-sm',
      );
      tarjeta.appendChild(el('p', 'text-xs text-slate-500', titulo));
      tarjeta.appendChild(el('p', `mt-1 text-2xl font-bold ${color}`, String(valor)));
      resumenGeneral.appendChild(tarjeta);
    });
    $dashboardDescansos.appendChild(resumenGeneral);

    const leyenda = el(
      'div',
      'flex flex-wrap items-center gap-3 rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 mb-4 text-xs',
    );
    leyenda.appendChild(el(
      'span',
      'font-semibold text-slate-600',
      'Semáforo de equidad:',
    ));
    [
      ['bg-emerald-100 text-emerald-800', 'En equilibrio'],
      ['bg-amber-100 text-amber-800', 'Revisar'],
      ['bg-rose-100 text-rose-800', 'Diferencia alta'],
    ].forEach(([clases, texto]) => {
      leyenda.appendChild(el('span', `rounded-full px-2 py-1 ${clases}`, texto));
    });
    $dashboardDescansos.appendChild(leyenda);

    roles.forEach(rol => {
      $dashboardDescansos.appendChild(
        tablaDescansos(rol, datos.grupos[rol], datos.resumen[rol])
      );
    });
    $dashboardDescansos.appendChild(el(
      'p',
      'text-xs text-slate-500 mt-2',
      'Se muestran las fechas de los festivos trabajados y descansados, sin incluir el motivo del festivo.',
    ));
  } catch (error) {
    $dashboardDescansos.replaceChildren(el(
      'p',
      'text-red-700 bg-red-50 rounded p-3 text-sm',
      `No se pudo cargar el dashboard de descansos: ${error.message}`,
    ));
  }
}

async function cargarAsignacionActa() {
  const fechaMes = `${fechaActual.slice(0, 7)}-01`;
  const mes = fechaMes.slice(0, 7);
  const fechaMesDate = desdeTexto(fechaMes);
  $actaMes.textContent = new Intl.DateTimeFormat('es-CO', {
    month: 'long',
    year: 'numeric',
  }).format(fechaMesDate);
  $actaAsignado.textContent = 'Cargando asignación…';
  $actaMensaje.textContent = '';
  try {
    const respuesta = await fetch(
      `/api/acta-retribucion/?fecha=${fechaMes}`,
      { cache: 'no-store' },
    );
    const tipoContenido = respuesta.headers.get('content-type') || '';
    if (!tipoContenido.includes('application/json')) {
      throw new Error(
        `El servidor respondió ${respuesta.status} con una página HTML. ` +
        'Verifica que las migraciones de Django estén aplicadas.',
      );
    }
    const datos = await respuesta.json();
    if (!respuesta.ok) {
      throw new Error(datos.error || `El servidor respondió ${respuesta.status}`);
    }

    $actaSupervisor.replaceChildren(...datos.supervisores.map(supervisor => {
      const opcion = el('option', '', supervisor.nombre);
      opcion.value = String(supervisor.id);
      return opcion;
    }));
    $actaControles.classList.toggle(
      'hidden',
      !ES_ADMIN || datos.supervisores.length === 0,
    );
    if (!datos.asignacion) {
      $actaAsignado.textContent = 'No hay supervisores activos para asignar.';
      if (fechaActual.slice(0, 7) === mes) {
        asignacionActa = null;
        mesAsignacionActa = mes;
      }
      return true;
    }
    if (fechaActual.slice(0, 7) === mes) {
      asignacionActa = datos.asignacion;
      mesAsignacionActa = mes;
    }
    $actaAsignado.textContent =
      `Responsable asignado: ${datos.asignacion.supervisor}`;
    $actaSupervisor.value = String(datos.asignacion.supervisor_id);
    return true;
  } catch (error) {
    $actaAsignado.textContent = 'No se pudo cargar la asignación.';
    $actaMensaje.className = 'text-sm mt-2 text-red-700';
    $actaMensaje.textContent = error.message;
    return false;
  }
}

$actaGuardar.addEventListener('click', async () => {
  $actaGuardar.disabled = true;
  $actaMensaje.className = 'text-sm mt-2';
  $actaMensaje.textContent = '';
  try {
    const fechaMes = `${fechaActual.slice(0, 7)}-01`;
    const resultado = await enviarJSON('/api/acta-retribucion/reasignar/', {
      fecha: fechaMes,
      supervisor_id: Number($actaSupervisor.value),
    });
    if (!resultado.ok) {
      throw new Error(
        resultado.datos.error || `El servidor respondió ${resultado.estado}`,
      );
    }
    $actaAsignado.textContent =
      `Responsable asignado: ${resultado.datos.asignacion.supervisor}`;
    asignacionActa = resultado.datos.asignacion;
    mesAsignacionActa = fechaMes.slice(0, 7);
    $actaMensaje.className = 'text-sm mt-2 text-green-700';
    $actaMensaje.textContent = 'Asignación guardada.';
  } catch (error) {
    $actaMensaje.className = 'text-sm mt-2 text-red-700';
    $actaMensaje.textContent = error.message;
  } finally {
    $actaGuardar.disabled = false;
  }
});


// =====================================================================
// BLOQUE D: Dibujar la tabla
// =====================================================================
function celdaTurno(turno, esHoy, emp, dia) {
  const festivo = datosSemana?.festivos?.find(item => item.fecha === dia);
  let clases = 'p-2 text-center border-l border-slate-100';
  if (festivo) clases += ' bg-amber-50';
  if (esHoy) clases += ' ring-2 ring-inset ring-indigo-400';
  const tieneHorario = turno && turno.inicio && turno.fin;
  const editable = ES_ADMIN;
  if (editable) clases += ' cursor-pointer';
  const td = el('td', clases);
  if (tieneHorario && !turno.novedad && !turno.descanso) {
    const franja = datosSemana.franjas.find(
      item => item.id === turno.franja_id
    );
    const color = colorFranja(turno.inicio, emp.rol);
    const horaInicio = turno.inicio;
    td.style.backgroundColor = color || '#f1f5f9';
    const turnoOscuro = horaInicio === '23:00';
    if (turnoOscuro) td.style.color = '#ffffff';
    td.title = franja
      ? `${franja.rol} · ${franja.nombre} · turno ${turno.inicio}–${turno.fin}`
      : `Turno ${turno.inicio}–${turno.fin}`;
    if (festivo) td.classList.add('border-t-2', 'border-t-amber-500');
  }

  if (turno?.texto_personalizado && !tieneHorario) {
    const clasesTexto = turno.novedad
      ? (NOVEDADES[turno.novedad]?.clases || 'bg-slate-200 text-slate-800')
      : 'bg-white text-slate-800';
    td.appendChild(el(
      'span',
      `inline-block max-w-full whitespace-normal break-words rounded px-2 py-1 text-xs font-semibold ${clasesTexto}`,
      turno.texto_personalizado,
    ));
  } else if (!turno) {
    td.appendChild(el('span', 'text-slate-300', '—'));
  } else if (turno.novedad) {
    const info = NOVEDADES[turno.novedad] || { texto: turno.novedad, clases: 'bg-slate-200 text-slate-800' };
    td.appendChild(el('span',
      'inline-block px-2 py-1 rounded text-xs font-semibold ' + info.clases, info.texto));
  } else if (turno.descanso) {
    td.style.backgroundColor = '#ffffff';
    td.appendChild(el('span',
      'inline-block px-2 py-1 rounded border border-slate-300 bg-white text-slate-700 text-xs font-semibold',
      'Descanso'));
  } else if (!tieneHorario) {
    td.appendChild(el('span', 'text-slate-300', '—'));
  } else {
    const cruza = turno.fin < turno.inicio;   // ej. 23:00 -> 06:00
    td.appendChild(el('div', 'font-semibold', turno.inicio));
    const horaInicio = turno.inicio;
    const clasesHoraFin = horaInicio === '23:00'
      ? 'text-xs text-white'
      : 'text-xs text-slate-500';
    td.appendChild(el('div', clasesHoraFin, turno.fin + (cruza ? ' (+1)' : '')));
    if (turno.remoto) {
      td.appendChild(el(
        'div',
        horaInicio === '23:00'
          ? 'text-xs font-semibold text-white'
          : 'text-xs font-semibold text-sky-700',
        'DS',
      ));
    }
    if (turno.texto_personalizado) {
      td.appendChild(el(
        'div',
        'mt-1 inline-block max-w-full whitespace-normal break-words rounded px-1 py-0.5 text-[10px] font-semibold bg-white text-slate-800',
        turno.texto_personalizado,
      ));
    }
  }

  if (turno && turno.manual) {
    const marca = el('div', 'text-xs text-indigo-600', '✎');
    marca.title = 'Ajustado a mano';
    td.appendChild(marca);
  }
  if (editable) td.addEventListener('click', () => abrirEdicion(emp, dia));
  return td;
}

async function limpiarSemanaSupervisor(empleado, boton) {
  if (!confirm(
    `Se dejarán en blanco solo los turnos de ${empleado.nombre} ` +
    `de la semana ${datosSemana.lunes}. Su franja permanente y los turnos ` +
    'de los demás supervisores no cambiarán. Las novedades registradas ' +
    'se volverán a aplicar al generar la semana. ¿Continuar?'
  )) {
    return;
  }

  boton.disabled = true;
  try {
    const respuesta = await fetch('/api/supervisores/limpiar-semana/', {
      method: 'POST',
      headers: {
        'X-CSRFToken': leerCookie('csrftoken'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        fecha: fechaActual,
        empleado_id: String(empleado.id),
      }),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) {
      throw new Error(datos.error || 'El servidor respondió ' + respuesta.status);
    }

    mostrarOk(
      `Se limpiaron ${datos.limpiados} casilla(s) de ${empleado.nombre}. ` +
      'Su franja permanente no cambió. Pulsa «Generar turnos de esta semana» ' +
      'antes de editar su franja semanal o sus descansos.'
    );
    await cargar();
    await cargarDashboardDescansos();
  } catch (error) {
    mostrarError('No se pudieron limpiar los turnos: ' + error.message);
  } finally {
    boton.disabled = false;
  }
}

function pintar(datos) {
  datosSemana = datos;
  pintarDistribucionTecnicos(datos.distribucion_tecnicos);
  pintarLeyendaFranjas(datos.franjas || []);
  const hoy = aTexto(new Date());

  // Rango de fechas arriba de la tabla
  const primero = desdeTexto(datos.dias[0]);
  const ultimo = desdeTexto(datos.dias[6]);
  $rango.textContent =
    `${primero.getDate()} ${MESES[primero.getMonth()]} – ` +
    `${ultimo.getDate()} ${MESES[ultimo.getMonth()]} ${ultimo.getFullYear()}`;

  // Aviso si la semana no tiene turnos generados
  $info.replaceChildren();
  const hayTurnos = datos.empleados.some(e =>
    Object.values(e.turnos).some(turnoGenerado)
  );
  if (!hayTurnos) {
    $info.appendChild(el('p',
      'text-sky-800 bg-sky-100 rounded px-3 py-2 text-sm',
      ES_ADMIN
        ? 'Esta semana todavía no tiene turnos. Presiona «Generar turnos de esta semana».'
        : 'Esta semana todavía no tiene turnos generados.'));
  }

  $tabla.replaceChildren();

  // --- Encabezado ---
  const thead = el('thead', 'bg-slate-800 text-white');
  const filaHead = el('tr');
  filaHead.appendChild(el('th', 'p-3 text-left sticky left-0 bg-slate-800', 'Empleado'));
  datos.dias.forEach((d, i) => {
    const f = desdeTexto(d);
    const festivo = datos.festivos?.find(item => item.fecha === d);
    let clases = 'p-2 font-semibold';
    if (festivo) clases += ' bg-amber-700';
    if (d === hoy) clases += ' bg-indigo-600';
    const th = el('th', clases);
    if (festivo) th.title = `Festivo: ${festivo.nombre}`;
    th.appendChild(el('div', '', DIAS[i]));
    th.appendChild(el('div', 'text-xs font-normal opacity-80',
      `${f.getDate()} ${MESES[f.getMonth()]}`));
    if (festivo) {
      th.appendChild(el(
        'div',
        'mt-1 text-[10px] leading-tight font-medium',
        `Festivo · ${festivo.nombre}`
      ));
    }
    filaHead.appendChild(th);
  });
  filaHead.appendChild(el('th', 'p-3', 'Horas'));
  thead.appendChild(filaHead);
  $tabla.appendChild(thead);

  // --- Cuerpo ---
  const tbody = el('tbody');
  if (datos.empleados.length === 0) {
    const fila = el('tr');
    const td = el('td', 'p-6 text-center text-slate-500',
      'No hay empleados activos. Créalos en «Personal y horarios».');
    td.colSpan = 9;
    fila.appendChild(td);
    tbody.appendChild(fila);
  }

  let rolActual = null;
  datos.empleados.forEach(e => {
    // Fila separadora cada vez que cambia el rol
    if (e.rol !== rolActual) {
      rolActual = e.rol;
      const sep = el('tr');
      const td = el('td', 'bg-slate-200 text-slate-700 font-bold text-xs tracking-wide px-3 py-1',
        e.rol.toUpperCase());
      td.colSpan = 9;
      sep.appendChild(td);
      tbody.appendChild(sep);
    }

    const fila = el('tr', 'border-b border-slate-100');

    // Columna del nombre (queda fija al hacer scroll)
    const tdNombre = el('td', 'p-3 sticky left-0 bg-white');
    tdNombre.appendChild(el('div', 'font-medium', e.nombre));
    tdNombre.appendChild(el('div', 'text-xs text-slate-500', e.franja || 'Sin franja'));
    if (ES_ADMIN && normalizarRol(e.rol) === 'supervisor') {
      const botonLimpiarSupervisor = el(
        'button',
        'mt-1 text-xs text-rose-700 underline hover:text-rose-900 disabled:opacity-50',
        'Limpiar semana'
      );
      botonLimpiarSupervisor.type = 'button';
      botonLimpiarSupervisor.title =
        `Limpiar solo los turnos de esta semana de ${e.nombre}`;
      botonLimpiarSupervisor.addEventListener('click', () =>
        limpiarSemanaSupervisor(e, botonLimpiarSupervisor)
      );
      tdNombre.appendChild(botonLimpiarSupervisor);
    }
    fila.appendChild(tdNombre);

    // Una celda por día
    datos.dias.forEach(d => {
      fila.appendChild(celdaTurno(e.turnos[d], d === hoy, e, d));
    });

    // Horas de la semana contra la meta del rol
    const meta = e.horas_meta;
    const tdHoras = el('td', 'p-2 text-center font-bold');
    const turnosGenerados = Object.values(e.turnos).some(turnoGenerado);
    if (!turnosGenerados) {
      tdHoras.textContent = '—';
      tdHoras.classList.add('text-slate-300');
    } else {
      tdHoras.textContent = `${e.horas_semana} h`;
      tdHoras.classList.add(e.horas_semana === meta ? 'text-green-700' : 'text-red-700');
    }
    fila.appendChild(tdHoras);

    tbody.appendChild(fila);
  });
  $tabla.appendChild(tbody);
}


// =====================================================================
// BLOQUE E: Pedir datos y navegar entre semanas
// =====================================================================
async function cargar() {
  try {
    const respuesta = await fetch(`/api/semana/?fecha=${fechaActual}`);
    if (!respuesta.ok) throw new Error('El servidor respondió ' + respuesta.status);
    pintar(await respuesta.json());
  } catch (error) {
    mostrarError('No se pudieron cargar los turnos: ' + error.message);
  }
}

function irA(texto) {
  fechaActual = texto;
  limpiarAvisos();
  cargar();
  cargarAsignacionActa();
}

document.getElementById('btn-anterior').addEventListener('click', () => irA(sumarDias(fechaActual, -7)));
document.getElementById('btn-siguiente').addEventListener('click', () => irA(sumarDias(fechaActual, 7)));
document.getElementById('btn-hoy').addEventListener('click', () => irA(aTexto(new Date())));
$btnCopiarImagen.addEventListener('click', copiarImagenHorario);
$btnExportarExcel.addEventListener('click', exportarExcelHorario);
if ($btnExportarPartes) {
  $btnExportarPartes.addEventListener('click', exportarPartesPeriodo);
}

if ($btnGuardarDistribucion) {
  $btnGuardarDistribucion.addEventListener('click', async () => {
    const distribucion = [...$distribucionTecnicos.querySelectorAll('input[data-franja-id]')]
      .map(input => ({
        franja_id: Number(input.dataset.franjaId),
        cantidad: Number(input.value),
      }));
    $btnGuardarDistribucion.disabled = true;
    const textoOriginal = $btnGuardarDistribucion.textContent;
    $btnGuardarDistribucion.textContent = 'Guardando…';
    try {
      const respuesta = await enviarJSON('/api/tecnicos/distribucion/', {
        fecha: fechaActual,
        distribucion,
      });
      if (!respuesta.ok) {
        throw new Error(respuesta.datos.error || `El servidor respondió ${respuesta.estado}`);
      }
      await cargar();
      mostrarOk(
        'Cupos guardados para esta semana. Pulsa «Generar turnos de esta semana» para aplicarlos.'
      );
    } catch (error) {
      mostrarError('No se pudieron guardar los cupos: ' + error.message);
      actualizarResumenDistribucion(
        datosSemana.distribucion_tecnicos.total,
        datosSemana.distribucion_tecnicos.franjas.length,
      );
    } finally {
      $btnGuardarDistribucion.textContent = textoOriginal;
    }
  });
}

// =====================================================================
// BLOQUE F: Generar turnos
// =====================================================================
async function generar(descartar = false) {
  const botones = [$btnGenerar, $btnDescartar];
  botones.forEach(b => { b.disabled = true; });
  const textoOriginal = $btnGenerar.textContent;
  $btnGenerar.textContent = 'Generando…';
  try {
    const respuesta = await fetch('/api/generar/', {
      method: 'POST',
      headers: {
        'X-CSRFToken': leerCookie('csrftoken'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'fecha=' + fechaActual + (descartar ? '&descartar=1' : ''),
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) throw new Error(datos.error || 'El servidor respondió ' + respuesta.status);

    mostrarAvisos(datos.avisos);
    if (datos.manuales > 0) {
      $avisos.appendChild(el('p', 'text-sky-800 bg-sky-100 rounded px-3 py-2 text-sm mt-1',
        `Se respetaron los ajustes manuales de ${datos.manuales} persona(s) (marcados con ✎).`));
    }
    await cargar();
    await cargarDashboardDescansos();
  } catch (error) {
    mostrarError('No se pudieron generar los turnos: ' + error.message);
  } finally {
    botones.forEach(b => { b.disabled = false; });
    $btnGenerar.textContent = textoOriginal;
  }
}

$btnGenerar.addEventListener('click', () => generar(false));
$btnDescartar.addEventListener('click', () => {
  if (confirm('Se borrarán los ajustes manuales de esta semana y se recalculará todo. ¿Continuar?')) {
    generar(true);
  }
});

$btnLimpiar.addEventListener('click', async () => {
  if (!confirm(
    'Se dejarán en blanco todos los turnos de esta semana y se quitarán los ajustes manuales. ' +
    'Las incapacidades, vacaciones y permisos se conservarán. ¿Continuar?'
  )) {
    return;
  }

  const botones = [$btnGenerar, $btnDescartar, $btnLimpiar];
  botones.forEach(boton => { boton.disabled = true; });
  $btnLimpiar.textContent = 'Limpiando…';
  try {
    const respuesta = await fetch('/api/limpiar/', {
      method: 'POST',
      headers: {
        'X-CSRFToken': leerCookie('csrftoken'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'fecha=' + fechaActual,
    });
    const datos = await respuesta.json().catch(() => ({}));
    if (!respuesta.ok) {
      throw new Error(datos.error || 'El servidor respondió ' + respuesta.status);
    }

    mostrarOk(`Se limpiaron ${datos.limpiados} casilla(s). Ya puedes generar los turnos de nuevo.`);
    await cargar();
    await cargarDashboardDescansos();
  } catch (error) {
    mostrarError('No se pudieron limpiar los turnos: ' + error.message);
  } finally {
    botones.forEach(boton => { boton.disabled = false; });
    $btnLimpiar.textContent = 'Limpiar semana';
  }
});


// =====================================================================
// BLOQUE G: Edición manual de turnos
// =====================================================================
const $dlg = document.getElementById('dlg-turno');
const $dtTitulo = document.getElementById('dt-titulo');
const $dtSub = document.getElementById('dt-sub');
const $dtTexto = document.getElementById('dt-texto');
const $dtTextoGuardar = document.getElementById('dt-texto-guardar');
const $dtBioManana = document.getElementById('dt-bio-manana');
const $dtBioTarde = document.getElementById('dt-bio-tarde');
const $dtBioNoche = document.getElementById('dt-bio-noche');
const $dtMover = document.getElementById('dt-mover');
const $dtMoverTexto = document.getElementById('dt-mover-texto');
const $dtMoverDestinoLabel = document.getElementById('dt-mover-destino-label');
const $dtMoverDestino = document.getElementById('dt-mover-destino');
const $dtMoverBtn = document.getElementById('dt-mover-btn');
const $dtAgregarDescansoBtn = document.getElementById('dt-agregar-descanso-btn');
const $dtDescansoTrabajarBtn = document.getElementById('dt-descanso-trabajar-btn');
const $dtCambio = document.getElementById('dt-cambio');
const $dtCompanero = document.getElementById('dt-companero');
const $dtCambioBtn = document.getElementById('dt-cambio-btn');
const $dtIntercambioSupervisor = document.getElementById('dt-intercambio-supervisor');
const $dtSupervisorTurnosCompanero = document.getElementById('dt-supervisor-turnos-companero');
const $dtSupervisorTurnosFecha = document.getElementById('dt-supervisor-turnos-fecha');
const $dtSupervisorTurnosAyuda = document.getElementById('dt-supervisor-turnos-ayuda');
const $dtSupervisorTurnosBtn = document.getElementById('dt-supervisor-turnos-btn');
const $dtFranjaSemanal = document.getElementById('dt-franja-semanal');
const $dtFranjaSelect = document.getElementById('dt-franja-select');
const $dtFranjaBtn = document.getElementById('dt-franja-btn');
const $dtFinSemana = document.getElementById('dt-fin-semana');
const $dtSupervisorCompanero = document.getElementById('dt-supervisor-companero');
const $dtFinSemanaBtn = document.getElementById('dt-fin-semana-btn');
const $dtFinSemanaLabel = $dtFinSemana.querySelector('label');
const $dtFinSemanaAyuda = $dtFinSemana.querySelector('p');
const $dtHorario = document.getElementById('dt-horario');
const $dtInicio = document.getElementById('dt-inicio');
const $dtHorarioBtn = document.getElementById('dt-horario-btn');
const $dtError = document.getElementById('dt-error');
const $dtForzar = document.getElementById('dt-forzar');
const $dtProblemas = document.getElementById('dt-problemas');
const $dtForzarBtn = document.getElementById('dt-forzar-btn');

let contexto = null;     // { emp, dia } de la casilla tocada
let reintentar = null;   // función que repite el cambio con forzar = true

function actualizarFechasIntercambioSupervisor() {
  if (!contexto || !datosSemana) return false;

  const companeroId = Number($dtSupervisorTurnosCompanero.value);
  const companero = datosSemana.empleados.find(persona => persona.id === companeroId);
  $dtSupervisorTurnosFecha.replaceChildren();

  const fechas = (datosSemana.dias || []).filter(fecha => {
    const turnoActual = contexto.emp.turnos[fecha];
    const turnoCompanero = companero && companero.turnos[fecha];
    return fecha !== contexto.dia
      && Boolean(turnoActual)
      && Boolean(turnoCompanero)
      && !turnoActual.novedad
      && !turnoCompanero.novedad;
  });

  if (!fechas.length) {
    $dtSupervisorTurnosFecha.add(new Option('No hay otra fecha disponible', ''));
    $dtSupervisorTurnosBtn.disabled = true;
    $dtSupervisorTurnosAyuda.textContent =
      'Ambos supervisores necesitan tener turno y no tener novedades en las dos fechas.';
    return false;
  }

  fechas.forEach(fecha => {
    const valor = desdeTexto(fecha);
    $dtSupervisorTurnosFecha.add(new Option(
      `${nombreDia(fecha)} ${valor.getDate()} ${MESES[valor.getMonth()]}`,
      fecha,
    ));
  });
  $dtSupervisorTurnosBtn.disabled = false;
  $dtSupervisorTurnosAyuda.textContent =
    'Se intercambiarán trabajo, descanso y horario en ambas fechas. No se modifican las novedades.';
  return true;
}

function abrirEdicion(emp, dia) {
  const turno = emp.turnos[dia] || {};
  const actual = diaDescanso(emp);
  const semanaCompleta = semanaTurnosCompleta(emp);
  contexto = { emp, dia };
  reintentar = null;
  $dtError.textContent = '';
  $dtForzar.classList.add('hidden');

  const f = desdeTexto(dia);
  $dtTitulo.textContent = emp.nombre;
  $dtSub.textContent =
    `${emp.rol} · ${emp.franja || 'Sin franja'} · ${nombreDia(dia)} ${f.getDate()} ${MESES[f.getMonth()]}`;
  $dtTexto.value = turno.texto_personalizado || '';

  // Opción 1: mover el descanso a este día (solo si hoy trabaja)
  const esSupervisor = normalizarRol(emp.rol) === 'supervisor';
  const puedeCambiarFranja = semanaCompleta && ['tecnico', 'supervisor']
    .includes(normalizarRol(emp.rol));
  const indiceDia = datosSemana.dias.indexOf(dia);
  const indiceCalendario = desdeTexto(dia).getDay();
  const esDomingo = indiceDia === 6 || indiceCalendario === 0;
  const esFinDeSemana =
    indiceDia === 5 || indiceDia === 6 || indiceCalendario === 0 || indiceCalendario === 6;
  const usaIntercambioFinSemana = esSupervisor && esFinDeSemana;
  const descansoEnCasilla = actual === dia;
  const diasAlternativos = Object.entries(emp.turnos)
    .filter(([fecha, estado]) =>
      fecha !== actual
      && !estado.descanso
      && (
        (!estado.novedad && Boolean(estado.inicio))
        || estado.novedad === 'PERMISO'
      )
    )
    .map(([fecha, estado]) => ({ fecha, reemplazaPermiso: estado.novedad === 'PERMISO' }));
  const puedeMover =
    semanaCompleta
    && !usaIntercambioFinSemana
    && actual !== null
    && (!turno.descanso || diasAlternativos.length > 0);
  const puedeAgregarDescanso =
    semanaCompleta
    && !usaIntercambioFinSemana
    && !turno.descanso
    && (!turno.novedad || turno.novedad === 'PERMISO');
  const puedeConvertirDescanso =
    semanaCompleta
    && (!usaIntercambioFinSemana || esSupervisor)
    && Boolean(turno.descanso)
    && !turno.novedad;
  $dtMover.classList.toggle(
    'hidden',
    !puedeMover && !puedeAgregarDescanso && !puedeConvertirDescanso
  );
  $dtMoverBtn.classList.toggle('hidden', !puedeMover);
  $dtAgregarDescansoBtn.classList.toggle(
    'hidden',
    !puedeAgregarDescanso
  );
  $dtDescansoTrabajarBtn.classList.toggle(
    'hidden',
    !puedeConvertirDescanso
  );
  $dtDescansoTrabajarBtn.textContent =
    esSupervisor && esFinDeSemana
      ? 'Asignar turno manual de 12 horas'
      : 'Convertir descanso en día laboral';
  $dtMoverDestinoLabel.classList.toggle('hidden', !puedeMover || !descansoEnCasilla);
  $dtMoverDestino.classList.toggle('hidden', !puedeMover || !descansoEnCasilla);
  $dtAgregarDescansoBtn.textContent = turno.novedad === 'PERMISO'
    ? 'Reemplazar permiso por descanso adicional'
    : 'Agregar descanso sin mover el actual';
  if (puedeMover) {
    if (descansoEnCasilla) {
      $dtMoverTexto.textContent =
        `Este día es el descanso actual de ${emp.nombre}. Elige otro día laborable ` +
        `o un día de permiso; ${nombreDia(actual)} pasará a ser de trabajo. ` +
        'Si eliges un permiso, esa fecha se reemplazará por el descanso.';
      $dtMoverDestino.replaceChildren();
      diasAlternativos.forEach(({ fecha, reemplazaPermiso }) => {
        const fechaOpcion = desdeTexto(fecha);
        $dtMoverDestino.add(new Option(
          `${nombreDia(fecha)} ${fechaOpcion.getDate()} ${MESES[fechaOpcion.getMonth()]}` +
          (reemplazaPermiso
            ? ' · permiso se reemplazará por descanso'
            : ' · pasa a descanso'),
          fecha,
        ));
      });
      $dtMoverBtn.textContent = 'Cambiar día de descanso';
    } else {
      $dtMoverTexto.textContent =
        `Hoy descansa el ${nombreDia(actual)}. Ese día pasará a ser de trabajo ` +
        'y las horas de la semana no cambian.';
      $dtMoverBtn.textContent = 'Mover el descanso a este día';
    }
  }

  // Opción 2: intercambiar con un compañero del mismo rol (primero los que descansan este día)
  const companeros = datosSemana.empleados
    .filter(c => c.id !== emp.id && c.rol === emp.rol && diaDescanso(c))
    .sort((x, y) => (diaDescanso(y) === dia) - (diaDescanso(x) === dia));

  $dtCompanero.replaceChildren();
  companeros.forEach(c => {
    $dtCompanero.add(new Option(
      `${c.nombre} · ${c.franja || 'sin franja'} · descansa el ${nombreDia(diaDescanso(c))}`, c.id));
  });
  const hayCompaneros = companeros.length > 0 && actual !== null;
  $dtCambio.classList.toggle(
    'hidden',
    !semanaCompleta || esSupervisor || usaIntercambioFinSemana || !hayCompaneros
  );

  const supervisoresIntercambiables = esSupervisor && !turno.novedad
    ? datosSemana.empleados.filter(persona =>
      persona.id !== emp.id
      && persona.rol.toLowerCase() === 'supervisor'
      && persona.turnos[dia]
      && !persona.turnos[dia].novedad
      && datosSemana.dias.some(fecha =>
        fecha !== dia
        && emp.turnos[fecha]
        && persona.turnos[fecha]
        && !emp.turnos[fecha].novedad
        && !persona.turnos[fecha].novedad
      )
    )
    : [];
  $dtSupervisorTurnosCompanero.replaceChildren();
  supervisoresIntercambiables.forEach(persona => {
    $dtSupervisorTurnosCompanero.add(new Option(
      `${persona.nombre} · ${persona.franja || 'sin franja'}`,
      persona.id,
    ));
  });
  $dtIntercambioSupervisor.classList.toggle(
    'hidden',
    !semanaCompleta || !esSupervisor || !supervisoresIntercambiables.length,
  );
  const hayIntercambioSupervisor =
    !$dtIntercambioSupervisor.classList.contains('hidden')
    && actualizarFechasIntercambioSupervisor();

  const estadoFinDeSemana = persona => {
    const sabado = persona.turnos[datosSemana.dias[5]];
    const domingo = persona.turnos[datosSemana.dias[6]];
    if (!sabado || !domingo) return null;
    return `${sabado.descanso ? 'R' : 'T'}${domingo.descanso ? 'R' : 'T'}`;
  };
  const patronActual = estadoFinDeSemana(emp);
  const supervisores = usaIntercambioFinSemana
    ? datosSemana.empleados.filter(persona =>
      persona.id !== emp.id
      && persona.rol.toLowerCase() === 'supervisor'
      && patronActual !== null
      && estadoFinDeSemana(persona) !== null
      && estadoFinDeSemana(persona) !== patronActual
    )
    : [];
  $dtSupervisorCompanero.replaceChildren();
  supervisores.forEach(persona => {
    const sabado = persona.turnos[datosSemana.dias[5]];
    const domingo = persona.turnos[datosSemana.dias[6]];
    const patron = sabado.descanso && domingo.descanso
      ? 'libre todo el fin de semana'
      : sabado.descanso
        ? 'trabaja domingo'
        : 'trabaja sábado';
    $dtSupervisorCompanero.add(new Option(`${persona.nombre} · ${patron}`, persona.id));
  });
  if (usaIntercambioFinSemana && !turno.descanso) {
    $dtFinSemanaLabel.textContent =
      `Asignar descanso el ${nombreDia(dia)} a ${emp.nombre}`;
    $dtFinSemanaAyuda.textContent =
      'El supervisor seleccionado cubrirá el turno de 12 horas. Si está libre ' +
      'ambos días, tú descansarás todo el fin de semana; si trabaja el otro día, ' +
      'intercambiarán sus turnos.';
    $dtFinSemanaBtn.textContent = 'Asignar descanso';
  } else {
    $dtFinSemanaLabel.textContent =
      'Cambiar el turno de fin de semana con otro supervisor';
    $dtFinSemanaAyuda.textContent =
      'Si eliges a alguien libre ambos días, asumirá este turno y tú descansarás ' +
      'sábado y domingo. También puedes intercambiar los turnos entre supervisores.';
    $dtFinSemanaBtn.textContent = 'Aplicar cambio';
  }
  $dtFinSemana.classList.toggle(
    'hidden',
    !semanaCompleta || !usaIntercambioFinSemana
  );

  const puedeEditarHorario =
    semanaCompleta
    && !turno.descanso
    && !turno.novedad
    && Boolean(turno.inicio);
  $dtHorario.classList.toggle('hidden', !puedeEditarHorario);
  const esDomingoSupervisor = esSupervisor && esDomingo;
  $dtInicio.value = puedeEditarHorario
    ? (esDomingoSupervisor ? '06:00' : turno.inicio)
    : '';
  $dtInicio.readOnly = esDomingoSupervisor;
  $dtInicio.disabled = false;
  const $dtHorarioLabel = $dtHorario.querySelector('label');
  const $dtHorarioAyuda = $dtHorario.querySelector('p');
  $dtHorarioLabel.textContent = esDomingoSupervisor
    ? 'Horario fijo del domingo · DS'
    : 'Cambiar hora de inicio';
  $dtHorarioAyuda.textContent = esDomingoSupervisor
    ? 'Los supervisores trabajan los domingos desde casa de 06:00 a 18:00.'
    : 'La hora de fin conserva la duración del turno actual.';

  const franjasDisponibles = puedeCambiarFranja
    ? datosSemana.franjas.filter(
      franja => normalizarRol(franja.rol) === normalizarRol(emp.rol)
    )
    : [];
  $dtFranjaSelect.replaceChildren();
  franjasDisponibles.forEach(franja => {
    $dtFranjaSelect.add(new Option(
      `${franja.nombre} · ${franja.hora_inicio}–${franja.hora_fin}`,
      franja.id,
      false,
      franja.id === turno.franja_id
    ));
  });
  $dtFranjaSemanal.classList.toggle(
    'hidden',
    !puedeCambiarFranja || franjasDisponibles.length < 2
  );

  if (!semanaCompleta) {
    $dtError.textContent =
      `Esta semana está vacía o incompleta para ${emp.nombre}. Pulsa ` +
      '«Generar turnos de esta semana» antes de asignar la franja o editar descansos.';
  } else if (
    !puedeMover && !puedeAgregarDescanso && !puedeConvertirDescanso
    && !hayCompaneros && !puedeEditarHorario
    && !hayIntercambioSupervisor
    && !(usaIntercambioFinSemana && supervisores.length > 0)
    && !(puedeCambiarFranja && franjasDisponibles.length > 1)
  ) {
    $dtError.textContent =
      turno.descanso && actual === dia && diasAlternativos.length === 0
        ? 'No hay otro día laborable disponible sin novedad para mover el descanso.'
        : usaIntercambioFinSemana && !turno.descanso
        ? 'No hay otro supervisor disponible para cubrir el descanso elegido.'
        : usaIntercambioFinSemana
        ? 'No hay otro supervisor disponible con un patrón distinto para intercambiar.'
        : 'No hay cambios disponibles para esta casilla.';
  }
  $dlg.showModal();
}

async function ejecutarCambio(url, cuerpo) {
  $dtError.textContent = '';
  $dtForzar.classList.add('hidden');
  const turnoActual = contexto.emp.turnos[contexto.dia];
  const asignaDescansoFinDeSemana =
    url === '/api/supervisores/fin-de-semana/intercambiar/'
    && Boolean(turnoActual)
    && !turnoActual.descanso;

  const r = await enviarJSON(url, cuerpo);
  if (r.ok) {
    $dlg.close();
    await cargar();
    await cargarDashboardDescansos();
    mostrarOk(asignaDescansoFinDeSemana
      ? 'Descanso asignado. El cambio quedó marcado con ✎ y el generador lo respetará.'
      : 'Cambio aplicado. Quedó marcado con ✎ y el generador lo respetará.');
    return;
  }
  if (r.estado === 409 && r.datos.problemas) {
    $dtProblemas.replaceChildren(...r.datos.problemas.map(p => el('li', '', p)));
    $dtForzar.classList.remove('hidden');
    reintentar = () => ejecutarCambio(url, { ...cuerpo, forzar: true });
    return;
  }
  $dtError.textContent = r.datos.error || ('Error ' + r.estado);
}

$dtMoverBtn.addEventListener('click', () => {
  ejecutarCambio('/api/turnos/descanso/', {
    empleado_id: contexto.emp.id,
    fecha: contexto.emp.turnos[contexto.dia].descanso
      ? $dtMoverDestino.value
      : contexto.dia,
  });
});

$dtAgregarDescansoBtn.addEventListener('click', () => {
  ejecutarCambio('/api/turnos/descanso/agregar/', {
    empleado_id: contexto.emp.id,
    fecha: contexto.dia,
  });
});

$dtDescansoTrabajarBtn.addEventListener('click', () => {
  const url = normalizarRol(contexto.emp.rol) === 'supervisor'
    ? '/api/supervisores/descanso/trabajar/'
    : '/api/turnos/descanso/trabajar/';
  ejecutarCambio(url, {
    empleado_id: contexto.emp.id,
    fecha: contexto.dia,
  });
});

$dtCambioBtn.addEventListener('click', () => {
  ejecutarCambio('/api/turnos/intercambiar/', {
    empleado_id: contexto.emp.id,
    companero_id: Number($dtCompanero.value),
    fecha: contexto.dia,
  });
});

$dtSupervisorTurnosCompanero.addEventListener(
  'change',
  actualizarFechasIntercambioSupervisor,
);

$dtSupervisorTurnosBtn.addEventListener('click', () => {
  if (!contexto || !$dtSupervisorTurnosFecha.value) {
    $dtError.textContent = 'Elige una segunda fecha para intercambiar.';
    return;
  }
  ejecutarCambio('/api/supervisores/turnos/intercambiar/', {
    empleado_id: contexto.emp.id,
    companero_id: Number($dtSupervisorTurnosCompanero.value),
    fecha1: contexto.dia,
    fecha2: $dtSupervisorTurnosFecha.value,
  });
});

$dtFranjaBtn.addEventListener('click', () => {
  ejecutarCambio('/api/empleados/franja/', {
    empleado_id: contexto.emp.id,
    fecha: contexto.dia,
    franja_id: Number($dtFranjaSelect.value),
  });
});

$dtFinSemanaBtn.addEventListener('click', () => {
  ejecutarCambio('/api/supervisores/fin-de-semana/intercambiar/', {
    empleado_id: contexto.emp.id,
    companero_id: Number($dtSupervisorCompanero.value),
    fecha: contexto.dia,
  });
});

$dtHorarioBtn.addEventListener('click', () => {
  if (!$dtInicio.value) {
    $dtError.textContent = 'Indica una hora de inicio válida.';
    return;
  }
  ejecutarCambio('/api/turnos/horario/', {
    empleado_id: contexto.emp.id,
    fecha: contexto.dia,
    inicio: $dtInicio.value,
  });
});

$dtBioManana.addEventListener('click', () => {
  $dtTexto.value = 'BIOMÉTRICO MAÑANA 7:00–8:00';
  $dtTexto.focus();
});

$dtBioTarde.addEventListener('click', () => {
  $dtTexto.value = 'BIOMÉTRICO TARDE 13:00–14:00';
  $dtTexto.focus();
});

$dtBioNoche.addEventListener('click', () => {
  $dtTexto.value = 'BIOMÉTRICO NOCHE 19:00–20:00';
  $dtTexto.focus();
});

$dtTextoGuardar.addEventListener('click', async () => {
  $dtTextoGuardar.disabled = true;
  $dtError.textContent = '';
  try {
    const respuesta = await enviarJSON('/api/turnos/texto/', {
      empleado_id: contexto.emp.id,
      fecha: contexto.dia,
      texto: $dtTexto.value,
    });
    if (!respuesta.ok) {
      throw new Error(
        respuesta.datos.error || `El servidor respondió ${respuesta.estado}`,
      );
    }
    $dlg.close();
    await cargar();
    mostrarOk(
      respuesta.datos.texto
        ? 'Texto de la casilla actualizado.'
        : 'Texto personalizado eliminado.',
    );
  } catch (error) {
    $dtError.textContent = error.message;
  } finally {
    $dtTextoGuardar.disabled = false;
  }
});

$dtForzarBtn.addEventListener('click', () => { if (reintentar) reintentar(); });
document.getElementById('dt-cerrar').addEventListener('click', () => $dlg.close());


// =====================================================================
// ARRANQUE
// =====================================================================
cargar();
cargarDashboardDescansos();
cargarAsignacionActa();