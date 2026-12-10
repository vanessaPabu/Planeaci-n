import { useEffect, useState } from 'react';
import { db, configurado } from './supabase.js';

// Logo de la empresa: se guarda en Supabase (tabla marca_app, script 26) y se copia en el
// navegador para que aparezca al instante la próxima vez.
const LLAVE = 'marca_app';
const EVENTO = 'marca:cambio';

function leerLocal() {
  try {
    return JSON.parse(localStorage.getItem(LLAVE)) || { logo: null, nombre: null };
  } catch {
    return { logo: null, nombre: null };
  }
}
function guardarLocal(m) {
  try {
    localStorage.setItem(LLAVE, JSON.stringify(m));
  } catch {
    /* sin espacio: no pasa nada, se vuelve a pedir a Supabase */
  }
}

let actual = leerLocal();
let pedido = null;

// Pone el logo como ícono de la pestaña del navegador
function aplicarIcono(logo) {
  for (const rel of ['icon', 'apple-touch-icon']) {
    const el = document.querySelector(`link[rel="${rel}"]`);
    if (!el) continue;
    if (!el.dataset.original) el.dataset.original = el.getAttribute('href');
    el.setAttribute('href', logo || el.dataset.original);
  }
}

function publicar(m) {
  actual = m;
  guardarLocal(m);
  aplicarIcono(m.logo);
  window.dispatchEvent(new CustomEvent(EVENTO, { detail: m }));
}

export async function cargarMarca() {
  if (!configurado) return actual;
  if (!pedido) {
    pedido = db()
      .from('marca_app')
      .select('logo, nombre')
      .eq('id', 1)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) return actual; // si falta el script 26 se sigue con el logo por defecto
        const m = { logo: data?.logo || null, nombre: data?.nombre || null };
        publicar(m);
        return m;
      })
      .finally(() => {
        pedido = null;
      });
  }
  return pedido;
}

export async function guardarMarca({ logo, nombre }) {
  const { data: u } = await db().auth.getUser();
  const { data, error } = await db()
    .from('marca_app')
    .update({ logo: logo || null, nombre: nombre?.trim() || null, updated_at: new Date().toISOString(), updated_by: u?.user?.id || null })
    .eq('id', 1)
    .select('logo, nombre');
  if (error) {
    if (/marca_app/i.test(error.message)) throw new Error('Falta ejecutar el script 26_logo_empresa.sql en Supabase.');
    throw new Error(error.message);
  }
  if (!data?.length) throw new Error('No tienes permiso para cambiar el logo (se necesita el permiso de Usuarios).');
  publicar({ logo: data[0].logo, nombre: data[0].nombre });
}

// Hook: devuelve { logo, nombre } y se actualiza solo cuando alguien lo cambia
export function useMarca() {
  const [m, setM] = useState(actual);
  useEffect(() => {
    const fn = (e) => setM(e.detail);
    window.addEventListener(EVENTO, fn);
    aplicarIcono(actual.logo);
    cargarMarca();
    return () => window.removeEventListener(EVENTO, fn);
  }, []);
  return m;
}

// ---------- imágenes ----------
function cargarImagen(src) {
  return new Promise((ok, mal) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => mal(new Error('No se pudo leer la imagen. Usa PNG, JPG, WEBP o SVG.'));
    img.src = src;
  });
}
function leerArchivo(archivo) {
  return new Promise((ok, mal) => {
    const r = new FileReader();
    r.onload = () => ok(r.result);
    r.onerror = () => mal(new Error('No se pudo leer el archivo.'));
    r.readAsDataURL(archivo);
  });
}

// Achica el logo (máx. 512 px) y lo deja en PNG con fondo transparente
export async function prepararLogo(archivo) {
  if (!archivo) throw new Error('Elige una imagen.');
  if (!/^image\/(png|jpe?g|webp|svg\+xml|gif)$/i.test(archivo.type)) throw new Error('El logo debe ser una imagen PNG, JPG, WEBP o SVG.');
  if (archivo.size > 5 * 1024 * 1024) throw new Error('La imagen pesa más de 5 MB. Usa una más liviana.');
  const img = await cargarImagen(await leerArchivo(archivo));
  const ancho = img.naturalWidth || 512;
  const alto = img.naturalHeight || 512;
  const escala = Math.min(1, 512 / Math.max(ancho, alto));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(ancho * escala));
  c.height = Math.max(1, Math.round(alto * escala));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

// Íconos cuadrados para la app instalada en el celular (van en la carpeta public)
export async function generarIconos(logo, fondo = '#ffffff') {
  const img = await cargarImagen(logo);
  const hacer = (lado, margen) => {
    const c = document.createElement('canvas');
    c.width = lado;
    c.height = lado;
    const x = c.getContext('2d');
    x.fillStyle = fondo;
    x.fillRect(0, 0, lado, lado);
    const util = lado * (1 - margen * 2);
    const e = Math.min(util / img.naturalWidth, util / img.naturalHeight);
    const w = img.naturalWidth * e;
    const h = img.naturalHeight * e;
    x.drawImage(img, (lado - w) / 2, (lado - h) / 2, w, h);
    return c.toDataURL('image/png');
  };
  return [
    { nombre: 'favicon.png', url: hacer(64, 0.04) },
    { nombre: 'apple-touch-icon.png', url: hacer(180, 0.1) },
    { nombre: 'icono-192.png', url: hacer(192, 0.1) },
    { nombre: 'icono-512.png', url: hacer(512, 0.1) },
    { nombre: 'icono-maskable.png', url: hacer(512, 0.2) }
  ];
}