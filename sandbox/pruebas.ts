// =====================================================================
// BANCO DE PRUEBAS — pruebas automáticas de punta a punta
//
// Desde la consola del banco: `await __banco.pruebas()`.
// Maneja la interfaz como una persona (clicks y tipeo) y después mira la base
// para confirmar que cada carga descontó y registró lo que tenía que registrar.
// Arranca de la base recién cargada: conviene recargar la página antes.
// =====================================================================

type Fila = Record<string, any>;
type Q = (sql: string, params?: unknown[]) => Promise<Fila[]>;

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function modal(): HTMLElement | Document {
  return document.querySelector('.modal') ?? document;
}
function campo(label: string, raiz: ParentNode = modal()): HTMLInputElement | HTMLSelectElement {
  const l = [...raiz.querySelectorAll('label')].find((x) => x.textContent!.trim().startsWith(label));
  const el = l?.parentElement?.querySelector('input,select') as HTMLInputElement | null;
  if (!el) throw new Error(`no encontré el campo "${label}"`);
  return el;
}
function escribir(el: HTMLInputElement | HTMLSelectElement | string, valor: unknown) {
  const e = typeof el === 'string' ? campo(el) : el;
  const proto = e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(e, String(valor));
  e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
function click(texto: string, raiz: ParentNode = modal()) {
  const b = [...raiz.querySelectorAll('button')].find((x) => x.textContent!.trim().startsWith(texto));
  if (!b) throw new Error(`no encontré el botón "${texto}"`);
  (b as HTMLButtonElement).click();
}
function clickTitulo(titulo: string) {
  const b = [...document.querySelectorAll('button')].find((x) => x.title === titulo);
  if (!b) throw new Error(`no encontré "${titulo}"`);
  (b as HTMLButtonElement).click();
}
async function ir(seccion: string) {
  const b = [...document.querySelectorAll('.nav__item')].find((x) =>
    x.textContent!.replace(/\d+$/, '').trim().startsWith(seccion)
  );
  if (!b) throw new Error(`no hay sección ${seccion}`);
  (b as HTMLButtonElement).click();
  await esperar(500);
}
const errorModal = () => document.querySelector('.modal .st-agotado')?.textContent ?? null;

export async function correrPruebas(q: Q) {
  const stock = async (cods: string[]) =>
    Object.fromEntries(
      (await q(`select codigo, actual from st_items where codigo = any($1::text[])`, [cods])).map((r) => [r.codigo, Number(r.actual)])
    );
  const ultimo = async () => (await q(`select * from st_movimientos order by fecha desc limit 1`))[0];
  const cantMov = async () => Number((await q(`select count(*)::int n from st_movimientos`))[0].n);
  const resultados: { prueba: string; ok: boolean; detalle: string }[] = [];
  async function prueba(nombre: string, fn: () => Promise<string>) {
    try {
      resultados.push({ prueba: nombre, ok: true, detalle: await fn() });
    } catch (e) {
      resultados.push({ prueba: nombre, ok: false, detalle: (e as Error).message });
      document.querySelector<HTMLButtonElement>('.modal__head .close')?.click();
      await esperar(300);
    }
  }
  const igual = (a: unknown, b: unknown, que: string) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${que}: esperaba ${JSON.stringify(b)}, dio ${JSON.stringify(a)}`);
  };

  async function vender(modo: string, codigo: string, cant: number) {
    await ir('Escanear');
    click(modo, document.querySelector('.toolbar .chips')!);
    await esperar(150);
    const inp = document.querySelector('.producto-select input') as HTMLInputElement;
    inp.focus();
    escribir(inp, codigo);
    await esperar(200);
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await esperar(300);
    const c = [...document.querySelectorAll<HTMLInputElement>('.vender-panel input[type=number]')][0];
    escribir(c, cant);
    await esperar(200);
    click('Confirmar', document.querySelector('.vender-panel')!);
    await esperar(1200);
  }

  await prueba('1. Producir 10 de CAP-01 descuenta la receta', async () => {
    const a = await stock(['CAP-01', 'ETQ-CAP-25', 'INS-14', 'MP-04', 'MP-06']);
    await vender('Producción', 'CAP-01', 10);
    const d = await stock(['CAP-01', 'ETQ-CAP-25', 'INS-14', 'MP-04', 'MP-06']);
    igual(d['CAP-01'] - a['CAP-01'], 10, 'producto');
    igual(a['ETQ-CAP-25'] - d['ETQ-CAP-25'], 10, 'etiqueta');
    igual(a['INS-14'] - d['INS-14'], 10, 'bolsa');
    igual(a['MP-04'] - d['MP-04'], 600, 'cápsulas');
    igual(a['MP-06'] - d['MP-06'], 10, 'materia prima');
    igual((await ultimo()).tipo, 'produccion', 'tipo de movimiento');
    return `CAP-01 ${a['CAP-01']}→${d['CAP-01']}; etiqueta −10, bolsa −10, cápsulas −600, MP −10`;
  });

  await prueba('2. Vender 2 de CAP-01 sólo baja el producto', async () => {
    const a = await stock(['CAP-01', 'ETQ-CAP-25', 'MP-04']);
    await vender('Venta', 'CAP-01', 2);
    const d = await stock(['CAP-01', 'ETQ-CAP-25', 'MP-04']);
    igual(a['CAP-01'] - d['CAP-01'], 2, 'producto');
    igual(d['ETQ-CAP-25'], a['ETQ-CAP-25'], 'etiqueta sin tocar');
    igual(d['MP-04'], a['MP-04'], 'cápsulas sin tocar');
    return `CAP-01 ${a['CAP-01']}→${d['CAP-01']}, componentes intactos`;
  });

  await prueba('3. Receta con línea repetida (ACE-03) descuenta una sola vez', async () => {
    const a = await stock(['MP-29']);
    await vender('Producción', 'ACE-03', 3);
    const d = await stock(['MP-29']);
    igual(a['MP-29'] - d['MP-29'], 6, 'pimienta (2 por unidad)');
    const m = await ultimo();
    igual(m.componentes.filter((c: any) => c.codigo === 'MP-29').length, 1, 'líneas de MP-29 en el movimiento');
    return `MP-29 ${a['MP-29']}→${d['MP-29']} en un solo descuento`;
  });

  await prueba('4. Consumo interno descuenta sin ser venta', async () => {
    const a = await stock(['INS-02']);
    await vender('Consumo interno', 'INS-02', 5);
    const d = await stock(['INS-02']);
    igual(a['INS-02'] - d['INS-02'], 5, 'bolsa camiseta');
    igual((await ultimo()).tipo, 'consumo_interno', 'tipo');
    return `INS-02 ${a['INS-02']}→${d['INS-02']}`;
  });

  await prueba('5. Ficha: subir stock con "Se produjo" descuenta la receta', async () => {
    const a = await stock(['CAP-06', 'ETQ-CAP-17', 'MP-X01']);
    await ir('Productos');
    clickTitulo('Editar CAP-06');
    await esperar(400);
    escribir('Stock actual', a['CAP-06'] + 5);
    await esperar(150);
    click('Guardar cambios');
    await esperar(300);
    if (!errorModal()?.includes('Elegí')) throw new Error('guardó sin pedir el motivo');
    click('Se produjo', document.querySelector('.motivo-stock')!);
    await esperar(100);
    click('Guardar cambios');
    await esperar(1500);
    const d = await stock(['CAP-06', 'ETQ-CAP-17', 'MP-X01']);
    igual(d['CAP-06'] - a['CAP-06'], 5, 'producto');
    igual(a['ETQ-CAP-17'] - d['ETQ-CAP-17'], 5, 'etiqueta');
    igual(a['MP-X01'] - d['MP-X01'], 5, 'materia prima');
    igual((await ultimo()).tipo, 'produccion', 'tipo');
    return `sin motivo no guarda; con motivo: producción +5 y receta ×5`;
  });

  await prueba('6. Ficha: conteo físico deja el número exacto', async () => {
    await ir('Productos');
    clickTitulo('Editar EXT-09');
    await esperar(400);
    escribir('Stock actual', 40);
    await esperar(150);
    click('Corrección por conteo', document.querySelector('.motivo-stock')!);
    await esperar(100);
    click('Guardar cambios');
    await esperar(1500);
    igual((await stock(['EXT-09']))['EXT-09'], 40, 'EXT-09');
    igual((await ultimo()).tipo, 'ajuste', 'tipo');
    return 'EXT-09 quedó en 40, movimiento de ajuste';
  });

  await prueba('7. Ingreso con el formulario abierto no pisa lo que cambió la base', async () => {
    await ir('Insumos productos');
    clickTitulo('Editar INS-37');
    await esperar(400);
    const visto = Number((campo('Stock actual') as HTMLInputElement).value);
    await q(`update st_items set actual = actual - 10 where codigo = 'INS-37'`);
    escribir('Stock actual', visto + 20);
    await esperar(150);
    click('Entró mercadería', document.querySelector('.motivo-stock')!);
    await esperar(100);
    click('Guardar');
    await esperar(1500);
    igual((await stock(['INS-37']))['INS-37'], visto - 10 + 20, 'INS-37');
    return `visto ${visto}, la base bajó 10, ingreso +20 → ${visto + 10}`;
  });

  await prueba('8. Cambiar sólo el nombre no toca el stock', async () => {
    await ir('Insumos productos');
    clickTitulo('Editar INS-44');
    await esperar(400);
    await q(`update st_items set actual = actual - 6 where codigo = 'INS-44'`);
    const real = (await stock(['INS-44']))['INS-44'];
    escribir('Nombre', 'Tetina 60 cc (prueba)');
    await esperar(150);
    if (document.querySelector('.motivo-stock')) throw new Error('pidió motivo sin cambiar el stock');
    click('Guardar');
    await esperar(1500);
    igual((await stock(['INS-44']))['INS-44'], real, 'INS-44');
    return `stock real ${real} intacto`;
  });

  await prueba('9. Pedido de la tienda: confirmar reserva, preparar descuenta, anular devuelve', async () => {
    const cods = ['CAP-35', 'POL-26', 'CAP-06'];
    const a = await stock(cods);
    const pedido = {
      name: 'Prueba', items: [
        { productId: 'caps-espirulina', presId: '60', qty: 2 },
        { productId: 'polvo-citrato-mag', presId: '100g', qty: 3 },
        { productName: 'Melena de León — Cápsulas — 60u × 500 mg', qty: 1 },
        { productName: 'Cepillo de dientes', qty: 4 },
      ],
    };
    const reserva = async () =>
      Object.fromEntries(
        ((await q(`select reservado from st_pedidos where order_id='ORD-T1'`))[0]?.reservado ?? [])
          .map((l: any) => [l.codigo, Number(l.cantidad)])
          .sort((x: any[], y: any[]) => String(x[0]).localeCompare(String(y[0])))
      );
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-T1', 0, 'confirmado', $1::jsonb)`, [JSON.stringify(pedido)]);
    igual(await stock(cods), a, 'confirmar no descuenta');
    igual(await reserva(), { 'CAP-06': 1, 'CAP-35': 2, 'POL-26': 3 }, 'reserva al confirmar');
    const sm = (await q(`select sin_mapear from st_pedidos where order_id='ORD-T1'`))[0].sin_mapear;
    igual(sm.length, 1, 'líneas sin vincular (el cepillo)');
    await q(`update ss_orders set status = 'preparacion' where id = 'ORD-T1'`);
    const c = await stock(cods);
    igual([a['CAP-35'] - c['CAP-35'], a['POL-26'] - c['POL-26'], a['CAP-06'] - c['CAP-06']], [2, 3, 1], 'descuentos al preparar');
    igual(await reserva(), {}, 'la reserva se borra al preparar');
    await q(`update ss_orders set data = data where id = 'ORD-T1'`);
    igual(await stock(cods), c, 're-guardar no descuenta de nuevo');
    await q(`update ss_orders set status = 'confirmado' where id = 'ORD-T1'`);
    igual(await stock(cods), a, 'volver a confirmado devuelve');
    igual(await reserva(), { 'CAP-06': 1, 'CAP-35': 2, 'POL-26': 3 }, 'y queda reservado otra vez');
    const nota = (await ultimo()).nota;
    if (!String(nota).includes('queda reservado')) throw new Error(`nota del movimiento: ${nota}`);
    await q(`update ss_orders set status = 'enviado' where id = 'ORD-T1'`);
    igual(await stock(cods), c, 'de confirmado directo a enviado descuenta');
    await q(`update ss_orders set status = 'anulado' where id = 'ORD-T1'`);
    igual(await stock(cods), a, 'anular devuelve todo');
    igual(await reserva(), {}, 'anulado sin reserva');
    return 'confirmar reserva sin descontar; preparar o enviar descuenta; volver a confirmado devuelve y reserva; anular devuelve';
  });

  await prueba('10. Renombrar etiqueta usada en receta', async () => {
    const a = await stock(['ETQ-CAP-25']);
    await ir('Etiquetas');
    clickTitulo('Editar ETQ-CAP-25');
    await esperar(400);
    escribir('Código', 'ETQ-CAP-25B');
    await esperar(150);
    click('Guardar');
    await esperar(2000);
    igual((await stock(['ETQ-CAP-25B']))['ETQ-CAP-25B'], a['ETQ-CAP-25'], 'stock conservado');
    const bom = (await q(`select data->'bom' b from st_items where codigo='CAP-01'`))[0].b;
    if (!bom.some((b: any) => b.codigo === 'ETQ-CAP-25B')) throw new Error('la receta de CAP-01 no se actualizó');
    return 'stock conservado y receta de CAP-01 actualizada';
  });

  await prueba('11. Renombrar producto vinculado a la tienda', async () => {
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-T2', 0, 'preparacion', $1::jsonb)`,
      [JSON.stringify({ name: 'P2', items: [{ productId: 'caps-espirulina', presId: '60', qty: 1 }] })]);
    click('Actualizar', document);
    await esperar(1200);
    const a = await stock(['CAP-35']);
    await ir('Productos');
    clickTitulo('Editar CAP-35');
    await esperar(400);
    escribir('Código', 'CAP-35E');
    await esperar(150);
    click('Guardar cambios');
    await esperar(2500);
    igual((await stock(['CAP-35E']))['CAP-35E'], a['CAP-35'], 'stock conservado');
    igual((await q(`select codigo from st_sku_map where producto_id='caps-espirulina'`))[0].codigo, 'CAP-35E', 'vínculo tienda');
    await q(`update ss_orders set status='anulado' where id='ORD-T2'`);
    igual((await stock(['CAP-35E']))['CAP-35E'], a['CAP-35'] + 1, 'anular devuelve al código nuevo');
    return 'stock, vínculo y pedido viejo siguen al código nuevo';
  });

  await prueba('12. Altas: códigos inválidos y carga simultánea', async () => {
    await ir('Etiquetas');
    click('Nuevo', document);
    await esperar(400);
    click('A mano');
    await esperar(150);
    escribir('Nombre', 'Prueba');
    escribir('Código', 'ETQ PRUEBA');
    click('Crear');
    await esperar(300);
    if (!errorModal()?.includes('espacios')) throw new Error('aceptó un código con espacios');
    escribir('Código', 'ETQ.CAP-25B');
    click('Crear');
    await esperar(300);
    if (!errorModal()?.includes('se lee igual')) throw new Error('aceptó un código repetido');
    escribir('Código', 'ETQ-T-02');
    escribir('Stock actual', 5);
    await q(`insert into st_items (categoria, codigo, nombre, actual) values ('etiqueta','ETQ-T-02','De otra persona',80)`);
    click('Crear');
    await esperar(1200);
    if (!errorModal()?.includes('Ya existe')) throw new Error('no avisó la carga simultánea');
    const f = (await q(`select nombre, actual from st_items where codigo='ETQ-T-02'`))[0];
    igual([f.nombre, Number(f.actual)], ['De otra persona', 80], 'no pisó la carga ajena');
    click('Cancelar');
    await esperar(300);
    return 'bloquea espacios y repetidos; la carga simultánea no pisa';
  });

  await prueba('13. Pasar materia prima a gramos y producir', async () => {
    await ir('Conteo materia');
    const fila = [...document.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.codigo')?.textContent === 'MP-10')!;
    (([...fila.querySelectorAll('button')].find((b) => b.textContent!.includes('Contar'))) as HTMLButtonElement).click();
    await esperar(500);
    escribir('Contado', 4800);
    click('Completar');
    await esperar(200);
    click('Guardar conteo');
    await esperar(2500);
    const mp = (await q(`select actual, data->>'unidad' u from st_items where codigo='MP-10'`))[0];
    igual([Number(mp.actual), mp.u], [4800, 'g'], 'MP-10');
    const envase = (await q(`select data->>'contenidoEnvase' e from st_items where codigo='MP-10'`))[0].e;
    igual(Number(envase), 1000, 'contenido de cada envase (Bolsa 1 kg)');
    await vender('Producción', 'POL-26', 2);
    igual((await stock(['MP-10']))['MP-10'], 4600, 'MP-10 tras producir 2 × 100 g');
    return '4.800 g contados; producir 2 bolsas de 100 g descontó 200 g';
  });

  await prueba('14. Pasar a gramos sin todos los datos no guarda nada', async () => {
    const n = await cantMov();
    await ir('Conteo materia');
    const fila = [...document.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.codigo')?.textContent === 'MP-06')!;
    (([...fila.querySelectorAll('button')].find((b) => b.textContent!.includes('Contar'))) as HTMLButtonElement).click();
    await esperar(500);
    escribir('Contado', 12000);
    click('Completar');
    await esperar(200);
    click('Guardar conteo');
    await esperar(600);
    if (!errorModal()?.includes('Falta')) throw new Error('guardó sin los gramos de extractos/mezclas');
    igual(await cantMov(), n, 'movimientos nuevos');
    click('Cancelar');
    await esperar(300);
    return 'frena y no escribe';
  });

  await prueba('15. Modal rápido: no acepta cantidades inválidas', async () => {
    await ir('Etiquetas');
    ([...document.querySelectorAll('td.nombre button')][0] as HTMLButtonElement).click();
    await esperar(400);
    const inp = document.querySelectorAll<HTMLInputElement>('.modal input[type=number]')[0];
    const sumar = [...document.querySelectorAll<HTMLButtonElement>('.modal button')].find((b) => b.textContent!.includes('Sumar'))!;
    const estados: string[] = [];
    for (const v of ['', '0', '-5']) {
      escribir(inp, v);
      await esperar(80);
      estados.push(sumar.disabled ? 'bloq' : 'HABILITADO');
    }
    click('Cerrar');
    await esperar(300);
    if (estados.includes('HABILITADO')) throw new Error(`vacío/0/negativo: ${estados.join(',')}`);
    return 'vacío, 0 y negativo bloqueados';
  });

  await prueba('16. Eliminar etiqueta usada en receta la saca de la receta', async () => {
    await ir('Etiquetas');
    clickTitulo('Eliminar ETQ-POL-38');
    await esperar(700);
    click('Eliminar definitivamente');
    await esperar(2000);
    igual((await q(`select count(*)::int n from st_items where codigo='ETQ-POL-38'`))[0].n, 0, 'etiqueta borrada');
    const bom = (await q(`select data->'bom' b from st_items where codigo='POL-37'`))[0].b;
    if (bom.some((b: any) => b.codigo === 'ETQ-POL-38')) throw new Error('quedó en la receta de POL-37');
    return 'borrada y quitada de POL-37';
  });

  // ---------- Que nada de lo guardado se pierda (2026-10-13) ----------
  const nombreDe = async (codigo: string) =>
    (await q(`select nombre, data from st_items where codigo = $1`, [codigo]))[0];

  await prueba('17. Dos personas editan la misma ficha: se respetan los dos cambios', async () => {
    await ir('Insumos productos');
    clickTitulo('Editar INS-28');
    await esperar(400);
    // Mientras el formulario está abierto, "otra persona" carga el proveedor
    await q(`update st_items set data = data || '{"proveedor":"Proveedor de Mayra"}'::jsonb where codigo = 'INS-28'`);
    escribir('Nombre', 'INS-28 renombrado (prueba)');
    await esperar(150);
    click('Guardar');
    await esperar(1500);
    const f = await nombreDe('INS-28');
    igual(f.nombre, 'INS-28 renombrado (prueba)', 'nombre nuevo');
    igual(f.data.proveedor, 'Proveedor de Mayra', 'el proveedor que cargó la otra persona');
    return 'quedaron el nombre nuevo y el proveedor de la otra persona';
  });

  await prueba('18. Si los dos cambian el mismo dato, no se pisa: avisa', async () => {
    await ir('Insumos productos');
    clickTitulo('Editar INS-32');
    await esperar(400);
    await q(`update st_items set nombre = 'Lo cargó otra persona' where codigo = 'INS-32'`);
    escribir('Nombre', 'Lo cargué yo');
    await esperar(150);
    click('Guardar');
    await esperar(1500);
    if (!errorModal()?.includes('otra persona')) throw new Error(`no avisó (${errorModal()})`);
    igual((await nombreDe('INS-32')).nombre, 'Lo cargó otra persona', 'nombre en la base');
    document.querySelector<HTMLButtonElement>('.modal__foot .btn:not(.btn--primary):not(.btn--peligro)')?.click();
    await esperar(300);
    return 'avisó y dejó lo de la otra persona';
  });

  await prueba('19. Editar un ítem que otra persona borró no lo vuelve a crear', async () => {
    await ir('Insumos productos');
    clickTitulo('Editar INS-05');
    await esperar(400);
    const antes = await q(`select * from st_items where codigo = 'INS-05'`);
    await q(`delete from st_items where codigo = 'INS-05'`);
    escribir('Nombre', 'INS-05 editado');
    await esperar(150);
    click('Guardar');
    await esperar(1500);
    if (!errorModal()) throw new Error('guardó sin avisar');
    igual((await q(`select count(*)::int n from st_items where codigo = 'INS-05'`))[0].n, 0, 'filas de INS-05');
    // Lo borrado quedó en el historial y se puede restaurar tal cual
    const h = (await q(`select id from st_historial where clave = 'insumo|INS-05' and operacion = 'DELETE' order by id desc limit 1`))[0];
    if (!h) throw new Error('el borrado no quedó en st_historial');
    await q(`select public.st_restaurar($1)`, [h.id]);
    const despues = (await q(`select actual, nombre from st_items where codigo = 'INS-05'`))[0];
    igual([despues?.nombre, despues?.actual], [antes[0].nombre, antes[0].actual], 'INS-05 restaurado');
    document.querySelector<HTMLButtonElement>('.modal__foot .btn:not(.btn--primary):not(.btn--peligro)')?.click();
    await esperar(300);
    return 'avisó, no lo recreó, y st_restaurar lo devolvió con su stock';
  });

  await prueba('20. Lo eliminado desde la app queda guardado en el historial', async () => {
    const h = await q(`select antes from st_historial where clave = 'etiqueta|ETQ-POL-38' and operacion = 'DELETE'`);
    if (!h.length) throw new Error('la baja de ETQ-POL-38 (prueba 16) no quedó en st_historial');
    const ed = await q(`select count(*)::int n from st_historial where clave = 'insumo|INS-28' and operacion = 'UPDATE'`);
    if (!(ed[0].n >= 1)) throw new Error('la edición de INS-28 no quedó en st_historial');
    const borrar = await q(`select count(*)::int n from pg_policies where tablename = 'st_movimientos' and cmd = 'DELETE'`);
    igual(borrar[0].n, 0, 'políticas para borrar movimientos');
    return `ETQ-POL-38 recuperable (${h[0].antes.nombre}); ediciones copiadas; movimientos no se borran`;
  });

  await prueba('21. Tocar afuera de un formulario con datos no lo cierra sin preguntar', async () => {
    const confirmar = window.confirm;
    try {
      await ir('Insumos productos');
      clickTitulo('Editar INS-37');
      await esperar(400);
      escribir('Nombre', 'Algo que todavía no guardé');
      await esperar(150);
      let pregunto = false;
      window.confirm = () => ((pregunto = true), false);
      const fondo = document.querySelector('.overlay')!;
      fondo.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await esperar(200);
      if (!pregunto) throw new Error('cerró sin preguntar');
      if (!document.querySelector('.modal')) throw new Error('se cerró igual');
      window.confirm = () => true;
      fondo.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await esperar(300);
      if (document.querySelector('.modal')) throw new Error('no cerró al confirmar');
      return 'preguntó, y sólo cerró al confirmar';
    } finally {
      window.confirm = confirmar;
    }
  });

  await prueba('22. Lo que carga otra persona aparece sin recargar la página', async () => {
    // La app sólo consulta con la pestaña a la vista (al volver a ella recarga).
    // Si el banco corre en una pestaña oculta, se simula que está a la vista.
    const oculta = document.visibilityState !== 'visible';
    if (oculta) Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    await q(`update st_items set actual = 777, updated_at = now() where codigo = 'INS-44'`);
    await esperar(21000);
    if (oculta) delete (document as any).visibilityState;
    await ir('Insumos productos');
    clickTitulo('Editar INS-44');
    await esperar(400);
    const visto = (campo('Stock actual') as HTMLInputElement).value;
    document.querySelector<HTMLButtonElement>('.modal__foot .btn:not(.btn--primary):not(.btn--peligro)')?.click();
    await esperar(300);
    igual(visto, '777', 'stock que muestra la pantalla');
    return 'el 777 apareció solo, sin recargar';
  });

  await prueba('23. Contá el estante deja el número contado como ajuste', async () => {
    await ir('Contar el estante');
    const tarjeta = document.querySelector('.tarjeta-conteo')!;
    const nombre = tarjeta.querySelector('strong')!.textContent!;
    const cod = (await q(`select codigo from st_items where categoria = 'producto' and nombre = $1`, [nombre]))[0].codigo;
    escribir(tarjeta.querySelector('input')!, 12);
    await esperar(200);
    click('Guardar el conteo', document);
    await esperar(200);
    click('Sí, guardar', document);
    await esperar(1500);
    igual((await stock([cod]))[cod], 12, cod);
    const m = await ultimo();
    igual([m.tipo, m.codigo], ['ajuste', cod], 'movimiento');
    return `${cod} quedó en 12, anotado como ajuste`;
  });

  await prueba('24. Duplicar como sin etiquetar copia la receta sin la etiqueta', async () => {
    const original = (await q(`select data->'bom' b from st_items where codigo = 'CAP-01'`))[0].b;
    await ir('Productos');
    clickTitulo('Duplicar CAP-01 con su receta');
    await esperar(400);
    const casilla = document.querySelector<HTMLInputElement>('.modal .check-sin-etiquetar input')!;
    if (!casilla.checked) throw new Error('el duplicado no vino marcado como sin etiquetar');
    click('Quitar de la receta');
    await esperar(150);
    click('Crear producto');
    await esperar(1500);
    if (errorModal()) throw new Error(errorModal()!);
    const nuevo = (await q(`select codigo, actual, data from st_items where categoria = 'producto' and data->>'sinEtiquetar' = 'true'`))[0];
    if (!nuevo) throw new Error('no se creó el duplicado');
    igual(Number(nuevo.actual), 0, 'stock del duplicado');
    igual(
      nuevo.data.bom.map((b: any) => b.codigo),
      original.filter((b: any) => b.categoria !== 'etiqueta').map((b: any) => b.codigo),
      'receta del duplicado'
    );
    igual((await q(`select data->'bom' b from st_items where codigo = 'CAP-01'`))[0].b, original, 'receta de CAP-01 intacta');
    const a = await stock(['ETQ-CAP-25', 'INS-14', 'MP-04']);
    await vender('Producción', nuevo.codigo, 3);
    const d = await stock(['ETQ-CAP-25', 'INS-14', 'MP-04']);
    igual(d['ETQ-CAP-25'], a['ETQ-CAP-25'], 'etiqueta sin tocar');
    igual(a['INS-14'] - d['INS-14'], 3, 'bolsa');
    igual(a['MP-04'] - d['MP-04'], 180, 'cápsulas');
    return `${nuevo.codigo} creado en 0 con la receta de CAP-01 sin etiqueta; producir 3 no tocó la etiqueta`;
  });

  await prueba('25. Llegó una compra: 2 bolsas de 1 kg suman 2.000 g', async () => {
    const a = (await stock(['MP-10']))['MP-10'];
    await ir('Inicio');
    const tarea = [...document.querySelectorAll<HTMLButtonElement>('.opcion-grande')].find((b) => b.textContent!.includes('Llegó una compra'));
    if (!tarea) throw new Error('no encontré la tarea "Llegó una compra"');
    tarea.click();
    await esperar(400);
    escribir(document.querySelector('.buscador-grande input') as HTMLInputElement, 'MP-10');
    await esperar(300);
    (document.querySelector('.fila-item') as HTMLButtonElement).click();
    await esperar(300);
    if (!document.querySelector('.tarea')!.textContent!.includes('Por envase de 1.000 g'))
      throw new Error('no ofrece cargar por envase');
    escribir(document.querySelector('.contador__num') as HTMLInputElement, 2);
    await esperar(200);
    escribir(document.querySelector('.campo-compra input') as HTMLInputElement, 'Remito 123');
    await esperar(150);
    click('Sumar', document);
    await esperar(1500);
    igual((await stock(['MP-10']))['MP-10'], a + 2000, 'MP-10');
    const m = await ultimo();
    igual([m.tipo, Number(m.cantidad)], ['ingreso', 2000], 'movimiento');
    if (!String(m.nota).includes('2 envases') || !String(m.nota).includes('Remito 123'))
      throw new Error(`la nota no dice cómo llegó: ${m.nota}`);
    return `MP-10 ${a}→${a + 2000} g; nota: ${m.nota}`;
  });

  await prueba('26. Materia prima en kilos con receta en gramos: pendiente y se pasa con un toque', async () => {
    await ir('Conteo materia');
    const filaDe = () => [...document.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.codigo')?.textContent === 'MP-20');
    const fila = filaDe();
    if (!fila) throw new Error('MP-20 (en kg) no figura entre las pendientes');
    if (!fila.textContent!.includes('Está en kg')) throw new Error(`no dice por qué está pendiente: ${fila.textContent}`);
    (([...fila.querySelectorAll('button')].find((b) => b.textContent!.includes('Contar'))) as HTMLButtonElement).click();
    await esperar(500);
    escribir('Contado', 4000);
    escribir('Stock mínimo', 2000);
    click('Dejar 1.000');
    await esperar(200);
    click('Guardar conteo');
    await esperar(2500);
    if (errorModal()) throw new Error(errorModal()!);
    const mp = (await q(`select actual, data->>'unidad' u from st_items where codigo='MP-20'`))[0];
    igual([Number(mp.actual), mp.u], [4000, 'g'], 'MP-20');
    const linea = (await q(`select data->'bom' b from st_items where codigo='POL-37'`))[0].b.find((b: any) => b.codigo === 'MP-20');
    igual(Number(linea.cantidad), 1000, 'receta de POL-37');
    if (filaDe()) throw new Error('MP-20 sigue figurando como pendiente');
    await vender('Producción', 'POL-37', 1);
    igual((await stock(['MP-20']))['MP-20'], 3000, 'MP-20 tras producir 1 kg');
    return 'figuraba pendiente por estar en kg; 4.000 g contados, receta confirmada en 1.000 g, producir 1 descontó 1.000 g';
  });

  await prueba('27. Contar con pedidos sin despachar no vuelve a sumar lo ya vendido', async () => {
    const p = (await q(`select nombre, data->>'tipo' t, data->>'presentacion' pr from st_items where codigo='CAP-06'`))[0];
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-T9', 0, 'preparacion', $1::jsonb)`, [
      JSON.stringify({ name: 'Prueba', items: [{ productName: 'Melena de León — Cápsulas — 60u × 500 mg', qty: 3 }] }),
    ]);
    await ir('Inicio');
    await ir('Contar el estante');
    await esperar(800);
    const tarjeta = [...document.querySelectorAll('.tarjeta-conteo')].find(
      (t) =>
        t.querySelector('strong')!.textContent === p.nombre &&
        t.querySelector('.tarjeta-conteo__nombre span')!.textContent!.includes(p.pr) &&
        t.querySelector('.tarjeta-conteo__nombre span')!.textContent!.includes(p.t)
    );
    if (!tarjeta) throw new Error('no encontré la tarjeta de CAP-06');
    if (!tarjeta.textContent!.includes('sin despachar')) throw new Error('la tarjeta no avisa del pedido sin despachar');
    escribir(tarjeta.querySelector('input')!, 10);
    await esperar(300);
    const guardar = document.querySelector('.barra-guardar button') as HTMLButtonElement;
    if (!guardar.disabled) throw new Error('deja guardar sin decir dónde estaban los pedidos');
    click('En el estante', document);
    await esperar(200);
    click('Guardar el conteo', document);
    await esperar(200);
    click('Sí, guardar', document);
    await esperar(1500);
    igual((await stock(['CAP-06']))['CAP-06'], 7, 'CAP-06 (10 contados, 3 de un pedido)');
    const m = await ultimo();
    if (m.tipo !== 'ajuste' || !String(m.nota).includes('pedidos sin despachar'))
      throw new Error(`movimiento inesperado: ${m.tipo} · ${m.nota}`);
    await q(`update ss_orders set status = 'anulado' where id = 'ORD-T9'`);
    return `10 en el estante, 3 ya vendidos: quedó en 7 · ${m.nota}`;
  });

  await prueba('28. Una línea "No sale del depósito" no figura como sin vincular', async () => {
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-T10', 0, 'confirmado', $1::jsonb)`, [
      JSON.stringify({
        name: 'Prueba',
        items: [
          { productName: 'Redondeo', qty: 1, sinStock: true },
          { productName: 'Serum de prueba', qty: 2 },
        ],
      }),
    ]);
    await ir('Inicio');
    await ir('Pedidos de la tienda');
    await esperar(1500);
    const fila = [...document.querySelectorAll('tr, .pedido')].find((x) => x.textContent!.includes('ORD-T10'));
    if (!fila) throw new Error('no aparece el pedido ORD-T10');
    if (!fila.textContent!.includes('1 línea(s) sin vincular'))
      throw new Error(`esperaba 1 línea sin vincular (el serum): ${fila.textContent!.slice(0, 200)}`);
    await q(`update ss_orders set status = 'anulado' where id = 'ORD-T10'`);
    return 'el redondeo no cuenta; el serum sí';
  });

  await prueba('29. Pedido confirmado: Productos muestra lo reservado y el disponible', async () => {
    const actual = (await stock(['CAP-06']))['CAP-06'];
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-T11', 0, 'confirmado', $1::jsonb)`, [
      JSON.stringify({ name: 'Prueba', items: [{ productName: 'Melena de León — Cápsulas — 60u × 500 mg', qty: 4 }] }),
    ]);
    igual((await stock(['CAP-06']))['CAP-06'], actual, 'confirmar no descuenta');
    click('Actualizar', document);
    await esperar(1200);
    await ir('Inicio');
    await ir('Productos');
    await esperar(1500);
    const ths = [...document.querySelectorAll('thead th')].map((th) => th.textContent!.trim());
    const iEst = ths.findIndex((t) => t.startsWith('En el estante'));
    const iDisp = ths.findIndex((t) => t.startsWith('Disponible'));
    if (iEst < 0 || iDisp < 0) throw new Error(`no aparecen las columnas: ${ths.join(' | ')}`);
    const fila = [...document.querySelectorAll('tbody tr')].find((tr) => tr.textContent!.includes('CAP-06'));
    if (!fila) throw new Error('no encontré la fila de CAP-06');
    const celda = (i: number) => fila.children[i].textContent!.trim();
    const d = fila.children[iDisp];
    igual(
      [celda(iEst), d.querySelector('.disp-num')?.textContent, d.querySelector('.disp-res')?.textContent?.trim()],
      [String(actual), String(actual - 4), '4 reservadas'],
      'estante, disponible y reservadas de CAP-06'
    );
    await q(`update ss_orders set status = 'anulado' where id = 'ORD-T11'`);
    const r = (await q(`select reservado from st_pedidos where order_id='ORD-T11'`))[0].reservado;
    igual(r, [], 'anular libera la reserva');
    return `CAP-06: ${actual} en el estante, 4 reservadas, ${actual - 4} disponibles; el stock no se tocó`;
  });

  // El 19/11 "Nuevo" en Materia prima dejaba la app en blanco: el formulario de
  // alta leía la unidad de una ficha que no existe. Va última porque si el
  // formulario rompe, React desmonta toda la app y las demás pruebas no corren.
  await prueba('30. "Nuevo" abre el alta en cada sección y la materia prima se guarda', async () => {
    const secciones = ['Productos', 'Insumos productos', 'Etiquetas', 'Insumos internos', 'Materia prima'];
    for (const s of secciones) {
      await ir(s);
      click('Nuevo', document);
      await esperar(400);
      if (!document.querySelector('.nav__item')) throw new Error(`"Nuevo" en ${s} dejó la app en blanco`);
      if (!document.querySelector('.modal')) throw new Error(`"Nuevo" en ${s} no abrió el formulario`);
      if (s !== 'Materia prima') {
        click('Cancelar');
        await esperar(300);
      }
    }
    escribir('Nombre', 'MP de prueba');
    escribir('Tipo', 'Polvo');
    escribir('Unidad de medida', 'g');
    escribir('Stock actual', 500);
    click('Crear');
    await esperar(1200);
    if (errorModal()) throw new Error(`no guardó: ${errorModal()}`);
    const f = (await q(`select actual, data->>'unidad' u, data->>'tipo' t from st_items where categoria='materia_prima' and nombre='MP de prueba'`))[0];
    if (!f) throw new Error('la materia prima nueva no está en la base');
    igual([Number(f.actual), f.u, f.t], [500, 'g', 'Polvo'], 'stock, unidad y tipo de la MP nueva');
    return 'el alta abre en las 5 secciones; MP nueva con 500 g guardada';
  });

  await prueba('31. Gel: se elige el tipo, toma la serie GEL y se produce y vende en kilos', async () => {
    const tareaInicio = async (titulo: string) => {
      await ir('Inicio');
      const t = [...document.querySelectorAll<HTMLButtonElement>('.opcion-grande')].find((b) => b.textContent!.includes(titulo));
      if (!t) throw new Error(`no encontré la tarea "${titulo}"`);
      t.click();
      await esperar(400);
    };
    const elegir = async (cod: string) => {
      escribir(document.querySelector('.buscador-grande input') as HTMLInputElement, cod);
      await esperar(300);
      (document.querySelector('.fila-item') as HTMLButtonElement).click();
      await esperar(300);
    };

    // Alta con tipo Gel: el código propuesto sale de la serie GEL
    await ir('Productos');
    click('Nuevo', document);
    await esperar(400);
    escribir('Tipo', 'Gel');
    await esperar(200);
    const cod = (campo('Código') as HTMLInputElement).value;
    if (!/^GEL-\d+$/.test(cod)) throw new Error(`el código propuesto para un gel es "${cod}"`);
    if (!modal().textContent!.includes('se cuenta en kilos')) throw new Error('la ficha no avisa que el gel va en kilos');
    escribir('Nombre', 'Gel de prueba');
    click('Crear producto');
    await esperar(1500);
    if (errorModal()) throw new Error(`no guardó: ${errorModal()}`);
    const f = (await q(`select data->>'tipo' t from st_items where categoria = 'producto' and codigo = $1`, [cod]))[0];
    igual(f?.t, 'Gel', 'tipo guardado');

    // Produje: 2,5 kg escrito con coma
    await tareaInicio('Produje en el laboratorio');
    await elegir(cod);
    escribir(document.querySelector('.contador__num') as HTMLInputElement, '2,5');
    await esperar(200);
    click('Registrar 2,5 kg', document);
    await esperar(1500);
    igual((await stock([cod]))[cod], 2.5, 'después de producir 2,5 kg');

    // Escanear → venta de un frasco de 250 g
    await ir('Escanear');
    click('Venta', document.querySelector('.toolbar .chips')!);
    await esperar(150);
    const inp = document.querySelector('.producto-select input') as HTMLInputElement;
    inp.focus();
    escribir(inp, cod);
    await esperar(200);
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await esperar(300);
    const kilos = document.querySelector<HTMLInputElement>('.vender-panel input[inputmode=decimal]');
    if (!kilos) throw new Error('Escanear no ofrece cargar kilos para el gel');
    escribir(kilos, '0,25');
    await esperar(200);
    click('Confirmar', document.querySelector('.vender-panel')!);
    await esperar(1200);
    igual((await stock([cod]))[cod], 2.25, 'después de vender 0,25 kg');
    const m = await ultimo();
    igual([m.tipo, Number(m.cantidad)], ['venta', 0.25], 'movimiento de la venta');

    // Salió mercadería: arranca en 1 kg y se baja de a 0,25 con los botones
    await tareaInicio('Salió mercadería');
    [...document.querySelectorAll<HTMLButtonElement>('.opcion-grande')].find((b) => b.textContent!.includes('Se vendió'))!.click();
    await esperar(300);
    await elegir(cod);
    click('−0,25', document);
    await esperar(100);
    click('−0,25', document);
    await esperar(100);
    click('Anotar 0,5 kg', document);
    await esperar(1500);
    igual((await stock([cod]))[cod], 1.75, 'después de la salida de 0,5 kg');
    return `${cod} creado como Gel; produjo 2,5 kg, vendió 0,25 y salieron 0,5: quedan 1,75 kg`;
  });

  await prueba('32. Pedido con un combo: reserva y descuenta cada componente', async () => {
    const cods = ['CAP-06', 'POL-26'];
    const a = await stock(cods);
    await q(`insert into st_sku_combo (producto_id, pres_id, categoria, codigo, cantidad) values
      ('combo-prueba', 'combo', 'producto', 'CAP-06', 1), ('combo-prueba', 'combo', 'producto', 'POL-26', 2)`);
    const pedido = { name: 'Prueba combo', items: [{ productId: 'combo-prueba', presId: 'combo', qty: 2 }] };
    await q(`insert into ss_orders (id, ts, status, data) values ('ORD-C1', 0, 'confirmado', $1::jsonb)`, [JSON.stringify(pedido)]);
    const ped = (await q(`select reservado, sin_mapear from st_pedidos where order_id='ORD-C1'`))[0];
    const res = Object.fromEntries(ped.reservado.map((l: any) => [l.codigo, Number(l.cantidad)]));
    igual(res, { 'CAP-06': 2, 'POL-26': 4 }, 'reserva del combo');
    igual(ped.sin_mapear.length, 0, 'el combo no queda sin vincular');
    await q(`update ss_orders set status = 'preparacion' where id = 'ORD-C1'`);
    const c = await stock(cods);
    igual([a['CAP-06'] - c['CAP-06'], a['POL-26'] - c['POL-26']], [2, 4], 'descuento al preparar');
    await q(`update ss_orders set status = 'anulado' where id = 'ORD-C1'`);
    igual(await stock(cods), a, 'anular devuelve los componentes');
    await q(`delete from st_sku_combo where producto_id = 'combo-prueba'`);
    return '2 combos = 2 de CAP-06 + 4 de POL-26; preparar descuenta, anular devuelve';
  });

  await prueba('33. Pasar a etiquetado: resta el sin etiquetar, suma el etiquetado y sólo descuenta la etiqueta', async () => {
    // Usa el duplicado sin etiquetar de CAP-01 que dejó la prueba 24
    const sin = (await q(`select codigo from st_items where categoria = 'producto' and data->>'sinEtiquetar' = 'true' order by codigo limit 1`))[0]?.codigo;
    if (!sin) throw new Error('no hay producto sin etiquetar (corre después de la 24)');
    // La etiqueta que tenga hoy la receta (otra prueba le cambia el código)
    const etq = (await q(`select b->>'codigo' c from st_items, jsonb_array_elements(data->'bom') b where codigo = 'CAP-01' and b->>'categoria' = 'etiqueta'`))[0].c;
    const cods = [sin, 'CAP-01', etq, 'INS-14', 'MP-04'];
    await q(`update st_items set actual = 10 where codigo = $1`, [sin]);
    await ir('Productos');
    await esperar(1500);
    const fila = [...document.querySelectorAll('tr')].find((tr) => tr.querySelector('.pill--sin-etq'));
    if (!fila) throw new Error('no encontré la fila sin etiquetar');
    (fila.querySelector('td.nombre button') as HTMLButtonElement).click();
    await esperar(400);
    const picker = document.querySelector('.modal .picker__btn')?.textContent ?? '';
    if (!picker.startsWith('CAP-01')) throw new Error(`no propuso CAP-01, propuso "${picker}"`);
    const a = await stock(cods);
    escribir('Cantidad', 10);
    await esperar(150);
    click('Pasar');
    await esperar(1500);
    const d = await stock(cods);
    igual(
      [a[sin] - d[sin], d['CAP-01'] - a['CAP-01'], a[etq] - d[etq], d['INS-14'] - a['INS-14'], d['MP-04'] - a['MP-04']],
      [10, 10, 10, 0, 0],
      'sin etiquetar −10, CAP-01 +10, etiqueta −10, bolsa y cápsulas sin tocar'
    );
    const m = await ultimo();
    igual([m.tipo, m.codigo], ['produccion', 'CAP-01'], 'movimiento');
    igual(m.componentes.map((c: any) => c.codigo).sort(), [sin, etq].sort(), 'componentes');
    return `${sin} 10→0, CAP-01 +10, ${etq} −10; bolsa y cápsulas intactas`;
  });

  const ok = resultados.filter((r) => r.ok).length;
  return { resumen: `${ok} de ${resultados.length} pruebas OK`, resultados };
}

/** Recorre todas las secciones y mide si algo se sale de la pantalla (en el ancho actual) */
export async function revisarPantallas() {
  const res: Record<string, string> = {};
  for (const b of [...document.querySelectorAll<HTMLButtonElement>('.nav__item')]) {
    const v = b.textContent!.replace(/\d+$/, '').trim();
    b.click();
    await esperar(500);
    const pagina = document.documentElement.scrollWidth <= document.documentElement.clientWidth;
    const tablas = [...document.querySelectorAll<HTMLElement>('.content .table-wrap')].every((w) => w.scrollWidth <= w.clientWidth + 1);
    res[v] = pagina && tablas ? 'entra' : `SE SALE (página ${pagina ? 'ok' : 'no'}, tablas ${tablas ? 'ok' : 'no'})`;
  }
  return { ancho: innerWidth, res };
}
