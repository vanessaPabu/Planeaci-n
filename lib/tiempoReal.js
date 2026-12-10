import { supabase } from './supabase.js';
import { invalidarMinimos } from './minimos.js';

// Tablas que cambian el cálculo (si cambian, se vuelve a calcular)
const DEL_CALCULO = new Set([
  'inventario', 'ventas', 'ordenes_compra', 'maestro_productos', 'proveedores', 'proveedor_lineas',
  'proveedor_calendario', 'producto_linea', 'parametros_generales', 'llegadas'
]);
const TABLAS = [...DEL_CALCULO, 'pedidos_comercial', 'pedidos_envio', 'pedidos_proveedor', 'cargas', 'roles'];

let canal = null;
let espera = null;
const pendientes = new Set();

// Avisa a toda la app (evento "datos:cambio") cuando alguien cambia algo en la base
export function escucharCambios() {
  if (!supabase || canal) return;
  canal = supabase.channel('cambios-app');
  for (const tabla of TABLAS) {
    canal.on('postgres_changes', { event: '*', schema: 'public', table: tabla }, () => {
      if (DEL_CALCULO.has(tabla)) invalidarMinimos();
      pendientes.add(tabla);
      // Junta varios cambios seguidos (ej. una carga de archivo) en un solo aviso
      clearTimeout(espera);
      espera = setTimeout(() => {
        const tablas = [...pendientes];
        pendientes.clear();
        if (tablas.includes('cargas')) invalidarMinimos();
        window.dispatchEvent(new CustomEvent('datos:cambio', { detail: { tablas } }));
      }, 800);
    });
  }
  canal.subscribe();
}

export function dejarDeEscuchar() {
  if (canal && supabase) supabase.removeChannel(canal);
  canal = null;
}

// Para las páginas: vuelve a cargar cuando cambian las tablas indicadas (o cualquiera si no se indican)
export function alCambiarDatos(fn, tablas = null) {
  const h = (e) => {
    if (!tablas || e.detail.tablas.some((t) => tablas.includes(t))) fn(e.detail.tablas);
  };
  window.addEventListener('datos:cambio', h);
  return () => window.removeEventListener('datos:cambio', h);
}