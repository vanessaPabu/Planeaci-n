// Lee un archivo de ventas grande en segundo plano (sin congelar la pantalla).
// CSV / TXT: se lee por partes (sirve para archivos de cientos de MB).
// Excel: se lee completo; para archivos muy grandes es mejor guardarlo como CSV.
import * as XLSX from 'xlsx';
import { crearAcumuladorVentas } from './parsers.js';

const avisar = (d) => self.postMessage(d);

// Separa una línea de texto en celdas, respetando comillas ("a;b" es una sola celda)
function dividir(linea, sep) {
  if (!linea.includes('"')) return linea.split(sep);
  const celdas = [];
  let actual = '';
  let comillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (comillas) {
      if (c === '"' && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else if (c === '"') comillas = false;
      else actual += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) {
      celdas.push(actual);
      actual = '';
    } else actual += c;
  }
  celdas.push(actual);
  return celdas;
}

// Adivina el separador mirando las primeras líneas: tabulador, punto y coma, coma o barra
function separadorDe(texto) {
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20);
  let mejor = ',';
  let max = 0;
  for (const s of ['\t', ';', '|', ',']) {
    const n = Math.max(0, ...lineas.map((l) => l.split(s).length - 1));
    if (n > max) {
      max = n;
      mejor = s;
    }
  }
  return mejor;
}

// UTF-8 o Windows (los archivos de SAP a veces vienen con tildes en formato Windows)
async function codificacionDe(archivo) {
  const bytes = new Uint8Array(await archivo.slice(0, 256 * 1024).arrayBuffer());
  let fin = bytes.length;
  if (archivo.size > bytes.length) {
    const nl = bytes.lastIndexOf(10);
    if (nl > 0) fin = nl;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, fin));
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

async function leerTexto(archivo, acum) {
  const cod = await codificacionDe(archivo);
  const lector = archivo.stream().pipeThrough(new TextDecoderStream(cod)).getReader();
  let sep = null;
  let resto = '';
  let pendiente = ''; // línea con comillas abiertas que sigue en la siguiente
  let leido = 0;
  let ultimoAviso = 0;
  for (;;) {
    const { value, done } = await lector.read();
    if (value) {
      leido += value.length;
      resto += value;
      if (sep === null) sep = separadorDe(resto);
      const lineas = resto.split('\n');
      resto = lineas.pop();
      for (let linea of lineas) {
        if (linea.endsWith('\r')) linea = linea.slice(0, -1);
        if (pendiente) {
          linea = `${pendiente}\n${linea}`;
          pendiente = '';
        }
        if ((linea.match(/"/g) || []).length % 2 === 1) {
          pendiente = linea;
          continue;
        }
        let celdas = dividir(linea, sep);
        if (sep === '|') celdas = celdas.map((c) => c.trim());
        acum.agregar(celdas);
      }
      // El tamaño en caracteres es aproximado al de bytes; sirve para la barra de avance
      if (leido - ultimoAviso > 2_000_000) {
        ultimoAviso = leido;
        avisar({ tipo: 'progreso', fase: 'leyendo', avance: Math.min(0.99, leido / archivo.size), filas: acum.leidas });
      }
    }
    if (done) break;
  }
  const ultima = pendiente ? `${pendiente}\n${resto}` : resto;
  if (ultima.trim()) acum.agregar(dividir(ultima.replace(/\r$/, ''), sep || ','));
}

async function leerExcel(archivo, acum) {
  avisar({ tipo: 'progreso', fase: 'abriendo', avance: 0, filas: 0 });
  const libro = XLSX.read(await archivo.arrayBuffer(), { type: 'array', dense: true, cellDates: false, sheets: 0 });
  const hoja = libro.Sheets[libro.SheetNames[0]];
  const filas = hoja['!data'] || [];
  for (let i = 0; i < filas.length; i++) {
    const f = filas[i];
    acum.agregar(f ? Array.from(f, (c) => (c ? c.v : null)) : []);
    filas[i] = null; // libera memoria a medida que avanza
    if (i % 20000 === 0) avisar({ tipo: 'progreso', fase: 'leyendo', avance: i / filas.length, filas: acum.leidas });
  }
}

self.onmessage = async (e) => {
  const { archivo, centros } = e.data;
  try {
    const acum = crearAcumuladorVentas(centros);
    const nombre = archivo.name.toLowerCase();
    if (/\.(xlsx|xlsm|xls)$/.test(nombre)) await leerExcel(archivo, acum);
    else await leerTexto(archivo, acum);
    avisar({ tipo: 'listo', resultado: acum.terminar() });
  } catch (err) {
    const msg = String(err?.message || err);
    avisar({
      tipo: 'error',
      mensaje: /memory|allocation|Array buffer|Invalid string length/i.test(msg)
        ? 'El archivo es demasiado grande para abrirlo como Excel. Ábrelo en Excel, guárdalo como «CSV UTF-8 (delimitado por comas)» y súbelo así.'
        : msg
    });
  }
};
