import {
  ClipboardCheck,
  Home,
  AlertTriangle,
  Boxes,
  CalendarClock,
  ClipboardList,
  CloudUpload,
  Database,
  Download,
  Eye,
  FileSearch,
  FlaskConical,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  RotateCcw,
  PackageOpen,
  Scale,
  ScanLine,
  ShoppingBag,
  Store,
  Tag,
  TrendingUp,
  Users,
  Wheat,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BuscadorGlobal } from './components/BuscadorGlobal';
import { useToast } from './components/Toast';
import { useAuth } from './lib/auth';
import { descargarBackup } from './lib/backup';
import { alertasVencimiento, calcEstado, diasAvisoGuardado, listaDe } from './lib/helpers';
import { conDisponible, useReservado } from './lib/reservado';
import { useStore } from './lib/store';
import type { Categoria } from './lib/types';
import { CategoriaView } from './views/CategoriaView';
import { CompraView } from './views/CompraView';
import { ContarView } from './views/ContarView';
import { HistoriaView } from './views/HistoriaView';
import { InicioView } from './views/InicioView';
import { ProducirView } from './views/ProducirView';
import { SalidaView } from './views/SalidaView';
import { personasDePrueba, servidorDePruebas, volverADatosIniciales } from './lib/supabase';
import { Dashboard } from './views/Dashboard';
import { MovimientosView } from './views/MovimientosView';
import { PedidosView } from './views/PedidosView';
import { ProductosView } from './views/ProductosView';
import { ReposicionView } from './views/ReposicionView';
import { RevisionView } from './views/RevisionView';
import { ConteoMPView } from './views/ConteoMPView';
import { pendientesMP } from './lib/conteoMP';
import { revisarDatos } from './lib/revision';
import { UsuariosView } from './views/UsuariosView';
import { VenderView } from './views/VenderView';
import { VentasView } from './views/VentasView';
import { InsumosUsadosView } from './views/InsumosUsadosView';

const logo = '/brand/logo-blanco.png';

type ViewId =
  | 'inicio'
  | 'producir'
  | 'salida'
  | 'compra'
  | 'contar'
  | 'historia'
  | 'dashboard'
  | 'vender'
  | 'producto'
  | 'insumo'
  | 'insumo_interno'
  | 'etiqueta'
  | 'materia_prima'
  | 'conteo_mp'
  | 'reposicion'
  | 'revision'
  | 'ventas'
  | 'insumos_usados'
  | 'pedidos'
  | 'movimientos'
  | 'usuarios';

const TITLES: Record<ViewId, { t: string; s: string }> = {
  // Las tareas tienen su propio título grande: el encabezado no lo repite
  inicio: { t: '', s: '' },
  producir: { t: '', s: '' },
  salida: { t: '', s: '' },
  compra: { t: '', s: '' },
  contar: { t: '', s: '' },
  historia: { t: '', s: '' },
  dashboard: { t: 'Panorama', s: 'Cómo está el stock en general' },
  vender: {
    t: 'Escanear código',
    s: 'Con la cámara o el lector de códigos de barras',
  },
  producto: { t: 'Productos', s: 'Catálogo de productos terminados' },
  insumo: { t: 'Insumos de productos', s: 'Envases, frascos, bolsas y tapas' },
  insumo_interno: { t: 'Insumos internos', s: 'Consumibles de producción y logística' },
  etiqueta: { t: 'Etiquetas', s: 'Stock de etiquetas por producto' },
  materia_prima: { t: 'Materia prima', s: 'Hongos, polvos e insumos base' },
  conteo_mp: {
    t: 'Conteo de materia prima',
    s: 'Pasar cada materia prima a gramos con su conteo y sus recetas',
  },
  reposicion: {
    t: 'Reposición',
    s: 'Qué hay que producir y qué hay que comprar para poder producirlo',
  },
  revision: {
    t: 'Revisión de datos',
    s: 'Recetas, etiquetas y materia prima que hacen que el stock no coincida con el estante',
  },
  ventas: { t: 'Ventas y producción', s: 'Qué se vendió, qué se produjo y qué se consumió' },
  insumos_usados: {
    t: 'Insumos usados',
    s: 'Cuántas cápsulas, frascos, tetinas, bolsas y cucharitas salieron en un período',
  },
  pedidos: { t: 'Pedidos de la tienda', s: 'Confirmado reserva; En preparación descuenta el stock' },
  movimientos: {
    t: 'Movimientos',
    s: 'Todo lo que entró, salió o cambió: ventas, producción, ingresos, ajustes, altas y bajas',
  },
  usuarios: { t: 'Usuarios', s: 'Quién entra a la plataforma y con qué permisos' },
};

export default function App() {
  const { state, cargando, errorCarga, vacio, puedeEditar, refrescar } = useStore();
  const { perfil, email, salir, esAdmin } = useAuth();
  const toast = useToast();
  const [view, setViewBase] = useState<ViewId>('inicio');
  // La historia que se está mirando y a dónde volver al cerrarla
  const [historia, setHistoria] = useState<{ categoria: Categoria; codigo: string; volver: ViewId } | null>(null);
  const [refrescando, setRefrescando] = useState(false);
  // En el celular el menú lateral no entra: se esconde y se abre con el botón
  // del encabezado. Elegir una sección lo vuelve a cerrar.
  const [menuAbierto, setMenuAbierto] = useState(false);
  const setView = (v: ViewId) => {
    setViewBase(v);
    setMenuAbierto(false);
    window.scrollTo(0, 0);
  };
  const verHistoria = (categoria: Categoria, codigo: string) => {
    setHistoria({ categoria, codigo, volver: view === 'historia' ? historia?.volver ?? 'inicio' : view });
    setView('historia');
  };
  useEffect(() => {
    if (!menuAbierto) return;
    const alTeclear = (e: KeyboardEvent) => e.key === 'Escape' && setMenuAbierto(false);
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [menuAbierto]);
  // Ítem elegido en el buscador general: la sección lo abre apenas se muestra
  const [foco, setFoco] = useState<{ categoria: Categoria; codigo: string } | null>(null);

  function irAlItem(categoria: Categoria, codigo: string) {
    setFoco({ categoria, codigo });
    setView(categoria as ViewId);
  }
  /** El código que tiene que abrir esta sección, si el buscador apuntó acá */
  const focoDe = (categoria: Categoria) =>
    foco?.categoria === categoria ? foco.codigo : undefined;

  // Los avisos de stock bajo miran el disponible (en el estante menos lo
  // reservado en pedidos confirmados sin preparar).
  const reservado = useReservado();
  const alertCounts = useMemo(() => {
    const disp = conDisponible(state, reservado);
    const count = (cat: Categoria) =>
      listaDe(disp, cat).filter((it) => calcEstado(it.actual, it.minimo).faltan > 0).length;
    return {
      producto: count('producto'),
      insumo: count('insumo'),
      insumo_interno: count('insumo_interno'),
      etiqueta: count('etiqueta'),
      materia_prima: count('materia_prima'),
    };
  }, [state, reservado]);

  // Materias primas que todavía no cierran: sin unidad, en kilos, con una
  // receta en "1" o en negativo
  const mpSinUnidad = useMemo(() => pendientesMP(state).length, [state]);

  // Filas de la revisión que hoy desacomodan el stock (recetas, negativos…)
  const pendientesGraves = useMemo(
    () =>
      revisarDatos(state)
        .filter((g) => g.gravedad === 'grave')
        .reduce((n, g) => n + g.filas.length, 0),
    [state]
  );

  // Vencimientos: se recalculan con cada cambio del stock, así el aviso del
  // encabezado desaparece solo cuando se da de baja o se repone lo vencido.
  const vencimientos = useMemo(
    () => alertasVencimiento(state, diasAvisoGuardado()),
    [state]
  );

  // Aviso al entrar: un solo toast por día y por navegador, para que no
  // moleste a quien abre la plataforma veinte veces en la jornada.
  const avisado = useRef(false);
  useEffect(() => {
    if (cargando || avisado.current || vencimientos.length === 0) return;
    const hoy = new Date().toISOString().slice(0, 10);
    const clave = 'somos-setas-stock:aviso-venc-visto';
    let visto: string | null = null;
    try {
      visto = localStorage.getItem(clave);
    } catch {
      /* storage bloqueado: se avisa igual, una vez por sesión */
    }
    avisado.current = true;
    if (visto === hoy) return;
    try {
      localStorage.setItem(clave, hoy);
    } catch {
      /* ídem */
    }
    const vencidos = vencimientos.filter((v) => v.info.estado === 'vencido').length;
    const primero = vencimientos[0];
    toast(
      vencidos > 0
        ? `${vencidos} ítem(s) vencidos y ${vencimientos.length - vencidos} por vencer. El más urgente: ${primero.nombre}.`
        : `${vencimientos.length} ítem(s) por vencer. ${primero.nombre}: ${primero.info.label.toLowerCase()}.`,
      true
    );
    // toast cambia de identidad en cada render del provider: no va en las deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cargando, vencimientos]);

  const nav = (id: ViewId, icon: any, label: string, badge?: number) => (
    <button className={'nav__item' + (view === id ? ' active' : '')} onClick={() => setView(id)}>
      {icon}
      <span>{label}</span>
      {badge ? <span className="badge">{badge}</span> : null}
    </button>
  );

  async function actualizar() {
    setRefrescando(true);
    await refrescar();
    setRefrescando(false);
    toast('Datos actualizados desde la base');
  }

  async function backup() {
    try {
      const nombre = await descargarBackup(state, perfil?.nombre || email);
      toast(`Backup descargado: ${nombre}`);
    } catch (err) {
      toast('No se pudo generar el backup: ' + (err as Error).message, true);
    }
  }

  async function reiniciarPrueba() {
    // Versión de prueba: los datos viven en este navegador. Volver a empezar
    // borra lo cargado acá y vuelve a la copia inicial del inventario.
    if (
      !confirm(
        'Esto borra todo lo que se cargó en esta computadora (producciones, salidas, conteos) y vuelve a los datos iniciales de la prueba.\n\n' +
          'No toca el stock real. ¿Seguro?'
      )
    )
      return;
    await volverADatosIniciales();
  }

  async function cerrarSesion() {
    // Servidor de pruebas: salir borra la copia que quedó en esta computadora
    if (
      servidorDePruebas &&
      !confirm(
        'Al cerrar sesión se borra todo lo que cargaste en el servidor de pruebas desde esta computadora. Para seguir probando, volvés a entrar y se copia el stock real de nuevo.\n\n' +
          'No toca el stock real. ¿Cerrar sesión?'
      )
    )
      return;
    await salir();
  }

  return (
    <div className="app">
      {menuAbierto && <div className="sidebar-fondo" onClick={() => setMenuAbierto(false)} />}
      <aside className={'sidebar' + (menuAbierto ? ' sidebar--abierta' : '')}>
        <div className="sidebar__brand">
          <img src={logo} alt="Somos Setas" />
          <div>
            <div className="name">Somos Setas</div>
            <div className="sub">Control de Stock</div>
          </div>
          <button className="sidebar__cerrar" onClick={() => setMenuAbierto(false)} aria-label="Cerrar menú">
            <X size={20} />
          </button>
        </div>

        <nav className="nav">
          {nav('inicio', <Home size={18} />, 'Inicio')}
          {puedeEditar && nav('contar', <ClipboardCheck size={18} />, 'Contar el estante')}
          {nav('dashboard', <LayoutDashboard size={18} />, 'Panorama')}
          {puedeEditar && nav('vender', <ScanLine size={18} />, 'Escanear código')}
          {nav('reposicion', <ClipboardList size={18} />, 'Reposición', alertCounts.producto)}
          {nav('revision', <FileSearch size={18} />, 'Revisión de datos', pendientesGraves)}

          <div className="nav__section">Inventario</div>
          {nav('producto', <ShoppingBag size={18} />, 'Productos', alertCounts.producto)}
          {nav('insumo', <Boxes size={18} />, 'Insumos productos', alertCounts.insumo)}
          {nav('etiqueta', <Tag size={18} />, 'Etiquetas', alertCounts.etiqueta)}
          {nav('materia_prima', <Wheat size={18} />, 'Materia prima', alertCounts.materia_prima)}
          {nav('conteo_mp', <Scale size={18} />, 'Conteo materia prima', mpSinUnidad)}
          {nav('insumo_interno', <FlaskConical size={18} />, 'Insumos internos', alertCounts.insumo_interno)}

          <div className="nav__section">Actividad</div>
          {nav('ventas', <TrendingUp size={18} />, 'Ventas y producción')}
          {nav('insumos_usados', <PackageOpen size={18} />, 'Insumos usados')}
          {/* Los pedidos traen datos de clientes: sólo para quien administra */}
          {esAdmin && nav('pedidos', <Store size={18} />, 'Pedidos de la tienda')}
          {nav('movimientos', <History size={18} />, 'Movimientos')}
          {esAdmin && nav('usuarios', <Users size={18} />, 'Usuarios')}
        </nav>

        <div className="sidebar__user">
          <div className="sidebar__user-name">{perfil?.nombre || email}</div>
          <div className="sidebar__user-rol">
            {puedeEditar ? (
              <>Acceso total</>
            ) : (
              <>
                <Eye size={11} /> Solo lectura
              </>
            )}
          </div>
        </div>

        <div className="sidebar__footer">
          <button onClick={backup} title="Descarga un Excel con todo el inventario y el historial">
            <Download size={13} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Descargar backup (Excel)
          </button>
          {personasDePrueba.length > 0 && (
            <button onClick={reiniciarPrueba} style={{ marginTop: 8 }}>
              <RotateCcw size={13} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              Volver a los datos iniciales
            </button>
          )}
          <button onClick={cerrarSesion} style={{ marginTop: 8 }}>
            <LogOut size={13} style={{ verticalAlign: 'middle', marginRight: 6 }} />
            Cerrar sesión
          </button>
          <p style={{ marginTop: 10, marginBottom: 0 }}>
            <Database size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
            {servidorDePruebas
              ? 'Servidor de pruebas: los datos viven en este navegador y se borran al cerrar sesión.'
              : personasDePrueba.length > 0
                ? 'Versión de prueba: los datos se guardan en este navegador.'
                : 'Datos compartidos en la nube.'}
          </p>
        </div>
      </aside>

      <div className="main">
        <div className="topbar">
          <button className="btn btn--sm topbar__menu" onClick={() => setMenuAbierto(true)} aria-label="Abrir menú">
            <Menu size={19} />
          </button>
          <div className="topbar__titulo">
            {TITLES[view].t ? (
              <>
                <h1><span className="titulo-marca">{TITLES[view].t}</span></h1>
                <div className="subtitle">{TITLES[view].s}</div>
              </>
            ) : (
              view !== 'inicio' && (
                <button className="btn btn--sm" onClick={() => setView('inicio')}>
                  <Home size={16} /> Inicio
                </button>
              )
            )}
          </div>
          <div className="topbar__spacer" />
          <BuscadorGlobal onElegir={irAlItem} />
          {vencimientos.length > 0 && (
            <button
              className="btn btn--sm btn--venc"
              onClick={() => setView('dashboard')}
              title={vencimientos
                .slice(0, 6)
                .map((v) => `${v.nombre}: ${v.info.label}`)
                .join('\n')}
            >
              <CalendarClock size={14} />
              {vencimientos.length}
              <span className="topbar__txt"> por vencer</span>
            </button>
          )}
          {!puedeEditar && (
            <span className="pill" title="Tu usuario puede mirar todo pero no modificar nada">
              <Eye size={12} /> <span className="topbar__txt">Modo lectura</span>
            </span>
          )}
          <button className="btn btn--sm" onClick={actualizar} disabled={refrescando}>
            <RefreshCw size={14} className={refrescando ? 'spin' : ''} />
            <span className="topbar__txt">Actualizar</span>
          </button>
          {puedeEditar && (
            <button className="btn btn--primary" onClick={() => setView('vender')} aria-label="Escanear">
              <ScanLine size={16} /> <span className="topbar__txt">Escanear</span>
            </button>
          )}
        </div>

        <div className="content">
          {cargando ? (
            <div className="card">
              <div className="empty">
                <Database size={30} />
                <p>Cargando el stock desde la base de datos…</p>
              </div>
            </div>
          ) : errorCarga ? (
            <ErrorCarga mensaje={errorCarga} onReintentar={actualizar} />
          ) : vacio ? (
            <CargaInicial />
          ) : (
            <>
              {view === 'inicio' && (
                <InicioView onTarea={(t) => setView(t)} onHistoria={verHistoria} />
              )}
              {view === 'producir' && puedeEditar && (
                <ProducirView onSalir={() => setView('inicio')} onHistoria={(c) => verHistoria('producto', c)} />
              )}
              {view === 'salida' && puedeEditar && (
                <SalidaView onSalir={() => setView('inicio')} onHistoria={(c) => verHistoria('producto', c)} />
              )}
              {view === 'compra' && puedeEditar && (
                <CompraView onSalir={() => setView('inicio')} onHistoria={verHistoria} />
              )}
              {view === 'contar' && puedeEditar && <ContarView onSalir={() => setView('inicio')} />}
              {view === 'historia' && historia && (
                <HistoriaView
                  key={historia.categoria + historia.codigo}
                  categoria={historia.categoria}
                  codigo={historia.codigo}
                  onVolver={() => setView(historia.volver)}
                />
              )}
              {view === 'dashboard' && <Dashboard onNav={(v) => setView(v as ViewId)} />}
              {view === 'vender' && puedeEditar && <VenderView />}
              {view === 'producto' && (
                <ProductosView foco={focoDe('producto')} onFocoAbierto={() => setFoco(null)} />
              )}
              {view === 'reposicion' && <ReposicionView />}
              {view === 'revision' && <RevisionView />}
              {view === 'conteo_mp' && <ConteoMPView />}
              {view === 'ventas' && <VentasView />}
              {view === 'insumos_usados' && <InsumosUsadosView />}
              {view === 'pedidos' && esAdmin && <PedidosView />}
              {view === 'movimientos' && <MovimientosView />}
              {view === 'usuarios' && esAdmin && <UsuariosView />}
              {(view === 'insumo' ||
                view === 'insumo_interno' ||
                view === 'etiqueta' ||
                view === 'materia_prima') && (
                <CategoriaView
                  categoria={view}
                  key={view}
                  foco={focoDe(view)}
                  onFocoAbierto={() => setFoco(null)}
                />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ErrorCarga({ mensaje, onReintentar }: { mensaje: string; onReintentar: () => void }) {
  return (
    <div className="card">
      <div className="empty">
        <AlertTriangle size={32} color="var(--agotado)" />
        <p style={{ fontWeight: 600, color: 'var(--texto)' }}>No se pudieron cargar los datos</p>
        <p style={{ maxWidth: 520, margin: '0 auto 16px' }}>{mensaje}</p>
        <button className="btn btn--primary" onClick={onReintentar}>
          <RefreshCw size={15} /> Reintentar
        </button>
      </div>
    </div>
  );
}

/**
 * La base está vacía: hay que hacer la carga inicial una sola vez. Se ofrece
 * subir lo que tenía guardado este navegador (los datos reales con los que se
 * venía trabajando) o arrancar desde el Excel original.
 */
function CargaInicial() {
  const { datosLocales, cargaInicial, puedeEditar, guardando } = useStore();
  const toast = useToast();

  async function subir(origen: 'navegador' | 'excel') {
    const res = await cargaInicial(origen);
    toast(res.error ?? 'Datos cargados en la base. Ya los ve todo el equipo.', !!res.error);
  }

  const total = datosLocales
    ? datosLocales.productos.length +
      datosLocales.insumos.length +
      datosLocales.insumosInternos.length +
      datosLocales.etiquetas.length +
      datosLocales.materiaPrima.length
    : 0;

  return (
    <div className="card">
      <div className="card__head">
        <CloudUpload size={18} />
        <h3>Carga inicial de la base</h3>
      </div>
      <div className="card__body">
        <p style={{ marginTop: 0 }}>
          La base de datos todavía no tiene inventario cargado. Esto se hace <strong>una sola
          vez</strong>: a partir de ahí, todos trabajan sobre los mismos números.
        </p>

        {!puedeEditar ? (
          <p className="hlp">
            Tu usuario es de solo lectura. Pedile a un administrador que haga la carga inicial.
          </p>
        ) : (
          <div className="grid grid--2col" style={{ marginTop: 18 }}>
            <div className="card" style={{ padding: 18 }}>
              <h4 style={{ fontSize: 15, marginBottom: 6 }}>Subir lo de este navegador</h4>
              <p className="hlp" style={{ minHeight: 54 }}>
                {datosLocales
                  ? `Se encontraron ${total} ítems y ${datosLocales.movimientos.length} movimientos guardados en esta computadora, con todos los cambios que venías haciendo. Es la opción recomendada.`
                  : 'Esta computadora no tiene datos guardados de antes.'}
              </p>
              <button
                className="btn btn--primary"
                disabled={!datosLocales || guardando}
                onClick={() => subir('navegador')}
              >
                <CloudUpload size={15} /> {guardando ? 'Subiendo…' : 'Subir a la nube'}
              </button>
            </div>

            <div className="card" style={{ padding: 18 }}>
              <h4 style={{ fontSize: 15, marginBottom: 6 }}>Empezar del Excel original</h4>
              <p className="hlp" style={{ minHeight: 54 }}>
                Carga el inventario tal como salió del Excel de control de stock, sin los cambios
                posteriores.
              </p>
              <button className="btn" disabled={guardando} onClick={() => subir('excel')}>
                <RotateCcw size={15} /> Cargar el Excel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
