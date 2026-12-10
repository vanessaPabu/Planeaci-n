import * as XLSX from 'xlsx';
import { db, traerTodo } from './supabase.js';
import { transformar, ESQUEMAS, normalizar } from './parsers.js';

const LOTE = 1000;

// Fecha de hoy en Colombia (YYYY-MM-DD)
export function hoyBogota() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
}

// Lee la primera hoja del Excel/CSV como filas (arreglos). datos = ArrayBuffer del archivo
export function leerArchivo(datos) {
  const libro = XLSX.read(datos, { type: 'array', cellDates: false });
  const hoja = libro.Sheets[libro.SheetNames[0]];
  return XLSX.utils.sheet_to_json(hoja, { header: 1, raw: true, defval: null });
}

// Nombres de las hojas (sin leer los datos)
function hojasDelArchivo(datos) {
  try {
    return XLSX.read(datos, { type: 'array', bookSheets: true }).SheetNames || [];
  } catch {
    return [];
  }
}

// Lee solo las hojas pedidas: { nombre: filas }
function leerHojas(datos, nombres) {
  const libro = XLSX.read(datos, { type: 'array', cellDates: false, sheets: nombres, dense: true });
  const salida = {};
  for (const n of nombres) {
    if (libro.Sheets[n]) salida[n] = XLSX.utils.sheet_to_json(libro.Sheets[n], { header: 1, raw: true, defval: null });
  }
  return salida;
}

// Centros de trabajo que se cargan (Inventario y mínimos › parámetros generales). Por defecto 1200.
async function centrosDeTrabajo() {
  try {
    const { data } = await db().from('parametros_generales').select('centros').limit(1);
    const txt = data?.[0]?.centros ?? '1200';
    const lista = String(txt).split(/[,;\s]+/).map((c) => c.trim()).filter(Boolean);
    return lista.length ? lista : null;
  } catch {
    return ['1200'];
  }
}

// ---------- Calendario desde el planner (DIA PEDIDO / RECIBO) ----------
const DIAS = { lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6, domingo: 7 };
const diasDe = (texto) =>
  normalizar(texto)
    .split(/\s+/)
    .map((p) => DIAS[p])
    .filter(Boolean);

// "LUNES" + "JUEVES ( SIGUIENTE SEMANA )" -> [{ dia_pedido: 1, dias_entrega: 10 }]
// "LUNES-VIERNES" + "MIERCOLES - LUNES" -> lunes llega miércoles, viernes llega lunes
// "DIARIO" -> lunes a sábado, llega al día siguiente
export function calendarioDesdePlanner(diaPedido, recibo, leadTime) {
  const p = normalizar(diaPedido);
  if (!p) return [];
  const r = normalizar(recibo);
  if (p.includes('diario')) {
    const entrega = r && !r.includes('diario') ? null : 1;
    return [1, 2, 3, 4, 5, 6].map((d) => ({ dia_pedido: d, dias_entrega: entrega ?? (leadTime || 1) }));
  }
  const pedidos = diasDe(diaPedido);
  const recibos = diasDe(recibo);
  const otraSemana = /siguiente semana|2da semana|segunda semana/.test(r) ? 7 : 0;
  return pedidos.map((d, i) => {
    const rec = recibos[i] ?? recibos[0];
    let entrega;
    if (rec) entrega = ((rec - d + 7) % 7 || 7) + otraSemana;
    else entrega = leadTime || 1;
    return { dia_pedido: d, dias_entrega: entrega };
  });
}

// Arma el calendario de cada proveedor que todavía no tiene (no toca lo que ya se configuró a mano).
// La combinación más común (día de pedido + recibo) queda como forma de pedido "General";
// las demás quedan como otras formas de pedido con sus productos asignados (ej. Alpina sábado y Alpina lunes-viernes).
async function calendarioAutomatico(registros) {
  const porProv = new Map(); // cod -> Map(combo -> [registros])
  for (const r of registros) {
    if (!r.dia_pedido) continue;
    const k = `${String(r.dia_pedido).trim().toUpperCase()}|${String(r.recibo || '').trim().toUpperCase()}|${r.lead_time || ''}`;
    const m = porProv.get(r.proveedor_cod) || new Map();
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
    porProv.set(r.proveedor_cod, m);
  }
  if (!porProv.size) return 0;

  const cods = [...porProv.keys()];
  const lineas = await traerTodo(() => db().from('proveedor_lineas').select('*').in('proveedor_cod', cods));
  const lineasConCal = new Set(
    lineas.length
      ? (await traerTodo(() => db().from('proveedor_calendario').select('linea_id').in('linea_id', lineas.map((l) => l.id)))).map((c) => c.linea_id)
      : []
  );

  let configurados = 0;
  for (const [cod, combos] of porProv) {
    const general = lineas.find((l) => l.proveedor_cod === cod && l.principal);
    if (general && lineasConCal.has(general.id)) continue; // ya tiene calendario: no se toca
    configurados += 1;

    const ordenados = [...combos.entries()].sort((a, b) => b[1].length - a[1].length);
    for (let i = 0; i < ordenados.length; i++) {
      const [k, prods] = ordenados[i];
      const [dia, recibo, lt] = k.split('|');
      const nombre = i === 0 ? 'General' : `${dia}${recibo ? ` → ${recibo}` : ''}`.slice(0, 80);
      const { data: linea, error } = await db()
        .from('proveedor_lineas')
        .upsert({ proveedor_cod: cod, nombre, principal: i === 0 }, { onConflict: 'proveedor_cod,nombre' })
        .select()
        .single();
      if (error) throw new Error(`proveedor_lineas: ${error.message}`);

      const dias = new Map();
      for (const c of calendarioDesdePlanner(dia, recibo, Number(lt) || null)) dias.set(c.dia_pedido, c);
      if (dias.size) {
        await insertarPorLotes(
          'proveedor_calendario',
          [...dias.values()].map((c) => ({ linea_id: linea.id, dia_pedido: c.dia_pedido, dias_entrega: c.dias_entrega, adicional: false })),
          { onConflict: 'linea_id,dia_pedido', ignoreDuplicates: true }
        );
      }
      if (i > 0) {
        await insertarPorLotes(
          'producto_linea',
          prods.map((r) => ({ centro: r.centro, material: r.material, linea_id: linea.id })),
          { onConflict: 'centro,material', ignoreDuplicates: true }
        );
      }
    }
  }
  return configurados;
}

// Planner completo: Materiales (maestro) + Inv (inventario) + me2n (órdenes de compra) en un solo archivo
export async function procesarArchivo({ tipo, buffer, nombreArchivo, fechaDatos }) {
  const hojas = tipo === 'maestro' ? hojasDelArchivo(buffer) : [];
  if (!hojas.includes('Materiales')) return procesarCarga({ tipo, buffer, nombreArchivo, fechaDatos });

  const quiero = ['Materiales', 'Inv', 'me2n'].filter((h) => hojas.includes(h));
  const libro = leerHojas(buffer, quiero);
  const partes = [];
  const maestro = await procesarCarga({ tipo: 'maestro', filas: libro.Materiales, nombreArchivo: `${nombreArchivo} · Materiales`, fechaDatos });
  partes.push(`Maestro: ${maestro.filas} productos${maestro.calendarios ? ` (${maestro.calendarios} proveedores con calendario nuevo)` : ''}`);
  if (libro.Inv) {
    const inv = await procesarCarga({ tipo: 'inventario', filas: libro.Inv, nombreArchivo: `${nombreArchivo} · Inv`, fechaDatos });
    partes.push(`Inventario: ${inv.filas} filas`);
  }
  if (libro.me2n) {
    const oc = await procesarCarga({ tipo: 'oc', filas: libro.me2n, nombreArchivo: `${nombreArchivo} · me2n`, fechaDatos });
    partes.push(`Órdenes de compra: ${oc.filas} filas`);
  }
  return { ...maestro, resumen: partes };
}

async function insertarPorLotes(tabla, filas, opciones, onAvance) {
  for (let i = 0; i < filas.length; i += LOTE) {
    const lote = filas.slice(i, i + LOTE);
    const consulta = opciones?.onConflict
      ? db().from(tabla).upsert(lote, opciones)
      : db().from(tabla).insert(lote);
    let { error } = await consulta;
    if (error && /timeout|fetch|network|503|502|504/i.test(error.message)) {
      // Un reintento por si se cortó la conexión
      await new Promise((r) => setTimeout(r, 1500));
      ({ error } = await (opciones?.onConflict ? db().from(tabla).upsert(lote, opciones) : db().from(tabla).insert(lote)));
    }
    if (error) throw new Error(`${tabla}: ${error.message}`);
    onAvance?.(Math.min(filas.length, i + LOTE), filas.length);
  }
}

// ---------------------------------------------------------------------
// Ventas grandes (cientos de MB): se leen en segundo plano y se suben por partes, con avance.
// onProgreso({ fase, avance (0 a 1), filas })
// ---------------------------------------------------------------------
export function leerVentasGrandes(archivo, centros, onProgreso) {
  return new Promise((resolver, rechazar) => {
    const w = new Worker(new URL('./lectorVentas.worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => {
      const d = e.data;
      if (d.tipo === 'progreso') onProgreso?.(d);
      else {
        w.terminate();
        if (d.tipo === 'listo') resolver(d.resultado);
        else rechazar(new Error(d.mensaje));
      }
    };
    w.onerror = (e) => {
      w.terminate();
      rechazar(new Error(e.message || 'No se pudo leer el archivo.'));
    };
    w.postMessage({ archivo, centros });
  });
}

export async function subirVentasGrandes({ archivo, onProgreso }) {
  const centros = await centrosDeTrabajo();
  const r = await leerVentasGrandes(archivo, centros, onProgreso);
  const { registros } = r;
  if (!registros.length) {
    throw new Error(
      r.deOtrosCentros && centros ? `El archivo no tiene filas del centro ${centros.join(', ')}.` : 'El archivo no tiene filas con datos.'
    );
  }
  let desde = registros[0].fecha;
  let hasta = desde;
  for (const x of registros) {
    if (x.fecha < desde) desde = x.fecha;
    if (x.fecha > hasta) hasta = x.fecha;
  }

  const { data: carga, error: errCarga } = await db()
    .from('cargas')
    .insert({ tipo: 'ventas', archivo: archivo.name, fecha_datos: null, fecha_desde: desde, fecha_hasta: hasta, estado: 'procesando' })
    .select()
    .single();
  if (errCarga) throw new Error(`cargas: ${errCarga.message}`);

  try {
    onProgreso?.({ fase: 'preparando', avance: 0, filas: registros.length });
    await guardarCatalogo('asesores', new Map(r.asesores));
    await guardarCatalogo('clientes', new Map(r.clientes));

    // Los días que trae el archivo se reemplazan completos (por centro), de a pocos días para no pasar el tiempo límite
    const dias = [...new Set(registros.map((x) => x.fecha))].sort();
    const centrosArchivo = [...new Set(registros.map((x) => x.centro))];
    for (let i = 0; i < dias.length; i += 5) {
      const { error } = await db().from('ventas').delete().in('fecha', dias.slice(i, i + 5)).in('centro', centrosArchivo);
      if (error) throw new Error(`ventas: ${error.message}`);
      onProgreso?.({ fase: 'limpiando', avance: Math.min(1, (i + 5) / dias.length), filas: registros.length });
    }

    await insertarPorLotes(
      'ventas',
      registros.map((x) => ({ ...x, carga_id: carga.id })),
      undefined,
      (hechas, total) => onProgreso?.({ fase: 'guardando', avance: hechas / total, filas: hechas, total })
    );
    await actualizarProductos(r.productos);

    const mensaje = r.omitidas ? `${r.omitidas} filas omitidas` : null;
    await db().from('cargas').update({ estado: 'ok', filas: registros.length, mensaje }).eq('id', carga.id);
    return {
      ok: true,
      cargaId: carga.id,
      tipo: 'ventas',
      filas: registros.length,
      leidas: r.leidas,
      deOtrosCentros: r.deOtrosCentros,
      omitidas: r.omitidas,
      detalleOmitidas: r.errores,
      fecha: null,
      desde,
      hasta
    };
  } catch (e) {
    await db().from('cargas').update({ estado: 'error', mensaje: e.message }).eq('id', carga.id);
    throw e;
  }
}

// Guarda asesores o clientes: crea los nuevos y actualiza el nombre si viene
async function guardarCatalogo(tabla, mapa) {
  const conNombre = [...mapa].filter(([, n]) => n).map(([cod, nombre]) => ({ cod, nombre, updated_at: new Date().toISOString() }));
  const sinNombre = [...mapa].filter(([, n]) => !n).map(([cod]) => ({ cod }));
  if (conNombre.length) await insertarPorLotes(tabla, conNombre, { onConflict: 'cod' });
  if (sinNombre.length) await insertarPorLotes(tabla, sinNombre, { onConflict: 'cod', ignoreDuplicates: true });
}

// Actualiza el maestro de productos con lo que trae el archivo
async function actualizarProductos(registros) {
  const porMaterial = new Map();
  for (const r of registros) {
    const prev = porMaterial.get(r.material) || {};
    porMaterial.set(r.material, {
      material: r.material,
      texto: r.texto ?? prev.texto ?? null,
      umb: r.umb ?? prev.umb ?? null,
      almacenamiento: r.almacenamiento ?? prev.almacenamiento ?? null,
      updated_at: new Date().toISOString()
    });
  }
  const filas = [...porMaterial.values()].map((p) => {
    // No borrar datos que ya existen si este archivo no los trae
    const f = { material: p.material, updated_at: p.updated_at };
    if (p.texto) f.texto = p.texto;
    if (p.umb) f.umb = p.umb;
    if (p.almacenamiento) f.almacenamiento = p.almacenamiento;
    return f;
  });
  await insertarPorLotes('productos', filas, { onConflict: 'material' });
}

// Centros que aparecen en el último inventario: [{ centro, nombre }]
async function centrosConocidos() {
  const { data: ultimo } = await db().from('inventario').select('fecha').order('fecha', { ascending: false }).limit(1);
  if (!ultimo?.length) return [];
  const { data } = await db()
    .from('inventario')
    .select('centro, nombre_centro')
    .eq('fecha', ultimo[0].fecha)
    .not('nombre_centro', 'is', null)
    .limit(5000);
  const mapa = new Map();
  for (const c of data || []) mapa.set(c.centro, c.nombre_centro);
  return [...mapa].map(([centro, nombre]) => ({ centro, nombre }));
}

// "MARYSOL" -> "1200" (si el nombre del centro contiene el de la sede o es el mismo código)
function buscarCentro(sede, centros) {
  if (!sede) return centros.length === 1 ? centros[0].centro : null;
  const s = normalizar(sede);
  const exacto = centros.find((c) => c.centro === String(sede).trim());
  if (exacto) return exacto.centro;
  const porNombre = centros.find((c) => {
    const n = normalizar(c.nombre);
    return n && (n.includes(s) || s.includes(n));
  });
  return porNombre?.centro || null;
}

// Procesa un archivo subido. tipo: 'ventas' | 'inventario' | 'oc'
export async function procesarCarga({ tipo, buffer, filas: filasDadas, nombreArchivo, fechaDatos }) {
  if (!ESQUEMAS[tipo]) {
    const err = new Error('Tipo de archivo no válido');
    err.status = 400;
    throw err;
  }

  let filas = filasDadas;
  try {
    if (!filas) filas = leerArchivo(buffer);
  } catch {
    const err = new Error('No se pudo leer el archivo. Debe ser Excel (.xlsx, .xls) o CSV.');
    err.status = 400;
    throw err;
  }

  const transformado = transformar(tipo, filas);
  const { errores, error } = transformado;
  if (error) {
    const err = new Error(error);
    err.status = 400;
    throw err;
  }
  // Solo los centros de trabajo (ej. 1200). El maestro con centro "*" aplica a todos.
  const centros = tipo === 'recibidor' ? null : await centrosDeTrabajo();
  const registros = centros
    ? transformado.registros.filter((r) => r.centro === '*' || centros.includes(String(r.centro)))
    : transformado.registros;
  const deOtrosCentros = transformado.registros.length - registros.length;
  if (!registros.length) {
    const err = new Error(
      transformado.registros.length && centros
        ? `El archivo no tiene filas del centro ${centros.join(', ')}.`
        : 'El archivo no tiene filas con datos.'
    );
    err.status = 400;
    throw err;
  }

  const fecha = fechaDatos || hoyBogota();
  const sinFechaDatos = tipo === 'ventas' || tipo === 'maestro' || tipo === 'recibidor';
  const fechasVentas =
    tipo === 'ventas'
      ? registros.map((r) => r.fecha).sort()
      : tipo === 'recibidor'
        ? registros.map((r) => r.fecha_ingreso).sort()
        : [];

  // 1. Registrar la carga
  const { data: carga, error: errCarga } = await db()
    .from('cargas')
    .insert({
      tipo,
      archivo: nombreArchivo,
      fecha_datos: sinFechaDatos ? null : fecha,
      fecha_desde: fechasVentas[0] ?? null,
      fecha_hasta: fechasVentas[fechasVentas.length - 1] ?? null,
      estado: 'procesando'
    })
    .select()
    .single();
  if (errCarga) throw new Error(`cargas: ${errCarga.message}`);

  let calendarios = 0;
  try {
    if (tipo === 'inventario') {
      // Reemplaza la foto de ese día
      const { error: e } = await db().from('inventario').delete().eq('fecha', fecha);
      if (e) throw new Error(`inventario: ${e.message}`);
      await insertarPorLotes('inventario', registros.map((r) => ({ ...r, carga_id: carga.id, fecha })));
      await actualizarProductos(registros);
    }

    if (tipo === 'oc' && transformado.formato === 'oc_entradas') {
      // Entradas de mercancía: se acumulan. Si se vuelve a subir el mismo periodo, se reemplaza ese periodo.
      const fechas = registros.map((r) => r.fecha_documento).sort();
      const { error: e } = await db()
        .from('ordenes_compra')
        .delete()
        .not('clase_movimiento', 'is', null)
        .gte('fecha_documento', fechas[0])
        .lte('fecha_documento', fechas[fechas.length - 1]);
      if (e) {
        if (/clase_movimiento/i.test(e.message)) throw new Error('Falta ejecutar el script 29_entradas_sap.sql en Supabase.');
        throw new Error(`ordenes_compra: ${e.message}`);
      }
      await insertarPorLotes(
        'ordenes_compra',
        registros.map((r) => ({ ...r, carga_id: carga.id, fecha_carga: fecha }))
      );
    } else if (tipo === 'oc') {
      // Reemplaza la foto de ese día (solo órdenes abiertas; las entradas no se tocan)
      const { error: e } = await db().from('ordenes_compra').delete().eq('fecha_carga', fecha).is('clase_movimiento', null);
      if (e) throw new Error(`ordenes_compra: ${e.message}`);
      await insertarPorLotes(
        'ordenes_compra',
        registros.map((r) => ({ ...r, carga_id: carga.id, fecha_carga: fecha }))
      );
    }

    if (tipo === 'maestro') {
      // Proveedores: crea los nuevos y actualiza el nombre (no toca su configuración)
      const provs = new Map();
      for (const r of registros) {
        const prev = provs.get(r.proveedor_cod);
        provs.set(r.proveedor_cod, { cod: r.proveedor_cod, nombre: r.proveedor_nombre || prev?.nombre || null });
      }
      const lista = [...provs.values()];
      const conNombre = lista.filter((p) => p.nombre);
      const sinNombre = lista.filter((p) => !p.nombre).map((p) => ({ cod: p.cod }));
      if (conNombre.length) await insertarPorLotes('proveedores', conNombre, { onConflict: 'cod' });
      if (sinNombre.length) {
        await insertarPorLotes('proveedores', sinNombre, { onConflict: 'cod', ignoreDuplicates: true });
      }
      await insertarPorLotes(
        'maestro_productos',
        registros.map((r) => ({ ...r, carga_id: carga.id, updated_at: new Date().toISOString() })),
        { onConflict: 'centro,material' }
      );
      await actualizarProductos(registros);
      calendarios = await calendarioAutomatico(registros);
    }

    if (tipo === 'recibidor') {
      // La sede (ej. MARYSOL) se convierte en el código de centro buscando el nombre en el inventario
      const centros = await centrosConocidos();
      for (const r of registros) r.centro = buscarCentro(r.sede, centros);

      // Cada factura que trae el archivo se reemplaza completa (así se puede volver a subir actualizada)
      const facturas = [...new Set(registros.map((r) => r.factura))];
      for (let i = 0; i < facturas.length; i += 100) {
        const { error } = await db().from('llegadas').delete().in('factura', facturas.slice(i, i + 100));
        if (error) throw new Error(`llegadas: ${error.message}`);
      }
      await insertarPorLotes('llegadas', registros.map((r) => ({ ...r, carga_id: carga.id })));
    }

    if (tipo === 'ventas') {
      // Asesores y clientes nuevos (o con nombre actualizado)
      const asesores = new Map();
      const clientes = new Map();
      for (const r of registros) {
        if (r.asesor_cod) asesores.set(r.asesor_cod, r.asesor_nombre || asesores.get(r.asesor_cod) || null);
        if (r.cliente_cod) clientes.set(r.cliente_cod, r.cliente_nombre || clientes.get(r.cliente_cod) || null);
      }
      await guardarCatalogo('asesores', asesores);
      await guardarCatalogo('clientes', clientes);

      // Los días que trae el archivo se reemplazan completos (por centro)
      const dias = [...new Set(registros.map((r) => r.fecha))];
      const centros = [...new Set(registros.map((r) => r.centro))];
      for (let i = 0; i < dias.length; i += 100) {
        const { error } = await db()
          .from('ventas')
          .delete()
          .in('fecha', dias.slice(i, i + 100))
          .in('centro', centros);
        if (error) throw new Error(`ventas: ${error.message}`);
      }
      await insertarPorLotes(
        'ventas',
        registros.map(({ asesor_nombre, cliente_nombre, ...r }) => ({ ...r, carga_id: carga.id }))
      );
      await actualizarProductos(registros);
    }

    const mensaje = errores.length ? `${errores.length} filas omitidas` : null;
    await db()
      .from('cargas')
      .update({ estado: 'ok', filas: registros.length, mensaje })
      .eq('id', carga.id);

    return {
      ok: true,
      cargaId: carga.id,
      tipo,
      filas: registros.length,
      calendarios,
      deOtrosCentros,
      omitidas: errores.length,
      detalleOmitidas: errores.slice(0, 10),
      fecha: sinFechaDatos ? null : fecha,
      desde: fechasVentas[0] ?? null,
      hasta: fechasVentas[fechasVentas.length - 1] ?? null
    };
  } catch (e) {
    if (/dia_pedido|recibo|lead_time|moq/i.test(e.message)) e.message = 'Falta ejecutar el script 16_planner.sql en Supabase.';
    if (/frecuencia|proteccion/i.test(e.message)) e.message = 'Falta ejecutar el script 17_ddmrp.sql en Supabase.';
    await db().from('cargas').update({ estado: 'error', mensaje: e.message }).eq('id', carga.id);
    throw e;
  }
}

// Última carga correcta de cada tipo
export async function estadoCargas() {
  const hoy = hoyBogota();
  const resultado = {};
  for (const tipo of Object.keys(ESQUEMAS)) {
    const { data, error } = await db()
      .from('cargas')
      .select('*')
      .eq('tipo', tipo)
      .eq('estado', 'ok')
      .order('created_at', { ascending: false })
      .limit(1);
    if (error) throw new Error(error.message);
    const ultima = data?.[0] ?? null;
    const fechaUltima = ultima
      ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date(ultima.created_at))
      : null;
    resultado[tipo] = { ultima, alDia: fechaUltima === hoy };
  }
  return { hoy, tipos: resultado };
}

// Historial paginado con el nombre de quien subió cada archivo
export async function historialCargas(pagina = 0, porPagina = 10) {
  const { data, error } = await db().rpc('fn_historial_cargas', { p_desde: pagina * porPagina, p_cantidad: porPagina });
  if (!error) return { filas: data || [], total: Number(data?.[0]?.total || 0) };
  // Si falta el script 18, se muestra sin el nombre
  const r = await db()
    .from('cargas')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(pagina * porPagina, pagina * porPagina + porPagina - 1);
  if (r.error) throw new Error(r.error.message);
  return { filas: r.data || [], total: r.count || 0 };
}
