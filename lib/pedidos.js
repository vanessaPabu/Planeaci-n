import { db, traerTodo } from './supabase.js';
import { obtenerMinimos } from './minimos.js';

const num = (v) => Number(String(v ?? '').replace(',', '.'));

// Reparte la necesidad total de un producto entre los asesores según cuánto vende cada uno
function sugeridoAsesor(fila, asesorCod) {
  if (!asesorCod || !fila.necesidad) return 0;
  const a = (fila.por_asesor || []).find((x) => x.asesor_cod === asesorCod);
  if (!a || !a.participacion) return 0;
  const n = (fila.necesidad * a.participacion) / 100;
  return String(fila.umb || '').toUpperCase() === 'KG' ? Math.ceil(n * 10) / 10 : Math.ceil(n);
}

// Datos de la pantalla Montar para un proveedor
//   asesorCod: el del comercial (vacío = vista de planeación con todos)
export async function cargarMontar({ proveedorCod, asesorCod }) {
  const datos = await obtenerMinimos({});
  // Todo se pide en el pedido de hoy: el comercial y planeación ven el mismo pedido
  const filas = datos.filas.filter((f) => (f.proveedor_cod || '') === proveedorCod).map((f) => ({ ...f, fecha_pedido: datos.hoy }));
  const fechas = [...new Set(filas.map((f) => f.fecha_pedido))];

  let pedidos = [];
  let envios = [];
  if (fechas.length) {
    [pedidos, envios] = await Promise.all([
      traerTodo(() => {
        let q = db()
          .from('pedidos_comercial')
          .select('*')
          .eq('proveedor_cod', proveedorCod)
          .in('fecha_pedido', fechas)
          .order('id');
        if (asesorCod) q = q.eq('asesor_cod', asesorCod);
        return q;
      }),
      traerTodo(() => db().from('pedidos_envio').select('*').eq('proveedor_cod', proveedorCod).in('fecha_pedido', fechas))
    ]);
  }

  const { data: asesores } = await db().from('asesores').select('cod, nombre').order('nombre');
  const nombreAsesor = new Map((asesores || []).map((a) => [a.cod, a.nombre]));
  const envioPorFecha = Object.fromEntries(envios.map((e) => [e.fecha_pedido, e]));

  const clave = (fecha, centro, material) => `${fecha}|${centro}|${material}`;
  const porProducto = new Map();
  for (const p of pedidos) {
    const k = clave(p.fecha_pedido, p.centro, p.material);
    if (!porProducto.has(k)) porProducto.set(k, []);
    porProducto.get(k).push(p);
  }

  const resultado = filas.map((f) => {
    const lista = porProducto.get(clave(f.fecha_pedido, f.centro, f.material)) || [];
    const mios = asesorCod ? lista.filter((p) => p.asesor_cod === asesorCod) : [];
    const miVenta = asesorCod ? (f.por_asesor || []).find((a) => a.asesor_cod === asesorCod) : null;
    const pendiente = mios.find((p) => !p.enviado) || null;
    return {
      ...f,
      pedidos: lista,
      total_pedido: lista.reduce((t, p) => t + Number(p.cantidad), 0),
      pendientes_sin_enviar: lista.filter((p) => !p.enviado).length,
      envio: envioPorFecha[f.fecha_pedido] || null,
      mi_pendiente: pendiente,
      mi_enviado: mios.filter((p) => p.enviado).reduce((t, p) => t + Number(p.cantidad), 0),
      mi_total: mios.reduce((t, p) => t + Number(p.cantidad), 0),
      mi_venta_semanal: miVenta?.venta_semanal ?? 0,
      mi_participacion: miVenta?.participacion ?? 0,
      mi_sugerido: sugeridoAsesor(f, asesorCod)
    };
  });

  // "Tu pedido": todas las filas del comercial, con los datos del producto
  const filaPorClave = new Map(resultado.map((f) => [clave(f.fecha_pedido, f.centro, f.material), f]));
  const misPedidos = asesorCod
    ? pedidos
        .filter((p) => p.asesor_cod === asesorCod)
        .map((p) => ({ ...p, fila: filaPorClave.get(clave(p.fecha_pedido, p.centro, p.material)) || null }))
    : [];

  // Asesores que aparecen (columnas de la vista de planeación)
  const codigos = new Set();
  for (const f of resultado) for (const p of f.pedidos) codigos.add(p.asesor_cod);
  const columnas = [...codigos].sort().map((cod) => ({ cod, nombre: nombreAsesor.get(cod) || cod }));

  return {
    hoy: datos.hoy,
    fechaCorteVentas: datos.fechaCorteVentas,
    filas: resultado,
    misPedidos,
    envios: envioPorFecha,
    asesores: columnas
  };
}

// Agrega cantidades al pedido del comercial.
//   Si ya tiene una línea pendiente (sin enviar) de ese producto, se le suma.
//   Si ese día ya se envió, la base lo guarda como ADICIONAL y avisa a planeación.
// agregados: [{ fila, cantidad, nota }]
export async function agregarAlPedido({ agregados, asesorCod, usuarioId }) {
  if (!asesorCod) throw new Error('Tu usuario no tiene código de comercial. Pídele al administrador que lo agregue.');
  let n = 0;
  for (const { fila, cantidad, nota } of agregados) {
    const q = num(cantidad);
    if (!Number.isFinite(q) || q <= 0) continue;
    const pendiente = fila.mi_pendiente;
    if (pendiente) {
      const { error } = await db()
        .from('pedidos_comercial')
        .update({
          cantidad: Number(pendiente.cantidad) + q,
          nota: nota ? String(nota).slice(0, 200) : pendiente.nota,
          updated_at: new Date().toISOString()
        })
        .eq('id', pendiente.id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await db()
        .from('pedidos_comercial')
        .insert({
          fecha_pedido: fila.fecha_pedido,
          proveedor_cod: fila.proveedor_cod,
          centro: fila.centro,
          material: fila.material,
          asesor_cod: asesorCod,
          usuario_id: usuarioId,
          cantidad: q,
          sugerido: fila.mi_sugerido,
          nota: nota ? String(nota).slice(0, 200) : null
        });
      if (error) throw new Error(error.message);
    }
    n += 1;
  }
  return { agregados: n };
}

// Cambiar una línea de "Tu pedido" (solo si no se ha enviado). Cantidad 0 o vacía = quitar.
export async function editarMiPedido({ id, cantidad, nota }) {
  const q = num(cantidad);
  if (!cantidad || !Number.isFinite(q) || q <= 0) return quitarMiPedido(id);
  const { data, error } = await db()
    .from('pedidos_comercial')
    .update({ cantidad: q, nota: nota ? String(nota).slice(0, 200) : null, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('enviado', false)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('Ese pedido ya se envió al proveedor y no se puede cambiar.');
}

export async function quitarMiPedido(id) {
  const { data, error } = await db().from('pedidos_comercial').delete().eq('id', id).eq('enviado', false).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('Ese pedido ya se envió al proveedor y no se puede quitar.');
}

// Planeación: "Ya lo pedí al proveedor" -> bloquea todo lo pendiente de ese día
export async function marcarEnviado({ proveedorCod, fechaPedido, fechaLlegada, usuarioId }) {
  const { error: e1 } = await db()
    .from('pedidos_envio')
    .upsert(
      {
        proveedor_cod: proveedorCod,
        fecha_pedido: fechaPedido,
        fecha_llegada: fechaLlegada || null,
        enviado_por: usuarioId,
        enviado_at: new Date().toISOString()
      },
      { onConflict: 'proveedor_cod,fecha_pedido', ignoreDuplicates: true }
    );
  if (e1) {
    if (/fecha_llegada/i.test(e1.message)) throw new Error('Falta ejecutar el script 14_llegadas.sql en Supabase.');
    throw new Error(e1.message);
  }
  const { data, error: e2 } = await db()
    .from('pedidos_comercial')
    .update({ enviado: true, enviado_at: new Date().toISOString() })
    .eq('proveedor_cod', proveedorCod)
    .eq('fecha_pedido', fechaPedido)
    .eq('enviado', false)
    .select('id');
  if (e2) throw new Error(e2.message);
  return { lineas: data?.length || 0 };
}

// Asesores (para que planeación vea la pantalla como un comercial)
export async function listarAsesores() {
  // Usuarios comerciales + asesores que vienen en las ventas (si falta el script 20, solo los de ventas)
  const r = await db().rpc('fn_comerciales');
  if (!r.error) return (r.data || []).sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
  const { data, error } = await db().from('asesores').select('cod, nombre').order('nombre');
  if (error) throw new Error(error.message);
  return data || [];
}

// Planeación: borrar una línea de pedido completa (pedidos de prueba o equivocados), aunque ya se haya enviado
export async function eliminarLineaPedido({ proveedorCod, fechaPedido, centro, material }) {
  const filtro = (q) => q.eq('proveedor_cod', proveedorCod).eq('fecha_pedido', fechaPedido).eq('centro', centro).eq('material', material);
  const { error: e1 } = await filtro(db().from('pedidos_comercial').delete());
  if (e1) throw new Error(e1.message);
  const { error: e2 } = await filtro(db().from('pedidos_proveedor').delete());
  if (e2) throw new Error(e2.message);
}

// Borra registros del Recibidor (llegadas) que no tienen pedido en la app, ej. datos de prueba
export async function eliminarLlegadas(ids) {
  if (!ids?.length) return;
  const { data, error } = await db().from('llegadas').delete().in('id', ids).select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('No se borró nada: tu rol necesita el permiso «Editar datos» para eliminar llegadas.');
}

// Nombres de productos (para el historial)
export async function nombresProductos(materiales) {
  if (!materiales.length) return [];
  const { data, error } = await db().from('productos').select('material, texto').in('material', materiales.slice(0, 200));
  if (error) throw new Error(error.message);
  return data || [];
}