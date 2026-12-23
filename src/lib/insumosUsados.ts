// =====================================================================
// INSUMOS USADOS — cuántas cápsulas, bolsas, cucharitas, etiquetas y gramos
// de materia prima se fueron en un período.
//
// Se puede contar de dos formas:
//
// · "Según lo que salió" (la que se usa por defecto): cada unidad vendida o
//   sacada como consumo interno se multiplica por la receta ACTUAL de su
//   producto. Es la que sirve para estimar compras, porque la venta (pedidos
//   de la tienda + lo cargado acá) se registra completa, y la producción no
//   siempre: hay productos que se embolsan sin pasar por "Produje".
//
// · "Según lo producido": suma lo que la base realmente descontó en cada
//   producción registrada, con la receta que tenía ese día.
//
// En las dos se suman además las salidas directas del insumo (consumo interno
// o salida cargada sobre el insumo mismo, no sobre un producto).
// =====================================================================
import { buscarItem, esUnidadDeStock } from './helpers';
import type { BaseItem, Categoria, DBState, MateriaPrima, Movimiento } from './types';

export type BaseCalculo = 'salidas' | 'produccion';

export interface AporteProducto {
  codigo: string;
  nombre: string;
  /** Unidades del producto en el período */
  unidades: number;
  /** Cuánto del insumo se llevaron esas unidades */
  cantidad: number;
}

export interface FilaInsumo {
  categoria: Exclude<Categoria, 'producto'>;
  codigo: string;
  nombre: string;
  /** g / ml / u. Vacío en materia prima que todavía no se pasó a gramos */
  unidad: string;
  /** La materia prima no está en g/ml/u: el total puede no ser real */
  unidadDudosa: boolean;
  total: number;
  porReceta: number;
  directo: number;
  stock: number | null;
  /** El código de la receta no existe en el inventario */
  inexistente: boolean;
  productos: AporteProducto[];
}

export interface ResultadoInsumos {
  filas: FilaInsumo[];
  /** Unidades de producto que entraron en la cuenta */
  unidadesProducto: number;
  /** Productos con salida en el período pero sin receta: no suman nada */
  sinReceta: { codigo: string; nombre: string; unidades: number }[];
  /** Pedidos distintos de la tienda (para estimar bolsas o cajas de envío) */
  pedidosTienda: number;
}

const SALIDAS = new Set(['venta', 'consumo_interno']);

export function calcularInsumosUsados(
  state: DBState,
  movimientos: Movimiento[],
  base: BaseCalculo
): ResultadoInsumos {
  const filas = new Map<string, FilaInsumo>();
  const aportes = new Map<string, Map<string, AporteProducto>>();
  const sinReceta = new Map<string, { codigo: string; nombre: string; unidades: number }>();
  const pedidos = new Set<string>();
  let unidadesProducto = 0;

  const fila = (categoria: FilaInsumo['categoria'], codigo: string, nombreMov?: string) => {
    const k = categoria + '|' + codigo;
    let f = filas.get(k);
    if (!f) {
      const item: BaseItem | undefined = buscarItem(state, categoria, codigo);
      const unidadMP =
        categoria === 'materia_prima' ? ((item as MateriaPrima | undefined)?.unidad ?? '').trim() : 'u';
      f = {
        categoria,
        codigo,
        nombre: item?.nombre ?? nombreMov ?? codigo,
        unidad: categoria === 'materia_prima' ? unidadMP : 'u',
        unidadDudosa: categoria === 'materia_prima' && !esUnidadDeStock(unidadMP),
        total: 0,
        porReceta: 0,
        directo: 0,
        stock: item ? item.actual : null,
        inexistente: !item,
        productos: [],
      };
      filas.set(k, f);
    }
    return f;
  };

  const aportar = (f: FilaInsumo, prodCodigo: string, prodNombre: string, unidades: number, cant: number) => {
    const k = f.categoria + '|' + f.codigo;
    let m = aportes.get(k);
    if (!m) aportes.set(k, (m = new Map()));
    const a = m.get(prodCodigo) ?? { codigo: prodCodigo, nombre: prodNombre, unidades: 0, cantidad: 0 };
    a.unidades += unidades;
    a.cantidad += cant;
    m.set(prodCodigo, a);
  };

  for (const m of movimientos) {
    if (m.tipo === 'venta' && m.origen === 'tienda' && m.referencia) pedidos.add(m.referencia);

    // Salida directa de un insumo, etiqueta o materia prima
    if (m.categoria !== 'producto') {
      if (!SALIDAS.has(m.tipo)) continue;
      const f = fila(m.categoria, m.codigo, m.nombre);
      f.directo += m.cantidad;
      f.total += m.cantidad;
      continue;
    }

    if (base === 'salidas') {
      if (!SALIDAS.has(m.tipo)) continue;
      unidadesProducto += m.cantidad;
      const producto = state.productos.find((p) => p.codigo === m.codigo);
      const bom = producto?.bom ?? [];
      if (!bom.length) {
        const s = sinReceta.get(m.codigo) ?? { codigo: m.codigo, nombre: producto?.nombre ?? m.nombre, unidades: 0 };
        s.unidades += m.cantidad;
        sinReceta.set(m.codigo, s);
        continue;
      }
      for (const linea of bom) {
        const cant = linea.cantidad * m.cantidad;
        const f = fila(linea.categoria, linea.codigo);
        f.porReceta += cant;
        f.total += cant;
        aportar(f, m.codigo, producto?.nombre ?? m.nombre, m.cantidad, cant);
      }
    } else {
      if (m.tipo !== 'produccion') continue;
      unidadesProducto += m.cantidad;
      if (!m.componentes?.length) {
        const s = sinReceta.get(m.codigo) ?? { codigo: m.codigo, nombre: m.nombre, unidades: 0 };
        s.unidades += m.cantidad;
        sinReceta.set(m.codigo, s);
        continue;
      }
      for (const c of m.componentes) {
        if (c.categoria === 'producto') continue; // un combo que arma otros productos
        const f = fila(c.categoria, c.codigo, c.nombre);
        f.porReceta += c.cantidad;
        f.total += c.cantidad;
        aportar(f, m.codigo, m.nombre, m.cantidad, c.cantidad);
      }
    }
  }

  for (const [k, f] of filas) {
    f.productos = Array.from(aportes.get(k)?.values() ?? []).sort((a, b) => b.cantidad - a.cantidad);
  }

  return {
    filas: Array.from(filas.values())
      .filter((f) => f.total !== 0)
      .sort((a, b) => b.total - a.total),
    unidadesProducto,
    sinReceta: Array.from(sinReceta.values()).filter((s) => s.unidades > 0).sort((a, b) => b.unidades - a.unidades),
    pedidosTienda: pedidos.size,
  };
}

/**
 * Cuántos días cubre el período, para pasar el consumo a un ritmo diario. Un
 * mes que todavía no terminó cuenta hasta hoy, no hasta el día 30.
 */
export function diasDelPeriodo(lim: { desde: number; hasta: number } | null, movimientos: Movimiento[]): number {
  const ahora = Date.now();
  let desde = lim?.desde;
  if (desde === undefined) {
    desde = ahora;
    for (const m of movimientos) {
      const t = new Date(m.fecha).getTime();
      if (t < desde) desde = t;
    }
  }
  const hasta = Math.min(lim?.hasta ?? ahora, ahora);
  return Math.max(1, (hasta - desde) / 864e5);
}
