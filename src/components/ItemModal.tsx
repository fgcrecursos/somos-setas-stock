import {
  AlertTriangle,
  Barcode as BarcodeIcon,
  PackagePlus,
  Pencil,
  Printer,
  SlidersHorizontal,
  Tag,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  CATEGORIA_LABEL,
  VENCIMIENTO_CLASE,
  calcEstado,
  calcVencimiento,
  buscarItem,
  compactar,
  diasAvisoGuardado,
  formatNum,
  normalizarBusqueda,
  seCuentaEnKilos,
} from '../lib/helpers';
import { useStore } from '../lib/store';
import type { BaseItem, Categoria, Producto } from '../lib/types';
import { Barcode } from './Barcode';
import { ItemPicker } from './ItemPicker';
import { Modal } from './Modal';
import { Cantidad, DiffCell, StatusBadge, VencimientoCell } from './StatusBadge';
import { useToast } from './Toast';

interface Props {
  categoria: Categoria;
  item: BaseItem;
  onClose: () => void;
  onEdit?: () => void;
}

export function ItemModal({ categoria, item: abierto, onClose, onEdit }: Props) {
  const { state, ingreso, ajustar, producir, puedeEditar, guardando } = useStore();
  // Se muestra el ítem como está AHORA en el inventario: si mientras la ficha
  // está abierta alguien vende o carga algo, el número se actualiza solo.
  const item = (buscarItem(state, categoria, abierto.codigo) as BaseItem | undefined) ?? abierto;
  const [setInicial] = useState(String(abierto.actual));
  const toast = useToast();
  // Sin cantidad precargada: con un 10 de entrada, un click de más sumaba 10
  // unidades que nadie había producido ni comprado.
  const [addTxt, setAddTxt] = useState('');
  const [setTxt, setSetTxt] = useState(String(item.actual));
  const addQty = Number(addTxt);
  const setQty = Number(setTxt);
  const addOk = addTxt.trim() !== '' && Number.isFinite(addQty) && addQty > 0;
  const setOk = setTxt.trim() !== '' && Number.isFinite(setQty) && setQty >= 0;
  const e = calcEstado(item.actual, item.minimo);
  const esProducto = categoria === 'producto';

  // Datos de la ficha que no son stock: lote, proveedor, vencimiento…
  const d = item as any;
  const diasAviso = diasAvisoGuardado();
  const venc = calcVencimiento(d.vencimiento, diasAviso);
  const ficha: { label: string; value: React.ReactNode }[] = [];
  if (d.tipo) ficha.push({ label: 'Tipo', value: d.tipo });
  if (d.presentacion) ficha.push({ label: 'Presentación', value: d.presentacion });
  if (d.sinEtiquetar) ficha.push({ label: 'Etiqueta', value: 'Sin etiquetar' });
  if (d.lote) ficha.push({ label: 'Lote', value: d.lote });
  if (d.proveedor) ficha.push({ label: 'Proveedor', value: d.proveedor });
  if (d.ubicacion) ficha.push({ label: 'Ubicación', value: d.ubicacion });
  if (d.vencimiento)
    ficha.push({
      label: 'Vencimiento',
      value: <VencimientoCell vencimiento={d.vencimiento} diasAviso={diasAviso} />,
    });
  const fichaVacia =
    categoria === 'materia_prima' && !d.lote && !d.proveedor && !d.vencimiento;

  async function correr(fn: () => Promise<{ ok: boolean; error?: string }>, exito: string) {
    const res = await fn();
    toast(res.error ?? exito, !res.ok);
    if (res.ok) onClose();
  }

  // Sumar stock de un producto significa "se produjo más": hay que descontar
  // la receta (etiquetas, insumos, materia prima), igual que en Vender/Producir.
  // Ingreso directo sólo tiene sentido para materia prima/insumos/etiquetas.
  async function sumarProducto() {
    const res = await producir(item.codigo, addQty);
    if (!res.ok) {
      toast(res.error ?? res.mensaje, true);
      return;
    }
    toast(
      res.alertas.length ? `${res.mensaje}. ${res.alertas.length} alerta(s) de stock` : res.mensaje,
      res.alertas.length > 0
    );
    onClose();
  }

  function printBarcode() {
    const w = window.open('', '_blank', 'width=420,height=320');
    if (!w) return;
    const svg = document.getElementById('modal-barcode')?.outerHTML ?? '';
    w.document.write(
      `<html><head><title>${item.codigo}</title></head><body style="font-family:sans-serif;text-align:center;padding:20px">
       <div style="font-weight:700;margin-bottom:8px">${item.nombre}</div>${svg}
       <script>window.onload=()=>{window.print()}</script></body></html>`
    );
    w.document.close();
  }

  return (
    <Modal
      title={item.codigo}
      icon={<BarcodeIcon size={20} color="var(--verde-700)" />}
      onClose={onClose}
      sinGuardar={!guardando && (addTxt.trim() !== '' || setTxt !== setInicial)}
      footer={
        <>
          {onEdit && puedeEditar && (
            <button className="btn" onClick={onEdit}>
              <Pencil size={15} /> Editar
            </button>
          )}
          <button className="btn btn--dark" onClick={onClose}>Cerrar</button>
        </>
      }
    >
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 6 }}>
        <div>
          <h3 style={{ fontSize: 20 }}>{item.nombre}</h3>
          <span className="pill" style={{ marginTop: 6 }}>{CATEGORIA_LABEL[categoria]}</span>
        </div>
        <StatusBadge actual={item.actual} minimo={item.minimo} />
      </div>

      {venc && venc.estado !== 'ok' && (
        <div className={`row aviso-venc ${VENCIMIENTO_CLASE[venc.estado]}`}>
          <AlertTriangle size={17} />
          <span>
            {venc.label}
            {d.lote ? ` · lote ${d.lote}` : ''}
            {venc.estado === 'vencido' && item.actual > 0
              ? ` · quedan ${formatNum(item.actual)} en stock`
              : ''}
          </span>
        </div>
      )}

      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr 1fr', margin: '16px 0' }}>
        <Stat label="Actual" value={<Cantidad valor={item.actual} unidad={d.unidad} />} />
        <Stat label="Mínimo" value={<Cantidad valor={item.minimo} unidad={d.unidad} />} />
        <Stat label="Diferencia" value={<DiffCell actual={item.actual} minimo={item.minimo} />} />
      </div>

      {/* Ficha: lote, proveedor, vencimiento y demás datos de la ficha */}
      {ficha.length > 0 && (
        <>
          <div className="section-title">Ficha</div>
          <div className="ficha-datos">
            {ficha.map((f) => (
              <div key={f.label} className="ficha-datos__fila">
                <span className="muted">{f.label}</span>
                <span>{f.value}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {fichaVacia && (
        <p className="hlp" style={{ marginTop: 0, marginBottom: 14 }}>
          Esta materia prima todavía no tiene lote, proveedor ni vencimiento cargados.
          {puedeEditar && ' Cargalos desde "Editar" para que entre en las alertas de vencimiento.'}
        </p>
      )}

      {/* Barcode */}
      <div className="section-title">Código de barras</div>
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <div className="barcode-box">
          <div id="modal-barcode">
            <Barcode value={item.codigo} />
          </div>
        </div>
        <button className="btn btn--sm" onClick={printBarcode}>
          <Printer size={15} /> Imprimir
        </button>
      </div>

      {/* Acciones rápidas — solo para quien puede editar */}
      {puedeEditar && esProducto && d.sinEtiquetar && (
        <PasarAEtiquetado producto={item as Producto} onListo={onClose} />
      )}

      {puedeEditar && (
        <>
          <div className="section-title" style={{ marginTop: 18 }}>Ajustar stock</div>
          <div className="form-row">
            <div className="field" style={{ margin: 0 }}>
              <label>
                <PackagePlus size={13} style={{ verticalAlign: 'middle' }} />{' '}
                {esProducto ? 'Producir (sumar)' : 'Ingresar (sumar)'}
              </label>
              <div className="row">
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  placeholder="Cantidad"
                  value={addTxt}
                  onChange={(ev) => setAddTxt(ev.target.value)}
                />
                <button
                  className="btn btn--primary"
                  disabled={guardando || !addOk}
                  onClick={() =>
                    esProducto
                      ? sumarProducto()
                      : correr(
                          () => ingreso(categoria, item.codigo, addQty),
                          `Ingresaron ${addQty} de ${item.nombre}`
                        )
                  }
                >
                  + Sumar
                </button>
              </div>
              {esProducto && (
                <p className="hlp" style={{ marginTop: 4 }}>
                  Descuenta la receta (etiqueta, insumos, materia prima) como una producción.
                </p>
              )}
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label><SlidersHorizontal size={13} style={{ verticalAlign: 'middle' }} /> Fijar actual</label>
              <div className="row">
                <input
                  className="input"
                  type="number"
                  min={0}
                  step="any"
                  value={setTxt}
                  onChange={(ev) => setSetTxt(ev.target.value)}
                />
                <button
                  className="btn btn--dark"
                  disabled={guardando || !setOk || setQty === item.actual}
                  onClick={() =>
                    correr(
                      () => ajustar(categoria, item.codigo, setQty),
                      `${item.nombre} quedó en ${setQty}`
                    )
                  }
                >
                  Fijar
                </button>
              </div>
              <p className="hlp" style={{ marginTop: 4 }}>
                Corrección de conteo físico: deja el número exacto
                {esProducto ? ' y no toca la receta' : ''}.
              </p>
            </div>
          </div>
        </>
      )}
      <p className="hlp" style={{ marginTop: 10 }}>
        Nivel de stock: {e.faltan > 0 ? `faltan ${e.faltan} para el mínimo` : `hay ${e.sobran} por encima del mínimo`}.
      </p>
    </Modal>
  );
}

/** El nombre sin lo que distingue a la versión sin etiqueta, para emparejarlas */
function nombreBase(nombre: string): string {
  return compactar(
    normalizarBusqueda(nombre).replace(/\(?\s*(sin etiquet\w*|a granel|granel)\s*\)?/g, ' ')
  );
}

/**
 * Pasar unidades de un producto sin etiquetar a su versión etiquetada: se les
 * pegó la etiqueta. Resta del sin etiquetar, suma al etiquetado y descuenta
 * sólo las etiquetas (el frasco, la bolsa y la materia prima ya se gastaron
 * cuando se produjo el sin etiquetar).
 */
function PasarAEtiquetado({ producto, onListo }: { producto: Producto; onListo: () => void }) {
  const { state, etiquetar, guardando } = useStore();
  const toast = useToast();

  // Los etiquetados, con los que se llaman igual (y de la misma presentación) primero
  const { opciones, sugerido } = useMemo(() => {
    const base = nombreBase(producto.nombre);
    const pres = compactar(producto.presentacion);
    const puntaje = (p: Producto) =>
      (nombreBase(p.nombre) === base ? 2 : 0) + (compactar(p.presentacion) === pres ? 1 : 0);
    const lista = state.productos
      .filter((p) => !p.sinEtiquetar && p.codigo !== producto.codigo)
      .map((p) => ({ p, s: puntaje(p) }))
      .sort((a, b) => b.s - a.s || a.p.codigo.localeCompare(b.p.codigo));
    const exactos = lista.filter((x) => x.s === 3);
    return {
      opciones: lista.map(({ p }) => ({
        codigo: p.codigo,
        nombre: p.presentacion ? `${p.nombre} · ${p.presentacion}` : p.nombre,
      })),
      sugerido: exactos.length === 1 ? exactos[0].p.codigo : '',
    };
  }, [state.productos, producto.codigo, producto.nombre, producto.presentacion]);

  const [destino, setDestino] = useState(sugerido);
  const [cantTxt, setCantTxt] = useState('');
  const enKilos = seCuentaEnKilos(producto);
  const cant = Number(cantTxt.replace(',', '.'));
  const cantOk =
    cantTxt.trim() !== '' && Number.isFinite(cant) && cant > 0 && (enKilos || Number.isInteger(cant));
  const dest = state.productos.find((p) => p.codigo === destino);
  const etiquetas = (dest?.bom ?? []).filter((b) => b.categoria === 'etiqueta');

  async function pasar() {
    if (!dest) return;
    const res = await etiquetar(producto.codigo, dest.codigo, cant);
    if (!res.ok) {
      toast(res.error ?? 'No se pudo guardar', true);
      return;
    }
    toast(
      `Listo: ${formatNum(cant)} pasaron a ${dest.nombre}${res.aviso ? `. Ojo: ${res.aviso}` : ''}`,
      !!res.aviso
    );
    onListo();
  }

  return (
    <>
      <div className="section-title" style={{ marginTop: 18 }}>
        <Tag size={14} style={{ verticalAlign: 'middle' }} /> Pasar a etiquetado
      </div>
      <p className="hlp" style={{ marginTop: 0 }}>
        Para cuando a unidades de este producto se les pegó la etiqueta.
      </p>
      <div className="form-row">
        <div className="field" style={{ margin: 0 }}>
          <label>Pasan a</label>
          <ItemPicker
            opciones={opciones}
            value={destino}
            onChange={setDestino}
            vacio="Elegir el producto etiquetado…"
          />
        </div>
        <div className="field" style={{ margin: 0 }}>
          <label>Cantidad</label>
          <div className="row">
            <input
              className="input"
              type="number"
              min={0}
              step={enKilos ? 'any' : 1}
              placeholder="Cantidad"
              value={cantTxt}
              onChange={(ev) => setCantTxt(ev.target.value)}
            />
            <button className="btn btn--primary" disabled={guardando || !dest || !cantOk} onClick={pasar}>
              Pasar
            </button>
          </div>
        </div>
      </div>
      {dest && (
        <p className="hlp" style={{ marginTop: 6 }}>
          Resta {cantOk ? formatNum(cant) : 'la cantidad'} de {producto.codigo} y la suma a {dest.codigo}.{' '}
          {etiquetas.length ? (
            <>
              Descuenta {etiquetas.map((b) => `${cantOk ? formatNum(b.cantidad * cant) : ''} ${b.codigo}`.trim()).join(', ')}.
              No toca envase ni materia prima.
            </>
          ) : (
            <strong>{dest.codigo} no tiene etiqueta en la receta: no se va a descontar ninguna.</strong>
          )}
        </p>
      )}
    </>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="card__body" style={{ background: 'var(--crema-2)', borderRadius: 10, padding: 12 }}>
      <div className="muted" style={{ fontSize: 11.5 }}>{label}</div>
      <div style={{ fontFamily: 'var(--font-head)', fontSize: 22, marginTop: 2 }}>{value}</div>
    </div>
  );
}
