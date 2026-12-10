import { db, traerTodo } from './supabase.js';
import { obtenerMinimos } from './minimos.js';
import { cargarSeguimiento } from './seguimiento.js';
import { cargarLotes } from './vencimientos.js';

const sumarDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const ROJO = ['Rojo', 'Agotado', 'Demanda >F+T'];

// Datos del inicio (tablero). planeacion = vista de planeación; si no, la del comercial (asesorCod)
export async function cargarTablero({ planeacion, asesorCod }) {
  const datos = await obtenerMinimos({});
  const hoy = datos.hoy;
  const hace3 = sumarDias(hoy, -2);
  const en3 = sumarDias(hoy, 3);

  const [provs, envios, mios, seg, lotes] = await Promise.all([
    traerTodo(() => db().from('proveedores').select('cod, nombre, visible_comercial')),
    db().from('pedidos_envio').select('proveedor_cod').eq('fecha_pedido', hoy).then((r) => r.data || []),
    asesorCod
      ? db().from('pedidos_comercial').select('proveedor_cod').eq('fecha_pedido', hoy).eq('asesor_cod', asesorCod).then((r) => r.data || [])
      : Promise.resolve([]),
    planeacion || asesorCod ? cargarSeguimiento({ asesorCod: planeacion ? null : asesorCod }).catch(() => ({ filas: [] })) : Promise.resolve({ filas: [] }),
    cargarLotes().catch(() => [])
  ]);
  const enviados = new Set(envios.map((e) => e.proveedor_cod));
  const yaMontados = new Set(mios.map((e) => e.proveedor_cod));
  const nombreProv = new Map(provs.map((p) => [p.cod, p.nombre || p.cod]));
  const visible = new Set(provs.filter((p) => p.visible_comercial).map((p) => p.cod));

  // Proveedores que se piden hoy
  const porProv = new Map();
  for (const f of datos.filas) {
    if (!f.proveedor_cod || f.fecha_pedido !== hoy) continue;
    if (!planeacion && !visible.has(f.proveedor_cod)) continue;
    const r = porProv.get(f.proveedor_cod) || { cod: f.proveedor_cod, nombre: nombreProv.get(f.proveedor_cod) || f.proveedor_cod, productos: 0, para_pedir: 0, rojo: 0 };
    r.productos += 1;
    if (f.necesidad > 0) r.para_pedir += 1;
    if (ROJO.includes(f.ddmrp?.estado_buffer)) r.rojo += 1;
    porProv.set(f.proveedor_cod, r);
  }
  const pedirHoy = [...porProv.values()]
    .map((p) => ({ ...p, enviado: enviados.has(p.cod), montado: yaMontados.has(p.cod) }))
    .sort((a, b) => Number(a.enviado) - Number(b.enviado) || b.rojo - a.rojo || a.nombre.localeCompare(b.nombre));

  // Llegadas
  const filasSeg = (seg.filas || []).filter((f) => planeacion || f.mio);
  const llegaHoy = filasSeg.filter((f) => ['pendiente', 'no_ha_llegado'].includes(f.estado) && f.fecha_llegada === hoy);
  const porLlegar = filasSeg.filter((f) => f.estado === 'pendiente' && f.fecha_llegada && f.fecha_llegada > hoy && f.fecha_llegada <= en3);
  const llego = filasSeg.filter((f) => f.llego > 0 && (f.fechas_ingreso || []).some((d) => d >= hace3));
  const noLlego = filasSeg.filter(
    (f) => f.estado === 'atrasado' || (f.estado === 'no_ha_llegado' && f.fecha_llegada && f.fecha_llegada < hoy) || f.estado === 'incompleto'
  );

  // Inventario
  const conVenta = datos.filas.filter((f) => (f.ddmrp?.adu || 0) > 0);
  const corto = conVenta
    .filter((f) => ROJO.includes(f.ddmrp.estado_buffer))
    .sort((a, b) => (a.ddmrp.dias_inv_disponible ?? -1) - (b.ddmrp.dias_inv_disponible ?? -1));
  const amarillo = conVenta.filter((f) => f.ddmrp.estado_buffer === 'Amarillo');
  const exceso = conVenta.filter((f) => f.ddmrp.estado_buffer === 'Exceso').sort((a, b) => (b.dias_inventario || 0) - (a.dias_inventario || 0));
  const sinRotacion = datos.filas
    .filter((f) => (f.ddmrp?.adu || 0) === 0 && f.inventario > 0)
    .sort((a, b) => b.inventario - a.inventario);

  // Vencimientos (el comercial: los que tiene a su cargo)
  const lotesMios = planeacion
    ? lotes
    : lotes.filter((l) => (l.responsables || []).some((r) => r.asesor_cod === asesorCod && Number(r.cantidad) > 0));
  const porVencer = lotesMios.filter((l) => l.dias >= 0 && l.dias <= 5).sort((a, b) => a.dias - b.dias);
  const vencidos = lotesMios.filter((l) => l.dias < 0);

  return {
    hoy,
    fechaInventario: datos.fechaInventario,
    fechaCorteVentas: datos.fechaCorteVentas,
    pedirHoy,
    llegaHoy,
    porLlegar,
    llego,
    noLlego,
    corto,
    amarillo,
    exceso,
    sinRotacion,
    porVencer,
    vencidos,
    totalProductos: datos.filas.length
  };
}

// Tendencias semana a semana en cantidades: salidas (venta), pedido, entradas (llegadas) e inventario (script 25)
export async function cargarTendencia({ semanas = 12, materiales = null }) {
  const { data, error } = await db().rpc('fn_tablero_tendencia', { p_semanas: semanas, p_materiales: materiales });
  if (error) {
    if (/fn_tablero_tendencia/i.test(error.message)) throw new Error('Falta ejecutar el script 25_tendencias.sql en Supabase.');
    throw new Error(error.message);
  }
  const n = (x) => (x === null || x === undefined ? null : Number(x));
  return {
    hoy: data?.hoy,
    semanas: (data?.semanas || []).map((s) => ({
      semana: s.s,
      venta: n(s.venta),
      pedido: n(s.pedido),
      llegada: n(s.llegada),
      inventario: n(s.inventario)
    })),
    productos: (data?.productos || []).map((p) => ({
      material: String(p.material),
      venta: n(p.venta),
      pedido: n(p.pedido),
      llegada: n(p.llegada)
    }))
  };
}