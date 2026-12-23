-- =====================================================================
-- Combos de la tienda → descuento de stock: DATOS (10-12-2026)
-- =====================================================================
-- Correr DESPUÉS de combos_stock_2026-12-10.sql.
--   1. Qué frascos descuenta cada combo (st_sku_combo).
--   2. TriCore y BiCore son de Vcore: se ocultan en la tienda de Somos
--      Setas (visible = false; no se borran).
--   3. Recalcula los pedidos que ya tienen combos: los confirmados quedan
--      con los frascos reservados y los que ya pasaron a preparación /
--      enviado / entregado descuentan lo que faltaba (solo la diferencia).
-- Idempotente. Correr en muuqqbocpumdvhvxsigz.
-- =====================================================================

begin;

-- 1. Componentes de cada combo -------------------------------------------
-- Mismos ítems que descuenta cada producto suelto en la tienda (st_sku_map
-- del 10-12): extracto en gotas 60 ml, proteína 450 g, creatina 150 g,
-- pre-entreno 200 g.
insert into public.st_sku_combo (producto_id, pres_id, categoria, codigo, cantidad) values
  ('combo-ritmo',   'combo', 'producto', 'EXT-09', 1),  -- Melena de León
  ('combo-ritmo',   'combo', 'producto', 'EXT-11', 1),  -- Rhodiola Rosea
  ('combo-ritmo',   'combo', 'producto', 'EXT-06', 1),  -- Cordyceps
  ('combo-pausa',   'combo', 'producto', 'EXT-01', 1),  -- Ashwagandha
  ('combo-pausa',   'combo', 'producto', 'EXT-12', 1),  -- Schisandra
  ('combo-pausa',   'combo', 'producto', 'EXT-10', 1),  -- Reishi
  ('combo-mesa',    'combo', 'producto', 'EXT-05', 1),  -- Cola de Pavo
  ('combo-mesa',    'combo', 'producto', 'EXT-04', 1),  -- Chaga
  ('combo-mesa',    'combo', 'producto', 'EXT-03', 1),  -- Cardo Mariano
  ('combo-tricore', 'combo', 'producto', 'POL-56', 1),  -- Proteína 450 g
  ('combo-tricore', 'combo', 'producto', 'POL-42', 1),  -- Creatina 150 g
  ('combo-tricore', 'combo', 'producto', 'POL-46', 1),  -- Pre-Entreno 200 g
  ('combo-bicore',  'combo', 'producto', 'POL-56', 1),  -- Proteína 450 g
  ('combo-bicore',  'combo', 'producto', 'POL-42', 1)   -- Creatina 150 g
on conflict (producto_id, pres_id, categoria, codigo) do nothing;

-- Un componente que no exista en el inventario frena todo (no adivinar).
do $$
declare faltan text;
begin
  select string_agg(c.codigo, ', ') into faltan
    from public.st_sku_combo c
    left join public.st_items i on i.categoria = c.categoria and i.codigo = c.codigo
   where i.codigo is null;
  if faltan is not null then
    raise exception 'Estos componentes de combos no están en st_items: %', faltan;
  end if;
end $$;

-- 2. TriCore y BiCore se venden en Vcore, no en Somos Setas -----------------
update public.ss_store s
   set products = (
         select jsonb_agg(
                  case when p ->> 'id' in ('combo-tricore', 'combo-bicore')
                       then jsonb_set(p, '{visible}', 'false'::jsonb)
                       else p end
                  order by ord)
           from jsonb_array_elements(s.products) with ordinality as t(p, ord)
       ),
       rev = rev + 1,
       updated_at = now()
 where s.id = 1
   and exists (select 1 from jsonb_array_elements(s.products) p
                where p ->> 'id' in ('combo-tricore', 'combo-bicore')
                  and coalesce(p ->> 'visible', 'true') <> 'false');

-- 3. Pedidos que ya tienen combos ------------------------------------------
-- st_procesar_pedido decide según el estado: confirmado → reserva; en
-- preparación / enviado / entregado → descuenta SOLO lo que falte. Los
-- marcados "ya descontado a mano" (ignorar) no se tocan.
select o.id, o.status, public.st_procesar_pedido(o.id, false) as resultado
  from public.ss_orders o
 where o.status in ('confirmado', 'preparacion', 'enviado', 'entregado')
   and exists (select 1 from jsonb_array_elements(coalesce(o.data -> 'items', '[]'::jsonb)) i
                where i ->> 'productId' in (select distinct producto_id from public.st_sku_combo))
 order by o.ts;

commit;
