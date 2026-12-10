import { db, traerTodo } from './supabase.js';
import { hoyBogota } from './cargas.js';

const DIAS_ATRAS = 45; // cuántos días de pedidos se muestran
const DIAS_MAX_LLEGADA = 30; // una llegada se busca en pedidos de hasta 30 días antes

const sumarDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diasEntre = (desde, hasta) =>
  Math.round((new Date(`${hasta}T12:00:00Z`) - new Date(`${desde}T12:00:00Z`)) / 86400000);
const esKg = (umb) => String(umb || '').toUpperCase() === 'KG';
const redondear = (n, umb) => (esKg(umb) ? Math.round(n * 10) / 10 : Math.round(n));

// Trae de a 200 valores para no pasarse del largo de la URL
async function traerEn(tabla, columnas, campo, valores, extra) {
  const salida = [];
  for (let i = 0; i < valores.length; i += 200) {
    const parte = valores.slice(i, i + 200);
    const filas = await traerTodo(() => {
      let q = db().from(tabla).select(columnas).in(campo, parte);
      if (extra) q = extra(q);
      return q;
    });
    salida.push(...filas);
  }
  return salida;
}

// Cantidad pedida según la orden de compra que trae bodega: por factura se toma el "Pedido" (una vez) y se suman las facturas
function pedidoDeBodega(llegadas) {
  if (!llegadas.length) return null;
  const porFactura = new Map();
  for (const g of llegadas) porFactura.set(g.factura, Math.max(porFactura.get(g.factura) || 0, Number(g.pedido) || 0));
  return [...porFactura.values()].reduce((t, n) => t + n, 0);
}

// Estado de un producto pedido según lo que ha llegado
function calcularEstado({ pedimos, llego, fechaLlegada, hoy, hayRegistroBodega }) {
  if (llego > 0 && pedimos > 0 && llego > pedimos * 1.001) return 'de_mas';
  if (llego > 0 && llego >= pedimos * 0.999) return 'completo';
  if (llego > 0) return 'incompleto';
  if (fechaLlegada && hoy > fechaLlegada) return 'atrasado';
  return hayRegistroBodega ? 'no_ha_llegado' : 'pendiente';
}

// Seguimiento de pedidos: lo que se pidió, lo que llegó, a quién y con qué vencimiento.
//   proveedorCod vacío = todos los proveedores
//   asesorCod = el del comercial (solo ve lo que él pidió)
export async function cargarSeguimiento({ proveedorCod = null, asesorCod = null } = {}) {
  const hoy = hoyBogota();
  const desde = sumarDias(hoy, -DIAS_ATRAS);

  // 1. Pedidos ya enviados al proveedor
  const envios = await traerTodo(() => {
    let q = db().from('pedidos_envio').select('*').gte('fecha_pedido', desde);
    if (proveedorCod) q = q.eq('proveedor_cod', proveedorCod);
    return q;
  });
  const envioDe = new Map(envios.map((e) => [`${e.proveedor_cod}|${e.fecha_pedido}`, e]));

  const [comerciales, finales, asesores, proveedores] = await Promise.all([
    traerTodo(() => {
      // El comercial ve lo enviado; planeación ve también lo que aún no se ha enviado (para revisarlo o borrarlo)
      let q = db().from('pedidos_comercial').select('*').gte('fecha_pedido', desde);
      if (asesorCod) q = q.eq('enviado', true);
      if (proveedorCod) q = q.eq('proveedor_cod', proveedorCod);
      if (asesorCod) q = q.eq('asesor_cod', asesorCod);
      return q;
    }),
    // Solo planeación la puede leer; para el comercial llega vacía
    asesorCod
      ? Promise.resolve([])
      : traerTodo(() => {
          let q = db().from('pedidos_proveedor').select('*').gte('fecha_pedido', desde);
          if (proveedorCod) q = q.eq('proveedor_cod', proveedorCod);
          return q;
        }).catch(() => []),
    // Nombres de comerciales: usuarios comerciales + asesores de ventas
    db()
      .rpc('fn_comerciales')
      .then((r) => (r.error ? db().from('asesores').select('cod, nombre').then((x) => x.data || []) : r.data || [])),
    db()
      .from('proveedores')
      .select('*')
      .then((r) => r.data || [])
  ]);
  const nombreAsesor = new Map(asesores.map((a) => [a.cod, a.nombre]));
  const nombreProveedor = new Map(proveedores.map((p) => [p.cod, p.nombre]));
  const horaProveedor = new Map(proveedores.map((p) => [p.cod, p.hora_limite_recibo || null]));
  const { data: pgen } = await db().from('parametros_generales').select('*').limit(1);
  const horaGeneral = pgen?.[0]?.hora_recibo || null;

  // 2. Líneas de pedido (proveedor + día + centro + producto)
  const lineas = new Map();
  const linea = (p) => {
    const k = `${p.proveedor_cod}|${p.fecha_pedido}|${p.centro}|${p.material}`;
    if (!lineas.has(k)) {
      lineas.set(k, {
        clave: k,
        proveedor_cod: p.proveedor_cod,
        proveedor_nombre: nombreProveedor.get(p.proveedor_cod) || p.proveedor_cod,
        fecha_pedido: p.fecha_pedido,
        centro: p.centro,
        material: p.material,
        final: null,
        comerciales: [],
        llegadas: []
      });
    }
    return lineas.get(k);
  };
  for (const p of comerciales) {
    if (asesorCod && !envioDe.has(`${p.proveedor_cod}|${p.fecha_pedido}`)) continue;
    linea(p).comerciales.push(p);
  }
  for (const f of finales) {
    if (!envioDe.has(`${f.proveedor_cod}|${f.fecha_pedido}`)) continue;
    if (Number(f.cantidad) <= 0 && !lineas.has(`${f.proveedor_cod}|${f.fecha_pedido}|${f.centro}|${f.material}`)) continue;
    linea(f).final = Number(f.cantidad);
    // Lo que planeación agregó después de pedido (script 27)
    if (f.cantidad_enviada !== null && f.cantidad_enviada !== undefined) {
      linea(f).adicional_plan = Math.max(0, Number(f.cantidad) - Number(f.cantidad_enviada));
    }
  }

  // 3. Llegadas (plantilla del Recibidor)
  const materiales = [...new Set([...lineas.values()].map((l) => l.material))];
  let llegadas = [];
  try {
    llegadas = proveedorCod || asesorCod
      ? await traerEn('llegadas', '*', 'material', materiales, (q) => q.gte('fecha_ingreso', desde))
      : await traerTodo(() => db().from('llegadas').select('*').gte('fecha_ingreso', desde));
  } catch (e) {
    if (/llegadas/i.test(e.message)) throw new Error('Falta ejecutar el script 14_llegadas.sql en Supabase.');
    throw e;
  }

  // Cada llegada va al pedido más reciente de ese producto hecho antes de que llegara
  const porMaterial = new Map();
  for (const l of lineas.values()) {
    if (!porMaterial.has(l.material)) porMaterial.set(l.material, []);
    porMaterial.get(l.material).push(l);
  }
  const sinPedido = [];
  for (const g of llegadas) {
    const candidatas = (porMaterial.get(g.material) || []).filter(
      (l) =>
        (!g.centro || !l.centro || g.centro === l.centro) &&
        l.fecha_pedido <= g.fecha_ingreso &&
        diasEntre(l.fecha_pedido, g.fecha_ingreso) <= DIAS_MAX_LLEGADA
    );
    candidatas.sort((a, b) => b.fecha_pedido.localeCompare(a.fecha_pedido));
    if (candidatas[0]) candidatas[0].llegadas.push(g);
    else sinPedido.push(g);
  }

  // Orden de compra de SAP (último archivo de órdenes abiertas): cuánto quedó pedido aunque no haya llegado nada
  // Entradas de mercancía de SAP (reporte de movimientos): lo que ya entró, por si bodega no llenó el Recibidor
  const asignar = (o, campo) => {
    const candidatas = (porMaterial.get(o.material) || []).filter(
      (l) =>
        (!o.centro || !l.centro || o.centro === l.centro) &&
        l.fecha_pedido <= o.fecha_documento &&
        diasEntre(l.fecha_pedido, o.fecha_documento) <= DIAS_MAX_LLEGADA
    );
    candidatas.sort((a, b) => b.fecha_pedido.localeCompare(a.fecha_pedido));
    if (candidatas[0]) (candidatas[0][campo] ||= []).push(o);
  };
  if (lineas.size) {
    let conClase = true;
    try {
      let { data: ult, error: eUlt } = await db()
        .from('ordenes_compra')
        .select('fecha_carga')
        .is('clase_movimiento', null)
        .order('fecha_carga', { ascending: false })
        .limit(1);
      if (eUlt) {
        // Aún no se ejecutó el script 29: se toma el último archivo como antes
        conClase = false;
        ({ data: ult } = await db().from('ordenes_compra').select('fecha_carga').order('fecha_carga', { ascending: false }).limit(1));
      }
      if (ult?.length) {
        const ocs = await traerEn('ordenes_compra', 'documento, centro, material, cantidad, fecha_documento', 'material', materiales, (q) => {
          const base = q.eq('fecha_carga', ult[0].fecha_carga).gte('fecha_documento', desde);
          return conClase ? base.is('clase_movimiento', null) : base;
        });
        for (const o of ocs) if (o.fecha_documento) asignar(o, 'ocs');
      }
    } catch {
      // si no se puede leer la OC, se sigue sin ella
    }
    if (conClase) {
      try {
        const entradas = await traerEn(
          'ordenes_compra',
          'documento, centro, material, cantidad, fecha_documento, clase_movimiento',
          'material',
          materiales,
          (q) => q.not('clase_movimiento', 'is', null).gte('fecha_documento', desde)
        );
        // Mismo documento + material + centro solo una vez (por si se subió dos veces)
        const vistos = new Set();
        for (const o of entradas) {
          const k = `${o.documento}|${o.material}|${o.centro}|${o.cantidad}|${o.clase_movimiento}`;
          if (vistos.has(k) || !o.fecha_documento) continue;
          vistos.add(k);
          asignar(o, 'entradas');
        }
      } catch {
        // sin entradas de SAP
      }
    }
  }

  // 4. Nombres de productos
  const todosMat = [...new Set([...materiales, ...sinPedido.map((g) => g.material)])];
  const productos = todosMat.length ? await traerEn('productos', 'material, texto, umb', 'material', todosMat) : [];
  const producto = new Map(productos.map((p) => [p.material, p]));

  // 5. Resultado por línea
  const filas = [...lineas.values()].map((l) => {
    const prod = producto.get(l.material) || {};
    const umb = prod.umb || l.llegadas[0]?.umb || '';
    const totalComerciales = l.comerciales.reduce((t, p) => t + Number(p.cantidad), 0);
    const pedimos = l.final ?? totalComerciales;
    // Llegó: lo del Recibidor; si bodega no lo registró, lo que dice SAP (entradas de mercancía)
    const llegoBodega = l.llegadas.reduce((t, g) => t + Number(g.llego), 0);
    const llegoSap = (l.entradas || []).reduce((t, o) => t + Number(o.cantidad || 0), 0);
    const usaSap = !l.llegadas.length && llegoSap > 0;
    const llego = usaSap ? llegoSap : llegoBodega;
    const envio = envioDe.get(`${l.proveedor_cod}|${l.fecha_pedido}`);

    // Total pedido = lo que dice la orden de compra (bodega o SAP). Puede ser distinto a lo que se pidió en A pedir.
    const ocSap = l.ocs?.length ? l.ocs.reduce((t, o) => t + Number(o.cantidad || 0), 0) : null;
    const totalPedido = pedidoDeBodega(l.llegadas) ?? ocSap;
    const contra = totalPedido ?? pedimos;
    const sinEnviar = !envio || l.comerciales.some((p) => !p.enviado);
    const estado =
      !envio && !l.llegadas.length && !usaSap
        ? 'sin_enviar'
        : calcularEstado({
            pedimos: contra,
            llego,
            fechaLlegada: envio?.fecha_llegada || null,
            hoy,
            hayRegistroBodega: l.llegadas.length > 0 || usaSap
          });

    // A quién le llegó: en proporción a lo que pidió cada uno
    const base = Math.max(pedimos, totalComerciales) || 1;
    const porAsesor = new Map();
    for (const p of l.comerciales) {
      const a = porAsesor.get(p.asesor_cod) || { asesor_cod: p.asesor_cod, nombre: nombreAsesor.get(p.asesor_cod) || p.asesor_cod, pidio: 0, notas: [] };
      a.pidio += Number(p.cantidad);
      if (p.nota) a.notas.push(p.nota);
      porAsesor.set(p.asesor_cod, a);
    }
    const reparto = [...porAsesor.values()].map((a) => ({
      ...a,
      le_llego: redondear((llego * a.pidio) / base, umb)
    }));

    // Lotes con vencimiento
    const lotes = l.llegadas
      .filter((g) => Number(g.llego) > 0)
      .map((g) => ({
        lote: g.lote,
        fecha_vencimiento: g.fecha_vencimiento,
        dias_para_vencer: g.fecha_vencimiento ? diasEntre(hoy, g.fecha_vencimiento) : null,
        cantidad: Number(g.llego),
        fecha_ingreso: g.fecha_ingreso,
        factura: g.factura
      }));
    const vencimientos = lotes.filter((x) => x.fecha_vencimiento).map((x) => x.dias_para_vencer);
    const novedades = [
      ...new Set(l.llegadas.flatMap((g) => [g.novedad, Number(g.llego) === 0 ? g.estado : null]).filter(Boolean))
    ];

    return {
      ...l,
      texto: prod.texto || l.llegadas[0]?.texto || l.material,
      hora_recibo: horaProveedor.get(l.proveedor_cod) || horaGeneral,
      umb,
      fecha_llegada: envio?.fecha_llegada || null,
      enviado_at: envio?.enviado_at || null,
      pedimos,
      pedido_inicial: pedimos,
      // Parte de lo pedido que fue adicional (después de enviado al proveedor)
      adicional:
        l.adicional_plan ?? l.comerciales.filter((p) => p.adicional).reduce((t, p) => t + Number(p.cantidad), 0),
      total_pedido: totalPedido,
      fuente_total: pedidoDeBodega(l.llegadas) !== null ? 'bodega' : ocSap !== null ? 'oc' : null,
      total_comerciales: totalComerciales,
      llego,
      falta: Math.max(0, redondear(contra - llego, umb)),
      estado,
      reparto,
      lotes,
      vence_en: vencimientos.length ? Math.min(...vencimientos) : null,
      novedades,
      fechas_ingreso: [...new Set(usaSap ? l.entradas.map((o) => o.fecha_documento) : l.llegadas.map((g) => g.fecha_ingreso))].sort(),
      fuente_llego: usaSap ? 'sap' : l.llegadas.length ? 'bodega' : null,
      sin_enviar: sinEnviar,
      // Para el comercial
      mio: asesorCod ? reparto.find((r) => r.asesor_cod === asesorCod) || null : null
    };
  });

  // Llegadas sin pedido en la app (traslados, pedidos por fuera): se suman por factura + producto
  // y van en la misma lista, solo en la vista de todos los proveedores
  if (!asesorCod && !proveedorCod) {
    const grupos = new Map();
    for (const g of sinPedido) {
      const k = `${g.factura}|${g.centro || g.sede}|${g.material}`;
      if (!grupos.has(k)) grupos.set(k, []);
      grupos.get(k).push(g);
    }
    for (const [k, lista] of grupos) {
      const g0 = lista[0];
      const umb = producto.get(g0.material)?.umb || g0.umb || '';
      const pedimos = Math.max(...lista.map((g) => Number(g.pedido) || 0));
      const llego = lista.reduce((t, g) => t + Number(g.llego), 0);
      filas.push({
        clave: `sin|${k}`,
        sin_pedido: true,
        llegada_ids: lista.map((g) => g.id),
        proveedor_cod: null,
        proveedor_nombre: g0.proveedor_texto,
        fecha_pedido: null,
        centro: g0.centro,
        material: g0.material,
        texto: producto.get(g0.material)?.texto || g0.texto || g0.material,
        umb,
        fecha_llegada: null,
        pedimos,
        pedido_inicial: null,
        total_pedido: pedimos,
        fuente_total: 'bodega',
        total_comerciales: 0,
        llego,
        falta: Math.max(0, redondear(pedimos - llego, umb)),
        estado: calcularEstado({ pedimos, llego, fechaLlegada: null, hoy, hayRegistroBodega: true }),
        reparto: [],
        lotes: [],
        vence_en: null,
        novedades: [...new Set(lista.map((g) => g.novedad).filter(Boolean))],
        fechas_ingreso: [...new Set(lista.map((g) => g.fecha_ingreso))].sort(),
        mio: null
      });
    }
  }

  return { hoy, desde, filas };
}