import { db, traerTodo } from './supabase.js';

function errorUsuario(mensaje) {
  const err = new Error(mensaje);
  err.status = 400;
  return err;
}

function enteroOpcional(valor, nombre, max = 365) {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  if (!Number.isInteger(n) || n < 0 || n > max) throw errorUsuario(`"${nombre}" debe ser un número entero entre 0 y ${max}.`);
  return n;
}

// Todo proveedor debe tener su forma de pedido "General"
export async function asegurarLineasPrincipales(proveedores, lineas) {
  const conPrincipal = new Set(lineas.filter((l) => l.principal).map((l) => l.proveedor_cod));
  const faltan = proveedores.filter((p) => !conPrincipal.has(p.cod)).map((p) => ({
    proveedor_cod: p.cod,
    nombre: 'General',
    principal: true
  }));
  if (!faltan.length) return lineas;
  const { data, error } = await db()
    .from('proveedor_lineas')
    .upsert(faltan, { onConflict: 'proveedor_cod,nombre', ignoreDuplicates: true })
    .select();
  if (error) throw new Error(error.message);
  return [...lineas, ...(data || [])];
}

// Lista de proveedores con sus formas de pedido, calendario y productos
export async function listarProveedores() {
  const [proveedores, lineasBD, calendario, asignaciones, maestro] = await Promise.all([
    traerTodo(() => db().from('proveedores').select('*').order('nombre')),
    traerTodo(() => db().from('proveedor_lineas').select('*').order('id')),
    traerTodo(() => db().from('proveedor_calendario').select('*').order('dia_pedido')),
    traerTodo(() => db().from('producto_linea').select('*')),
    traerTodo(() => db().from('maestro_productos').select('proveedor_cod, material, texto'))
  ]);
  const lineas = await asegurarLineasPrincipales(proveedores, lineasBD);

  // Productos de cada proveedor (sin repetir material)
  const prodPorProv = new Map();
  for (const m of maestro) {
    if (!prodPorProv.has(m.proveedor_cod)) prodPorProv.set(m.proveedor_cod, new Map());
    const mapa = prodPorProv.get(m.proveedor_cod);
    if (!mapa.has(m.material)) mapa.set(m.material, { material: m.material, texto: m.texto });
  }

  return proveedores.map((p) => {
    const susLineas = lineas
      .filter((l) => l.proveedor_cod === p.cod)
      .sort((a, b) => Number(b.principal) - Number(a.principal) || a.id - b.id)
      .map((l) => ({
        ...l,
        calendario: calendario.filter((c) => c.linea_id === l.id),
        productos: l.principal ? [] : asignaciones.filter((a) => a.linea_id === l.id).map((a) => a.material)
      }));
    return {
      ...p,
      lineas: susLineas,
      productos: [...(prodPorProv.get(p.cod)?.values() || [])].sort((a, b) =>
        String(a.texto).localeCompare(String(b.texto))
      )
    };
  });
}

// Guarda la configuración del proveedor y sus formas de pedido
// body: { base_promedio, bajo_pedido, dias_seguridad, dias_extra_maximo, notas,
//         lineas: [{ id?, nombre, principal, calendario: [{ dia_pedido, dias_entrega, adicional }], productos: [material] }] }
export async function guardarProveedor(cod, body) {
  if (!cod) throw errorUsuario('Falta el código del proveedor.');
  const base = body.base_promedio;
  if (base !== 'semanal' && base !== 'mensual') throw errorUsuario('El promedio debe ser "semanal" o "mensual".');

  const datos = {
    base_promedio: base,
    bajo_pedido: Boolean(body.bajo_pedido),
    visible_comercial: Boolean(body.visible_comercial),
    dias_seguridad: enteroOpcional(body.dias_seguridad, 'Días de seguridad'),
    dias_extra_maximo: enteroOpcional(body.dias_extra_maximo, 'Días extra del máximo'),
    notas: body.notas ? String(body.notas).slice(0, 1000) : null,
    updated_at: new Date().toISOString()
  };
  // Hora hasta la que recibe mercancía (opcional; si no, se usa la general)
  if (body.hora_limite_recibo !== undefined) {
    const h = String(body.hora_limite_recibo || '').trim();
    if (h && !/^\d{1,2}:\d{2}(:\d{2})?$/.test(h)) throw errorUsuario('La hora de recibo no es válida.');
    datos.hora_limite_recibo = h || null;
  }

  // Validar formas de pedido
  const lineasIn = Array.isArray(body.lineas) ? body.lineas : [];
  const nombres = new Set();
  const materialesUsados = new Set();
  const lineas = lineasIn.map((l, i) => {
    const principal = Boolean(l.principal);
    const nombre = principal ? 'General' : String(l.nombre || '').trim();
    if (!nombre) throw errorUsuario(`La forma de pedido #${i + 1} no tiene nombre.`);
    if (nombres.has(nombre.toLowerCase())) throw errorUsuario(`La forma de pedido "${nombre}" está repetida.`);
    nombres.add(nombre.toLowerCase());

    const dias = new Set();
    const calendario = (Array.isArray(l.calendario) ? l.calendario : []).map((c) => {
      const d = Number(c.dia_pedido);
      if (!(d >= 1 && d <= 7)) throw errorUsuario('Día de pedido no válido.');
      if (dias.has(d)) throw errorUsuario(`"${nombre}": hay un día repetido.`);
      dias.add(d);
      const entrega = enteroOpcional(c.dias_entrega, `Días que tarda (${nombre})`);
      if (entrega === null) throw errorUsuario(`"${nombre}": falta cuántos días tarda en llegar.`);
      return { dia_pedido: d, dias_entrega: entrega, adicional: Boolean(c.adicional) };
    });

    const productos = principal ? [] : [...new Set((l.productos || []).map(String))];
    for (const m of productos) {
      if (materialesUsados.has(m)) throw errorUsuario(`El material ${m} está en dos formas de pedido.`);
      materialesUsados.add(m);
    }
    return { id: l.id ? Number(l.id) : null, nombre, principal, calendario, productos };
  });
  if (!lineas.some((l) => l.principal)) lineas.unshift({ id: null, nombre: 'General', principal: true, calendario: [], productos: [] });

  // 1. Proveedor (y su nombre en el maestro)
  const nombre = String(body.nombre || '').trim();
  if (nombre) datos.nombre = nombre.slice(0, 120);
  const { error: e1 } = await db().from('proveedores').update(datos).eq('cod', cod);
  if (e1) {
    if (/hora_limite_recibo/i.test(e1.message)) throw new Error('Falta ejecutar el script 24_hora_recibo_avisos.sql en Supabase.');
    throw new Error(e1.message);
  }
  if (nombre) {
    const { error } = await db().from('maestro_productos').update({ proveedor_nombre: datos.nombre }).eq('proveedor_cod', cod);
    if (error) throw new Error(error.message);
  }

  // 2. Formas de pedido: borrar las que ya no están (nunca la General)
  const { data: actuales, error: e2 } = await db().from('proveedor_lineas').select('*').eq('proveedor_cod', cod);
  if (e2) throw new Error(e2.message);
  const idsQueQuedan = new Set(lineas.filter((l) => l.id).map((l) => l.id));
  const aBorrar = (actuales || []).filter((a) => !a.principal && !idsQueQuedan.has(a.id)).map((a) => a.id);
  if (aBorrar.length) {
    const { error } = await db().from('proveedor_lineas').delete().in('id', aBorrar);
    if (error) throw new Error(error.message);
  }

  // 3. Crear / actualizar cada forma y reemplazar su calendario y productos
  for (const l of lineas) {
    let lineaId = l.id;
    const existente = (actuales || []).find((a) => (l.principal ? a.principal : a.id === l.id));
    if (existente) {
      lineaId = existente.id;
      if (!l.principal) {
        const { error } = await db().from('proveedor_lineas').update({ nombre: l.nombre }).eq('id', lineaId);
        if (error) throw new Error(error.message);
      }
    } else {
      const { data, error } = await db()
        .from('proveedor_lineas')
        .insert({ proveedor_cod: cod, nombre: l.nombre, principal: l.principal })
        .select()
        .single();
      if (error) throw new Error(error.message);
      lineaId = data.id;
    }

    const { error: eCal } = await db().from('proveedor_calendario').delete().eq('linea_id', lineaId);
    if (eCal) throw new Error(eCal.message);
    if (l.calendario.length) {
      const { error } = await db()
        .from('proveedor_calendario')
        .insert(l.calendario.map((c) => ({ ...c, linea_id: lineaId })));
      if (error) throw new Error(error.message);
    }

    if (!l.principal) {
      const { error: eDel } = await db().from('producto_linea').delete().eq('linea_id', lineaId);
      if (eDel) throw new Error(eDel.message);
      if (l.productos.length) {
        const { error } = await db()
          .from('producto_linea')
          .upsert(l.productos.map((m) => ({ centro: '*', material: m, linea_id: lineaId })), {
            onConflict: 'centro,material'
          });
        if (error) throw new Error(error.message);
      }
    }
  }

  return (await listarProveedores()).find((p) => p.cod === cod);
}

// Para elegir proveedor (A pedir / Montar): cada proveedor con lo que toca hoy y lo que hay para pedir
export async function resumenProveedores({ soloComerciales = false } = {}) {
  const { obtenerMinimos } = await import('./minimos.js');
  const [datos, provs] = await Promise.all([
    obtenerMinimos({}),
    traerTodo(() => db().from('proveedores').select('cod, nombre, visible_comercial').order('nombre'))
  ]);
  const hoy = datos.hoy;
  const { data: envios } = await db().from('pedidos_envio').select('proveedor_cod').eq('fecha_pedido', hoy);
  const enviadosHoy = new Set((envios || []).map((e) => e.proveedor_cod));

  const porProv = new Map();
  for (const f of datos.filas) {
    if (!f.proveedor_cod) continue;
    const r = porProv.get(f.proveedor_cod) || { productos: 0, para_pedir: 0, rojo: 0, toca_hoy: false, proxima: null, sin_calendario: true };
    r.productos += 1;
    if (f.necesidad > 0) r.para_pedir += 1;
    if (['Rojo', 'Agotado', 'Demanda >F+T'].includes(f.ddmrp?.estado_buffer)) r.rojo += 1;
    if (f.fecha_pedido) {
      r.sin_calendario = false;
      if (f.fecha_pedido === hoy) r.toca_hoy = true;
      if (!r.proxima || f.fecha_pedido < r.proxima) r.proxima = f.fecha_pedido;
    }
    porProv.set(f.proveedor_cod, r);
  }

  return {
    hoy,
    proveedores: provs
      .filter((p) => !soloComerciales || p.visible_comercial)
      .map((p) => ({
        cod: p.cod,
        nombre: p.nombre || p.cod,
        enviado_hoy: enviadosHoy.has(p.cod),
        ...(porProv.get(p.cod) || { productos: 0, para_pedir: 0, rojo: 0, toca_hoy: false, proxima: null, sin_calendario: true })
      }))
      .filter((p) => p.productos > 0)
  };
}

// ---------- Productos de un proveedor (Configuración › Proveedores) ----------
const numOpc = (v, nombre, { min = 0, max = 100000 } = {}) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n < min || n > max) throw errorUsuario(`"${nombre}" no es válido.`);
  return n;
};

async function centroDeTrabajo() {
  const { data } = await db().from('parametros_generales').select('centros').limit(1);
  return String(data?.[0]?.centros || '1200').split(/[,;\s]+/)[0];
}

export async function productosDeProveedor(cod) {
  const filas = await traerTodo(() =>
    db()
      .from('maestro_productos')
      .select('centro, material, texto, umb, moq, lead_time, frecuencia, proteccion, mts_mto, dia_pedido, recibo')
      .eq('proveedor_cod', cod)
      .order('texto')
  );
  return filas;
}

// Busca productos (de los que ya existen en el sistema) para asignarlos a un proveedor
export async function buscarProductos(texto) {
  const q = String(texto || '').trim();
  if (q.length < 2) return [];
  const filtro = /^\d+$/.test(q) ? `material.eq.${q},texto.ilike.%${q}%` : `texto.ilike.%${q.replace(/[%,()]/g, ' ')}%`;
  const { data, error } = await db().from('productos').select('material, texto, umb').or(filtro).limit(30);
  if (error) throw new Error(error.message);
  const mats = (data || []).map((p) => p.material);
  const { data: mae } = mats.length
    ? await db().from('maestro_productos').select('material, proveedor_cod, proveedor_nombre').in('material', mats)
    : { data: [] };
  const prov = new Map((mae || []).map((m) => [m.material, m.proveedor_nombre || m.proveedor_cod]));
  return (data || []).map((p) => ({ ...p, proveedor_actual: prov.get(p.material) || null }));
}

// Asigna un producto al proveedor (si ya estaba en otro, se cambia)
export async function asignarProducto({ cod, nombre, material, texto, umb }) {
  const { data: existentes, error: e1 } = await db().from('maestro_productos').select('centro').eq('material', material);
  if (e1) throw new Error(e1.message);
  if (existentes?.length) {
    const { error } = await db()
      .from('maestro_productos')
      .update({ proveedor_cod: cod, proveedor_nombre: nombre, updated_at: new Date().toISOString() })
      .eq('material', material);
    if (error) throw new Error(error.message);
  } else {
    const centro = await centroDeTrabajo();
    const { error } = await db()
      .from('maestro_productos')
      .insert({ centro, material, texto, umb, proveedor_cod: cod, proveedor_nombre: nombre });
    if (error) throw new Error(error.message);
  }
}

// Quita el producto del proveedor (queda sin proveedor)
export async function quitarProducto(material) {
  const { error } = await db()
    .from('maestro_productos')
    .update({ proveedor_cod: null, proveedor_nombre: null, updated_at: new Date().toISOString() })
    .eq('material', material);
  if (error) throw new Error(error.message);
}

// Datos del cálculo de un producto
export async function guardarDatosProducto({ centro, material, moq, lead_time, frecuencia, proteccion, mto }) {
  const datos = {
    moq: numOpc(moq, 'MOQ', { min: 0 }),
    lead_time: numOpc(lead_time, 'Lead time', { min: 0, max: 365 }),
    frecuencia: numOpc(frecuencia, 'Frecuencia', { min: 0, max: 365 }),
    proteccion: numOpc(proteccion, '% protección', { min: 0, max: 5 }),
    mts_mto: mto ? 'MTO' : null,
    updated_at: new Date().toISOString()
  };
  if (datos.lead_time !== null) datos.lead_time = Math.round(datos.lead_time);
  const { error } = await db().from('maestro_productos').update(datos).eq('centro', centro).eq('material', material);
  if (error) throw new Error(error.message);
}

export async function eliminarProducto(material) {
  const { error } = await db().rpc('fn_eliminar_producto', { p_material: material });
  if (error) throw new Error(/fn_eliminar/.test(error.message) ? 'Falta ejecutar el script 18_ajustes.sql en Supabase.' : error.message);
}

export async function eliminarProveedor(cod) {
  const { error } = await db().rpc('fn_eliminar_proveedor', { p_cod: cod });
  if (error) throw new Error(/fn_eliminar/.test(error.message) ? 'Falta ejecutar el script 18_ajustes.sql en Supabase.' : error.message);
}

// ---------- Cargar mi lista de proveedores ----------
const sinTildes = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const GENERICAS = new Set(['S', 'A', 'SA', 'SAS', 'LTDA', 'DE', 'LA', 'EL', 'Y', 'DEL', 'LOS', 'B', 'COMPANIA', 'NACIONAL', 'COLOMBIA',
  'PRODUCTOS', 'INDUSTRIA', 'INDUSTRIAS', 'COMESTIBLES', 'DISTRIBUIDORA', 'INVERSIONES', 'GRUPO', 'SOCIEDAD', 'CI', 'INTERNACIONAL',
  'COMERCIALIZADORA', 'CORPORACION', 'ORGANIZACION', 'ORG', 'ANDINA']);
const normalizarNombre = (t) => sinTildes(t).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const palabras = (t) => normalizarNombre(t).split(' ').filter((w) => w && !GENERICAS.has(w));
const compacto = (t) => normalizarNombre(t).replace(/ /g, '');

// Qué tan parecido es el nombre de la lista al de un proveedor existente (0 = nada)
function parecido(nombreLista, nombreExistente) {
  if (normalizarNombre(nombreLista) === normalizarNombre(nombreExistente)) return 100;
  const a = palabras(nombreLista);
  const b = palabras(nombreExistente);
  if (!a.length || !b.length) return 0;
  const [corto, largo] = a.length <= b.length ? [a, b] : [b, a];
  const comunes = corto.filter((w) => largo.includes(w)).length;
  if (comunes === corto.length) return 50 + comunes - (largo.length - corto.length) * 0.5;
  const ca = compacto(nombreLista);
  const cb = compacto(nombreExistente);
  if (Math.min(ca.length, cb.length) >= 5 && (ca.includes(cb) || cb.includes(ca))) return 40;
  if (comunes && comunes / corto.length >= 0.5 && corto.some((w) => w.length >= 5 && largo.includes(w))) return 20 + comunes;
  return 0;
}

const DIA_NUM = { lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6, domingo: 7 };

// Días de entrega a partir del texto de "Día llegada" (ej. "Entrega a 8 días", "Ingresa viernes", "al día siguiente")
function entregaDesdeTexto(texto, diaPedido) {
  const t = sinTildes(texto).toLowerCase();
  if (!t) return null;
  if (/dia siguiente/.test(t)) return 1;
  const n = t.match(/(\d+)\s*dias?/);
  if (n) return Number(n[1]);
  if (/semana siguiente/.test(t)) return 7;
  const dia = t.match(/(lunes|martes|miercoles|jueves|viernes|sabado|domingo)/);
  if (dia) return (DIA_NUM[dia[1]] - diaPedido + 7) % 7 || 7;
  return null;
}

// Lee el archivo (columna Proveedor o Nombre; Código / Cod Acreedor opcional; días de pedido con X opcional)
// y busca qué productos tiene cada proveedor
export async function analizarListaProveedores(filas) {
  const enc = (filas[0] || []).map((c) => sinTildes(c).trim().toLowerCase());
  let iNombre = enc.findIndex((c) => /^(nombre|proveedor|razon social)/.test(c));
  if (iNombre === -1) iNombre = enc.findIndex((c) => /proveedor|nombre/.test(c));
  const iCodigo = enc.findIndex((c) => /^(cod|codigo)/.test(c));
  const iTipo = enc.findIndex((c) => c === 'tipo');
  const iObs = enc.findIndex((c) => /^observaci/.test(c));
  const iLink = enc.findIndex((c) => c === 'link');
  const iLlegada = enc.findIndex((c) => /llegada/.test(c));
  // Columnas de días: "Lunes" ... "Sábado"; "**Martes" = día adicional
  const columnasDia = [];
  enc.forEach((c, i) => {
    const limpio = c.replace(/\*/g, '').trim();
    if (DIA_NUM[limpio]) columnasDia.push({ i, dia: DIA_NUM[limpio], adicional: c.includes('*') });
  });

  let desde = 1;
  if (iNombre === -1) {
    iNombre = 0;
    desde = 0;
  }
  const lista = [];
  const vistos = new Set();
  for (const f of filas.slice(desde)) {
    const nombre = String(f?.[iNombre] ?? '').trim();
    const clave = normalizarNombre(nombre);
    if (!nombre || vistos.has(clave)) continue;
    vistos.add(clave);
    const codigo = iCodigo >= 0 ? String(f?.[iCodigo] ?? '').trim().replace(/^-$/, '') : '';
    const llegadaTxt = iLlegada >= 0 ? String(f?.[iLlegada] ?? '').trim() : '';

    // Días de pedido marcados (X u otro texto; "-" = no)
    const dias = new Map();
    for (const c of columnasDia) {
      const v = String(f?.[c.i] ?? '').trim();
      // Cuenta como día si tiene X (o un texto corto, ej. "HARINAS"); se ignoran "-" y textos largos
      if (!v || v === '-' || (!/^x/i.test(v) && v.length > 15)) continue;
      const adicional = c.adicional || /festivo/i.test(v);
      const previo = dias.get(c.dia);
      dias.set(c.dia, { dia_pedido: c.dia, adicional: previo ? previo.adicional && adicional : adicional });
    }
    const calendario = [...dias.values()]
      .sort((x, y) => x.dia_pedido - y.dia_pedido)
      .map((d) => ({ ...d, dias_entrega: entregaDesdeTexto(llegadaTxt, d.dia_pedido) }));

    const notas = [
      iObs >= 0 ? String(f?.[iObs] ?? '').trim() : '',
      llegadaTxt ? `Llegada: ${llegadaTxt}` : '',
      iLink >= 0 ? String(f?.[iLink] ?? '').trim() : ''
    ]
      .filter(Boolean)
      .join('\n');

    lista.push({ nombre, codigo, tipo: iTipo >= 0 ? String(f?.[iTipo] ?? '').trim() : '', calendario, notas });
  }
  if (!lista.length) throw errorUsuario('El archivo no tiene proveedores. Debe tener una columna "Nombre" o "Proveedor".');

  const [provs, maestro] = await Promise.all([
    traerTodo(() => db().from('proveedores').select('cod, nombre')),
    traerTodo(() => db().from('maestro_productos').select('material, texto, proveedor_cod'))
  ]);
  const { data: ult } = await db().from('ordenes_compra').select('fecha_carga').order('fecha_carga', { ascending: false }).limit(1);
  const ocs = ult?.length
    ? await traerTodo(() =>
        db().from('ordenes_compra').select('material, texto, proveedor_cod, proveedor_nombre').gte('fecha_carga', ult[0].fecha_carga)
      )
    : [];

  // Emparejar con los proveedores que ya existen: primero los más parecidos; cada existente se usa una sola vez
  const pares = [];
  lista.forEach((item, i) => {
    for (const p of provs) {
      let puntos = parecido(item.nombre, p.nombre || p.cod);
      if (item.codigo && p.cod === item.codigo) puntos = Math.max(puntos, 90);
      if (puntos > 0) pares.push({ i, p, puntos });
    }
  });
  pares.sort((a, b) => b.puntos - a.puntos);
  const asignado = new Map();
  const usados = new Set();
  for (const par of pares) {
    if (asignado.has(par.i) || usados.has(par.p.cod)) continue;
    asignado.set(par.i, par.p);
    usados.add(par.p.cod);
  }

  const resultado = lista.map((item, i) => {
    const existente = asignado.get(i) || null;
    let productos = [];
    let origen = null;
    if (existente) {
      const m = new Map();
      for (const x of maestro) if (x.proveedor_cod === existente.cod && !m.has(x.material)) m.set(x.material, { material: x.material, texto: x.texto });
      productos = [...m.values()];
      origen = 'maestro';
    }
    if (!productos.length) {
      const m = new Map();
      for (const o of ocs) {
        const coincide = (item.codigo && o.proveedor_cod === item.codigo) || parecido(item.nombre, o.proveedor_nombre) >= 50;
        if (coincide && !m.has(o.material)) m.set(o.material, { material: o.material, texto: o.texto });
      }
      productos = [...m.values()];
      origen = productos.length ? 'órdenes de compra' : null;
    }
    productos.sort((a, b) => String(a.texto).localeCompare(String(b.texto)));
    return { ...item, existente: existente ? { cod: existente.cod, nombre: existente.nombre } : null, productos, origen };
  });

  const sobran = provs.filter((p) => !usados.has(p.cod)).map((p) => ({ cod: p.cod, nombre: p.nombre || p.cod }));
  return { proveedores: resultado, sobran };
}

// Crea o actualiza los proveedores aceptados con sus productos. Si se pide, elimina los que no están en la lista.
// aceptados: [{ nombre, existente, productos: [{ material, texto }] }]
export async function aplicarListaProveedores({ aceptados, eliminar }) {
  const { data: pg } = await db().from('parametros_generales').select('centros').limit(1);
  const centro = String(pg?.[0]?.centros || '1200').split(/[,;\s]+/)[0];
  let creados = 0;
  let productos = 0;
  for (const a of aceptados) {
    const cod = a.existente?.cod || a.nombre.toUpperCase().replace(/\s+/g, ' ').slice(0, 80);
    const datosProv = { cod, nombre: a.nombre };
    if (a.notas) datosProv.notas = String(a.notas).slice(0, 1000);
    const { error } = await db().from('proveedores').upsert(datosProv, { onConflict: 'cod' });
    if (error) throw new Error(error.message);
    if (!a.existente) creados += 1;

    // Días de pedido del archivo -> forma de pedido General (reemplaza la que tenía)
    if (a.calendario?.length) {
      const { data: linea, error: el } = await db()
        .from('proveedor_lineas')
        .upsert({ proveedor_cod: cod, nombre: 'General', principal: true }, { onConflict: 'proveedor_cod,nombre' })
        .select()
        .single();
      if (el) throw new Error(el.message);
      const { data: anterior } = await db().from('proveedor_calendario').select('dia_pedido, dias_entrega').eq('linea_id', linea.id);
      const entregaAnterior = new Map((anterior || []).map((c) => [c.dia_pedido, c.dias_entrega]));
      const comun = (anterior || [])[0]?.dias_entrega ?? 1;
      await db().from('proveedor_calendario').delete().eq('linea_id', linea.id);
      const { error: ec } = await db()
        .from('proveedor_calendario')
        .insert(
          a.calendario.map((c) => ({
            linea_id: linea.id,
            dia_pedido: c.dia_pedido,
            dias_entrega: c.dias_entrega ?? entregaAnterior.get(c.dia_pedido) ?? comun,
            adicional: Boolean(c.adicional)
          }))
        );
      if (ec) throw new Error(ec.message);
    }
    const mats = a.productos.map((p) => p.material);
    for (let i = 0; i < mats.length; i += 200) {
      const parte = mats.slice(i, i + 200);
      const { data: ya } = await db().from('maestro_productos').select('material').in('material', parte);
      const existe = new Set((ya || []).map((x) => x.material));
      const upd = parte.filter((m) => existe.has(m));
      if (upd.length) {
        const { error: e } = await db().from('maestro_productos').update({ proveedor_cod: cod, proveedor_nombre: a.nombre }).in('material', upd);
        if (e) throw new Error(e.message);
      }
      const nuevos = a.productos.filter((p) => parte.includes(p.material) && !existe.has(p.material));
      if (nuevos.length) {
        const { error: e } = await db()
          .from('maestro_productos')
          .insert(nuevos.map((p) => ({ centro, material: p.material, texto: p.texto, proveedor_cod: cod, proveedor_nombre: a.nombre })));
        if (e) throw new Error(e.message);
      }
    }
    productos += mats.length;
  }
  let eliminados = 0;
  for (const cod of eliminar || []) {
    await eliminarProveedor(cod);
    eliminados += 1;
  }
  return { proveedores: aceptados.length, creados, productos, eliminados };
}

// Todos los productos del sistema con el proveedor que tiene cada uno
export async function todosLosProductos() {
  const [prods, mae] = await Promise.all([
    traerTodo(() => db().from('productos').select('material, texto, umb').order('texto')),
    traerTodo(() => db().from('maestro_productos').select('material, texto, umb, proveedor_cod, proveedor_nombre'))
  ]);
  const mapa = new Map();
  for (const p of prods) mapa.set(p.material, { material: p.material, texto: p.texto, umb: p.umb, proveedor_cod: null, proveedor_nombre: null });
  for (const m of mae) {
    const x = mapa.get(m.material) || { material: m.material, texto: m.texto, umb: m.umb };
    if (m.proveedor_cod) {
      x.proveedor_cod = m.proveedor_cod;
      x.proveedor_nombre = m.proveedor_nombre || m.proveedor_cod;
    }
    mapa.set(m.material, x);
  }
  return [...mapa.values()].sort((a, b) => String(a.texto).localeCompare(String(b.texto)));
}