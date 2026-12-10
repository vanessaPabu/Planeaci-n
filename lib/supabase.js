import { createClient } from '@supabase/supabase-js';

// Datos de conexión (van en el archivo .env de la raíz del proyecto).
// La clave publishable es pública por diseño: la seguridad la dan el inicio de sesión y las reglas RLS.
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const configurado = Boolean(url && key);

export const supabase = configurado
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true } })
  : null;

export function db() {
  if (!supabase) {
    throw new Error('Falta configurar VITE_SUPABASE_URL y VITE_SUPABASE_PUBLISHABLE_KEY en el archivo .env');
  }
  return supabase;
}

// Supabase devuelve máximo 1000 filas por consulta: esto trae todas, por páginas.
// construir = () => consulta nueva (ej. () => db().from('tabla').select('*'))
export async function traerTodo(construir, tamPagina = 1000) {
  const filas = [];
  for (let desde = 0; ; desde += tamPagina) {
    const { data, error } = await construir().range(desde, desde + tamPagina - 1);
    if (error) throw new Error(error.message);
    filas.push(...(data || []));
    if (!data || data.length < tamPagina) break;
  }
  return filas;
}
