// Arma el árbol del menú según los permisos del rol del usuario.
// Cada hoja trae su "path" (ruta del frontend), el permiso que necesita y una descripción.
export async function construirMenu(permisos = []) {
  const tiene = (p) => permisos.includes(p);
  const venc = {
    id: 'vencimientos',
    label: 'Control de vencimientos',
    path: '/vencimientos',
    permiso: 'vencimientos',
    descripcion: 'Lotes en inventario, cuándo vencen y quién es el responsable.'
  };

  const menu = [
    {
      id: 'cargas',
      label: 'Carga de información',
      path: '/cargas',
      permiso: 'cargas',
      descripcion: 'Ventas, inventario, órdenes de compra y llegadas.'
    },
    {
      id: 'planeacion',
      label: 'PLANEACIÓN',
      children: [
        { id: 'inventario', label: 'Estado de inventario', path: '/planeacion/inventario', permiso: 'inventario', descripcion: 'Inventario, mínimo, máximo y sugerido de cada producto.' },
        { id: 'a-pedir', label: 'Pedidos a proveedores', path: '/planeacion/a-pedir', permiso: 'pedidos_proveedores', descripcion: 'Proveedores que se piden hoy y lo que hay que pedirles.' },
        { id: 'pedido-llegada', label: 'Cumplimiento de pedidos', path: '/planeacion/pedido-vs-llegada', permiso: 'cumplimiento', descripcion: 'Lo que se pidió, lo que llegó y lo que falta.' },
        venc,
        { id: 'analista', label: 'Planner de abastecimiento', path: '/planeacion/analista', permiso: 'planner', descripcion: 'Todas las columnas del cálculo, con su fórmula.' }
      ]
    },
    {
      id: 'comercial',
      label: 'COMERCIAL',
      children: [
        { id: 'montar', label: 'Solicitud de pedido', path: '/comercial/montar', permiso: 'solicitud', descripcion: 'Elige el proveedor y monta tu pedido.' },
        { id: 'seguimiento', label: 'Seguimiento de pedidos', path: '/comercial/seguimiento', permiso: 'seguimiento', descripcion: 'Lo que pediste, lo que llegó y con qué vencimiento.' },
        { ...venc, id: 'vencimientos-com' }
      ]
    },
    {
      id: 'configuracion',
      label: 'CONFIGURACIÓN',
      children: [
        { id: 'proveedores', label: 'Proveedores y productos', path: '/configuracion/proveedores', permiso: 'proveedores', descripcion: 'Días de pedido, entrega y productos de cada proveedor.' },
        { id: 'usuarios', label: 'Usuarios', path: '/configuracion/usuarios', permiso: 'usuarios', descripcion: 'Usuarios, contraseñas, código comercial y teléfono.' },
        { id: 'roles', label: 'Roles y permisos', path: '/configuracion/roles', permiso: 'usuarios', descripcion: 'Crear roles y elegir qué puede ver y hacer cada uno.' },
        { id: 'logo', label: 'Logo de la empresa', path: '/configuracion/logo', permiso: 'usuarios', descripcion: 'Cargar el logo oficial que se ve en toda la app.' },
        { id: 'historial', label: 'Historial de movimientos', path: '/configuracion/historial', permiso: 'historial', descripcion: 'Quién hizo qué y cuándo, por módulo.' }
      ]
    }
  ];

  const filtrado = menu
    .map((m) => (m.children ? { ...m, children: m.children.filter((c) => tiene(c.permiso)) } : m))
    .filter((m) => (m.children ? m.children.length > 0 : tiene(m.permiso)));

  // Control de vencimientos va una sola vez: en PLANEACIÓN si la tiene, si no en COMERCIAL
  const plan = filtrado.find((m) => m.id === 'planeacion');
  const conVencEnPlan = plan?.children.some((c) => c.id === 'vencimientos') && plan.children.length > 1;
  return filtrado
    .map((m) => {
      if (m.id === 'planeacion' && !conVencEnPlan) return { ...m, children: m.children.filter((c) => c.id !== 'vencimientos') };
      if (m.id === 'comercial' && conVencEnPlan) return { ...m, children: m.children.filter((c) => c.id !== 'vencimientos-com') };
      return m;
    })
    .filter((m) => !m.children || m.children.length > 0);
}