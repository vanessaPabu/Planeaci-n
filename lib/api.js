// Funciones que usan las pantallas. Hablan directo con Supabase (no hay servidor propio).
import { supabase, db, configurado } from './lib/supabase.js';
import { construirMenu } from './lib/menu.js';
import { procesarArchivo, estadoCargas, historialCargas, subirVentasGrandes } from './lib/cargas.js';
import {
  obtenerMinimos,
  invalidarMinimos,
  leerParametrosGenerales,
  guardarParametrosGenerales,
  guardarParametrosProducto
} from './lib/minimos.js';
import { listarProveedores, guardarProveedor , resumenProveedores, productosDeProveedor, buscarProductos, asignarProducto, quitarProducto, guardarDatosProducto, eliminarProducto, eliminarProveedor, analizarListaProveedores, aplicarListaProveedores, todosLosProductos } from './lib/proveedores.js';
import { cargarMontar, agregarAlPedido, editarMiPedido, quitarMiPedido, marcarEnviado , listarAsesores , eliminarLineaPedido , nombresProductos , eliminarLlegadas } from './lib/pedidos.js';
import { cargarAPedir, guardarAPedir, descargarExcel } from './lib/aPedir.js';
import { cargarSeguimiento } from './lib/seguimiento.js';
import { cargarLotes, historialVencidos, enviarAvisosAhora, eliminarLote } from './lib/vencimientos.js';
import { cargarTablero, cargarTendencia } from './lib/tablero.js';
import { listarNotificaciones, marcarLeidas } from './lib/notificaciones.js';
import {
  perfilActual,
  listarUsuarios,
  actualizarUsuario,
  crearUsuario,
  cambiarPassword,
  cambiarEmail,
  eliminarUsuario,
  listarRoles,
  guardarRol,
  eliminarRol,
  historialMovimientos
} from './lib/usuarios.js';

const MAX_MB = 80;
const MAX_MB_VENTAS = 1000; // CSV o TXT de ventas: se lee por partes

// Después de guardar algo: avisa a toda la app al instante (sin esperar a la base)
function avisar(tablas, recalcular = true) {
  if (recalcular) invalidarMinimos();
  window.dispatchEvent(new CustomEvent('datos:cambio', { detail: { tablas } }));
}
const conAviso = (fn, tablas, recalcular = true) => async (...args) => {
  const r = await fn(...args);
  avisar(tablas, recalcular);
  return r;
};

export const sesion = {
  configurado,
  actual: async () => {
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session;
  },
  entrar: async (email, password) => {
    const { error } = await db().auth.signInWithPassword({ email, password });
    if (error) throw new Error(error.message === 'Invalid login credentials' ? 'Correo o contraseña incorrectos.' : error.message);
  },
  salir: async () => {
    if (supabase) await supabase.auth.signOut();
  },
  alCambiar: (fn) => {
    if (!supabase) return () => {};
    const { data } = supabase.auth.onAuthStateChange((evento, s) => fn(s, evento));
    return () => data.subscription.unsubscribe();
  }
};

export const api = {
  perfil: () => perfilActual(),
  nombresProveedores: async () => {
    const { data } = await db().from('proveedores').select('cod, nombre');
    return Object.fromEntries((data || []).map((p) => [p.cod, p.nombre || p.cod]));
  },
  menu: (permisos) => construirMenu(permisos),

  // Módulo 0: Cargas SAP
  estadoCargas: () => estadoCargas(),
  historialCargas: (pagina = 0) => historialCargas(pagina),
  subirCarga: async (tipo, formData, onProgreso) => {
    const archivo = formData.get('archivo');
    if (!archivo) throw new Error('No se recibió ningún archivo.');
    // Ventas: se lee en segundo plano y por partes (sirve para archivos de cientos de MB)
    if (tipo === 'ventas') {
      if (archivo.size > MAX_MB_VENTAS * 1024 * 1024) throw new Error(`El archivo pesa más de ${MAX_MB_VENTAS} MB. Divídelo en dos.`);
      const r = await subirVentasGrandes({ archivo, onProgreso });
      avisar(['cargas', 'ventas']);
      return r;
    }
    if (archivo.size > MAX_MB * 1024 * 1024) throw new Error(`El archivo pesa más de ${MAX_MB} MB.`);
    const datos = await archivo.arrayBuffer();
    const r = await procesarArchivo({
      tipo,
      buffer: datos,
      nombreArchivo: archivo.name,
      fechaDatos: formData.get('fecha') || null
    });
    avisar(['cargas', tipo]);
    return r;
  },

  // Módulo 1: Inventario y mínimos
  minimos: (centro) => obtenerMinimos({ centro: centro || null }),
  parametrosGenerales: () => leerParametrosGenerales(),
  guardarParametrosGenerales: conAviso(guardarParametrosGenerales, ['parametros_generales']),
  guardarParametrosProducto: (datos) => guardarParametrosProducto(datos),

  // Configuración › Proveedores
  proveedores: () => listarProveedores(),
  guardarProveedor: conAviso(guardarProveedor, ['proveedores']),

  // Comercial › Montar
  montar: (opciones) => cargarMontar(opciones),
  agregarAlPedido: conAviso(agregarAlPedido, ['pedidos_comercial'], false),
  editarMiPedido: conAviso(editarMiPedido, ['pedidos_comercial'], false),
  quitarMiPedido: conAviso(quitarMiPedido, ['pedidos_comercial'], false),
  marcarEnviado: conAviso(marcarEnviado, ['pedidos_envio', 'pedidos_comercial'], false),

  // Planeación › A pedir
  aPedir: (opciones) => cargarAPedir(opciones),
  guardarAPedir: conAviso(guardarAPedir, ['pedidos_proveedor'], false),
  descargarPedidoExcel: (datos) => descargarExcel(datos),

  // Seguimiento / Pedido vs llegada
  seguimiento: (opciones) => cargarSeguimiento(opciones),

  asesores: () => listarAsesores(),
  nombresProductos: (m) => nombresProductos(m),
  eliminarLineaPedido: conAviso(eliminarLineaPedido, ['pedidos_comercial', 'pedidos_proveedor'], false),
  eliminarLlegadas: conAviso(eliminarLlegadas, ['llegadas']),

  // Productos de cada proveedor
  productosDeProveedor: (cod) => productosDeProveedor(cod),
  todosLosProductos: () => todosLosProductos(),
  buscarProductos: (q) => buscarProductos(q),
  asignarProducto: conAviso(asignarProducto, ['maestro_productos']),
  quitarProducto: conAviso(quitarProducto, ['maestro_productos']),
  guardarDatosProducto: (d) => guardarDatosProducto(d),
  eliminarProducto: conAviso(eliminarProducto, ['maestro_productos']),
  eliminarProveedor: conAviso(eliminarProveedor, ['proveedores']),
  analizarListaProveedores: async (archivo) => {
    const { leerArchivo } = await import('./lib/cargas.js');
    return analizarListaProveedores(leerArchivo(await archivo.arrayBuffer()));
  },
  aplicarListaProveedores: conAviso(aplicarListaProveedores, ['proveedores', 'maestro_productos']),

  // Elegir proveedor (A pedir / Montar)
  resumenProveedores: (opciones) => resumenProveedores(opciones),

  // Vencimientos
  lotes: () => cargarLotes(),
  eliminarLote: conAviso(eliminarLote, ['llegadas']),
  historialVencidos: () => historialVencidos(),
  enviarAvisosAhora: () => enviarAvisosAhora(),

  // Inicio (tablero)
  tablero: (o) => cargarTablero(o),
  tendencia: (o) => cargarTendencia(o),

  // Notificaciones (campanita)
  notificaciones: () => listarNotificaciones(),
  marcarLeidas: (ids) => marcarLeidas(ids),

  // Configuración › Usuarios (solo administrador)
  usuarios: () => listarUsuarios(),
  actualizarUsuario: (id, datos) => actualizarUsuario(id, datos),
  crearUsuario: (datos) => crearUsuario(datos),
  cambiarPassword: (id, password) => cambiarPassword(id, password),
  cambiarEmail: (id, email) => cambiarEmail(id, email),
  roles: () => listarRoles(),
  guardarRol: (d) => guardarRol(d),
  eliminarRol: (id) => eliminarRol(id),
  historial: (o) => historialMovimientos(o),
  eliminarUsuario: (id) => eliminarUsuario(id)
};
