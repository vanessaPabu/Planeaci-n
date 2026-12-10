import * as XLSX from 'xlsx';
import { db, traerTodo } from './supabase.js';
import { cargarMontar } from './pedidos.js';

const num = (v) => Number(String(v ?? '').replace(',', '.'));
const clave = (fecha, centro, material) => `${fecha}|${centro}|${material}`;

// Datos de Planeación › A pedir: lo calculado, lo que pidieron los comerciales y la cantidad final guardada
export async function cargarAPedir({ proveedorCod }) {
  const datos = await cargarMontar({ proveedorCod, asesorCod: null });
  const fechas = [...new Set(datos.filas.map((f) => f.fecha_pedido))];

  let guardados = [];
  if (fechas.length) {
    guardados = await traerTodo(() =>
      db().from('pedidos_proveedor').select('*').eq('proveedor_cod', proveedorCod).in('fecha_pedido', fechas)
    );
  }
  const mapa = new Map(guardados.map((g) => [clave(g.fecha_pedido, g.centro, g.material), g]));

  const filas = datos.filas.map((f) => {
    const g = mapa.get(clave(f.fecha_pedido, f.centro, f.material)) || null;
    const adicional = f.pedidos.filter((p) => p.adicional).reduce((t, p) => t + Number(p.cantidad), 0);
    const enviado = Boolean(datos.envios[f.fecha_pedido]);
    // Después de "Ya lo pedí al proveedor": lo que se pidió queda fijo y lo nuevo va aparte como adicional
    const yaPedido = !enviado
      ? 0
      : g
        ? Number(g.cantidad_enviada ?? g.cantidad)
        : Math.max(0, f.total_pedido - adicional);
    const adicionalGuardado = enviado && g ? Math.max(0, Number(g.cantidad) - yaPedido) : 0;
    return {
      ...f,
      comerciales: f.total_pedido,
      comerciales_adicional: adicional,
      final_guardado: g ? Number(g.cantidad) : null,
      nota_final: g?.nota || '',
      // Si no se ha guardado nada, se propone lo que pidieron los comerciales
      final_propuesto: g ? Number(g.cantidad) : f.total_pedido,
      dia_enviado: enviado,
      ya_pedido: yaPedido,
      adicional_guardado: adicionalGuardado,
      adicional_enviado: g ? Math.min(Number(g.adicional_enviado || 0), adicionalGuardado) : 0
    };
  });

  return { ...datos, filas };
}

// Guarda la cantidad final de varios productos
// cambios: [{ fila, cantidad, nota, enviada, adicionalEnviado }]
//   cantidad = total (lo ya pedido + lo adicional)
//   enviada = lo que se le pidió al proveedor al marcar "Ya lo pedí" (null si aún no se ha pedido)
export async function guardarAPedir({ cambios, usuarioId }) {
  const registros = cambios.map(({ fila, cantidad, nota, enviada, adicionalEnviado }) => {
    const q = num(cantidad);
    const total = Number.isFinite(q) && q > 0 ? q : 0;
    const base = enviada !== undefined ? enviada : fila.dia_enviado ? fila.ya_pedido : null;
    return {
      proveedor_cod: fila.proveedor_cod,
      fecha_pedido: fila.fecha_pedido,
      centro: fila.centro,
      material: fila.material,
      cantidad: total,
      nota: nota ? String(nota).slice(0, 200) : fila.nota_final || null,
      usuario_id: usuarioId,
      updated_at: new Date().toISOString(),
      cantidad_enviada: base,
      adicional_enviado: base === null ? 0 : Math.min(Math.max(0, total - base), adicionalEnviado ?? fila.adicional_enviado ?? 0)
    };
  });
  if (!registros.length) return { guardados: 0 };
  const { error } = await db()
    .from('pedidos_proveedor')
    .upsert(registros, { onConflict: 'proveedor_cod,fecha_pedido,centro,material' });
  if (error) {
    if (/cantidad_enviada|adicional_enviado/i.test(error.message)) {
      throw new Error('Falta ejecutar el script 27_adicional_planeacion.sql en Supabase.');
    }
    if (/pedidos_proveedor/i.test(error.message)) {
      throw new Error('Falta ejecutar el script 13_a_pedir.sql en Supabase.');
    }
    throw new Error(error.message);
  }
  return { guardados: registros.length };
}

// Descarga el pedido de un día en Excel (solo productos con cantidad)
export function descargarExcel({ proveedorNombre, proveedorCod, fecha, lineas }) {
  const filas = lineas
    .filter((l) => l.cantidad > 0)
    .map((l) => ({
      Proveedor: proveedorNombre || proveedorCod,
      'Fecha de pedido': fecha,
      Centro: l.fila.centro,
      Código: l.fila.material,
      Producto: l.fila.texto || '',
      'Unidad de medida': l.fila.umb || '',
      Cantidad: l.cantidad,
      Nota: l.nota || ''
    }));
  if (!filas.length) throw new Error('No hay productos con cantidad para descargar.');
  const hoja = XLSX.utils.json_to_sheet(filas);
  hoja['!cols'] = [{ wch: 28 }, { wch: 14 }, { wch: 8 }, { wch: 14 }, { wch: 40 }, { wch: 10 }, { wch: 10 }, { wch: 30 }];
  const libro = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(libro, hoja, 'Pedido');
  const nombre = String(proveedorNombre || proveedorCod).replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
  XLSX.writeFile(libro, `Pedido ${nombre} ${fecha}.xlsx`);
}