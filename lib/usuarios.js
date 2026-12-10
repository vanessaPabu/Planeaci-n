import { db } from './supabase.js';

export const ROLES = [
  { id: 'admin', nombre: 'Administrador', descripcion: 'Ve todo y administra usuarios.' },
  { id: 'planeacion', nombre: 'Planeación', descripcion: 'Ve y usa todos los módulos, menos Usuarios.' },
  { id: 'comercial', nombre: 'Comercial', descripcion: 'Solo ve COMERCIAL (Montar y Seguimiento).' }
];

// Permisos que se pueden dar a un rol (Configuración › Roles y permisos)
export const PERMISOS = [
  { grupo: 'Inicio', id: 'inicio_planeacion', nombre: 'Inicio de planeación (tablero completo)' },
  { grupo: 'Inicio', id: 'inicio_comercial', nombre: 'Inicio del comercial (sus pedidos, llegadas y vencimientos)' },
  { grupo: 'Pantallas', id: 'cargas', nombre: 'Carga de información' },
  { grupo: 'Pantallas', id: 'inventario', nombre: 'Estado de inventario' },
  { grupo: 'Pantallas', id: 'pedidos_proveedores', nombre: 'Pedidos a proveedores' },
  { grupo: 'Pantallas', id: 'cumplimiento', nombre: 'Cumplimiento de pedidos' },
  { grupo: 'Pantallas', id: 'vencimientos', nombre: 'Control de vencimientos' },
  { grupo: 'Pantallas', id: 'planner', nombre: 'Planner de abastecimiento' },
  { grupo: 'Pantallas', id: 'solicitud', nombre: 'Solicitud de pedido' },
  { grupo: 'Pantallas', id: 'seguimiento', nombre: 'Seguimiento de pedidos' },
  { grupo: 'Pantallas', id: 'proveedores', nombre: 'Proveedores y productos' },
  { grupo: 'Pantallas', id: 'usuarios', nombre: 'Usuarios, roles y permisos' },
  { grupo: 'Pantallas', id: 'historial', nombre: 'Historial de movimientos' },
  { grupo: 'Acciones', id: 'editar_datos', nombre: 'Cargar archivos y modificar datos (proveedores, pedidos de todos)' },
  { grupo: 'Acciones', id: 'enviar_proveedor', nombre: 'Marcar pedidos como enviados al proveedor' },
  { grupo: 'Acciones', id: 'eliminar_pedidos', nombre: 'Eliminar pedidos' },
  { grupo: 'Acciones', id: 'ver_todos_comerciales', nombre: 'Ver y pedir como cualquier comercial' },
  { grupo: 'Acciones', id: 'eliminar_productos', nombre: 'Eliminar productos y proveedores' },
  { grupo: 'Acciones', id: 'eliminar_vencimientos', nombre: 'Eliminar productos de Control de vencimientos' }
];

// Permisos de los roles de siempre (por si todavía no se ha corrido el script 20)
const POR_DEFECTO = {
  admin: PERMISOS.map((p) => p.id).filter((p) => p !== 'inicio_comercial' && p !== 'eliminar_vencimientos'),
  planeacion: PERMISOS.map((p) => p.id).filter((p) => !['usuarios', 'historial', 'inicio_comercial', 'eliminar_vencimientos'].includes(p)),
  comercial: ['inicio_comercial', 'solicitud', 'seguimiento', 'vencimientos']
};

// Usuario que tiene la sesión abierta (su fila en la tabla usuarios) con los permisos de su rol
export async function perfilActual() {
  const { data: s } = await db().auth.getUser();
  const user = s?.user;
  if (!user) return null;
  const { data, error } = await db().from('usuarios').select('*').eq('id', user.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { id: user.id, email: user.email, sinPerfil: true, permisos: [] };
  const { data: rol } = await db().from('roles').select('nombre, permisos').eq('id', data.rol).maybeSingle();
  return { ...data, rol_nombre: rol?.nombre || data.rol, permisos: rol?.permisos || POR_DEFECTO[data.rol] || [] };
}

// ---------- Roles ----------
export async function listarRoles() {
  const { data, error } = await db().from('roles').select('*').order('nombre');
  if (error) {
    if (/roles/i.test(error.message)) throw new Error('Falta ejecutar el script 20_roles_historial.sql en Supabase.');
    throw new Error(error.message);
  }
  return data || [];
}

export async function guardarRol({ id, nombre, descripcion, permisos, nuevo }) {
  const limpio = String(nombre || '').trim();
  if (!limpio) throw new Error('Falta el nombre del rol.');
  const datos = {
    nombre: limpio.slice(0, 60),
    descripcion: String(descripcion || '').trim().slice(0, 200) || null,
    permisos: [...new Set(permisos || [])],
    updated_at: new Date().toISOString()
  };
  if (nuevo) {
    const codigo = limpio
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 40);
    const { error } = await db().from('roles').insert({ id: codigo, ...datos });
    if (error) throw new Error(/duplicate/i.test(error.message) ? 'Ya existe un rol con ese nombre.' : error.message);
    return;
  }
  const { error } = await db().from('roles').update(datos).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function eliminarRol(id) {
  const { count } = await db().from('usuarios').select('id', { count: 'exact', head: true }).eq('rol', id);
  if (count) throw new Error(`No se puede eliminar: ${count} usuario(s) tienen este rol.`);
  const { error } = await db().from('roles').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

// ---------- Historial de movimientos ----------
export async function historialMovimientos({ modulo = null, pagina = 0, porPagina = 10 } = {}) {
  const { data, error } = await db().rpc('fn_historial', { p_modulo: modulo, p_desde: pagina * porPagina, p_cantidad: porPagina });
  if (error) {
    if (/fn_historial/i.test(error.message)) throw new Error('Falta ejecutar el script 20_roles_historial.sql en Supabase.');
    throw new Error(error.message);
  }
  return { filas: data || [], total: Number(data?.[0]?.total || 0) };
}

export async function listarUsuarios() {
  const { data, error } = await db().from('usuarios').select('*').order('nombre');
  if (error) throw new Error(error.message);
  return data || [];
}

// Cambios que no tocan el login (los hace el administrador directo en la tabla)
export async function actualizarUsuario(id, datos) {
  const permitido = {};
  for (const c of ['nombre', 'rol', 'activo', 'recibe_alertas', 'codigo_asesor', 'telefono']) {
    if (datos[c] !== undefined) permitido[c] = datos[c];
  }
  if (permitido.nombre !== undefined && !String(permitido.nombre).trim()) throw new Error('Falta el nombre.');
  if (permitido.codigo_asesor !== undefined) {
    permitido.codigo_asesor = String(permitido.codigo_asesor || '').trim() || null;
  }
  if (permitido.telefono !== undefined) permitido.telefono = String(permitido.telefono || '').replace(/[^\d+]/g, '') || null;
  if (permitido.rol === 'comercial' && permitido.codigo_asesor !== undefined && !permitido.codigo_asesor) {
    throw new Error('Los comerciales deben tener su código de comercial.');
  }
  permitido.updated_at = new Date().toISOString();
  const { error } = await db().from('usuarios').update(permitido).eq('id', id);
  if (error) {
    if (/usuarios_codigo_asesor_unico|duplicate key/i.test(error.message)) {
      throw new Error('Ese código de comercial ya está asignado a otro usuario.');
    }
    throw new Error(error.message);
  }
}

// Lo que toca el login (crear, contraseña, eliminar) va por la función segura de Supabase
async function funcionAdmin(cuerpo) {
  const { data, error } = await db().functions.invoke('usuarios-admin', { body: cuerpo });
  if (error) {
    let mensaje = error.message;
    let estado = null;
    try {
      estado = error.context?.status ?? null;
      const detalle = await error.context?.json();
      if (detalle?.error) mensaje = detalle.error;
      else if (detalle?.message) mensaje = detalle.message;
    } catch {
      // sin detalle
    }
    if (estado === 404) {
      mensaje = 'No se encontró la función "usuarios-admin" en Supabase (404). Revisa el nombre y que esté desplegada.';
    } else if (error.name === 'FunctionsFetchError') {
      mensaje = `No hubo conexión con la función "usuarios-admin": ${error.context?.message || error.message}`;
    } else if (estado) {
      mensaje = `${mensaje} (código ${estado})`;
    }
    throw new Error(mensaje);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

// Crea el usuario (login) y luego le guarda el código de comercial
export async function crearUsuario(datos) {
  const codigo = String(datos.codigo_asesor || '').trim();
  if (datos.rol === 'comercial' && !codigo) throw new Error('Los comerciales deben tener su código de comercial.');
  if (codigo) {
    const { data: existe } = await db().from('usuarios').select('id').eq('codigo_asesor', codigo).maybeSingle();
    if (existe) throw new Error('Ese código de comercial ya está asignado a otro usuario.');
  }
  const { telefono, ...resto } = datos;
  const r = await funcionAdmin({ accion: 'crear', ...resto });
  const extra = {};
  if (codigo) extra.codigo_asesor = codigo;
  const tel = String(telefono || '').replace(/[^\d+]/g, '');
  if (tel) extra.telefono = tel;
  if (Object.keys(extra).length && r?.id) {
    const { error } = await db().from('usuarios').update(extra).eq('id', r.id);
    if (error) {
      if (/telefono/i.test(error.message)) throw new Error('Usuario creado. Falta ejecutar el script 18_ajustes.sql para guardar el teléfono.');
      throw new Error(`Usuario creado, pero no se guardaron todos los datos: ${error.message}`);
    }
  }
  return r;
}
export const cambiarPassword = (id, password) => funcionAdmin({ accion: 'cambiar_password', id, password });
export const cambiarEmail = (id, email) => funcionAdmin({ accion: 'cambiar_email', id, email });
export const eliminarUsuario = (id) => funcionAdmin({ accion: 'eliminar', id });