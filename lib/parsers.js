// Lectura y limpieza de los archivos de SAP.
// Funciones puras (sin base de datos) para poder probarlas solas.

// "Libre utilización" -> "libre utilizacion", "Trans./Trasl." -> "trans trasl"
export function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Números de SAP: 3630, "3.630", "1.234,56", "5-", "-", ""
export function parseNumero(valor) {
  if (valor === null || valor === undefined) return 0;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : 0;
  let s = String(valor).trim().replace(/\s/g, '');
  if (s === '' || s === '-') return 0;
  let negativo = false;
  if (s.endsWith('-')) { negativo = true; s = s.slice(0, -1); }
  if (s.startsWith('-')) { negativo = true; s = s.slice(1); }
  s = s.replace(/[$]/g, '');
  if (s.includes('.') && s.includes(',')) {
    // 1.234,56 -> punto = miles, coma = decimal
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (s.includes(',')) {
    // 12,5 -> coma decimal
    s = s.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
    // 3.630 / 181.500 -> punto de miles
    s = s.replace(/\./g, '');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negativo ? -n : n;
}

const pad = (n) => String(n).padStart(2, '0');

// Fechas: Date, número de Excel, "1/9/2026" (día/mes/año), "2026-09-01", "01.09.2026"
export function parseFecha(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  if (valor instanceof Date && !isNaN(valor)) {
    return `${valor.getFullYear()}-${pad(valor.getMonth() + 1)}-${pad(valor.getDate())}`;
  }
  if (typeof valor === 'number') {
    // Serial de Excel: días desde 1899-12-30
    const ms = Math.round((valor - 25569) * 86400 * 1000);
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(valor).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const anio = m[3].length === 2 ? `20${m[3]}` : m[3];
    const dia = Number(m[1]);
    const mes = Number(m[2]);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
    return `${anio}-${pad(mes)}-${pad(dia)}`;
  }
  return null;
}

// Códigos de material/centro como texto, sin ".0" ni ceros a la izquierda
export function parseCodigo(valor) {
  if (valor === null || valor === undefined) return '';
  let s = typeof valor === 'number' ? String(Math.trunc(valor)) : String(valor).trim();
  if (/^\d+$/.test(s)) s = s.replace(/^0+(?=\d)/, '');
  return s;
}

// "1000321    ALIMENTOS CARNICOS SAS" -> { cod: "1000321", nombre: "ALIMENTOS CARNICOS SAS" }
export function separarProveedor(valor) {
  const s = String(valor ?? '').trim();
  const m = s.match(/^(\d+)\s+(.*)$/);
  if (m) return { cod: m[1], nombre: m[2].trim() };
  return { cod: '', nombre: s };
}

// ---------------------------------------------------------------------
// Columnas que se esperan en cada archivo (nombres ya normalizados)
// ---------------------------------------------------------------------
export const ESQUEMAS = {
  inventario: {
    nombre: 'Inventario',
    requeridas: ['material', 'centro', 'libre'],
    columnas: {
      material: ['material'],
      texto: ['texto breve de material', 'texto breve'],
      umb: ['unidad medida base'],
      centro: ['centro'],
      nombre_centro: ['nombre 1'],
      almacen: ['almacen'],
      denom_almacen: ['denominacion almacen'],
      libre: ['libre utilizacion'],
      transito: ['trans trasl'],
      calidad: ['en control calidad'],
      valor_libre: ['valor libre util'],
      valor_transito: ['val trans c cond'],
      valor_calidad: ['valor en insp cal'],
      almacenamiento: ['almacenamiento']
    }
  },
  oc: {
    nombre: 'Órdenes de compra',
    requeridas: ['documento', 'centro', 'material', 'por_entregar'],
    columnas: {
      documento: ['documento compras'],
      centro: ['centro'],
      proveedor: ['proveedor centro suministrador', 'proveedor'],
      material: ['material'],
      texto: ['texto breve', 'texto breve de material'],
      cantidad: ['cantidad de pedido'],
      umb_pedido: ['unidad medida pedido'],
      precio_neto: ['precio neto'],
      valor_neto: ['valor neto de pedido'],
      por_entregar: ['por entregar cantidad'],
      por_entregar_valor: ['por entregar valor'],
      fecha_documento: ['fecha documento']
    }
  },
  // Entradas de mercancía de SAP (reporte de movimientos tipo MB51). Se sube en "Órdenes de compra".
  oc_entradas: {
    nombre: 'Entradas de mercancía',
    requeridas: ['documento', 'centro', 'material', 'cantidad', 'fecha_documento'],
    columnas: {
      documento: ['documento material'],
      centro: ['centro'],
      material: ['material'],
      texto: ['texto breve de material', 'texto breve'],
      cantidad: ['ctd en um entrada', 'cantidad en um entrada', 'cantidad'],
      umb_pedido: ['un medida de entrada', 'unidad medida de entrada'],
      valor_neto: ['importe ml'],
      fecha_documento: ['fe contabilizacion', 'fecha de contabilizacion', 'fecha de entrada'],
      fecha_entrada: ['fecha de entrada'],
      hora: ['hora de entrada'],
      almacen: ['almacen'],
      clase_movimiento: ['clase de movimiento', 'clase movimiento'],
      usuario_sap: ['nombre del usuario'],
      cliente: ['cliente'],
      texto_cabecera: ['texto cab documento'],
      referencia: ['referencia']
    }
  },
  maestro: {
    nombre: 'Maestro de productos',
    requeridas: ['material', 'proveedor_nombre'],
    columnas: {
      material: ['material'],
      centro: ['centro'],
      texto: ['texto breve de material', 'texto breve'],
      umb: ['unidad medida base'],
      proveedor_cod: ['cod proveedor', 'codigo proveedor', 'proveedor'],
      proveedor_nombre: ['proveedor sede', 'nombre proveedor'],
      homologo_atl: ['material homologo atlantic de sai', 'material homologo', 'codigo atl'],
      kg_umb: ['kg umb'],
      almacenamiento: ['almacenamiento'],
      origen: ['origen'],
      activo: ['activo inactivo en proveedor', 'activo'],
      critico: ['critico'],
      mts_mto: ['mts mto'],
      vida_util_dias: ['vida util dias', 'vida util'],
      recibir_hasta_dias: ['recibir hasta dias', 'recibir hasta'],
      corta_fecha_dias: ['corta fecha dias', 'corta fecha'],
      portafolio: ['portafolio'],
      categoria: ['categoria'],
      linea: ['linea'],
      marca: ['marca'],
      dia_pedido: ['dia pedido', 'dia de pedido'],
      recibo: ['recibo', 'dia recibo'],
      moq: ['moq'],
      lead_time: ['lt', 'lead time'],
      frecuencia: ['frecuencia'],
      proteccion: ['proteccion', 'porcentaje proteccion']
    }
  },
  recibidor: {
    nombre: 'Recibidor (llegadas)',
    requeridas: ['material', 'fecha_ingreso', 'llego'],
    columnas: {
      sede: ['sede'],
      factura: ['factura', 'documento', 'factura documento'],
      proveedor: ['proveedor'],
      fecha_ingreso: ['fecha de ingreso', 'fecha ingreso', 'fecha de recibo'],
      material: ['codigo afs', 'codigo', 'material'],
      texto: ['nombre del producto', 'producto', 'descripcion'],
      umb: ['unidad de medida', 'unidad medida', 'um'],
      pedido: ['pedido', 'cantidad pedida'],
      llego: ['llego', 'cantidad recibida', 'recibido'],
      diferencia: ['diferencia'],
      estado: ['estado'],
      tipo: ['tipo'],
      lote: ['lote'],
      fecha_vencimiento: ['fecha de vencimiento', 'fecha vencimiento', 'vencimiento'],
      novedad: ['novedad', 'novedades', 'observaciones'],
      recibio: ['recibio', 'recibido por'],
      partes: ['partes'],
      rotulos: ['rotulos'],
      fotos: ['fotos'],
      link: ['link', 'enlace']
    }
  },
  ventas: {
    nombre: 'Ventas',
    requeridas: ['fecha', 'centro', 'material', 'cantidad'],
    columnas: {
      fecha: ['fecha', 'fecha factura', 'fecha de factura', 'fecha documento'],
      centro: ['centro'],
      material: ['material'],
      texto: ['texto breve de material', 'texto breve', 'descripcion'],
      umb: ['unidad medida base', 'umb', 'unidad'],
      cantidad: ['cantidad', 'cantidad facturada', 'ctd facturada', 'unidades'],
      valor: ['valor', 'valor neto', 'venta'],
      asesor_cod: ['codigo asesor', 'cod asesor', 'asesor', 'codigo vendedor', 'cod vendedor', 'vendedor'],
      asesor_nombre: ['nombre asesor', 'nombre vendedor', 'nombre del asesor', 'nombre del vendedor'],
      cliente_cod: ['codigo cliente', 'cod cliente', 'cliente', 'solicitante'],
      cliente_nombre: ['nombre cliente', 'nombre del cliente', 'razon social']
    }
  }
};

// Busca la fila de encabezados (en las primeras 15 filas) y arma el mapa campo -> índice de columna
export function encontrarEncabezados(filas, esquema) {
  const limite = Math.min(filas.length, 15);
  for (let r = 0; r < limite; r++) {
    const celdas = (filas[r] || []).map(normalizar);
    const mapa = {};
    for (const [campo, alias] of Object.entries(esquema.columnas)) {
      const idx = celdas.findIndex((c) => alias.includes(c));
      if (idx !== -1) mapa[campo] = idx;
    }
    if (esquema.requeridas.every((c) => mapa[c] !== undefined)) {
      return { filaEncabezado: r, mapa };
    }
  }
  return null;
}

// Convierte filas (arreglos) en objetos limpios según el tipo de archivo
export function transformar(tipoPedido, filas) {
  let tipo = tipoPedido;
  let esquema = ESQUEMAS[tipo];
  let enc = encontrarEncabezados(filas, esquema);
  // "Órdenes de compra" acepta también el reporte de entradas de mercancía (Documento material, Clase de movimiento…)
  if (!enc && tipo === 'oc') {
    const alt = encontrarEncabezados(filas, ESQUEMAS.oc_entradas);
    if (alt) {
      tipo = 'oc_entradas';
      esquema = ESQUEMAS.oc_entradas;
      enc = alt;
    }
  }
  if (!enc) {
    const faltan = esquema.requeridas
      .map((c) => esquema.columnas[c][0])
      .join(', ');
    if (tipoPedido === 'oc') {
      return {
        error: `No se encontraron las columnas. Para órdenes de compra: ${faltan}. Para entradas de mercancía: Material, Centro, Documento material, Ctd.en UM entrada, Fe.contabilización.`
      };
    }
    return { error: `No se encontraron las columnas obligatorias: ${faltan}.` };
  }

  const { filaEncabezado, mapa } = enc;
  const val = (fila, campo) => (mapa[campo] === undefined ? null : fila[mapa[campo]]);
  const txt = (fila, campo) => {
    const v = val(fila, campo);
    return v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim();
  };
  const registros = [];
  const errores = [];

  for (let r = filaEncabezado + 1; r < filas.length; r++) {
    const fila = filas[r] || [];
    if (fila.every((c) => c === null || c === undefined || String(c).trim() === '')) continue;
    const numFila = r + 1;
    const material = parseCodigo(val(fila, 'material'));
    const centro = parseCodigo(val(fila, 'centro')) || (tipo === 'maestro' ? '*' : '');
    if (!material || (!centro && tipo !== 'recibidor')) {
      errores.push(`Fila ${numFila}: sin ${material ? 'centro' : 'material'}`);
      continue;
    }

    if (tipo === 'inventario') {
      registros.push({
        centro,
        nombre_centro: txt(fila, 'nombre_centro'),
        material,
        texto: txt(fila, 'texto'),
        umb: txt(fila, 'umb'),
        almacen: val(fila, 'almacen') == null ? null : parseCodigo(val(fila, 'almacen')),
        denom_almacen: txt(fila, 'denom_almacen'),
        libre: parseNumero(val(fila, 'libre')) ?? 0,
        transito: parseNumero(val(fila, 'transito')) ?? 0,
        calidad: parseNumero(val(fila, 'calidad')) ?? 0,
        valor_libre: parseNumero(val(fila, 'valor_libre')) ?? 0,
        valor_transito: parseNumero(val(fila, 'valor_transito')) ?? 0,
        valor_calidad: parseNumero(val(fila, 'valor_calidad')) ?? 0,
        almacenamiento: txt(fila, 'almacenamiento')
      });
    }

    if (tipo === 'oc') {
      const documento = parseCodigo(val(fila, 'documento'));
      if (!documento) {
        errores.push(`Fila ${numFila}: sin documento de compras`);
        continue;
      }
      const prov = separarProveedor(val(fila, 'proveedor'));
      registros.push({
        documento,
        centro,
        proveedor_cod: prov.cod || null,
        proveedor_nombre: prov.nombre || null,
        material,
        texto: txt(fila, 'texto'),
        cantidad: parseNumero(val(fila, 'cantidad')) ?? 0,
        umb_pedido: txt(fila, 'umb_pedido'),
        precio_neto: parseNumero(val(fila, 'precio_neto')) ?? 0,
        valor_neto: parseNumero(val(fila, 'valor_neto')) ?? 0,
        por_entregar: parseNumero(val(fila, 'por_entregar')) ?? 0,
        por_entregar_valor: parseNumero(val(fila, 'por_entregar_valor')) ?? 0,
        fecha_documento: parseFecha(val(fila, 'fecha_documento'))
      });
    }

    if (tipo === 'oc_entradas') {
      const documento = parseCodigo(val(fila, 'documento'));
      const fechaDoc = parseFecha(val(fila, 'fecha_documento')) || parseFecha(val(fila, 'fecha_entrada'));
      if (!documento || !fechaDoc) {
        errores.push(`Fila ${numFila}: sin ${documento ? 'fecha de contabilización' : 'documento material'}`);
        continue;
      }
      registros.push({
        documento,
        centro,
        proveedor_cod: null,
        proveedor_nombre: null,
        material,
        texto: txt(fila, 'texto'),
        cantidad: parseNumero(val(fila, 'cantidad')) ?? 0,
        umb_pedido: txt(fila, 'umb_pedido'),
        precio_neto: 0,
        valor_neto: parseNumero(val(fila, 'valor_neto')) ?? 0,
        // Ya entró: no está "por entregar" (no se cuenta como en camino)
        por_entregar: 0,
        por_entregar_valor: 0,
        fecha_documento: fechaDoc,
        clase_movimiento: txt(fila, 'clase_movimiento'),
        referencia: txt(fila, 'referencia'),
        hora: txt(fila, 'hora'),
        almacen: val(fila, 'almacen') == null ? null : parseCodigo(val(fila, 'almacen')),
        usuario_sap: txt(fila, 'usuario_sap')
      });
    }

    if (tipo === 'maestro') {
      // El proveedor es el de "Proveedor sede" (ej. ALPINA). El "Cod Proveedor" del planner es el código del producto en el proveedor.
      const sede = txt(fila, 'proveedor_nombre');
      const proveedorCod = sede ? sede.toUpperCase().replace(/\s+/g, ' ').slice(0, 80) : parseCodigo(val(fila, 'proveedor_cod'));
      if (!proveedorCod) {
        errores.push(`Fila ${numFila}: sin proveedor`);
        continue;
      }
      const diasEntero = (campo) => {
        const n = parseNumero(val(fila, campo));
        return n === null || n === 0 ? null : Math.round(n);
      };
      const kg = parseNumero(val(fila, 'kg_umb'));
      registros.push({
        centro,
        material,
        texto: txt(fila, 'texto'),
        umb: txt(fila, 'umb'),
        proveedor_cod: proveedorCod,
        proveedor_nombre: txt(fila, 'proveedor_nombre'),
        homologo_atl: val(fila, 'homologo_atl') == null ? null : parseCodigo(val(fila, 'homologo_atl')) || null,
        kg_umb: kg === null || kg === 0 ? null : kg,
        almacenamiento: txt(fila, 'almacenamiento'),
        origen: txt(fila, 'origen'),
        activo: txt(fila, 'activo'),
        critico: txt(fila, 'critico'),
        mts_mto: txt(fila, 'mts_mto'),
        vida_util_dias: diasEntero('vida_util_dias'),
        recibir_hasta_dias: diasEntero('recibir_hasta_dias'),
        corta_fecha_dias: diasEntero('corta_fecha_dias'),
        portafolio: txt(fila, 'portafolio'),
        categoria: txt(fila, 'categoria'),
        linea: txt(fila, 'linea'),
        marca: txt(fila, 'marca'),
        dia_pedido: txt(fila, 'dia_pedido'),
        recibo: txt(fila, 'recibo'),
        moq: parseNumero(val(fila, 'moq')),
        lead_time: diasEntero('lead_time'),
        frecuencia: parseNumero(val(fila, 'frecuencia')),
        proteccion: parseNumero(val(fila, 'proteccion'))
      });
    }

    if (tipo === 'recibidor') {
      const fechaIngreso = parseFecha(val(fila, 'fecha_ingreso'));
      if (!fechaIngreso) {
        errores.push(`Fila ${numFila}: fecha de ingreso no válida`);
        continue;
      }
      const texto = (campo) => {
        const v = txt(fila, campo);
        return v === null ? null : v.slice(0, 500);
      };
      registros.push({
        sede: texto('sede'),
        factura: val(fila, 'factura') == null || String(val(fila, 'factura')).trim() === ''
          ? `SIN FACTURA ${fechaIngreso}`
          : parseCodigo(val(fila, 'factura')),
        proveedor_texto: texto('proveedor'),
        fecha_ingreso: fechaIngreso,
        material,
        texto: texto('texto'),
        umb: texto('umb'),
        pedido: parseNumero(val(fila, 'pedido')) ?? 0,
        llego: parseNumero(val(fila, 'llego')) ?? 0,
        diferencia: parseNumero(val(fila, 'diferencia')) ?? 0,
        estado: texto('estado'),
        tipo: texto('tipo'),
        lote: texto('lote'),
        fecha_vencimiento: parseFecha(val(fila, 'fecha_vencimiento')),
        novedad: texto('novedad'),
        recibio: texto('recibio'),
        partes: texto('partes'),
        rotulos: texto('rotulos'),
        fotos: texto('fotos'),
        link: texto('link')
      });
    }

    if (tipo === 'ventas') {
      const fecha = parseFecha(val(fila, 'fecha'));
      const cantidad = parseNumero(val(fila, 'cantidad'));
      if (!fecha) {
        errores.push(`Fila ${numFila}: fecha no válida`);
        continue;
      }
      if (cantidad === null) {
        errores.push(`Fila ${numFila}: cantidad no válida`);
        continue;
      }
      registros.push({
        fecha,
        centro,
        material,
        texto: txt(fila, 'texto'),
        umb: txt(fila, 'umb'),
        cantidad,
        valor: parseNumero(val(fila, 'valor')) ?? 0,
        asesor_cod: parseCodigo(val(fila, 'asesor_cod')) || '',
        asesor_nombre: txt(fila, 'asesor_nombre'),
        cliente_cod: parseCodigo(val(fila, 'cliente_cod')) || '',
        cliente_nombre: txt(fila, 'cliente_nombre')
      });
    }
  }

  // Ventas: se suman las filas del mismo día + centro + material + asesor + cliente
  if (tipo === 'ventas') {
    const porDia = new Map();
    for (const v of registros) {
      const k = `${v.fecha}|${v.centro}|${v.material}|${v.asesor_cod}|${v.cliente_cod}`;
      const prev = porDia.get(k);
      if (prev) {
        prev.cantidad += v.cantidad;
        prev.valor += v.valor;
      } else {
        porDia.set(k, { ...v });
      }
    }
    return { registros: [...porDia.values()], errores };
  }

  if (tipo === 'maestro') {
    const unicos = new Map();
    for (const m of registros) unicos.set(`${m.centro}|${m.material}`, m);
    return { registros: [...unicos.values()], errores };
  }

  return { registros, errores, formato: tipo };
}

// ---------------------------------------------------------------------
// Ventas de archivos muy grandes: se procesan fila por fila (sin tener todo el archivo en memoria)
// y se van sumando por día + centro + material + asesor + cliente.
//   centros: centros de trabajo a cargar (null = todos)
// ---------------------------------------------------------------------
export function crearAcumuladorVentas(centros) {
  const esquema = ESQUEMAS.ventas;
  const centrosOk = centros ? new Set(centros.map(String)) : null;
  const primeras = [];
  let mapa = null;
  let numFila = 0;
  const porDia = new Map();
  const asesores = new Map();
  const clientes = new Map();
  const productos = new Map();
  const errores = [];
  let omitidas = 0;
  let deOtrosCentros = 0;
  let leidas = 0;

  const val = (fila, campo) => (mapa[campo] === undefined ? null : fila[mapa[campo]]);
  const txt = (fila, campo) => {
    const v = val(fila, campo);
    return v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim();
  };
  const omitir = (msg) => {
    omitidas++;
    if (errores.length < 10) errores.push(msg);
  };

  function procesar(fila) {
    if (!fila || fila.every((c) => c === null || c === undefined || String(c).trim() === '')) return;
    leidas++;
    const material = parseCodigo(val(fila, 'material'));
    const centro = parseCodigo(val(fila, 'centro'));
    if (!material || !centro) {
      // Líneas de adorno de SAP (----, totales) no cuentan como error
      if (!/^[-=*\s|]*$/.test(fila.join(''))) omitir(`Fila ${numFila}: sin ${material ? 'centro' : 'material'}`);
      return;
    }
    if (centrosOk && !centrosOk.has(centro)) {
      deOtrosCentros++;
      return;
    }
    const fecha = parseFecha(val(fila, 'fecha'));
    if (!fecha) return omitir(`Fila ${numFila}: fecha no válida`);
    const cantidad = parseNumero(val(fila, 'cantidad'));
    if (cantidad === null) return omitir(`Fila ${numFila}: cantidad no válida`);
    const valor = parseNumero(val(fila, 'valor')) ?? 0;
    const asesor = parseCodigo(val(fila, 'asesor_cod')) || '';
    const cliente = parseCodigo(val(fila, 'cliente_cod')) || '';
    const k = `${fecha}|${centro}|${material}|${asesor}|${cliente}`;
    const prev = porDia.get(k);
    if (prev) {
      prev.cantidad += cantidad;
      prev.valor += valor;
    } else {
      const texto = txt(fila, 'texto');
      const umb = txt(fila, 'umb');
      porDia.set(k, { fecha, centro, material, texto, umb, cantidad, valor, asesor_cod: asesor, cliente_cod: cliente });
      if (!productos.has(material) || (texto && !productos.get(material).texto)) productos.set(material, { material, texto, umb });
    }
    if (asesor) asesores.set(asesor, txt(fila, 'asesor_nombre') || asesores.get(asesor) || null);
    if (cliente) clientes.set(cliente, txt(fila, 'cliente_nombre') || clientes.get(cliente) || null);
  }

  return {
    // Recibe una fila (arreglo de celdas). Devuelve un error si no encuentra los encabezados.
    agregar(fila) {
      numFila++;
      if (mapa) return procesar(fila);
      primeras.push(fila);
      const enc = encontrarEncabezados(primeras, esquema);
      if (enc) {
        mapa = enc.mapa;
        const resto = primeras.slice(enc.filaEncabezado + 1);
        const base = numFila - resto.length;
        resto.forEach((f, i) => {
          numFila = base + i + 1;
          procesar(f);
        });
        numFila = base + resto.length;
        primeras.length = 0;
      } else if (primeras.length >= 15) {
        const faltan = esquema.requeridas.map((c) => esquema.columnas[c][0]).join(', ');
        throw new Error(`No se encontraron las columnas obligatorias: ${faltan}.`);
      }
    },
    get leidas() {
      return leidas;
    },
    terminar() {
      if (!mapa) {
        const faltan = esquema.requeridas.map((c) => esquema.columnas[c][0]).join(', ');
        throw new Error(`No se encontraron las columnas obligatorias: ${faltan}.`);
      }
      return {
        registros: [...porDia.values()],
        asesores: [...asesores],
        clientes: [...clientes],
        productos: [...productos.values()],
        errores,
        omitidas,
        deOtrosCentros,
        leidas
      };
    }
  };
}
