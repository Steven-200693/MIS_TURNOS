import json
import random
from io import BytesIO
from datetime import date, datetime, timedelta
from functools import wraps

from django.contrib.admin.views.decorators import staff_member_required
from django.core.exceptions import ValidationError
from django.db import transaction
from django.db.models import Count, Q
from django.http import HttpResponse, JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import ensure_csrf_cookie
from django.views.decorators.http import require_GET, require_POST

from .models import (
    AsignacionActaRetribucion, AsignacionSemanal, Empleado, Franja,
    Novedad, Rol, Turno,
)
from .exportacion import (
    crear_excel_diario, crear_zip_partes, horas_nocturnas,
    rango_periodo_15_a_15,
)
from .servicios import (
    FESTIVOS_COLOMBIA, CambioInvalido, CoberturaInsuficiente,
    agregar_descanso, cambiar_descansos, cambiar_franja_semanal,
    cambiar_horario, convertir_descanso_en_trabajo, fecha_fin_vacaciones,
    _asignaciones_fin_de_semana, distribucion_tecnicos_semana, generar_semana,
    intercambiar_descansos, intercambiar_fin_de_semana_supervisores, lunes_de,
    intercambiar_turnos_dos_fechas_supervisores, regenerar_rango,
)


def solo_staff(vista):
    """Decorador: solo deja pasar a administradores con sesión iniciada."""
    @wraps(vista)
    def envoltura(request, *args, **kwargs):
        if not (request.user.is_authenticated and request.user.is_staff):
            return JsonResponse(
                {'error': 'Debes iniciar sesión como administrador en /admin/.'},
                status=403,
            )
        return vista(request, *args, **kwargs)
    return envoltura


def _es_tecnico(rol):
    return bool(rol and rol.nombre.casefold().replace('é', 'e') == 'tecnico')


def _es_supervisor(empleado):
    return bool(empleado and empleado.rol.nombre.strip().casefold() == 'supervisor')


# ===============================================================
# PARTE 1: Página principal y datos de la semana
# ===============================================================

def _leer_fecha(texto):
    """Convierte '2026-10-21' en fecha. Sin texto usa hoy. Si es inválido, devuelve None."""
    if not texto:
        return date.today()
    try:
        return date.fromisoformat(texto)
    except ValueError:
        return None


@ensure_csrf_cookie
def index(request):
    es_admin = request.user.is_authenticated and request.user.is_staff
    return render(request, 'horarios/index.html', {'es_admin': es_admin})


@require_GET
def api_semana(request):
    fecha = _leer_fecha(request.GET.get('fecha'))
    if fecha is None:
        return JsonResponse({'error': 'Fecha inválida. Usa el formato AAAA-MM-DD.'}, status=400)

    lunes = lunes_de(fecha)
    dias = [lunes + timedelta(days=i) for i in range(7)]
    asignaciones_fin_de_semana, _ = _asignaciones_fin_de_semana(lunes)
    franjas_tecnicos, tecnicos_sin_franja, cupos, configurada, config_invalida = (
        distribucion_tecnicos_semana(lunes)
    )

    # Una sola consulta para todos los turnos de la semana
    turnos_por_empleado = {}
    for t in Turno.objects.filter(fecha__in=dias).select_related('franja'):
        turnos_por_empleado.setdefault(t.empleado_id, {})[t.fecha.isoformat()] = {
            'descanso': t.descanso,
            'inicio': t.inicio.strftime('%H:%M') if t.inicio else None,
            'fin': t.fin.strftime('%H:%M') if t.fin else None,
            'franja': t.franja.nombre if t.franja else None,
            'franja_id': t.franja_id,
            'remoto': t.remoto,
            'manual': t.manual,          # ← la línea nueva de la Etapa 7
            'novedad': t.novedad,        # ← la línea nueva de la Etapa 7
            'texto_personalizado': t.texto_personalizado,
        }

    empleados = []
    consulta = (Empleado.objects.filter(activo=True)
                .select_related('rol', 'franja')
                .order_by('rol__nombre', 'franja__hora_inicio', 'nombre'))
    for e in consulta:
        turnos = turnos_por_empleado.get(e.id, {})
        horas_semana = 0
        for turno in turnos.values():
            if turno['inicio'] and turno['fin'] and not turno['descanso'] and not turno['novedad']:
                inicio = datetime.strptime(turno['inicio'], '%H:%M')
                fin = datetime.strptime(turno['fin'], '%H:%M')
                duracion = (fin - inicio).total_seconds() / 3600
                horas_semana += duracion if duracion > 0 else duracion + 24

        novedades = sum(1 for turno in turnos.values() if turno['novedad'])
        horas_dia_meta = e.franja.horas_turno if e.franja else e.rol.horas_por_dia
        if e.id in asignaciones_fin_de_semana:
            horas_meta = 0
            dia_cobertura = asignaciones_fin_de_semana[e.id]
            for indice, dia in enumerate(dias):
                turno = turnos.get(dia.isoformat(), {})
                if turno.get('novedad'):
                    continue
                if dia in FESTIVOS_COLOMBIA:
                    if (
                        not turno.get('descanso')
                        and turno.get('inicio')
                        and turno.get('fin')
                    ):
                        horas_meta += 12
                elif indice < 5:
                    horas_meta += horas_dia_meta
                elif (
                    not turno.get('descanso')
                    and turno.get('inicio')
                    and turno.get('fin')
                ):
                    horas_meta += 12
                elif (
                    dia_cobertura == indice
                    and dia.isoformat() not in turnos
                ):
                    horas_meta += 12
        else:
            horas_meta = max(0, 6 - novedades) * horas_dia_meta
        empleados.append({
            'id': e.id,
            'nombre': e.nombre,
            'rol': e.rol.nombre,
            'franja': next(
                (turnos[d.isoformat()]['franja'] for d in dias
                 if d.isoformat() in turnos and turnos[d.isoformat()]['franja']),
                e.franja.nombre if e.franja else None,
            ),
            'horas_dia': e.rol.horas_por_dia,
            'horas_semana': horas_semana,
            'horas_meta': horas_meta,
            'turnos': turnos,
        })

    return JsonResponse({
        'lunes': lunes.isoformat(),
        'dias': [d.isoformat() for d in dias],
        'festivos': [
            {'fecha': dia.isoformat(), 'nombre': nombre}
            for dia, nombre in FESTIVOS_COLOMBIA.items()
            if dia in dias
        ],
        'empleados': empleados,
        'franjas': [
            {
                'id': franja.id,
                'rol': franja.rol.nombre,
                'nombre': franja.nombre,
                'hora_inicio': franja.hora_inicio.strftime('%H:%M'),
                'hora_fin': franja.hora_fin().strftime('%H:%M'),
                'duracion_horas': franja.horas_turno,
            }
            for franja in Franja.objects.select_related('rol').order_by(
                'rol__nombre', 'hora_inicio'
            )
        ],
        'distribucion_tecnicos': {
            'total': len(tecnicos_sin_franja),
            'configurada': configurada,
            'invalida': config_invalida,
            'franjas': [
                {
                    'id': franja.id,
                    'nombre': franja.nombre,
                    'hora_inicio': franja.hora_inicio.strftime('%H:%M'),
                    'cantidad': cupos.get(franja.id, 0),
                    'cantidad_minima': (
                        max(
                            0,
                            1 - Empleado.objects.filter(
                                activo=True, franja=franja
                            ).count(),
                        )
                        if franja.hora_inicio.strftime('%H:%M') == '16:00'
                        else 0
                    ),
                }
                for franja in franjas_tecnicos
            ],
        },
    })


@require_GET
def api_dashboard_descansos(request):
    empleados = list(
        Empleado.objects.filter(activo=True).filter(
            Q(rol__nombre__iexact='Tecnico')
            | Q(rol__nombre__iexact='Técnico')
            | Q(rol__nombre__iexact='Supervisor')
        ).select_related('rol').order_by('rol__nombre', 'nombre')
    )
    ids_empleados = [empleado.id for empleado in empleados]
    turnos = list(
        Turno.objects.filter(
            empleado_id__in=ids_empleados,
        ).order_by('fecha').values_list(
            'empleado_id', 'fecha', 'descanso', 'novedad', 'inicio', 'fin'
        )
    )
    fechas_por_empleado = {
        empleado_id: set() for empleado_id in ids_empleados
    }
    descansos = {empleado_id: set() for empleado_id in ids_empleados}
    trabajados = {empleado_id: set() for empleado_id in ids_empleados}
    for empleado_id, fecha, es_descanso, novedad, inicio, fin in turnos:
        fechas_por_empleado[empleado_id].add(fecha)
        if es_descanso:
            descansos[empleado_id].add(fecha)
        elif not novedad and inicio and fin:
            trabajados[empleado_id].add(fecha)

    fecha_inicio = min(
        (turno[1] for turno in turnos),
        default=None,
    )
    fecha_fin = max(
        (turno[1] for turno in turnos),
        default=None,
    )
    grupos = {}
    for empleado in empleados:
        dias_descanso = descansos[empleado.id]
        sabados = {fecha for fecha in dias_descanso if fecha.weekday() == 5}
        domingos = {fecha for fecha in dias_descanso if fecha.weekday() == 6}
        festivos_descanso = sorted(
            fecha.isoformat() for fecha in FESTIVOS_COLOMBIA
            if fecha in dias_descanso
        )
        festivos_trabajados = sorted(
            fecha.isoformat() for fecha in FESTIVOS_COLOMBIA
            if fecha in trabajados[empleado.id]
        )
        fines_de_semana_observados = {
            fecha for fecha in fechas_por_empleado[empleado.id]
            if fecha.weekday() == 5
            and fecha + timedelta(days=1) in fechas_por_empleado[empleado.id]
        }
        fila = {
            'id': empleado.id,
            'nombre': empleado.nombre,
            'total_descansos': len(dias_descanso),
            'sabados_descanso': len(sabados),
            'domingos_descanso': len(domingos),
            'festivos_descanso': festivos_descanso,
            'total_festivos_descanso': len(festivos_descanso),
            'festivos_trabajados': festivos_trabajados,
            'total_festivos_trabajados': len(festivos_trabajados),
            'dias_descanso_fin_semana': len(sabados) + len(domingos),
            'fines_semana_completos': sum(
                1 for sabado in fines_de_semana_observados
                if sabado in dias_descanso
                and sabado + timedelta(days=1) in dias_descanso
            ),
            'fines_semana_observados': len(fines_de_semana_observados),
        }
        grupos.setdefault(empleado.rol.nombre, []).append(fila)

    resumen = {}
    for rol, filas in grupos.items():
        cantidad = len(filas)
        resumen[rol] = {
            'personas': cantidad,
            'promedio_descansos_fin_semana': round(
                sum(fila['dias_descanso_fin_semana'] for fila in filas)
                / cantidad,
                1,
            ) if cantidad else 0,
            'promedio_fines_semana_completos': round(
                sum(fila['fines_semana_completos'] for fila in filas)
                / cantidad,
                1,
            ) if cantidad else 0,
            'promedio_festivos_descanso': round(
                sum(fila['total_festivos_descanso'] for fila in filas)
                / cantidad,
                1,
            ) if cantidad else 0,
            'promedio_festivos_trabajados': round(
                sum(fila['total_festivos_trabajados'] for fila in filas)
                / cantidad,
                1,
            ) if cantidad else 0,
        }

    return JsonResponse({
        'fecha_inicio': fecha_inicio.isoformat() if fecha_inicio else None,
        'fecha_fin': fecha_fin.isoformat() if fecha_fin else None,
        'grupos': grupos,
        'resumen': resumen,
    })


@require_GET
def api_acta_retribucion(request):
    fecha = _leer_fecha(request.GET.get('fecha'))
    if fecha is None:
        return JsonResponse(
            {'error': 'Fecha inválida. Usa el formato AAAA-MM-DD.'},
            status=400,
        )
    mes = fecha.replace(day=1)
    supervisores = list(
        Empleado.objects.filter(
            activo=True,
            rol__nombre__iexact='Supervisor',
        ).order_by('nombre', 'id')
    )
    asignacion = None
    if supervisores:
        asignacion = AsignacionActaRetribucion.objects.filter(
            mes=mes
        ).select_related('supervisor__rol').first()
        if asignacion is None:
            asignacion, _ = AsignacionActaRetribucion.objects.get_or_create(
                mes=mes,
                defaults={'supervisor': random.choice(supervisores)},
            )
        if not asignacion.supervisor.activo or (
            asignacion.supervisor.rol.nombre.casefold() != 'supervisor'
        ):
            asignacion.supervisor = random.choice(supervisores)
            asignacion.save(update_fields=['supervisor'])

    return JsonResponse({
        'mes': mes.strftime('%Y-%m'),
        'asignacion': (
            {
                'supervisor_id': asignacion.supervisor_id,
                'supervisor': asignacion.supervisor.nombre,
            }
            if asignacion else None
        ),
        'supervisores': [
            {'id': supervisor.id, 'nombre': supervisor.nombre}
            for supervisor in supervisores
        ],
    })


@require_POST
def api_acta_retribucion_reasignar(request):
    if not (request.user.is_authenticated and request.user.is_staff):
        return JsonResponse(
            {'error': 'Debes iniciar sesión como administrador en /admin/.'},
            status=403,
        )
    datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)
    fecha_texto = datos.get('fecha')
    fecha = _leer_fecha(fecha_texto) if isinstance(fecha_texto, str) else None
    supervisor_id = datos.get('supervisor_id')
    if (
        fecha is None
        or isinstance(supervisor_id, bool)
        or not isinstance(supervisor_id, int)
    ):
        return JsonResponse(
            {'error': 'Indica el mes y un supervisor válido.'},
            status=400,
        )
    supervisor = Empleado.objects.filter(
        pk=supervisor_id,
        activo=True,
        rol__nombre__iexact='Supervisor',
    ).first()
    if supervisor is None:
        return JsonResponse(
            {'error': 'El supervisor seleccionado no está activo o no existe.'},
            status=400,
        )

    mes = fecha.replace(day=1)
    asignacion, _ = AsignacionActaRetribucion.objects.update_or_create(
        mes=mes,
        defaults={'supervisor': supervisor},
    )
    return JsonResponse({
        'ok': True,
        'mes': mes.strftime('%Y-%m'),
        'asignacion': {
            'supervisor_id': asignacion.supervisor_id,
            'supervisor': asignacion.supervisor.nombre,
        },
    })


@require_GET
def api_exportar_semana_excel(request):
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
    except ImportError:
        return JsonResponse(
            {
                'error': (
                    'La exportación a Excel requiere openpyxl. Instala las '
                    'dependencias con «py -m pip install -r requirements.txt» '
                    'usando el mismo entorno de Python que ejecuta Django.'
                )
            },
            status=503,
        )

    fecha = _leer_fecha(request.GET.get('fecha'))
    if fecha is None:
        return JsonResponse(
            {'error': 'Fecha inválida. Usa el formato AAAA-MM-DD.'},
            status=400,
        )

    lunes = lunes_de(fecha)
    dias = [lunes + timedelta(days=indice) for indice in range(7)]
    empleados = Empleado.objects.filter(
        activo=True,
    ).filter(
        Q(rol__nombre__iexact='Tecnico')
        | Q(rol__nombre__iexact='Técnico')
        | Q(rol__nombre__iexact='Supervisor')
    ).select_related('rol', 'franja').order_by(
        'rol__nombre', 'franja__hora_inicio', 'nombre'
    )
    turnos = Turno.objects.filter(
        empleado__in=empleados,
        fecha__in=dias,
    ).select_related('franja').order_by('fecha')
    turnos_por_empleado = {}
    for turno in turnos:
        turnos_por_empleado.setdefault(turno.empleado_id, {})[
            turno.fecha
        ] = turno

    libro = Workbook()
    hoja = libro.active
    hoja.title = 'Horario semanal'
    hoja.sheet_view.showGridLines = False
    hoja.merge_cells('A1:J1')
    titulo = hoja['A1']
    titulo.value = f'Horario semanal · {lunes:%d/%m/%Y} – {(lunes + timedelta(days=6)):%d/%m/%Y}'
    titulo.font = Font(name='Arial', size=16, bold=True, color='FFFFFF')
    titulo.fill = PatternFill('solid', fgColor='1E3A8A')
    titulo.alignment = Alignment(vertical='center')
    hoja.row_dimensions[1].height = 30

    encabezados = ['Rol', 'Empleado', 'Franja']
    for dia in dias:
        nombre_dia = (
            'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'
        )[dia.weekday()]
        festivo = FESTIVOS_COLOMBIA.get(dia)
        encabezados.append(
            f'{nombre_dia} {dia:%d/%m}' + (f' · {festivo}' if festivo else '')
        )
    hoja.append([])
    hoja.append(encabezados)
    for celda in hoja[3]:
        celda.font = Font(bold=True, color='FFFFFF')
        celda.fill = PatternFill('solid', fgColor='334155')
        celda.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
    hoja.row_dimensions[3].height = 34

    colores_franja = {
        '06:00': 'FEF08A',
        '09:00': 'FEF08A',
        '12:00': 'FEF08A',
        '13:00': 'BBF7D0',
        '16:00': '60A5FA',
        '23:00': '111827',
    }
    colores_novedad = {
        'COMPENSATORIO': 'A7F3D0',
        'INCAPACIDAD': 'FECDD3',
        'VACACIONES': 'BAE6FD',
        'PERMISO': 'DDD6FE',
    }
    nombre_novedad = dict(Novedad.TIPOS)
    for empleado in empleados:
        turnos_empleado = turnos_por_empleado.get(empleado.id, {})
        franja = next(
            (
                turno.franja for turno in turnos_empleado.values()
                if turno.franja_id
            ),
            empleado.franja,
        )
        fila = [
            empleado.rol.nombre,
            empleado.nombre,
            franja.nombre if franja else 'Sin franja',
        ]
        celdas_turno = []
        for dia in dias:
            turno = turnos_empleado.get(dia)
            if turno is None:
                fila.append('')
                celdas_turno.append((None, None))
            elif turno.texto_personalizado:
                if turno.novedad:
                    color = colores_novedad.get(turno.novedad, 'E2E8F0')
                    es_turno = False
                    fila.append(turno.texto_personalizado)
                elif turno.descanso:
                    color, es_turno = 'FFFFFF', False
                    fila.append(turno.texto_personalizado)
                elif turno.inicio and turno.fin:
                    hora_inicio = turno.inicio.strftime('%H:%M')
                    hora_fin = turno.fin.strftime('%H:%M')
                    cruza = turno.fin < turno.inicio
                    valor = f'{hora_inicio}–{hora_fin}'
                    if cruza:
                        valor += ' (+1)'
                    if turno.remoto:
                        valor += ' (DS)'
                    fila.append(f'{valor}\n{turno.texto_personalizado}')
                    color = colores_franja.get(hora_inicio, 'F1F5F9')
                    if empleado.rol.nombre.strip().casefold() == 'supervisor':
                        if hora_inicio == '09:00':
                            color = 'FCA5A5'
                        elif hora_inicio == '12:00':
                            color = 'BBF7D0'
                    es_turno = True
                else:
                    color, es_turno = None, False
                    fila.append(turno.texto_personalizado)
                celdas_turno.append((color, es_turno))
            elif turno.novedad:
                fila.append(nombre_novedad.get(turno.novedad, turno.novedad))
                celdas_turno.append((colores_novedad.get(turno.novedad, 'E2E8F0'), False))
            elif turno.descanso:
                fila.append('Descanso')
                celdas_turno.append(('FFFFFF', False))
            elif turno.inicio and turno.fin:
                cruza = turno.fin < turno.inicio
                valor = f'{turno.inicio:%H:%M}–{turno.fin:%H:%M}'
                if cruza:
                    valor += ' (+1)'
                if turno.remoto:
                    valor += ' (DS)'
                hora_inicio = turno.inicio.strftime('%H:%M')
                color_franja = colores_franja.get(hora_inicio, 'F1F5F9')
                if empleado.rol.nombre.strip().casefold() == 'supervisor':
                    if hora_inicio == '09:00':
                        color_franja = 'FCA5A5'
                    elif hora_inicio == '12:00':
                        color_franja = 'BBF7D0'
                fila.append(valor)
                celdas_turno.append(
                    (color_franja, True)
                )
            else:
                fila.append('')
                celdas_turno.append((None, None))
        hoja.append(fila)
        fila_numero = hoja.max_row
        for indice, (color, es_turno) in enumerate(celdas_turno, start=4):
            celda = hoja.cell(fila_numero, indice)
            if color:
                celda.fill = PatternFill('solid', fgColor=color)
            celda.alignment = Alignment(horizontal='center', vertical='center')
            if es_turno:
                color_texto = 'FFFFFF' if color == '111827' else '0F172A'
                celda.font = Font(bold=True, color=color_texto)
        hoja.cell(fila_numero, 1).alignment = Alignment(vertical='center')
        hoja.cell(fila_numero, 2).alignment = Alignment(vertical='center')
        hoja.cell(fila_numero, 3).alignment = Alignment(vertical='center')
        hoja.row_dimensions[fila_numero].height = 24

    hoja.freeze_panes = 'D4'
    hoja.auto_filter.ref = f'A3:J{hoja.max_row}'
    for columna, ancho in {
        'A': 16, 'B': 30, 'C': 22, 'D': 20, 'E': 20,
        'F': 20, 'G': 20, 'H': 20, 'I': 20, 'J': 20,
    }.items():
        hoja.column_dimensions[columna].width = ancho

    salida = BytesIO()
    libro.save(salida)
    respuesta = HttpResponse(
        salida.getvalue(),
        content_type=(
            'application/vnd.openxmlformats-officedocument.'
            'spreadsheetml.sheet'
        ),
    )
    respuesta['Content-Disposition'] = (
        f'attachment; filename="horario-semana-{lunes.isoformat()}.xlsx"'
    )
    return respuesta


@require_GET
@solo_staff
def api_exportar_parte_diario(request):
    texto_fecha = request.GET.get('fecha')
    fecha = _leer_fecha(texto_fecha)
    if not texto_fecha or fecha is None:
        return JsonResponse(
            {'error': 'Indica una fecha válida con el formato AAAA-MM-DD.'},
            status=400,
        )

    turnos = list(
        Turno.objects.filter(
            fecha=fecha,
            empleado__activo=True,
        ).filter(
            Q(empleado__rol__nombre__iexact='Tecnico')
            | Q(empleado__rol__nombre__iexact='Técnico')
        ).select_related('empleado').order_by('empleado__nombre')
    )
    empleados = [
        turno.empleado
        for turno in turnos
        if horas_nocturnas(turno, fecha)
    ]
    sin_recurso = [
        empleado.nombre for empleado in empleados
        if not empleado.numero_recurso
    ]
    if sin_recurso:
        return JsonResponse(
            {
                'error': (
                    'Completa el No. Recurso de estos técnicos en '
                    '«Personal y horarios» antes de exportar: '
                    + ', '.join(sin_recurso)
                )
            },
            status=400,
        )

    numeros_recurso = [empleado.numero_recurso for empleado in empleados]
    if len(numeros_recurso) != len(set(numeros_recurso)):
        return JsonResponse(
            {
                'error': (
                    'Hay números de recurso repetidos entre los técnicos '
                    'incluidos en la exportación.'
                )
            },
            status=400,
        )

    contenido = crear_excel_diario(fecha, empleados, turnos)
    respuesta = HttpResponse(
        contenido,
        content_type=(
            'application/vnd.openxmlformats-officedocument.'
            'spreadsheetml.sheet'
        ),
    )
    respuesta['Content-Disposition'] = (
        f'attachment; filename="parte-trabajo-{fecha.isoformat()}.xlsx"'
    )
    return respuesta


@require_GET
@solo_staff
def api_exportar_partes_periodo(request):
    try:
        fecha_inicio, fecha_fin = rango_periodo_15_a_15(
            request.GET.get('periodo')
        )
    except ValueError as error:
        return JsonResponse({'error': str(error)}, status=400)

    filtro_empleados_periodo = (
        Q(activo=True)
        & (
            Q(fecha_ingreso__isnull=True)
            | Q(fecha_ingreso__lte=fecha_fin)
            | Q(turno__fecha__range=(fecha_inicio, fecha_fin))
        )
    )
    empleados = list(
        Empleado.objects.filter(
            Q(rol__nombre__iexact='Tecnico')
            | Q(rol__nombre__iexact='Técnico'),
            filtro_empleados_periodo,
        ).distinct().order_by('nombre')
    )
    if not empleados:
        return JsonResponse(
            {'error': 'No hay técnicos con datos del período para exportar.'},
            status=400,
        )

    sin_recurso = [
        empleado.nombre for empleado in empleados
        if not empleado.numero_recurso
    ]
    if sin_recurso:
        return JsonResponse(
            {
                'error': (
                    'Completa el No. Recurso de estos técnicos en '
                    '«Personal y horarios» antes de exportar: '
                    + ', '.join(sin_recurso)
                )
            },
            status=400,
        )
    numeros_recurso = [empleado.numero_recurso for empleado in empleados]
    if len(numeros_recurso) != len(set(numeros_recurso)):
        return JsonResponse(
            {
                'error': (
                    'Hay números de recurso repetidos entre los técnicos '
                    'incluidos en el período.'
                )
            },
            status=400,
        )

    turnos = list(
        Turno.objects.filter(
            empleado__in=empleados,
            fecha__range=(fecha_inicio, fecha_fin),
        ).select_related('empleado').order_by('fecha', 'empleado__nombre')
    )
    turnos_por_clave = {
        (turno.empleado_id, turno.fecha) for turno in turnos
    }
    dias_sin_turno = set()
    for empleado in empleados:
        for indice in range((fecha_fin - fecha_inicio).days + 1):
            fecha = fecha_inicio + timedelta(days=indice)
            if empleado.fecha_ingreso and fecha < empleado.fecha_ingreso:
                continue
            if (empleado.id, fecha) not in turnos_por_clave:
                dias_sin_turno.add(fecha)
    if dias_sin_turno:
        dias_faltantes = ', '.join(
            fecha.strftime('%d/%m/%Y')
            for fecha in sorted(dias_sin_turno)[:8]
        )
        return JsonResponse(
            {
                'error': (
                    'Faltan turnos generados para completar el período. '
                    f'Días sin datos: {dias_faltantes}'
                    + ('…' if len(dias_sin_turno) > 8 else '')
                )
            },
            status=400,
        )

    contenido = crear_zip_partes(
        fecha_inicio,
        fecha_fin,
        empleados,
        turnos,
    )
    respuesta = HttpResponse(contenido, content_type='application/zip')
    respuesta['Content-Disposition'] = (
        'attachment; filename='
        f'"partes-{fecha_inicio.isoformat()}-a-{fecha_fin.isoformat()}.zip"'
    )
    return respuesta


# ===============================================================
# PARTE 2: Herramientas de seguridad y guardado (Etapa 6)
# ===============================================================

def _leer_json(request):
    """Convierte el cuerpo de la petición en un diccionario. Devuelve None si es inválido."""
    try:
        datos = json.loads(request.body)
    except (ValueError, TypeError):
        return None
    return datos if isinstance(datos, dict) else None


def _guardar(request, modelo, campos, validar=None, datos=None):
    """Crea o edita un registro. Si viene 'id' edita, si no, crea."""
    if datos is None:
        datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)

    pk = datos.get('id')
    if pk:
        objeto = modelo.objects.filter(pk=pk).first()
        if objeto is None:
            return JsonResponse({'error': 'Ese registro ya no existe.'}, status=404)
    else:
        objeto = modelo()

    for campo in campos:
        if campo in datos:
            valor = datos[campo]
            if isinstance(valor, str):
                valor = valor.strip()
            setattr(objeto, campo, valor)

    try:
        objeto.full_clean()
    except ValidationError as error:
        return JsonResponse({'error': ' '.join(error.messages)}, status=400)

    if validar:
        mensaje = validar(objeto)
        if mensaje:
            return JsonResponse({'error': mensaje}, status=400)

    objeto.save()
    return JsonResponse({'ok': True, 'id': objeto.pk})


# ===============================================================
# PARTE 3: Administración de personal, franjas y roles (Etapa 6)
# ===============================================================

@staff_member_required
@ensure_csrf_cookie
def personal(request):
    return render(request, 'horarios/personal.html')


@require_GET
@solo_staff
def api_personal(request):
    roles = [
        {'id': r.id, 'nombre': r.nombre, 'horas_por_dia': r.horas_por_dia,
         'horas_semana': r.horas_semanales()}
        for r in Rol.objects.order_by('nombre')
    ]

    franjas = [
        {'id': f.id, 'rol_id': f.rol_id, 'rol': f.rol.nombre, 'nombre': f.nombre,
         'hora_inicio': f.hora_inicio.strftime('%H:%M'),
         'hora_fin': f.hora_fin().strftime('%H:%M'),
         'duracion_horas': f.duracion_horas,
         'minimo_personas': f.minimo_personas, 'activos': f.activos}
        for f in Franja.objects.select_related('rol').annotate(
            activos=Count('empleado', filter=Q(empleado__activo=True))
        )
    ]

    empleados = [
        {'id': e.id, 'nombre': e.nombre, 'rol_id': e.rol_id, 'rol': e.rol.nombre,
         'numero_recurso': e.numero_recurso if _es_tecnico(e.rol) else '',
         'fecha_ingreso': e.fecha_ingreso.isoformat() if e.fecha_ingreso else None,
         'franja_id': e.franja_id, 'franja': e.franja.nombre if e.franja else None,
         'preferencia_descanso': e.preferencia_descanso, 'activo': e.activo}
        for e in Empleado.objects.select_related('rol', 'franja').order_by(
            '-activo', 'rol__nombre', 'franja__hora_inicio', 'nombre'
        )
    ]

    novedades = [
        {'id': n.id, 'empleado_id': n.empleado_id, 'empleado': n.empleado.nombre,
         'tipo': n.tipo, 'tipo_texto': n.get_tipo_display(),
         'fecha_inicio': n.fecha_inicio.isoformat(),
         'fecha_fin': n.fecha_fin.isoformat(), 'nota': n.nota,
         'dias_habiles': n.dias_habiles}
        for n in Novedad.objects.select_related('empleado')[:200]
    ]
    tipos_novedad = [{'valor': v, 'texto': t} for v, t in Novedad.TIPOS]

    return JsonResponse({'roles': roles, 'franjas': franjas, 'empleados': empleados,
                         'novedades': novedades, 'tipos_novedad': tipos_novedad})


def _validar_rol(rol):
    if not 1 <= rol.horas_por_dia <= 12:
        return 'Las horas por día deben estar entre 1 y 12.'
    return None


@require_POST
@solo_staff
def api_empleado_guardar(request):
    datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)
    empleado_actual = None
    if 'id' in datos:
        if (
            not isinstance(datos['id'], int)
            or isinstance(datos['id'], bool)
        ):
            return JsonResponse(
                {'error': 'El identificador del empleado no es válido.'},
                status=400,
            )
        empleado_actual = Empleado.objects.filter(pk=datos['id']).first()
        if empleado_actual is None:
            return JsonResponse(
                {'error': 'Ese registro ya no existe.'},
                status=404,
            )
    rol = (
        Rol.objects.filter(pk=datos['rol_id']).first()
        if 'rol_id' in datos
        else empleado_actual.rol if empleado_actual else None
    )
    es_tecnico = _es_tecnico(rol)
    if es_tecnico and not datos.get('id') and not datos.get('fecha_ingreso'):
        return JsonResponse(
            {'error': 'La fecha de ingreso es obligatoria para crear un técnico.'},
            status=400,
        )
    if 'fecha_ingreso' in datos and datos['fecha_ingreso'] is not None:
        try:
            date.fromisoformat(datos['fecha_ingreso'])
        except (TypeError, ValueError):
            return JsonResponse(
                {'error': 'La fecha de ingreso no es válida. Usa AAAA-MM-DD.'},
                status=400,
            )
    numero_recurso = datos.get('numero_recurso')
    if numero_recurso is not None:
        if not isinstance(numero_recurso, str):
            return JsonResponse(
                {'error': 'El número de recurso debe ser texto.'},
                status=400,
            )
        if not es_tecnico and numero_recurso.strip():
            return JsonResponse(
                {'error': 'El número de recurso solo aplica a los técnicos.'},
                status=400,
            )
        numero_recurso = numero_recurso.strip()
        if len(numero_recurso) > 50:
            return JsonResponse(
                {'error': 'El número de recurso no puede superar 50 caracteres.'},
                status=400,
            )
        if numero_recurso:
            empleados_con_recurso = Empleado.objects.filter(
                numero_recurso=numero_recurso,
            )
            if datos.get('id'):
                empleados_con_recurso = empleados_con_recurso.exclude(
                    pk=datos['id']
                )
            if empleados_con_recurso.exists():
                return JsonResponse(
                    {
                        'error': (
                            'Ese número de recurso ya está asignado '
                            'a otro empleado.'
                        )
                    },
                    status=400,
                )
        datos['numero_recurso'] = numero_recurso
    if 'rol_id' in datos and not es_tecnico:
        datos['numero_recurso'] = ''
    return _guardar(
        request, Empleado,
        [
            'nombre', 'numero_recurso', 'rol_id', 'fecha_ingreso', 'franja_id',
            'preferencia_descanso', 'activo',
        ],
        datos=datos,
    )


@require_POST
@solo_staff
def api_rol_guardar(request):
    return _guardar(request, Rol, ['nombre', 'horas_por_dia'], validar=_validar_rol)


@require_POST
@solo_staff
def api_franja_guardar(request):
    return _guardar(
        request, Franja,
        ['rol_id', 'nombre', 'hora_inicio', 'duracion_horas', 'minimo_personas'],
    )


@require_POST
@solo_staff
def api_franja_eliminar(request):
    datos = _leer_json(request)
    if datos is None or not datos.get('id'):
        return JsonResponse({'error': 'Falta indicar qué franja eliminar.'}, status=400)

    franja = Franja.objects.filter(pk=datos['id']).first()
    if franja is None:
        return JsonResponse({'error': 'Esa franja ya no existe.'}, status=404)

    activos = franja.empleado_set.filter(activo=True).count()
    if activos:
        return JsonResponse({
            'error': f'No se puede eliminar: tiene {activos} empleado(s) activo(s). '
                     'Muévelos a otra franja primero.'
        }, status=400)

    franja.delete()
    return JsonResponse({'ok': True})


# ===============================================================
# PARTE 4: Generar turnos y edición manual (Etapa 7)
# ===============================================================

@require_POST
@solo_staff
def api_generar(request):
    fecha = _leer_fecha(request.POST.get('fecha'))
    if fecha is None:
        return JsonResponse({'error': 'Fecha inválida. Usa el formato AAAA-MM-DD.'}, status=400)

    descartar = request.POST.get('descartar') == '1'
    lunes = lunes_de(fecha)
    manuales = 0
    if not descartar:
        manuales = (Turno.objects
                    .filter(fecha__range=(lunes, lunes + timedelta(days=6)), manual=True)
                    .values('empleado').distinct().count())

    avisos = generar_semana(fecha, descartar_manuales=descartar)
    return JsonResponse({'ok': True, 'avisos': avisos, 'manuales': manuales})


@require_POST
@solo_staff
def api_distribucion_tecnicos_guardar(request):
    datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)

    fecha = _fecha_estricta(datos.get('fecha'))
    distribucion = datos.get('distribucion')
    if fecha is None or not isinstance(distribucion, list):
        return JsonResponse(
            {'error': 'Indica la semana y los cupos por franja.'},
            status=400,
        )

    lunes = lunes_de(fecha)
    franjas, tecnicos, _, _, _ = distribucion_tecnicos_semana(lunes)
    horas_requeridas = {'06:00', '13:00', '16:00', '23:00'}
    if not horas_requeridas.issubset({
        franja.hora_inicio.strftime('%H:%M') for franja in franjas
    }):
        return JsonResponse(
            {
                'error': (
                    'Se requieren las franjas técnicas base de 06:00, 13:00, '
                    '16:00 y 23:00.'
                )
            },
            status=400,
        )

    ids_validos = {franja.id for franja in franjas}
    cantidades = {}
    for item in distribucion:
        if not isinstance(item, dict):
            return JsonResponse({'error': 'La distribución contiene datos inválidos.'}, status=400)
        franja_id = item.get('franja_id')
        cantidad = item.get('cantidad')
        if (not isinstance(franja_id, int) or isinstance(franja_id, bool)
                or not isinstance(cantidad, int) or isinstance(cantidad, bool)
                or cantidad < 0 or cantidad > 32767
                or franja_id not in ids_validos or franja_id in cantidades):
            return JsonResponse(
                {'error': 'Cada franja debe tener un cupo válido y único.'},
                status=400,
            )
        cantidades[franja_id] = cantidad

    if set(cantidades) != ids_validos:
        return JsonResponse(
            {'error': 'Debes indicar un cupo para cada franja técnica.'},
            status=400,
        )
    if sum(cantidades.values()) != len(tecnicos):
        return JsonResponse(
            {
                'error': (
                    f'Los cupos deben sumar {len(tecnicos)}, que es el total de '
                    'técnicos activos sin franja.'
                ),
                'total_tecnicos': len(tecnicos),
                'suma_cupos': sum(cantidades.values()),
            },
            status=400,
        )
    franja_noche = next(
        franja for franja in franjas
        if franja.hora_inicio.strftime('%H:%M') == '16:00'
    )
    minimo_noche = max(
        0,
        1 - Empleado.objects.filter(activo=True, franja=franja_noche).count(),
    )
    if cantidades[franja_noche.id] < minimo_noche:
        return JsonResponse(
            {
                'error': (
                    f'Noche (16:00–23:00) necesita al menos '
                    f'{minimo_noche} técnico(s) adicional(es) sin franja para '
                    'mantener cobertura durante los descansos 6x1.'
                )
            },
            status=400,
        )

    with transaction.atomic():
        AsignacionSemanal.objects.filter(lunes=lunes).delete()
        AsignacionSemanal.objects.bulk_create([
            AsignacionSemanal(
                lunes=lunes,
                franja_id=franja_id,
                cantidad=cantidad,
            )
            for franja_id, cantidad in cantidades.items()
        ])

    return JsonResponse({
        'ok': True,
        'lunes': lunes.isoformat(),
        'total_tecnicos': len(tecnicos),
        'suma_cupos': sum(cantidades.values()),
    })


@require_POST
@solo_staff
def api_limpiar_semana(request):
    fecha = _fecha_estricta(request.POST.get('fecha'))
    if fecha is None:
        return JsonResponse(
            {'error': 'Fecha inválida. Usa el formato AAAA-MM-DD.'}, status=400
        )

    limpiados = _limpiar_turnos_semana(fecha)
    return JsonResponse({'ok': True, 'limpiados': limpiados})


@require_POST
@solo_staff
def api_supervisor_semana_limpiar(request):
    fecha = _fecha_estricta(request.POST.get('fecha'))
    empleado = _buscar_empleado(request.POST.get('empleado_id'))
    if fecha is None or empleado is None:
        return JsonResponse(
            {'error': 'Indica un supervisor activo y una fecha válida.'},
            status=400,
        )
    if not _es_supervisor(empleado):
        return JsonResponse(
            {'error': 'Esta acción solo está disponible para supervisores.'},
            status=400,
        )

    limpiados = _limpiar_turnos_semana(fecha, empleado=empleado)
    return JsonResponse({'ok': True, 'limpiados': limpiados})


def _limpiar_turnos_semana(fecha, empleado=None):
    lunes = lunes_de(fecha)
    turnos = Turno.objects.filter(
        fecha__range=(lunes, lunes + timedelta(days=6))
    )
    if empleado is not None:
        turnos = turnos.filter(empleado=empleado)
    return turnos.update(
        descanso=False,
        inicio=None,
        fin=None,
        remoto=False,
        manual=False,
        novedad='',
        texto_personalizado='',
        trabajar_sin_descanso_semanal=False,
    )


def _fecha_estricta(texto):
    """'2026-10-21' -> fecha. Sin valor o con formato inválido devuelve None."""
    try:
        return date.fromisoformat(texto)
    except (TypeError, ValueError):
        return None


@require_GET
@solo_staff
def api_fecha_fin_vacaciones(request):
    fecha_inicio = _fecha_estricta(request.GET.get('fecha_inicio'))
    try:
        dias_habiles = int(request.GET.get('dias_habiles', 15))
    except (TypeError, ValueError):
        return JsonResponse({'error': 'Indica una cantidad válida de días hábiles.'}, status=400)
    if fecha_inicio is None:
        return JsonResponse(
            {'error': 'Indica una fecha de inicio válida.'},
            status=400,
        )
    if dias_habiles < 1 or dias_habiles > 60:
        return JsonResponse(
            {'error': 'Los días hábiles deben estar entre 1 y 60.'},
            status=400,
        )
    return JsonResponse({
        'fecha_fin': fecha_fin_vacaciones(fecha_inicio, dias_habiles).isoformat(),
        'dias_habiles': dias_habiles,
    })


def _buscar_empleado(valor):
    try:
        return Empleado.objects.select_related('rol').filter(pk=int(valor), activo=True).first()
    except (TypeError, ValueError):
        return None


def _respuesta_cambio(operacion):
    """Ejecuta un cambio de turnos y traduce las excepciones a respuestas JSON."""
    try:
        operacion()
    except CoberturaInsuficiente as error:
        return JsonResponse({'error': str(error), 'problemas': error.problemas}, status=409)
    except CambioInvalido as error:
        return JsonResponse({'error': str(error)}, status=400)
    return JsonResponse({'ok': True})


@require_POST
@solo_staff
def api_turno_descanso(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if empleado is None or fecha is None:
        return JsonResponse({'error': 'Faltan datos: empleado o fecha.'}, status=400)
    return _respuesta_cambio(
        lambda: cambiar_descansos([(empleado, fecha)], forzar=bool(datos.get('forzar')))
    )


@require_POST
@solo_staff
def api_turno_descanso_agregar(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if empleado is None or fecha is None:
        return JsonResponse({'error': 'Faltan datos: empleado o fecha.'}, status=400)
    return _respuesta_cambio(
        lambda: agregar_descanso(
            empleado, fecha, forzar=bool(datos.get('forzar'))
        )
    )


@require_POST
@solo_staff
def api_turno_descanso_trabajar(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if empleado is None or fecha is None:
        return JsonResponse({'error': 'Faltan datos: empleado o fecha.'}, status=400)
    return _respuesta_cambio(
        lambda: convertir_descanso_en_trabajo(empleado, fecha)
    )


@require_POST
@solo_staff
def api_supervisor_descanso_trabajar(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if empleado is None or fecha is None:
        return JsonResponse({'error': 'Faltan datos: supervisor o fecha.'}, status=400)
    if not _es_supervisor(empleado):
        return JsonResponse(
            {'error': 'Esta acción solo está disponible para supervisores.'},
            status=400,
        )
    return _respuesta_cambio(
        lambda: convertir_descanso_en_trabajo(empleado, fecha)
    )


@require_POST
@solo_staff
def api_turno_intercambiar(request):
    datos = _leer_json(request) or {}
    a = _buscar_empleado(datos.get('empleado_id'))
    b = _buscar_empleado(datos.get('companero_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if a is None or b is None or fecha is None:
        return JsonResponse({'error': 'Faltan datos: empleados o fecha.'}, status=400)
    return _respuesta_cambio(
        lambda: intercambiar_descansos(a, b, fecha, forzar=bool(datos.get('forzar')))
    )


@require_POST
@solo_staff
def api_supervisor_fin_de_semana_intercambiar(request):
    datos = _leer_json(request) or {}
    a = _buscar_empleado(datos.get('empleado_id'))
    b = _buscar_empleado(datos.get('companero_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    if a is None or b is None or fecha is None:
        return JsonResponse(
            {'error': 'Faltan datos: supervisores o fecha.'}, status=400
        )
    return _respuesta_cambio(
        lambda: intercambiar_fin_de_semana_supervisores(a, b, fecha)
    )


@require_POST
@solo_staff
def api_supervisor_turnos_intercambiar(request):
    datos = _leer_json(request) or {}
    a = _buscar_empleado(datos.get('empleado_id'))
    b = _buscar_empleado(datos.get('companero_id'))
    fecha1 = _fecha_estricta(datos.get('fecha1'))
    fecha2 = _fecha_estricta(datos.get('fecha2'))
    if a is None or b is None or fecha1 is None or fecha2 is None:
        return JsonResponse(
            {'error': 'Faltan datos: supervisores o fechas.'}, status=400
        )
    return _respuesta_cambio(
        lambda: intercambiar_turnos_dos_fechas_supervisores(
            a, b, fecha1, fecha2
        )
    )


@require_POST
@solo_staff
def api_turno_horario(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    inicio_texto = datos.get('inicio')
    if empleado is None or fecha is None or not isinstance(inicio_texto, str):
        return JsonResponse({'error': 'Faltan datos: empleado, fecha u hora de inicio.'}, status=400)
    try:
        inicio = datetime.strptime(inicio_texto, '%H:%M').time()
    except ValueError:
        return JsonResponse(
            {'error': 'La hora de inicio no es válida. Usa el formato HH:MM.'},
            status=400,
        )
    return _respuesta_cambio(
        lambda: cambiar_horario(empleado, fecha, inicio)
    )


@require_POST
@solo_staff
def api_turno_texto(request):
    datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)

    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    texto = datos.get('texto')
    if empleado is None or fecha is None or not isinstance(texto, str):
        return JsonResponse(
            {'error': 'Faltan datos: empleado, fecha o texto.'}, status=400
        )
    texto = texto.strip()
    if len(texto) > 100:
        return JsonResponse(
            {'error': 'El texto no puede superar los 100 caracteres.'},
            status=400,
        )

    Turno.objects.update_or_create(
        empleado=empleado,
        fecha=fecha,
        defaults={'texto_personalizado': texto},
    )
    return JsonResponse({'ok': True, 'texto': texto})


@require_POST
@solo_staff
def api_franja_semanal(request):
    datos = _leer_json(request) or {}
    empleado = _buscar_empleado(datos.get('empleado_id'))
    fecha = _fecha_estricta(datos.get('fecha'))
    franja_id = datos.get('franja_id')
    if (
        empleado is None
        or fecha is None
        or not isinstance(franja_id, int)
        or isinstance(franja_id, bool)
    ):
        return JsonResponse(
            {'error': 'Faltan datos: empleado, fecha o franja.'}, status=400
        )
    return _respuesta_cambio(
        lambda: cambiar_franja_semanal(
            empleado,
            fecha,
            franja_id,
            forzar=bool(datos.get('forzar')),
        )
    )


@require_POST
@solo_staff
def api_novedad_guardar(request):
    datos = _leer_json(request)
    if datos is None:
        return JsonResponse({'error': 'Los datos enviados no son válidos.'}, status=400)

    pk = datos.get('id')
    if pk:
        novedad = Novedad.objects.filter(pk=pk).first()
        if novedad is None:
            return JsonResponse({'error': 'Esa novedad ya no existe.'}, status=404)
        inicio_viejo, fin_viejo = novedad.fecha_inicio, novedad.fecha_fin
    else:
        novedad = Novedad()
        inicio_viejo = fin_viejo = None

    for campo in ['empleado_id', 'tipo', 'fecha_inicio', 'fecha_fin', 'nota',
                  'dias_habiles']:
        if campo in datos:
            valor = datos[campo]
            if isinstance(valor, str):
                valor = valor.strip()
            setattr(novedad, campo, valor)

    if novedad.tipo == 'VACACIONES':
        fecha_inicio = novedad.fecha_inicio
        if isinstance(fecha_inicio, str):
            fecha_inicio = _fecha_estricta(fecha_inicio)
        if fecha_inicio is None:
            return JsonResponse(
                {'error': 'Para vacaciones, indica una fecha de inicio válida.'},
                status=400,
            )
        try:
            dias_habiles = int(datos.get('dias_habiles', 15))
        except (TypeError, ValueError):
            return JsonResponse(
                {'error': 'Indica una cantidad válida de días hábiles.'},
                status=400,
            )
        if dias_habiles < 1 or dias_habiles > 60:
            return JsonResponse(
                {'error': 'Los días hábiles deben estar entre 1 y 60.'},
                status=400,
            )
        novedad.fecha_fin = fecha_fin_vacaciones(fecha_inicio, dias_habiles)

    try:
        novedad.full_clean()
    except ValidationError as error:
        return JsonResponse({'error': ' '.join(error.messages)}, status=400)
    novedad.save()

    # Recalcular lo que ya estaba generado, tanto con las fechas nuevas como con las viejas
    inicio = min(d for d in (novedad.fecha_inicio, inicio_viejo) if d)
    fin = max(d for d in (novedad.fecha_fin, fin_viejo) if d)
    avisos, semanas = regenerar_rango(inicio, fin)
    return JsonResponse({'ok': True, 'avisos': avisos, 'semanas': semanas})


@require_POST
@solo_staff
def api_novedad_eliminar(request):
    datos = _leer_json(request)
    if datos is None or not datos.get('id'):
        return JsonResponse({'error': 'Falta indicar qué novedad eliminar.'}, status=400)

    novedad = Novedad.objects.filter(pk=datos['id']).first()
    if novedad is None:
        return JsonResponse({'error': 'Esa novedad ya no existe.'}, status=404)

    inicio, fin = novedad.fecha_inicio, novedad.fecha_fin
    novedad.delete()
    avisos, semanas = regenerar_rango(inicio, fin)
    return JsonResponse({'ok': True, 'avisos': avisos, 'semanas': semanas})