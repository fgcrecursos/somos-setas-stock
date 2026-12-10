// =====================================================================
// INSUMOS USADOS — "¿cuántas cápsulas / bolsas / cucharitas salieron en
// noviembre?", para saber cuándo volver a pedir.
//
// La cuenta vive en lib/insumosUsados.ts: por defecto multiplica lo que salió
// (ventas de la tienda + lo cargado acá + consumo interno) por la receta de
// cada producto, porque la producción no siempre se registra.
// =====================================================================
import { ChevronDown, ChevronRight, Package, Pill, Search, ShoppingBag, Store } from 'lucide-react';
import { Fragment, useMemo, useState } from 'react';
import { BarraFiltros, GrupoFiltro } from '../components/BarraFiltros';
import { CalendarioDia } from '../components/CalendarioDia';
import { COMPONENTE_LABEL, coincideBusqueda, formatNum } from '../lib/helpers';
import {
  calcularInsumosUsados,
  diasDelPeriodo,
  type BaseCalculo,
  type FilaInsumo,
} from '../lib/insumosUsados';
import { esDia, etiquetaMes, etiquetaPeriodo, limites, type PeriodoId } from '../lib/periodo';
import { useStore } from '../lib/store';

type CatFiltro = 'todas' | FilaInsumo['categoria'];

const CATS: [CatFiltro, string][] = [
  ['todas', 'Todo'],
  ['insumo', 'Insumos de productos'],
  ['insumo_interno', 'Insumos internos'],
];

const esCapsula = (f: FilaInsumo) => /c[aá]psula/i.test(f.nombre);
const esBolsa = (f: FilaInsumo) =>
  f.categoria !== 'etiqueta' && /bolsa|doypack|ziploc|zipper/i.test(f.nombre);

/** "~12 días", "~3 meses" o "—" si no se está gastando o no hay stock */
function alcanza(f: FilaInsumo, porDia: number): { txt: string; corto: boolean } {
  if (f.stock === null || porDia <= 0) return { txt: '—', corto: false };
  if (f.stock <= 0) return { txt: 'Sin stock', corto: true };
  const dias = f.stock / porDia;
  if (dias < 60) return { txt: `~${Math.max(1, Math.round(dias))} días`, corto: dias < 30 };
  return { txt: `~${formatNum(Math.round(dias / 30))} meses`, corto: false };
}

export function InsumosUsadosView() {
  const { state } = useStore();
  // Por defecto el último mes cerrado: es el que sirve para estimar el próximo pedido
  const [periodo, setPeriodo] = useState<PeriodoId>('mes-anterior');
  const [base, setBase] = useState<BaseCalculo>('salidas');
  const [cat, setCat] = useState<CatFiltro>('todas');
  const [q, setQ] = useState('');
  const [abierta, setAbierta] = useState<string | null>(null);

  const mesesConDatos = useMemo(() => {
    const set = new Set<string>();
    for (const m of state.movimientos) {
      if (m.tipo !== 'venta' && m.tipo !== 'produccion') continue;
      const d = new Date(m.fecha);
      if (isNaN(d.getTime())) continue;
      set.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return Array.from(set).sort().reverse();
  }, [state.movimientos]);

  const lim = limites(periodo);
  const movimientos = useMemo(() => {
    const l = limites(periodo);
    return state.movimientos.filter((m) => {
      if (!l) return true;
      const t = new Date(m.fecha).getTime();
      return t >= l.desde && t <= l.hasta;
    });
  }, [state.movimientos, periodo]);

  // De la materia prima sólo interesan las cápsulas: el resto (hongos, polvos)
  // queda afuera por ahora, a pedido del equipo.
  const res = useMemo(() => {
    const r = calcularInsumosUsados(state, movimientos, base);
    return {
      ...r,
      filas: r.filas.filter(
        (f) => f.categoria !== 'etiqueta' && (f.categoria !== 'materia_prima' || esCapsula(f))
      ),
    };
  }, [state, movimientos, base]);
  const dias = diasDelPeriodo(lim, movimientos);

  const filas = useMemo(
    () =>
      res.filas.filter(
        (f) => (cat === 'todas' || f.categoria === cat) && coincideBusqueda(q, f.codigo, f.nombre)
      ),
    [res.filas, cat, q]
  );

  const capsulas = res.filas.filter(esCapsula);
  const totalCapsulas = capsulas.reduce((n, f) => n + f.total, 0);
  const bolsas = res.filas.filter(esBolsa);
  const totalBolsas = bolsas.reduce((n, f) => n + f.total, 0);

  const activos = [
    ...(periodo !== 'mes-anterior' ? [etiquetaPeriodo(periodo)] : []),
    ...(base === 'produccion' ? ['Según lo producido'] : []),
    ...(cat !== 'todas' ? [CATS.find((c) => c[0] === cat)![1]] : []),
  ];

  const nombreBase = base === 'salidas' ? 'lo que salió' : 'lo producido';

  return (
    <div className="stack">
      <div className="toolbar">
        <BarraFiltros
          q={q}
          setQ={setQ}
          placeholder="Buscar cápsula, bolsa, cucharita…"
          activos={activos}
          onLimpiar={() => {
            setPeriodo('mes-anterior');
            setBase('salidas');
            setCat('todas');
          }}
        >
          <GrupoFiltro
            titulo="Calcular según"
            ayuda="Lo que salió multiplica cada venta y consumo interno por la receta del producto: es lo que conviene para estimar compras. Lo producido suma lo que se descontó en cada producción registrada."
          >
            {(
              [
                ['salidas', 'Lo que salió (ventas)'],
                ['produccion', 'Lo producido'],
              ] as [BaseCalculo, string][]
            ).map(([id, label]) => (
              <button key={id} className={'chip' + (base === id ? ' active' : '')} onClick={() => setBase(id)}>
                {label}
              </button>
            ))}
          </GrupoFiltro>

          <GrupoFiltro titulo="Período">
            {(
              [
                ['mes-anterior', 'Mes anterior'],
                ['mes-actual', 'Este mes'],
                ['ult-30', 'Últimos 30 días'],
                ['anio', 'Este año'],
                ['todo', 'Todo'],
              ] as [PeriodoId, string][]
            ).map(([id, label]) => (
              <button key={id} className={'chip' + (periodo === id ? ' active' : '')} onClick={() => setPeriodo(id)}>
                {label}
              </button>
            ))}
          </GrupoFiltro>

          {mesesConDatos.length > 0 && (
            <GrupoFiltro titulo="Mes" ayuda="Los últimos meses con movimiento.">
              {mesesConDatos.slice(0, 12).map((ym) => (
                <button key={ym} className={'chip' + (periodo === ym ? ' active' : '')} onClick={() => setPeriodo(ym)}>
                  {etiquetaMes(ym)}
                </button>
              ))}
            </GrupoFiltro>
          )}

          <GrupoFiltro titulo="Un día concreto">
            <CalendarioDia
              value={esDia(periodo) ? periodo : null}
              onChange={(dia) => setPeriodo(dia ?? 'mes-anterior')}
            />
          </GrupoFiltro>

          <GrupoFiltro titulo="Categoría">
            {CATS.map(([id, label]) => (
              <button key={id} className={'chip' + (cat === id ? ' active' : '')} onClick={() => setCat(id)}>
                {label}
              </button>
            ))}
          </GrupoFiltro>
        </BarraFiltros>
        <span className="pill">{etiquetaPeriodo(periodo)}</span>
      </div>

      <div className="grid grid--kpi">
        <Tarjeta
          icon={<Pill size={19} />}
          color="var(--naranja)"
          bg="var(--naranja-100)"
          valor={formatNum(totalCapsulas)}
          label="Cápsulas"
          foot={
            capsulas.length > 1
              ? `${capsulas.length} tipos · tocá para verlas`
              : capsulas[0]
                ? `${capsulas[0].nombre} ${capsulas[0].codigo}`
                : 'Ningún producto con cápsulas salió'
          }
          onClick={() => setQ('cápsula')}
        />
        <Tarjeta
          icon={<ShoppingBag size={19} />}
          color="var(--verde-700)"
          bg="var(--crema-3)"
          valor={formatNum(totalBolsas)}
          label="Bolsas"
          foot={
            bolsas.length > 1
              ? `${bolsas.length} tipos · tocá para verlas`
              : bolsas[0]
                ? `${bolsas[0].nombre} ${bolsas[0].codigo}`
                : 'No salió ninguna bolsa'
          }
          onClick={() => setQ('bolsa')}
        />
        <Tarjeta
          icon={<Package size={19} />}
          color="var(--ok)"
          bg="var(--ok-bg)"
          valor={formatNum(res.unidadesProducto)}
          label={base === 'salidas' ? 'Productos que salieron' : 'Productos producidos'}
          foot={`Base de la cuenta · ${etiquetaPeriodo(periodo).toLowerCase()}`}
        />
        <Tarjeta
          icon={<Store size={19} />}
          color="#6a4f7a"
          bg="#efe6f5"
          valor={formatNum(res.pedidosTienda)}
          label="Pedidos de la tienda"
          foot="Sirve para las bolsas y cajas de envío, que no van en las recetas"
        />
      </div>

      <div className="card">
        <div className="card__head">
          <h3>Insumos usados</h3>
          <span className="muted" style={{ marginLeft: 12, fontSize: 12.5 }}>
            Según {nombreBase} · {formatNum(filas.length)} ítems
          </span>
        </div>
        <div className="table-wrap">
          <table className="tbl tbl--m-insumos">
            <thead>
              <tr>
                <th className="no-sort">Insumo</th>
                <th className="num">Usado</th>
                <th className="num">Por mes</th>
                <th className="num">Stock hoy</th>
                <th className="num">Alcanza para</th>
              </tr>
            </thead>
            <tbody>
              {filas.map((f) => {
                const k = f.categoria + '|' + f.codigo;
                const porDia = f.total / dias;
                const al = alcanza(f, porDia);
                const abierto = abierta === k;
                const u = f.unidad && f.unidad !== 'u' ? ` ${f.unidad}` : '';
                return (
                  <Fragment key={k}>
                    <tr
                      style={{ cursor: 'pointer' }}
                      onClick={() => setAbierta(abierto ? null : k)}
                      title="Ver qué productos lo usaron"
                    >
                      <td className="nombre">
                        {abierto ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {f.nombre}{' '}
                        <span className="codigo">{f.codigo}</span>
                        <div className="hlp">
                          {COMPONENTE_LABEL[f.categoria]}
                          {f.inexistente && ' · no está en el inventario'}
                          {f.unidadDudosa && ' · receta sin pasar a gramos: el número puede no ser real'}
                        </div>
                      </td>
                      <td className="num" style={{ fontWeight: 700 }}>
                        {formatNum(Math.round(f.total * 100) / 100)}
                        {u}
                        {f.directo !== 0 && f.porReceta !== 0 && (
                          <div className="hlp">
                            {formatNum(f.porReceta)} por receta · {formatNum(f.directo)} directo
                          </div>
                        )}
                        {f.directo !== 0 && f.porReceta === 0 && <div className="hlp">salida directa</div>}
                      </td>
                      <td className="num muted">
                        {formatNum(Math.round(porDia * 30))}
                        {u}
                      </td>
                      <td className="num muted">
                        {f.stock === null ? '—' : formatNum(f.stock) + u}
                      </td>
                      <td className={'num' + (al.corto ? ' diff-neg' : ' muted')} style={{ fontWeight: al.corto ? 700 : 400 }}>
                        {al.txt}
                      </td>
                    </tr>
                    {abierto && (
                      <tr>
                        <td colSpan={5} style={{ background: 'var(--crema-2, #faf6ee)' }}>
                          {f.productos.length ? (
                            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
                              {f.productos.slice(0, 15).map((p) => (
                                <li key={p.codigo}>
                                  {p.nombre} <span className="codigo">{p.codigo}</span>:{' '}
                                  <b>{formatNum(p.unidades)}</b> u → {formatNum(Math.round(p.cantidad * 100) / 100)}
                                  {u}
                                </li>
                              ))}
                              {f.productos.length > 15 && (
                                <li className="muted">y {f.productos.length - 15} productos más</li>
                              )}
                            </ul>
                          ) : (
                            <span className="hlp">Salió directo, sin pasar por la receta de un producto.</span>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {filas.length === 0 && (
                <tr>
                  <td colSpan={5}>
                    <div className="empty">
                      <Search size={30} />
                      <p>
                        {q.trim()
                          ? `Ningún insumo usado coincide con “${q.trim()}”.`
                          : `No se usó ningún insumo en ${esDia(periodo) ? 'el ' : ''}${etiquetaPeriodo(periodo).toLowerCase()}.`}
                      </p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {res.sinReceta.length > 0 && (
        <div className="card">
          <div className="card__head">
            <h3>Sin receta: no suman insumos</h3>
            <span className="pill" style={{ marginLeft: 'auto' }}>{res.sinReceta.length}</span>
          </div>
          <div className="card__body">
            <p className="hlp" style={{ marginTop: 0 }}>
              Estos productos {base === 'salidas' ? 'salieron' : 'se produjeron'} en el período pero no
              tienen receta cargada, así que sus cápsulas, frascos o bolsas no están en la cuenta de
              arriba. Se arregla cargando la receta desde Productos.
            </p>
            <p style={{ margin: 0, fontSize: 13 }}>
              {res.sinReceta.map((s, i) => (
                <span key={s.codigo}>
                  {i > 0 && ' · '}
                  {s.nombre} <span className="codigo">{s.codigo}</span> ({formatNum(s.unidades)} u)
                </span>
              ))}
            </p>
          </div>
        </div>
      )}

      <p className="hlp" style={{ margin: '0 4px' }}>
        {base === 'salidas'
          ? 'Cada unidad que salió (pedidos de la tienda, ventas y consumo interno cargados acá) se multiplica por la receta actual de su producto. '
          : 'Se suma lo que la base descontó en cada producción registrada, con la receta de ese día. '}
        “Por mes” es el ritmo del período llevado a 30 días, y “Alcanza para” divide el stock de hoy
        por ese ritmo. De la materia prima sólo se cuentan las cápsulas, y las etiquetas no se muestran. Las bolsas y cajas de envío que no están en ninguna receta no aparecen: para
        esas, guiate por la cantidad de pedidos.
      </p>
    </div>
  );
}

function Tarjeta({
  icon, color, bg, valor, label, foot, onClick,
}: {
  icon: React.ReactNode; color: string; bg: string; valor: string; label: string; foot?: string;
  onClick?: () => void;
}) {
  const contenido = (
    <>
      <div className="kpi__icon" style={{ background: bg, color }}>{icon}</div>
      <div className="kpi__value">{valor}</div>
      <div className="kpi__label">{label}</div>
      {foot && <div className="kpi__foot">{foot}</div>}
    </>
  );
  if (!onClick) return <div className="kpi">{contenido}</div>;
  return (
    <button type="button" className="kpi kpi--accion" onClick={onClick}>
      {contenido}
    </button>
  );
}
