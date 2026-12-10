// Configuración de la planeación.
// Por ahora vive aquí (en memoria). Más adelante se pasa a la base de datos
// y se edita desde el módulo Configuración.
//
// - proveedores: TODOS los proveedores que maneja planeación (salen en "A pedir").
// - gruposPedido: lo que ve COMERCIAL en "Montar" y "Seguimiento".
//   Cada grupo agrupa uno o varios proveedores.
//   Si un proveedor no está en ningún grupo, solo lo ve planeación.

export const proveedores = [
  { id: '1000321', nombre: 'ALIMENTOS CÁRNICOS SAS' },
  { id: 'colanta', nombre: 'COLANTA' },
  { id: 'alpina', nombre: 'ALPINA' },
  { id: 'prov-pva', nombre: 'PROVEEDOR PVA (ejemplo)' },
  { id: 'prov-fresco', nombre: 'PROVEEDOR FRESCO (ejemplo)' },
  { id: 'prov-solo-planeacion', nombre: 'OTRO PROVEEDOR (solo planeación, ejemplo)' }
];

export const gruposPedido = [
  { id: 'pva', nombre: 'Pedido PVA', proveedores: ['prov-pva'] },
  { id: 'fresco', nombre: 'Pedido Fresco', proveedores: ['prov-fresco'] },
  { id: 'carnicos', nombre: 'Pedido Cárnicos', proveedores: ['1000321'] },
  { id: 'colanta', nombre: 'Pedido Colanta', proveedores: ['colanta'] },
  { id: 'alpina', nombre: 'Pedido Alpina', proveedores: ['alpina'] }
];
