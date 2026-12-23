-- =====================================================================
-- Sal Marina 500 g: vincular la ficha que se vende con el stock — 23/12/2026
--
-- PROBLEMA
--   Hay dos fichas ocultas de 500 g en la tienda:
--     sal-marina-500g → la que se usa en los pedidos ($4.363), SIN vínculo.
--     sal-marina-2    → creada sola al dar de alta POL-60 en el stock,
--                       vacía y en $0, y es la que quedó vinculada.
--   Por eso un pedido ya despachado no descontó su bolsa.
--
-- QUÉ HACE (todo o nada; se puede correr más de una vez)
--   1. Vincula sal-marina-500g con POL-60.
--   2. Quita la ficha duplicada sal-marina-2 y su vínculo.
--   3. Recalcula los pedidos que tenían esa línea sin vincular. Solo se
--      mueve la diferencia: lo ya descontado no se vuelve a descontar.
-- =====================================================================
begin;

do $$
declare
  o record;
begin
  perform 1 from public.st_items where categoria = 'producto' and codigo = 'POL-60' and nombre ilike 'sal marina%';
  if not found then raise exception 'POL-60 ya no es Sal Marina: no se cambia nada'; end if;

  perform 1 from public.ss_store s, jsonb_array_elements(s.products) p
   where s.id = 1 and p ->> 'id' = 'sal-marina-500g';
  if not found then raise exception 'No existe la ficha sal-marina-500g: no se cambia nada'; end if;

  if exists (select 1 from public.ss_orders where data::text like '%"sal-marina-2"%') then
    raise exception 'Hay pedidos con la ficha sal-marina-2: revisar antes de quitarla';
  end if;

  insert into public.st_sku_map
         (producto_id, pres_id, categoria, codigo, unidades, activo, revisar, etiqueta, updated_at, updated_by)
  values ('sal-marina-500g', 'unidad', 'producto', 'POL-60', 1, true, false,
          'Sal Marina — Bolsa 500 g', now(), 'vincular-sal-marina-2026-12-23')
  on conflict (producto_id, pres_id) do nothing;

  perform 1 from public.st_sku_map
   where producto_id = 'sal-marina-500g' and pres_id = 'unidad' and codigo = 'POL-60' and activo;
  if not found then raise exception 'sal-marina-500g ya tiene otro vínculo: no se cambia nada'; end if;

  delete from public.st_sku_map
   where producto_id = 'sal-marina-2' and pres_id = 'unidad' and codigo = 'POL-60';

  update public.ss_store s
     set products = (select jsonb_agg(e.p order by e.n)
                       from jsonb_array_elements(s.products) with ordinality e(p, n)
                      where e.p ->> 'id' <> 'sal-marina-2'),
         rev = rev + 1,
         updated_at = now()
   where s.id = 1
     and exists (select 1 from jsonb_array_elements(s.products) p where p ->> 'id' = 'sal-marina-2');

  for o in
    select order_id from public.st_pedidos
     where not ignorar and sin_mapear @> '[{"producto_id":"sal-marina-500g"}]'
     order by order_id
  loop
    perform public.st_procesar_pedido(o.order_id, false);
  end loop;
end $$;

commit;

select i.codigo, i.nombre, i.actual,
       (select string_agg(m.producto_id, ', ') from public.st_sku_map m where m.codigo = i.codigo and m.activo) as fichas,
       (select count(*) from public.st_pedidos p where p.sin_mapear @> '[{"producto_id":"sal-marina-500g"}]') as pedidos_sin_vincular
  from public.st_items i where i.categoria = 'producto' and i.codigo = 'POL-60';
