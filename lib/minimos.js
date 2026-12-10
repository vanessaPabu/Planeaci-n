import { db, traerTodo } from './supabase.js';
import { hoyBogota } from './cargas.js';
import { ventanasPedido } from './calendario.js';
import { asegurarLineasPrincipales } from './proveedores.js';

const clave = (centro, material) => `${centro}|${material}`;

function sumarDias(fechaISO, dias) {
  const d = new Date(`${fechaISO}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// Redondeo según unidad: unidades enteras hacia arriba, kilos a 1 decimal
function redondear(n, umb) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const r = String(umb || '').toUpperCase() === 'KG' ? Math.ceil(n * 10 - 1e-9) / 10 : Math.ceil(n - 1e-9);
  return r === 0 ? 0 : r; // evita -0
}
const r2 = (n) => (n === null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

// ---------------------------------------------------------------------
// Cálculo del Planner (DDMRP), igual a las fórmulas de la hoja "Materiales"
// ---------------------------------------------------------------------
const promedio = (xs) => (xs.length ? xs.reduce((t, x) => t + x, 0) / xs.length : 0);
const desvMuestra = (xs) => {
  if (xs.length < 2) return null;
  const m = promedio(xs);
  return Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / (xs.length - 1));
};
const mround = (n, multiplo) => (multiplo > 0 ? Math.round(n / multiplo) * multiplo : n);

export function calcularDdmrp({ semanas, pg, mae, inventario, transito, ocAbierta, ltCalendario, frecCalendario, umb }) {
  const N = Number(pg.semanas_adu) || 13;
  const diasSemana = Number(pg.dias_venta_semana) || 6;
  const sem = (semanas || []).map(Number).slice(-N);
  while (sem.length < N) sem.unshift(0);

  const media = promedio(sem);
  const adu = Math.max(0, media) / diasSemana; // venta diaria
  const conVenta = sem.filter((x) => x > 0).length;
  const abc = conVenta >= 0.7 * N ? 'A' : conVenta >= 0.5 * N ? 'B' : conVenta >= 0.3 * N ? 'C' : conVenta >= 0.1 * N ? 'D' : 'Z';
  const ultimaSemana = sem[sem.length - 1] > 0 ? 'A' : 'Z';

  const moq = Number(mae?.moq) > 0 ? Number(mae.moq) : 1;
  // LT y frecuencia salen de los días de pedido del proveedor; si no tiene, del planner
  const lt = Number(ltCalendario) > 0 ? Number(ltCalendario) : Number(mae?.lead_time) > 0 ? Number(mae.lead_time) : 6;
  const frecuencia = Number(frecCalendario) > 0 ? Number(frecCalendario) : Number(mae?.frecuencia) > 0 ? Number(mae.frecuencia) : 7;
  const pctLt = lt < 20 ? 1 : lt >= 21 && lt < 100 ? 0.5 : 0.3;
  const desv = desvMuestra(sem);
  const cv = media > 0 && desv !== null ? desv / media : null;
  const variabilidad = cv === null ? 'Alta' : cv >= 0.5 ? 'Alta' : cv >= 0.25 ? 'Media' : 'Baja';
  const pctVar = variabilidad === 'Alta' ? 0.8 : variabilidad === 'Media' ? 0.5 : 0.3;
  const proteccion = Number(mae?.proteccion) > 0 ? Number(mae.proteccion) : 1;

  const zd = abc === 'Z' || abc === 'D';
  const zdc = zd || abc === 'C';
  const rojaBase = zd ? 0 : Math.round(adu * lt * pctLt);
  const rojaSegura = zd ? 0 : rojaBase * pctVar;
  const amarilla = zd ? 0 : adu * lt;
  const verde = zd ? 0 : Math.max(moq, frecuencia * adu);
  const topeRojo = zdc ? 0 : rojaBase + rojaSegura;
  const topeAmarillo = Math.ceil(zdc ? topeRojo : topeRojo + amarilla);
  const topeVerde = abc === 'C' || abc === 'B' ? topeAmarillo : (topeAmarillo + verde) * proteccion;

  const pedidoAdicional = 0;
  const invDisponible = zdc
    ? inventario + transito + ocAbierta - pedidoAdicional
    : inventario + transito + ocAbierta - adu - pedidoAdicional;

  let estadoBuffer =
    invDisponible < 0 ? 'Demanda >F+T'
      : invDisponible === 0 ? 'Agotado'
        : invDisponible <= topeRojo ? 'Rojo'
          : invDisponible <= topeAmarillo ? 'Amarillo'
            : invDisponible <= topeVerde ? 'OK'
              : 'Exceso';
  if (estadoBuffer === 'Agotado' && adu === 0) estadoBuffer = 'Bajo pedido';

  const sugeridoBruto = invDisponible < topeVerde ? mround(topeVerde - invDisponible, moq) : 0;
  const sugerido = Math.max(0, redondear(sugeridoBruto, umb) || 0);

  const diasMax = mae?.recibir_hasta_dias && mae?.corta_fecha_dias ? mae.recibir_hasta_dias - mae.corta_fecha_dias : null;
  const diasTopeVerde = adu > 0 ? topeVerde / adu : 0;
  const kg = Number(mae?.kg_umb) || 1;

  return {
    semanas: sem,
    adu: r2(adu),
    abc,
    ultima_semana: ultimaSemana,
    semanas_adu: N,
    moq,
    lt,
    frecuencia,
    pct_lt: pctLt,
    media: r2(media),
    desv: desv === null ? null : r2(desv),
    variabilidad,
    pct_var: pctVar,
    proteccion,
    zona_roja_base: r2(rojaBase),
    zona_roja_segura: r2(rojaSegura),
    zona_amarilla: r2(amarilla),
    zona_verde: r2(verde),
    tope_rojo: r2(topeRojo),
    tope_amarillo: r2(topeAmarillo),
    tope_verde: r2(topeVerde),
    inv_actual: r2(inventario),
    dias_inv_actual: adu > 0 ? r2(inventario / adu) : null,
    transito: r2(transito),
    oc_abierta: r2(ocAbierta),
    inv_disponible: r2(invDisponible),
    dias_inv_disponible: adu > 0 ? r2(invDisponible / adu) : null,
    estado_buffer: estadoBuffer,
    sugerido,
    kg_sugerido: r2(sugerido * kg),
    dias_tope_verde: r2(diasTopeVerde),
    dias_tope_amarillo: adu > 0 ? r2(topeAmarillo / adu) : 0,
    vida_util: mae?.vida_util_dias ?? null,
    recibir_hasta: mae?.recibir_hasta_dias ?? null,
    corta_fecha: mae?.corta_fecha_dias ?? null,
    dias_inv_maximos: diasMax,
    revisar_frecuencia: diasMax !== null && diasMax < diasTopeVerde - frecuencia,
    venta_semana: r2(adu * diasSemana),
    venta_mes: r2(adu * 25.2),
    exceso_faltante: r2(inventario - topeVerde),
    validacion_moq: moq > media * 1.5 ? 'cambiar moq' : 'ok'
  };
}

// ---------------------------------------------------------------------
// Cálculo (función pura: recibe los datos y devuelve una fila por producto)
// ---------------------------------------------------------------------
export function calcularFilas({
  pg,
  hoy,
  ventas,
  inventario,
  ocs,
  productos,
  paramsProducto,
  maestro = [],
  proveedores = [],
  calendario = [],
  lineas = [],
  productoLinea = [],
  vencidos = new Map(),
  ventasSemanas = new Map()
}) {
  const mapVentas = new Map(ventas.map((v) => [clave(v.centro, v.material), v]));
  const mapInv = new Map(inventario.map((i) => [clave(i.centro, i.material), i]));
  const mapProd = new Map(productos.map((p) => [p.material, p]));
  const mapParam = new Map(paramsProducto.map((p) => [clave(p.centro, p.material), p]));
  const mapMaestro = new Map(maestro.map((m) => [clave(m.centro, m.material), m]));
  const mapProv = new Map(proveedores.map((p) => [p.cod, p]));
  // Formas de pedido: la "General" de cada proveedor y las asignadas a productos
  const mapLinea = new Map(lineas.map((l) => [l.id, l]));
  const principalPorProv = new Map(lineas.filter((l) => l.principal).map((l) => [l.proveedor_cod, l]));
  const mapProdLinea = new Map(productoLinea.map((x) => [clave(x.centro, x.material), x.linea_id]));
  const calPorLinea = new Map();
  for (const c of calendario) {
    if (!calPorLinea.has(c.linea_id)) calPorLinea.set(c.linea_id, []);
    calPorLinea.get(c.linea_id).push(c);
  }
  // Nivel de servicio -> factor del colchón (de cada 100 veces, en cuántas no te quedas sin producto)
  const FACTOR = { 80: 0.84, 85: 1.04, 90: 1.28, 95: 1.65, 98: 2.05 };
  const factor = FACTOR[pg.nivel_servicio] ?? 1.28;
  const vidaUtilDe = (mae) => {
    if (pg.fuente_vida_util === 'ninguna') return null;
    if (pg.fuente_vida_util === 'bodega') return null; // pendiente: conexión con la base de bodega
    return mae?.recibir_hasta_dias && mae?.corta_fecha_dias
      ? Math.max(1, mae.recibir_hasta_dias - mae.corta_fecha_dias)
      : null;
  };
  const mapOc = new Map();
  for (const o of ocs) {
    const k = clave(o.centro, o.material);
    if (!mapOc.has(k)) mapOc.set(k, []);
    mapOc.get(k).push(o);
  }

  const claves = new Set([...mapInv.keys(), ...mapVentas.keys(), ...mapOc.keys()]);
  const filas = [];

  for (const k of claves) {
    const [centro, material] = k.split('|');
    const v = mapVentas.get(k);
    const inv = mapInv.get(k);
    const prod = mapProd.get(material) || {};
    const par = mapParam.get(k) || {};
    const umb = inv?.umb || prod.umb || null;

    // Promedios
    const ventaSem = Number(v?.venta_semanas || 0);
    const ventaMes = Number(v?.venta_meses || 0);
    const diasSem = Number(v?.dias_ventana_semanas || 0);
    const diasMes = Number(v?.dias_ventana_meses || 0);
    const vdSemanal = diasSem > 0 ? ventaSem / diasSem : 0;
    const vdMensual = diasMes > 0 ? ventaMes / diasMes : 0;
    const promSemanal = vdSemanal * 7;
    const promMensual = vdMensual * 30;
    // Qué tanto varía la venta de un día a otro (los días sin venta cuentan como 0)
    const desv = (sumaCuadrados, dias, media) =>
      dias > 0 ? Math.sqrt(Math.max(0, Number(sumaCuadrados || 0) / dias - media * media)) : 0;
    const desvSemanal = desv(v?.cuadrados_semanas, diasSem, vdSemanal);
    const desvMensual = desv(v?.cuadrados_meses, diasMes, vdMensual);

    // Maestro y proveedor (si no hay maestro, el proveedor de la última OC)
    const mae = mapMaestro.get(k) || mapMaestro.get(clave('*', material)) || null;
    const ocsProd = mapOc.get(k) || [];
    const ocReciente = [...ocsProd].sort((a, b) => String(b.fecha_documento).localeCompare(String(a.fecha_documento)))[0];
    const provCod = mae?.proveedor_cod || ocReciente?.proveedor_cod || null;
    const prov = provCod ? mapProv.get(provCod) : null;
    const provNombre = prov?.nombre || mae?.proveedor_nombre || ocReciente?.proveedor_nombre || null;
    const idLineaAsignada = mapProdLinea.get(k) ?? mapProdLinea.get(clave('*', material));
    const lineaAsignada = idLineaAsignada ? mapLinea.get(idLineaAsignada) : null;
    const linea =
      lineaAsignada && lineaAsignada.proveedor_cod === provCod ? lineaAsignada : principalPorProv.get(provCod) || null;

    // Parámetros: producto > proveedor > general
    // Valores heredados: forma de pedido > proveedor > general
    const herFrecuencia = linea?.base_promedio || prov?.base_promedio || pg.frecuencia_defecto;
    const herSeguridad = linea?.dias_seguridad ?? prov?.dias_seguridad ?? pg.dias_seguridad;
    const frecuencia = par.frecuencia || herFrecuencia;
    const diasSeguridad = par.dias_seguridad ?? herSeguridad; // días EXTRA (opcional)
    const extraManual = par.dias_extra_maximo ?? linea?.dias_extra_maximo ?? prov?.dias_extra_maximo ?? null;

    // Ventana de pedidos según el calendario de su forma de pedido
    const ventana = ventanasPedido(calPorLinea.get(linea?.id), hoy, par.dias_entrega ?? null);
    const prox = ventana?.proximo || null;
    const diasEntrega = prox?.dias_entrega ?? par.dias_entrega ?? pg.dias_entrega;
    const origenEntrega = par.dias_entrega != null ? 'producto' : prox ? 'calendario' : 'general';
    // Días hasta que llega lo que se pide en el próximo pedido / en el pedido siguiente
    const diasHastaLlegada = prox ? prox.llegada : diasEntrega;
    const diasHastaSiguiente = ventana
      ? ventana.siguiente.llegada
      : diasHastaLlegada + (frecuencia === 'mensual' ? pg.dias_extra_mensual : pg.dias_extra_semanal);
    const diasExtra = extraManual ?? Math.max(0, diasHastaSiguiente - diasHastaLlegada);
    const vidaUtilMaestro = vidaUtilDe(mae);
    const diasMaxInv = par.dias_max_inventario ?? vidaUtilMaestro ?? null;
    const bajoPedido = Boolean(prov?.bajo_pedido) || /mto/i.test(String(mae?.mts_mto || ''));

    // Venta diaria y variación que se usan según el promedio (semanal o mensual)
    const ventaDiaria = frecuencia === 'mensual' ? vdMensual : vdSemanal;
    const desviacion = frecuencia === 'mensual' ? desvMensual : desvSemanal;

    // Colchón automático: cubre los días de venta alta mientras llega el pedido
    //   colchón = factor × variación diaria × raíz(días hasta que llega) + días extra de seguridad
    const colchonVariacion = factor * desviacion * Math.sqrt(Math.max(1, diasHastaLlegada));
    const colchonExtra = ventaDiaria * diasSeguridad;
    const colchon = colchonVariacion + colchonExtra;

    // Mínimo: aguantar hasta que llegue lo que pido en el próximo pedido
    const minimoCalc = ventaDiaria * diasHastaLlegada + colchon;
    // Máximo: aguantar hasta que llegue el pedido siguiente (o mínimo + días extra si se puso a mano)
    let maximoCalc =
      extraManual != null ? minimoCalc + ventaDiaria * extraManual : ventaDiaria * diasHastaSiguiente + colchon;
    maximoCalc = Math.max(maximoCalc, minimoCalc);
    let topeVidaUtil = null;
    let limitadoVidaUtil = false;
    if (diasMaxInv && ventaDiaria > 0) {
      topeVidaUtil = ventaDiaria * diasMaxInv;
      if (maximoCalc > topeVidaUtil) {
        maximoCalc = Math.max(minimoCalc, topeVidaUtil);
        limitadoVidaUtil = true;
      }
    }
    let minimo = redondear(minimoCalc, umb);
    let maximo = redondear(maximoCalc, umb);

    // Inventario y lo que viene
    // Lo vencido no cuenta como inventario disponible
    const vencido = Math.min(Number(inv?.libre || 0), vencidos.get(k) || 0);
    const fisico = Number(inv?.libre || 0) - vencido;
    const transito = Number(inv?.transito || 0);
    const calidad = Number(inv?.calidad || 0);
    let ocAlDia = 0;
    let ocAtrasada = 0;
    const detalleOc = [];
    for (const o of ocsProd) {
      const cant = Number(o.por_entregar || 0);
      const llegada = o.fecha_documento ? sumarDias(o.fecha_documento, diasEntrega) : null;
      const limite = llegada ? sumarDias(llegada, pg.tolerancia_oc_dias) : null;
      const atrasada = limite ? hoy > limite : false;
      if (atrasada) ocAtrasada += cant;
      else ocAlDia += cant;
      detalleOc.push({
        documento: o.documento,
        proveedor: o.proveedor_nombre,
        cantidad: cant,
        fecha_documento: o.fecha_documento,
        llegada_esperada: llegada,
        atrasada
      });
    }
    const enCamino = transito + ocAlDia;

    // ---------- Cálculo del Planner (DDMRP) ----------
    const ddmrp = calcularDdmrp({
      semanas: ventasSemanas.get(k) || null,
      pg,
      mae,
      inventario: fisico,
      transito,
      ocAbierta: ocAlDia + ocAtrasada,
      ltCalendario: prox ? prox.llegada - prox.en_dias : null,
      frecCalendario: ventana ? Math.max(1, ventana.siguiente.en_dias - ventana.proximo.en_dias) : null,
      umb
    });
    minimo = ddmrp.tope_amarillo;
    maximo = ddmrp.tope_verde;

    // Resultado
    // Estado según el buffer del planner
    const ESTADO = { 'Bajo pedido': 'sin_venta', Agotado: 'sin_inventario', 'Demanda >F+T': 'sin_inventario', Rojo: 'falta', Amarillo: 'falta', OK: 'bien', Exceso: 'pasada' };
    const estado = ddmrp.adu <= 0 && ddmrp.estado_buffer !== 'Exceso' ? 'sin_venta' : ESTADO[ddmrp.estado_buffer] || 'bien';
    const faltaFisico = Math.max(0, (minimo || 0) - fisico);
    const faltaConCamino = Math.max(0, (minimo || 0) - fisico - enCamino);
    const exceso = maximo ? Math.max(0, fisico - maximo) : fisico > 0 && ddmrp.adu <= 0 ? fisico : 0;

    filas.push({
      centro,
      nombre_centro: inv?.nombre_centro || null,
      material,
      texto: inv?.texto || mae?.texto || prod.texto || null,
      umb,
      almacenamiento: mae?.almacenamiento || prod.almacenamiento || null,
      proveedor_cod: provCod,
      proveedor_nombre: provNombre,
      proximo_pedido: prox,
      fecha_pedido: prox ? sumarDias(hoy, prox.en_dias) : null,
      fecha_llegada: prox ? sumarDias(hoy, prox.llegada) : null,
      forma_pedido: linea?.nombre || null,
      dia_pedido: mae?.dia_pedido || null,
      categoria: mae?.categoria || null,
      linea_producto: mae?.linea || null,
      marca: mae?.marca || null,
      recibo: mae?.recibo || null,
      bajo_pedido: bajoPedido,
      sin_vida_util: bajoPedido && !diasMaxInv,
      frecuencia,
      origen_dias_entrega: origenEntrega,
      // Lo que usaría si el producto no tuviera parámetros propios
      heredado: {
        frecuencia: herFrecuencia,
        dias_entrega: ventanasPedido(calPorLinea.get(linea?.id), hoy)?.proximo.dias_entrega ?? pg.dias_entrega,
        dias_seguridad: herSeguridad,
        dias_extra_maximo: linea?.dias_extra_maximo ?? prov?.dias_extra_maximo ?? null,
        dias_max_inventario: vidaUtilMaestro
      },
      prom_semanal: r2(promSemanal),
      prom_mensual: r2(promMensual),
      venta_diaria: r2(ddmrp.adu),
      dias_entrega: diasEntrega,
      dias_seguridad: diasSeguridad,
      dias_hasta_llegada: diasHastaLlegada,
      dias_hasta_siguiente: diasHastaSiguiente,
      siguiente_pedido: ventana?.siguiente || null,
      desviacion: r2(desviacion),
      colchon: redondear(colchon, umb),
      colchon_variacion: r2(colchonVariacion),
      colchon_extra: r2(colchonExtra),
      nivel_servicio: pg.nivel_servicio ?? 90,
      extra_manual: extraManual,
      dias_extra_maximo: diasExtra,
      dias_max_inventario: diasMaxInv,
      tope_vida_util: diasMaxInv && ddmrp.adu > 0 ? r2(ddmrp.adu * diasMaxInv) : null,
      limitado_vida_util: limitadoVidaUtil,
      minimo,
      maximo,
      inventario: fisico,
      vencido,
      transito,
      calidad,
      oc_al_dia: ocAlDia,
      oc_atrasada: ocAtrasada,
      en_camino: enCamino,
      detalle_oc: detalleOc,
      falta_fisico: redondear(faltaFisico, umb),
      falta_con_camino: redondear(faltaConCamino, umb),
      exceso: redondear(exceso, umb),
      // Lo que hay que pedir en total: si con lo que tengo + lo que viene no llego al mínimo, pido hasta el máximo
      necesidad: ddmrp.sugerido,
      ddmrp,
      dias_inventario: ddmrp.adu > 0 ? r2(fisico / ddmrp.adu) : null,
      ultima_venta: v?.ultima_venta || null,
      estado,
      // Datos para la vista analista
      venta_semanas: ventaSem,
      venta_meses: ventaMes,
      dias_ventana_semanas: diasSem,
      dias_ventana_meses: diasMes,
      parametro_propio: Boolean(mapParam.get(k)),
      param_producto: mapParam.get(k)
        ? {
            frecuencia: par.frecuencia ?? null,
            dias_entrega: par.dias_entrega ?? null,
            dias_seguridad: par.dias_seguridad ?? null,
            dias_extra_maximo: par.dias_extra_maximo ?? null,
            dias_max_inventario: par.dias_max_inventario ?? null
          }
        : null
    });
  }

  const orden = { sin_inventario: 0, falta: 1, pasada: 2, bien: 3, sin_venta: 4 };
  filas.sort(
    (a, b) =>
      orden[a.estado] - orden[b.estado] ||
      (b.falta_fisico || 0) - (a.falta_fisico || 0) ||
      (b.exceso || 0) - (a.exceso || 0) ||
      String(a.texto).localeCompare(String(b.texto))
  );
  return filas;
}

// ---------------------------------------------------------------------
// Lectura de Supabase
// ---------------------------------------------------------------------
export async function leerParametrosGenerales() {
  const { data, error } = await db().from('parametros_generales').select('*').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('Faltan los parámetros generales: corre sql/02_minimos.sql en Supabase.');
  return data;
}

// El cálculo completo es pesado: se guarda 3 minutos y se borra apenas cambia algo (ver tiempoReal.js)
let cache = null;
const CACHE_MS = 3 * 60 * 1000;
export function invalidarMinimos() {
  cache = null;
}

export async function obtenerMinimos(opciones = {}) {
  if (opciones.centro || opciones.proveedor) return calcularTodo(opciones);
  if (cache && Date.now() - cache.t < CACHE_MS) return cache.promesa;
  const promesa = calcularTodo(opciones);
  cache = { t: Date.now(), promesa };
  promesa.catch(() => {
    cache = null;
  });
  return promesa;
}

async function calcularTodo({ centro, proveedor } = {}) {
  const pg = await leerParametrosGenerales();
  const hoy = hoyBogota();

  const [ventas, inventario, ocs, productos, paramsProducto, maestro, proveedores, calendario, lineasBD, productoLinea] =
    await Promise.all([
    traerTodo(() =>
      db().rpc('fn_ventas_promedios', { p_semanas: pg.semanas_promedio, p_meses: pg.meses_promedio })
    ),
    traerTodo(() => db().from('v_inventario_actual').select('*')),
    traerTodo(() => db().from('v_oc_detalle_actual').select('*')),
    traerTodo(() => db().from('productos').select('*')),
    traerTodo(() => db().from('parametros_producto').select('*')),
    traerTodo(() => db().from('maestro_productos').select('*')),
    traerTodo(() => db().from('proveedores').select('*')),
    traerTodo(() => db().from('proveedor_calendario').select('*')),
    traerTodo(() => db().from('proveedor_lineas').select('*')),
    traerTodo(() => db().from('producto_linea').select('*'))
  ]);
  // Solo planeación/administrador pueden crear las formas "General" que falten; los demás usan las que hay
  const lineas = await asegurarLineasPrincipales(proveedores, lineasBD).catch(() => lineasBD);
  const [ventasAsesor, asesores] = await Promise.all([
    traerTodo(() => db().rpc('fn_ventas_por_asesor', { p_semanas: pg.semanas_promedio })),
    traerTodo(() => db().from('asesores').select('cod, nombre'))
  ]);

  // nombre del centro viene del inventario (por almacén); tomamos uno por centro
  const nombresCentro = {};
  const { data: nombres } = await db()
    .from('inventario')
    .select('centro, nombre_centro')
    .not('nombre_centro', 'is', null)
    .limit(1000);
  for (const n of nombres || []) nombresCentro[n.centro] = n.nombre_centro;

  // Lotes vencidos que siguen en inventario (si el script 15 no se ha corrido, se ignora)
  const vencidos = new Map();
  try {
    const { data: lotes } = await db().rpc('fn_lotes', { p_dias: 120 });
    for (const l of lotes || []) {
      if (l.dias < 0 && Number(l.queda) > 0 && l.centro) {
        const k = clave(l.centro, l.material);
        vencidos.set(k, (vencidos.get(k) || 0) + Number(l.queda));
      }
    }
  } catch {
    // sin datos de lotes
  }

  // Venta por semana (para el cálculo del planner)
  const ventasSemanas = new Map();
  try {
    const sem = await traerTodo(() => db().rpc('fn_ventas_semanales', { p_semanas: Number(pg.semanas_adu) || 13 }));
    for (const x of sem) ventasSemanas.set(clave(x.centro, x.material), x.semanas);
  } catch (e) {
    if (/fn_ventas_semanales/i.test(e.message)) throw new Error('Falta ejecutar el script 17_ddmrp.sql en Supabase.');
    throw e;
  }

  let filas = calcularFilas({
    ventasSemanas,
    vencidos,
    pg,
    hoy,
    ventas,
    inventario,
    ocs,
    productos,
    paramsProducto,
    maestro,
    proveedores,
    calendario,
    lineas,
    productoLinea
  });
  for (const f of filas) f.nombre_centro = f.nombre_centro || nombresCentro[f.centro] || null;

  // Quién vende cada producto (venta semanal promedio por asesor)
  const nombreAsesor = new Map(asesores.map((a) => [a.cod, a.nombre]));
  const porProducto = new Map();
  for (const va of ventasAsesor) {
    const k = clave(va.centro, va.material);
    if (!porProducto.has(k)) porProducto.set(k, []);
    const dias = Number(va.dias_ventana) || 1;
    porProducto.get(k).push({
      asesor_cod: va.asesor_cod || '',
      nombre: va.asesor_cod ? nombreAsesor.get(va.asesor_cod) || null : null,
      venta_semanal: Math.round((Number(va.venta) / dias) * 7 * 100) / 100,
      clientes: va.clientes
    });
  }
  for (const f of filas) {
    const lista = (porProducto.get(clave(f.centro, f.material)) || []).sort((a, b) => b.venta_semanal - a.venta_semanal);
    const total = lista.reduce((t, a) => t + a.venta_semanal, 0);
    f.por_asesor = lista.map((a) => ({ ...a, participacion: total > 0 ? Math.round((a.venta_semanal / total) * 100) : 0 }));
  }

  const centros = [...new Set(filas.map((f) => f.centro))]
    .sort()
    .map((c) => ({ centro: c, nombre: nombresCentro[c] || null }));
  if (centro) filas = filas.filter((f) => f.centro === centro);

  // Proveedores presentes (para el filtro)
  const provMap = new Map();
  for (const f of filas) {
    const cod = f.proveedor_cod || '';
    if (!provMap.has(cod)) provMap.set(cod, { cod, nombre: f.proveedor_nombre || (cod ? cod : 'Sin proveedor') });
  }
  const listaProveedores = [...provMap.values()].sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
  if (proveedor !== null && proveedor !== undefined && proveedor !== 'todos') {
    filas = filas.filter((f) => (f.proveedor_cod || '') === proveedor);
  }

  const resumen = { falta: 0, sin_inventario: 0, pasada: 0, bien: 0, sin_venta: 0 };
  for (const f of filas) resumen[f.estado] += 1;

  return {
    hoy,
    fechaCorteVentas: ventas[0]?.fecha_corte || null,
    fechaInventario: inventario[0]?.fecha || null,
    parametros: pg,
    centros,
    proveedores: listaProveedores,
    resumen,
    filas
  };
}

// ---------------------------------------------------------------------
// Guardar parámetros
// ---------------------------------------------------------------------
const CAMPOS_GENERALES = [
  'semanas_promedio',
  'meses_promedio',
  'frecuencia_defecto',
  'dias_entrega',
  'dias_seguridad',
  'dias_extra_semanal',
  'dias_extra_mensual',
  'tolerancia_oc_dias',
  'fuente_vida_util',
  'modo_carga',
  'nivel_servicio'
, 'semanas_adu', 'dias_venta_semana', 'hora_recibo'];

function entero(valor, campo, { min = 0, max = 3650, nulo = false } = {}) {
  if ((valor === null || valor === '' || valor === undefined) && nulo) return null;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < min || n > max) {
    const err = new Error(`"${campo}" debe ser un número entero entre ${min} y ${max}.`);
    err.status = 400;
    throw err;
  }
  return n;
}

function opcion(valor, permitidos, nombre) {
  if (!permitidos.includes(valor)) {
    const err = new Error(`"${nombre}" no es válido.`);
    err.status = 400;
    throw err;
  }
  return valor;
}

function frecuenciaValida(valor, { nulo = false } = {}) {
  if ((valor === null || valor === '' || valor === undefined) && nulo) return null;
  if (valor !== 'semanal' && valor !== 'mensual') {
    const err = new Error('La frecuencia debe ser "semanal" o "mensual".');
    err.status = 400;
    throw err;
  }
  return valor;
}

// "16:00" o vacío
function horaOpcional(v) {
  const t = String(v ?? '').trim();
  if (!t) return null;
  if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) throw Object.assign(new Error('La hora no es válida.'), { status: 400 });
  return t;
}

export async function guardarParametrosGenerales(body) {
  const datos = {};
  for (const c of CAMPOS_GENERALES) {
    if (body[c] === undefined) continue;
    if (c === 'frecuencia_defecto') datos[c] = frecuenciaValida(body[c]);
    else if (c === 'fuente_vida_util') datos[c] = opcion(body[c], ['maestro', 'bodega', 'ninguna'], 'Fuente de vida útil');
    else if (c === 'modo_carga') datos[c] = opcion(body[c], ['manual', 'automatico'], 'Modo de carga');
    else if (c === 'nivel_servicio') datos[c] = Number(opcion(Number(body[c]), [80, 85, 90, 95, 98], 'Nivel de servicio'));
    else if (c === 'semanas_promedio') datos[c] = entero(body[c], 'Semanas para el promedio', { min: 1, max: 52 });
    else if (c === 'meses_promedio') datos[c] = entero(body[c], 'Meses para el promedio', { min: 1, max: 24 });
    else if (c === 'semanas_adu') datos[c] = entero(body[c], 'Semanas para el promedio de venta', { min: 2, max: 52 });
    else if (c === 'dias_venta_semana') datos[c] = entero(body[c], 'Días de venta por semana', { min: 1, max: 7 });
    else if (c === 'hora_recibo') datos[c] = horaOpcional(body[c]);
    else datos[c] = entero(body[c], c);
  }
  datos.updated_at = new Date().toISOString();
  const { data, error } = await db().from('parametros_generales').update(datos).eq('id', 1).select().single();
  if (error) {
    if (/hora_recibo/i.test(error.message)) throw new Error('Falta ejecutar el script 24_hora_recibo_avisos.sql en Supabase.');
    throw new Error(error.message);
  }
  return data;
}

export async function guardarParametrosProducto(body) {
  const centro = String(body.centro || '').trim();
  const material = String(body.material || '').trim();
  if (!centro || !material) {
    const err = new Error('Falta centro o material.');
    err.status = 400;
    throw err;
  }
  const datos = {
    centro,
    material,
    frecuencia: frecuenciaValida(body.frecuencia, { nulo: true }),
    dias_entrega: entero(body.dias_entrega, 'Días de entrega', { nulo: true }),
    dias_seguridad: entero(body.dias_seguridad, 'Días de seguridad', { nulo: true }),
    dias_extra_maximo: entero(body.dias_extra_maximo, 'Días extra del máximo', { nulo: true }),
    dias_max_inventario: entero(body.dias_max_inventario, 'Días máximos en inventario', { min: 1, nulo: true }),
    updated_at: new Date().toISOString()
  };

  const todoVacio = ['frecuencia', 'dias_entrega', 'dias_seguridad', 'dias_extra_maximo', 'dias_max_inventario'].every(
    (c) => datos[c] === null
  );
  if (todoVacio) {
    // Sin valores propios: vuelve a usar los generales
    const { error } = await db().from('parametros_producto').delete().match({ centro, material });
    if (error) throw new Error(error.message);
    return { centro, material, eliminado: true };
  }

  const { data, error } = await db()
    .from('parametros_producto')
    .upsert(datos, { onConflict: 'centro,material' })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return data;
}