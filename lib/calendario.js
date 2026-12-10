// Calendario de pedidos de los proveedores.
// Días: 1 = lunes ... 7 = domingo

export const DIAS = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
export const DIAS_CORTOS = ['', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

// Día de la semana (1-7) de una fecha YYYY-MM-DD
export function diaSemana(fechaISO) {
  const d = new Date(`${fechaISO}T12:00:00Z`).getUTCDay(); // 0 = domingo
  return d === 0 ? 7 : d;
}

// Próximo pedido normal (no adicional) desde hoy, contando hoy.
// calendario: [{ dia_pedido, dias_entrega, adicional }]
export function proximoPedido(calendario, hoyISO) {
  const normales = (calendario || []).filter((c) => !c.adicional);
  if (!normales.length) return null;
  const hoy = diaSemana(hoyISO);
  for (let offset = 0; offset < 7; offset++) {
    const dia = ((hoy - 1 + offset) % 7) + 1;
    const c = normales.find((x) => x.dia_pedido === dia);
    if (c) {
      const dias = Number(c.dias_entrega);
      return {
        dia_pedido: c.dia_pedido,
        dias_entrega: dias,
        en_dias: offset,
        texto: `${DIAS_CORTOS[c.dia_pedido]} · tarda ${dias} ${dias === 1 ? 'día' : 'días'}`
      };
    }
  }
  return null;
}

// Próximos DOS pedidos normales desde hoy (contando hoy) y cuándo llega cada uno.
//   llegada = días desde hoy hasta que llega ese pedido
// diasEntregaFijo: si el producto tiene sus propios días de entrega, reemplaza los del calendario
export function ventanasPedido(calendario, hoyISO, diasEntregaFijo = null) {
  const normales = (calendario || []).filter((c) => !c.adicional);
  if (!normales.length) return null;
  const hoy = diaSemana(hoyISO);
  const pedidos = [];
  for (let offset = 0; offset < 21 && pedidos.length < 2; offset++) {
    const dia = ((hoy - 1 + offset) % 7) + 1;
    const c = normales.find((x) => x.dia_pedido === dia);
    if (c) {
      const tarda = diasEntregaFijo ?? Number(c.dias_entrega);
      pedidos.push({ dia_pedido: dia, en_dias: offset, dias_entrega: tarda, llegada: offset + tarda });
    }
  }
  const [p1, p2] = pedidos;
  // El siguiente pedido siempre debe llegar después del primero
  const llegada2 = Math.max(p2.llegada, p1.llegada + 1);
  return {
    proximo: { ...p1, texto: `${DIAS_CORTOS[p1.dia_pedido]} · tarda ${p1.dias_entrega} ${p1.dias_entrega === 1 ? 'día' : 'días'}` },
    siguiente: { ...p2, llegada: llegada2 }
  };
}
