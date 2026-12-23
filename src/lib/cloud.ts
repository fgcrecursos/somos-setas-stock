// =====================================================================
// Capa de datos: traduce entre el estado que usa la app (DBState) y las
// tablas st_items / st_movimientos de Supabase.
//
// Cada ítem se guarda con sus campos "vivos" en columnas (nombre, actual,
// mínimo) y el resto de la ficha —tipo, presentación, receta, lote…— en la
// columna `data`. Así la base puede sumar y restar stock sin tener que
// entender la forma de cada categoría.
// =====================================================================
import { sb } from './supabase';
import type {
  Categoria,
  DBState,
  Etiqueta,
  Insumo,
  LineaSinMapear,
  MateriaPrima,
  Movimiento,
  PedidoTienda,
  Producto,
  SkuMap,
} from './types';

const PAGINA = 1000; // límite por consulta de Supabase

export const CATEGORIAS: Categoria[] = [
  'producto',
  'insumo',
  'insumo_interno',
  'etiqueta',
  'materia_prima',
];

interface ItemRow {
  categoria: Categoria;
  codigo: string;
  nombre: string;
  actual: number | string;
  minimo: number | string;
  data: Record<string, unknown>;
}

export function estadoVacio(): DBState {
  return {
    productos: [],
    insumos: [],
    insumosInternos: [],
    etiquetas: [],
    materiaPrima: [],
    movimientos: [],
  };
}

/** Dónde vive cada categoría dentro del estado */
function bucket(state: DBState, categoria: Categoria): any[] {
  switch (categoria) {
    case 'producto':
      return state.productos;
    case 'insumo':
      return state.insumos;
    case 'insumo_interno':
      return state.insumosInternos;
    case 'etiqueta':
      return state.etiquetas;
    case 'materia_prima':
      return state.materiaPrima;
  }
}

function toRow(categoria: Categoria, item: any): ItemRow {
  const { codigo, nombre, actual, minimo, ...resto } = item;
  return {
    categoria,
    codigo: String(codigo),
    nombre: nombre ?? '',
    actual: Number(actual) || 0,
    minimo: Number(minimo) || 0,
    data: resto,
  };
}

function fromRow(row: ItemRow): any {
  return {
    ...(row.data ?? {}),
    codigo: row.codigo,
    nombre: row.nombre ?? '',
    actual: Number(row.actual) || 0,
    minimo: Number(row.minimo) || 0,
  };
}

function movFromRow(row: any): Movimiento {
  return {
    id: row.id,
    fecha: row.fecha,
    tipo: row.tipo,
    categoria: row.categoria,
    codigo: row.codigo,
    nombre: row.nombre ?? '',
    cantidad: Number(row.cantidad) || 0,
    nota: row.nota ?? undefined,
    componentes: row.componentes ?? [],
    usuario: row.usuario ?? undefined,
    origen: row.origen ?? 'plataforma',
    referencia: row.referencia ?? undefined,
    anterior: row.anterior != null ? Number(row.anterior) : undefined,
    resultante: row.resultante != null ? Number(row.resultante) : undefined,
    incidencia: row.incidencia ?? undefined,
  };
}

/** Trae de la nube todo el inventario y el historial. */
export async function traerTodo(): Promise<DBState> {
  const state = estadoVacio();

  // Inventario (paginado: son cientos de filas y podrían pasar el tope de 1000)
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb
      .from('st_items')
      .select('*')
      .order('categoria')
      .order('codigo')
      .range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    const filas = (data ?? []) as ItemRow[];
    for (const fila of filas) bucket(state, fila.categoria).push(fromRow(fila));
    if (filas.length < PAGINA) break;
  }

  // Historial, del más nuevo al más viejo. El orden lleva el id como
  // desempate: ordenando sólo por fecha, dos movimientos del mismo instante
  // (un pedido de la tienda descuenta varios a la vez) podían caer en
  // páginas distintas en cada consulta y uno quedaba afuera de la lista.
  // Si entra un movimiento nuevo mientras se pagina, corre todo un lugar y
  // el último de una página se repite en la siguiente: se descarta por id.
  const vistos = new Set<string>();
  for (let desde = 0; ; desde += PAGINA) {
    const { data, error } = await sb
      .from('st_movimientos')
      .select('*')
      .order('fecha', { ascending: false })
      .order('id', { ascending: false })
      .range(desde, desde + PAGINA - 1);
    if (error) throw new Error(error.message);
    const filas = data ?? [];
    for (const fila of filas) {
      if (vistos.has(fila.id)) continue;
      vistos.add(fila.id);
      state.movimientos.push(movFromRow(fila));
    }
    if (filas.length < PAGINA) break;
  }

  return state;
}

/** ¿Hay algo cargado en la nube? (para saber si hace falta la carga inicial) */
export async function contarItems(): Promise<number> {
  const { count, error } = await sb
    .from('st_items')
    .select('codigo', { count: 'exact', head: true });
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * Sube el estado completo: la carga inicial de la base. Sólo agrega lo que
 * falta: si un ítem o un movimiento ya existe, queda como está (nunca se
 * pisa una ficha ni un stock cargado por el equipo).
 */
export async function subirTodo(state: DBState): Promise<void> {
  const filas: ItemRow[] = [];
  for (const categoria of CATEGORIAS) {
    for (const item of bucket(state, categoria)) filas.push(toRow(categoria, item));
  }

  for (let i = 0; i < filas.length; i += 200) {
    const { error } = await sb
      .from('st_items')
      .upsert(filas.slice(i, i + 200), { onConflict: 'categoria,codigo', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }

  const movs = state.movimientos.map((m) => ({
    id: m.id,
    fecha: m.fecha,
    tipo: m.tipo,
    categoria: m.categoria,
    codigo: m.codigo,
    nombre: m.nombre,
    cantidad: m.cantidad,
    nota: m.nota ?? null,
    componentes: m.componentes ?? [],
    anterior: m.anterior ?? null,
    resultante: m.resultante ?? null,
    incidencia: m.incidencia ?? null,
  }));
  for (let i = 0; i < movs.length; i += 200) {
    const { error } = await sb
      .from('st_movimientos')
      .upsert(movs.slice(i, i + 200), { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }
}

/** Campos de la ficha que se comparan al fusionar (todo menos el stock) */
function camposFicha(item: any): Record<string, unknown> {
  const { codigo: _c, actual: _a, ...resto } = item ?? {};
  return resto;
}

const igual = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Lo que la base tiene hoy de una ficha, con la marca de su última escritura */
async function leerFicha(
  categoria: Categoria,
  codigo: string
): Promise<{ item: any; updatedAt: string | null } | null> {
  const { data, error } = await sb
    .from('st_items')
    .select('*')
    .eq('categoria', categoria)
    .eq('codigo', codigo)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  return { item: fromRow(data as ItemRow), updatedAt: (data as any).updated_at ?? null };
}

export class ConflictoFicha extends Error {}

/**
 * Guarda la ficha de un ítem que YA existe y devuelve cómo quedó.
 *
 * El stock NO viaja: si alguien vendió mientras el formulario estaba abierto,
 * guardar la ficha pisaría esa venta. El cambio de stock (si lo hubo) va
 * aparte por st_aplicar, que bloquea la fila.
 *
 * Tampoco se pisa lo que cambió otra persona: `base` es la ficha tal como se
 * vio al abrir el formulario. Sólo viajan los campos que esta persona tocó
 * (contra `base`), aplicados sobre lo que la base tiene HOY. Antes se mandaba
 * la ficha entera y, si dos personas editaban el mismo ítem (o la receta
 * cambiaba por un conteo de materia prima), el último en guardar borraba lo
 * del otro sin aviso. Si los dos tocaron el mismo campo con valores
 * distintos, no se elige por nadie: se avisa.
 *
 * La escritura sólo prende si la fila sigue con la marca `updated_at` que se
 * leyó: si alguien escribió en el medio, se vuelve a leer y a fusionar.
 */
export async function guardarItem(categoria: Categoria, item: any, base?: any): Promise<any> {
  const tocados = camposFicha(item);
  if (base) {
    const antes = camposFicha(base);
    for (const k of Object.keys(tocados)) if (igual(tocados[k], antes[k])) delete tocados[k];
    // Un campo que estaba y se vació en el formulario también es un cambio
    for (const k of Object.keys(antes)) if (!(k in camposFicha(item))) tocados[k] = null;
  }

  for (let intento = 0; intento < 4; intento++) {
    const hoy = await leerFicha(categoria, item.codigo);
    if (!hoy)
      throw new Error(
        'Este ítem ya no está en el inventario (lo pudo haber eliminado otra persona). No se guardó nada.'
      );

    if (base) {
      const enBase = camposFicha(hoy.item);
      const antes = camposFicha(base);
      const choques = Object.keys(tocados).filter(
        (k) => !igual(enBase[k], antes[k]) && !igual(enBase[k], tocados[k])
      );
      if (choques.length)
        throw new ConflictoFicha(
          `Mientras editabas, otra persona cambió ${choques.join(', ')} de ${item.codigo}. ` +
            'No se guardó nada para no borrar su cambio: cerrá, volvé a abrir la ficha y cargalo de nuevo.'
        );
    }

    const final = { ...hoy.item, ...(base ? tocados : camposFicha(item)), codigo: item.codigo };
    const fila: any = toRow(categoria, final);
    delete fila.actual;
    fila.updated_at = new Date().toISOString();

    // La última vuelta escribe sin la condición de la marca: la fusión ya se
    // hizo sobre lo que había hace instantes, y la marca puede no compararse
    // bien si la base la guarda con más decimales de los que devuelve.
    let q = sb.from('st_items').update(fila).eq('categoria', categoria).eq('codigo', item.codigo);
    if (hoy.updatedAt && intento < 3) q = q.eq('updated_at', hoy.updatedAt);
    const { data, error } = await q.select('codigo');
    if (error) throw new Error(error.message);
    if ((data ?? []).length) return { ...final, actual: hoy.item.actual };
    // Alguien escribió en el medio (una venta mueve updated_at): otra vuelta
  }
  throw new Error('El ítem está cambiando mucho en este momento. Esperá unos segundos y volvé a guardar.');
}

/**
 * Da de alta una fila nueva. Es un INSERT y no un upsert a propósito: si otra
 * persona cargó el mismo código mientras tanto, falla en vez de pisarle la
 * ficha y el stock (así se perdió la creatina que cargó Matías el 15/09).
 */
export async function insertarItem(categoria: Categoria, item: any): Promise<void> {
  const { error } = await sb.from('st_items').insert(toRow(categoria, item));
  if (error) {
    if (error.code === '23505' || /duplicate key/i.test(error.message))
      throw new Error(
        `Ya existe un ítem con el código ${item.codigo}. Actualizá la página: alguien lo cargó recién.`
      );
    throw new Error(error.message);
  }
}

/** El stock real de un ítem en la base, en este momento */
export async function leerActual(categoria: Categoria, codigo: string): Promise<number | null> {
  const { data, error } = await sb
    .from('st_items')
    .select('actual')
    .eq('categoria', categoria)
    .eq('codigo', codigo)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? Number(data.actual) || 0 : null;
}

/**
 * Un ítem cambió de código: los vínculos con la tienda y los pedidos ya
 * descontados tienen que seguir apuntando a él. Si no, las ventas de la web
 * dejan de descontar y editar un pedido viejo descontaría todo de nuevo.
 */
export async function renombrarEnTienda(
  categoria: Categoria,
  viejo: string,
  nuevo: string
): Promise<{ vinculos: number; pedidos: number }> {
  const vinc = await sb
    .from('st_sku_map')
    .update({ codigo: nuevo, updated_at: new Date().toISOString() })
    .eq('categoria', categoria)
    .eq('codigo', viejo)
    .select('producto_id');
  if (vinc.error) throw new Error(vinc.error.message);

  const peds = await sb
    .from('st_pedidos')
    .select('order_id, lineas')
    .contains('lineas', [{ categoria, codigo: viejo }]);
  if (peds.error) throw new Error(peds.error.message);
  for (const p of peds.data ?? []) {
    const lineas = ((p.lineas ?? []) as any[]).map((l) =>
      l.categoria === categoria && l.codigo === viejo ? { ...l, codigo: nuevo } : l
    );
    const { error } = await sb.from('st_pedidos').update({ lineas }).eq('order_id', p.order_id);
    if (error) throw new Error(error.message);
  }
  // Las reservas de pedidos confirmados también. Si la base todavía no tiene
  // la columna (falta correr descuento_en_preparacion_2026-11-16.sql), no hay
  // nada que renombrar.
  const res = await sb
    .from('st_pedidos')
    .select('order_id, reservado')
    .contains('reservado', [{ categoria, codigo: viejo }]);
  for (const p of res.error ? [] : res.data ?? []) {
    const reservado = ((p.reservado ?? []) as any[]).map((l) =>
      l.categoria === categoria && l.codigo === viejo ? { ...l, codigo: nuevo } : l
    );
    const { error } = await sb.from('st_pedidos').update({ reservado }).eq('order_id', p.order_id);
    if (error) throw new Error(error.message);
  }
  // Componentes de combos (st_sku_combo). Sin la tabla todavía, no hay nada.
  await sb
    .from('st_sku_combo')
    .update({ codigo: nuevo, updated_at: new Date().toISOString() })
    .eq('categoria', categoria)
    .eq('codigo', viejo);
  return { vinculos: vinc.data?.length ?? 0, pedidos: peds.data?.length ?? 0 };
}

/** Presentaciones de la tienda que descuentan de este ítem (activas) */
export async function vinculosDeItem(
  categoria: Categoria,
  codigo: string
): Promise<{ producto_id: string; pres_id: string }[]> {
  const { data, error } = await sb
    .from('st_sku_map')
    .select('producto_id, pres_id, activo')
    .eq('categoria', categoria)
    .eq('codigo', codigo);
  if (error) throw new Error(error.message);
  return (data ?? []).filter((r: any) => r.activo !== false);
}

export async function borrarItem(categoria: Categoria, codigo: string): Promise<void> {
  const { error } = await sb
    .from('st_items')
    .delete()
    .eq('categoria', categoria)
    .eq('codigo', codigo);
  if (error) throw new Error(error.message);
}

export interface Delta {
  categoria: Categoria;
  codigo: string;
  /** Cuánto sumar (negativo para descontar) */
  delta?: number;
  /** O el valor exacto al que hay que dejarlo (conteo físico) */
  set?: number;
}

export interface Resultante {
  categoria: Categoria;
  codigo: string;
  anterior: number;
  actual: number;
}

/**
 * Aplica los descuentos en la base y registra el movimiento, todo junto.
 * La base hace `actual = actual + delta` sobre la fila bloqueada, así que si
 * dos personas venden al mismo tiempo cada descuento se aplica sobre el stock
 * real del momento y no sobre la copia que tenía cargada cada navegador.
 */
export interface Omitido {
  categoria: Categoria;
  codigo: string;
}

export async function aplicarMovimiento(
  deltas: Delta[],
  mov: Movimiento | null
): Promise<{
  resultantes: Resultante[];
  movimiento: Movimiento | null;
  omitidos: Omitido[];
  incidencia: string | null;
}> {
  const { data, error } = await sb.rpc('st_aplicar', {
    p_deltas: deltas,
    p_mov: mov
      ? {
          id: mov.id,
          fecha: mov.fecha,
          tipo: mov.tipo,
          categoria: mov.categoria,
          codigo: mov.codigo,
          nombre: mov.nombre,
          cantidad: mov.cantidad,
          nota: mov.nota ?? null,
          componentes: mov.componentes ?? [],
          origen: mov.origen ?? 'plataforma',
          referencia: mov.referencia ?? null,
        }
      : null,
  });
  if (error) throw new Error(error.message);
  const res = (data ?? {}) as any;
  const incidencia = res.incidencia ?? null;
  return {
    resultantes: ((res.resultantes ?? []) as any[]).map((r) => ({
      categoria: r.categoria,
      codigo: r.codigo,
      anterior: Number(r.anterior) || 0,
      actual: Number(r.actual) || 0,
    })),
    omitidos: ((res.omitidos ?? []) as any[]).map((o) => ({
      categoria: o.categoria,
      codigo: o.codigo,
    })),
    incidencia,
    // El movimiento se arma con lo que devolvió la base: los componentes traen
    // el stock real que quedó y, en un ajuste, la cantidad es la diferencia
    // efectiva contra lo que había en la base.
    movimiento: mov
      ? {
          ...mov,
          cantidad: res.cantidad != null ? Number(res.cantidad) : mov.cantidad,
          componentes: res.componentes ?? mov.componentes ?? [],
          usuario: res.usuario ?? mov.usuario,
          anterior: res.anterior != null ? Number(res.anterior) : mov.anterior,
          resultante: res.resultante != null ? Number(res.resultante) : mov.resultante,
          incidencia: incidencia ?? mov.incidencia,
        }
      : null,
  };
}


// =====================================================================
// CAMBIOS EN VIVO
// Lo que guarda otra persona (o un pedido de la tienda) aparece solo, sin
// recargar la página. Dos caminos: el aviso instantáneo de Supabase Realtime
// y, por si ese canal no está habilitado o se corta, una consulta liviana
// cada tantos segundos que sólo mira si algo cambió.
// =====================================================================

export type CambioItem =
  | { tipo: 'guardado'; categoria: Categoria; item: any }
  | { tipo: 'borrado'; categoria: Categoria; codigo: string };

/** Escucha st_items y st_movimientos. Devuelve la función para dejar de escuchar. */
export function escucharCambios(h: {
  onItem: (c: CambioItem) => void;
  onMovimiento: (m: Movimiento) => void;
  onEstado: (conectado: boolean) => void;
}): () => void {
  const cliente = sb as any;
  if (typeof cliente.channel !== 'function') {
    h.onEstado(false);
    return () => {};
  }
  const canal = cliente
    .channel('stock-en-vivo')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'st_items' }, (p: any) => {
      if (p.eventType === 'DELETE') {
        const o = p.old ?? {};
        if (o.categoria && o.codigo) h.onItem({ tipo: 'borrado', categoria: o.categoria, codigo: o.codigo });
        return;
      }
      if (p.new?.categoria) h.onItem({ tipo: 'guardado', categoria: p.new.categoria, item: fromRow(p.new) });
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'st_movimientos' }, (p: any) => {
      if (p.new?.id) h.onMovimiento(movFromRow(p.new));
    })
    .subscribe((estado: string) => h.onEstado(estado === 'SUBSCRIBED'));
  return () => {
    try {
      cliente.removeChannel(canal);
    } catch {
      /* ya estaba cerrado */
    }
  };
}

/**
 * Una "huella" chica de la base: el último ítem tocado, el último movimiento
 * y cuántos ítems hay. Si cambia, hay algo nuevo para traer.
 */
export async function huellaBase(): Promise<string> {
  const [it, mov, cant] = await Promise.all([
    sb.from('st_items').select('updated_at').order('updated_at', { ascending: false }).limit(1),
    sb.from('st_movimientos').select('id').order('fecha', { ascending: false }).order('id', { ascending: false }).limit(1),
    sb.from('st_items').select('codigo', { count: 'exact', head: true }),
  ]);
  if (it.error) throw new Error(it.error.message);
  if (mov.error) throw new Error(mov.error.message);
  return [it.data?.[0]?.updated_at ?? '', mov.data?.[0]?.id ?? '', cant.count ?? 0].join('|');
}

// =====================================================================
// PUENTE CON LA TIENDA
// Los pedidos viven en ss_orders (la tienda) y lo que se descontó de cada uno
// en st_pedidos (el stock). Acá se juntan las dos mitades.
// =====================================================================

/** Catálogo de la tienda: qué se vende online y en qué presentaciones */
export interface SkuTienda {
  producto_id: string;
  pres_id: string;
  producto: string;
  presentacion: string;
}

export async function traerCatalogoTienda(): Promise<SkuTienda[]> {
  const { data, error } = await sb.from('ss_store').select('products').eq('id', 1).maybeSingle();
  if (error) throw new Error(error.message);
  const productos = (data?.products ?? []) as any[];
  const out: SkuTienda[] = [];
  for (const p of productos) {
    for (const pres of p.presentations ?? []) {
      out.push({
        producto_id: p.id,
        pres_id: pres.id,
        producto: p.name ?? p.id,
        presentacion: pres.label ?? pres.id,
      });
    }
  }
  return out;
}

/** Vínculos SKU de la tienda → ítem del inventario */
export async function traerSkuMap(): Promise<SkuMap[]> {
  const { data, error } = await sb
    .from('st_sku_map')
    .select('*')
    .order('producto_id')
    .order('pres_id');
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    producto_id: r.producto_id,
    pres_id: r.pres_id,
    categoria: r.categoria,
    codigo: r.codigo,
    unidades: Number(r.unidades) || 1,
    activo: r.activo !== false,
    revisar: !!r.revisar,
    etiqueta: r.etiqueta ?? null,
  }));
}

/** Un combo de la tienda: una presentación que descuenta varios ítems */
export interface SkuCombo {
  producto_id: string;
  pres_id: string;
  categoria: Categoria;
  codigo: string;
  cantidad: number;
}

/** Componentes de cada combo (st_sku_combo). Si la tabla no existe, ninguno. */
export async function traerSkuCombos(): Promise<SkuCombo[]> {
  const { data, error } = await sb.from('st_sku_combo').select('*');
  if (error) return [];
  return (data ?? []).map((r: any) => ({
    producto_id: r.producto_id,
    pres_id: r.pres_id,
    categoria: r.categoria,
    codigo: r.codigo,
    cantidad: Number(r.cantidad) || 1,
  }));
}

export async function guardarSkuMap(fila: SkuMap): Promise<void> {
  const { error } = await sb.from('st_sku_map').upsert(
    {
      producto_id: fila.producto_id,
      pres_id: fila.pres_id,
      categoria: fila.categoria,
      codigo: fila.codigo,
      unidades: fila.unidades,
      activo: fila.activo,
      revisar: fila.revisar,
      etiqueta: fila.etiqueta ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'producto_id,pres_id' }
  );
  if (error) throw new Error(error.message);
}

export async function borrarSkuMap(producto_id: string, pres_id: string): Promise<void> {
  const { error } = await sb
    .from('st_sku_map')
    .delete()
    .eq('producto_id', producto_id)
    .eq('pres_id', pres_id);
  if (error) throw new Error(error.message);
}

/** `ts` de la tienda es un epoch en milisegundos, pero llega como número o texto */
function fechaPedido(ts: unknown): string {
  if (!ts) return '';
  const n = Number(ts);
  const d = Number.isFinite(n) && n > 0 ? new Date(n) : new Date(String(ts));
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * Pedidos de la tienda cruzados con lo que se descontó del stock.
 * Sólo se traen los últimos `limite` para no arrastrar años de historial.
 */
export async function traerPedidosTienda(limite = 200): Promise<PedidoTienda[]> {
  const [pedidos, aplicados] = await Promise.all([
    sb.from('ss_orders').select('id, ts, status, data').order('ts', { ascending: false }).limit(limite),
    sb.from('st_pedidos').select('*'),
  ]);
  if (pedidos.error) throw new Error(pedidos.error.message);
  if (aplicados.error) throw new Error(aplicados.error.message);

  const porId = new Map<string, any>();
  for (const p of aplicados.data ?? []) porId.set(p.order_id, p);

  return (pedidos.data ?? []).map((row: any) => {
    const d = row.data ?? {};
    const est = porId.get(row.id);
    // Líneas que en el remito se marcaron "No sale del depósito" (flete,
    // redondeo): la base las anota como sin vincular, pero no hay nada que vincular.
    const noSonMercaderia = new Set(
      (d.items ?? [])
        .filter((i: any) => i.sinStock)
        .map((i: any) => String(i.productName || i.desc || '').trim())
    );
    return {
      order_id: row.id,
      fecha: fechaPedido(row.ts),
      cliente: d.name ?? '—',
      total: Number(d.total) || 0,
      estado: row.status ?? d.status ?? 'nuevo',
      interno: !!d.consumoInterno,
      aplicado: !!est?.aplicado,
      ignorar: !!est?.ignorar,
      lineas: est?.lineas ?? [],
      reservado: est?.reservado ?? [],
      sinMapear: ((est?.sin_mapear ?? []) as LineaSinMapear[]).filter(
        (l) => !noSonMercaderia.has(String(l.descripcion ?? '').trim())
      ),
      aplicadoAt: est?.aplicado_at ?? null,
      nota: est?.nota ?? null,
      items: (d.items ?? []).map((i: any) => ({
        productId: i.productId,
        presId: i.presId,
        productName: i.productName || i.desc || '—',
        qty: Number(i.qty) || 0,
      })),
    };
  });
}

/**
 * Estados en los que el pedido puede haber descontado stock con la mercadería
 * todavía en el depósito. Desde el 16/11 descuenta recién en "En preparación"
 * (un confirmado sólo reserva y queda con aplicado = false), pero se sigue
 * mirando "confirmado" por los pedidos de antes del cambio.
 */
export const ESTADOS_SIN_DESPACHAR = ['confirmado', 'preparacion'];

export interface PorDespachar {
  /** Unidades ya descontadas que todavía no salieron */
  cantidad: number;
  pedidos: number;
}

/**
 * Mercadería ya descontada por pedidos que todavía no se despacharon, por ítem
 * (clave "categoria|codigo"). El pedido descuenta al pasar a En preparación,
 * y hasta que sale del depósito puede seguir en el estante: contar en ese
 * momento sin tenerlo en cuenta lo suma dos veces.
 */
export async function traerPorDespachar(): Promise<Map<string, PorDespachar>> {
  const { data, error } = await sb
    .from('st_pedidos')
    .select('order_id, estado, aplicado, lineas')
    .in('estado', ESTADOS_SIN_DESPACHAR);
  if (error) throw new Error(error.message);
  const out = new Map<string, PorDespachar>();
  for (const p of (data ?? []) as any[]) {
    if (!p.aplicado) continue;
    for (const l of (p.lineas ?? []) as any[]) {
      const cantidad = Number(l.cantidad) || 0;
      if (cantidad <= 0) continue;
      const clave = `${l.categoria}|${l.codigo}`;
      const hoy = out.get(clave) ?? { cantidad: 0, pedidos: 0 };
      out.set(clave, { cantidad: hoy.cantidad + cantidad, pedidos: hoy.pedidos + 1 });
    }
  }
  return out;
}

/**
 * Lo reservado por pedidos confirmados que todavía no pasaron a En
 * preparación, por ítem (clave "categoria|codigo"). No está descontado: el
 * stock lo sigue contando, pero ya está prometido. Si la base todavía no
 * tiene la columna, devuelve vacío.
 */
export async function traerReservado(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const { data, error } = await sb
    .from('st_pedidos')
    .select('order_id, estado, reservado')
    .eq('estado', 'confirmado');
  if (error) return out;
  for (const p of (data ?? []) as any[]) {
    for (const l of (p.reservado ?? []) as any[]) {
      const cantidad = Number(l.cantidad) || 0;
      if (cantidad <= 0) continue;
      const clave = `${l.categoria}|${l.codigo}`;
      out.set(clave, (out.get(clave) ?? 0) + cantidad);
    }
  }
  return out;
}

/** Descuenta (o devuelve, con revertir=true) el stock de un pedido */
export async function sincronizarPedido(orderId: string, revertir = false): Promise<any> {
  const { data, error } = await sb.rpc('st_aplicar_pedido', {
    p_order_id: orderId,
    p_revertir: revertir,
  });
  if (error) throw new Error(error.message);
  return data;
}

/** Marca un pedido como ya descontado a mano (o deshace la marca) */
export async function ignorarPedido(orderId: string, ignorar = true): Promise<void> {
  const { error } = await sb.rpc('st_ignorar_pedido', {
    p_order_id: orderId,
    p_ignorar: ignorar,
    p_nota: null,
  });
  if (error) throw new Error(error.message);
}

export type { Producto, Insumo, Etiqueta, MateriaPrima };
