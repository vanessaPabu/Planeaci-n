import { db } from './supabase.js';

// Notificaciones del usuario que tiene la sesión (las más nuevas primero)
export async function listarNotificaciones(limite = 30) {
  const { data, error } = await db()
    .from('notificaciones')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limite);
  if (error) {
    // Si todavía no existe la tabla (script 12 sin correr), no rompe la app
    if (/notificaciones/i.test(error.message)) return [];
    throw new Error(error.message);
  }
  return data || [];
}

export async function marcarLeidas(ids) {
  if (!ids.length) return;
  const { error } = await db().from('notificaciones').update({ leida: true }).in('id', ids);
  if (error) throw new Error(error.message);
}
