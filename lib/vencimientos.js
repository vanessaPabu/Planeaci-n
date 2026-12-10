import { db } from './supabase.js';

const falta15 = (e) =>
  /fn_lotes|fn_avisos|avisos_vencimiento/i.test(e?.message || '')
    ? new Error('Falta ejecutar el script 15_vencimientos.sql en Supabase.')
    : new Error(e?.message || 'Error');

// Lotes que siguen en inventario (últimos 120 días de llegadas), con responsable
export async function cargarLotes() {
  const { data, error } = await db().rpc('fn_lotes', { p_dias: 120 });
  if (error) throw falta15(error);
  return (data || []).filter((l) => Number(l.queda) > 0);
}

// Historial de lo que se venció (últimos 90 días)
export async function historialVencidos() {
  const desde = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const { data, error } = await db()
    .from('avisos_vencimiento')
    .select('asesor_cod, cantidad, material, fecha_vencimiento')
    .eq('tipo', 'vencido')
    .gte('fecha_vencimiento', desde);
  if (error) throw falta15(error);
  return data || [];
}

// Envía ya los avisos del día (normalmente corren solos de lunes a viernes a las 7 a. m.)
export async function enviarAvisosAhora() {
  const { data, error } = await db().rpc('fn_avisos_vencimiento');
  if (error) throw falta15(error);
  return data || 0;
}

// Elimina un lote (la fila de la llegada). Requiere el permiso "eliminar_vencimientos".
export async function eliminarLote(llegadaId) {
  const { error } = await db().rpc('fn_eliminar_lote', { p_llegada_id: llegadaId });
  if (error) {
    const m = error.message || '';
    if (/no tienes permiso/i.test(m)) {
      throw new Error('Tu rol no tiene el permiso «Eliminar productos de vencimientos». Actívalo en Configuración › Roles y permisos, guarda y vuelve a entrar.');
    }
    if (/tiene_permiso/i.test(m)) throw new Error('Falta ejecutar el script 20_roles_historial.sql en Supabase (y luego el 23).');
    if (/fn_eliminar_lote|could not find the function|schema cache/i.test(m)) throw new Error('Falta ejecutar el script 23_eliminar_lote.sql en Supabase.');
    throw new Error(`No se pudo eliminar: ${m}`);
  }
}