-- =====================================================================
-- Combos de la tienda → descuento de stock (10-12-2026)
-- =====================================================================
-- Problema: un pedido con un combo (Ritmo, Pausa, Mesa…) no descontaba nada.
-- Cada línea busca en st_sku_map UN ítem del inventario, y un combo son
-- varios frascos: quedaba "sin vincular" en silencio.
--
-- Arreglo:
--   1. st_sku_combo: de qué ítems del inventario está hecho cada combo.
--   2. st_sync_pedido: si la línea es un combo, descuenta cada componente
--      (cantidad vendida × cantidad del componente). Lo demás, igual.
--   3. ss_stock_para_remito y ss_disponibilidad también conocen los combos
--      (el remito deja de avisar "no está vinculado").
--
-- Los combos de hoy, ocultar TriCore/BiCore y recalcular los pedidos que ya
-- tienen combos van en combos_stock_datos_2026-12-10.sql (correrlo DESPUÉS).
--
-- Idempotente. Correr en muuqqbocpumdvhvxsigz.
-- =====================================================================

begin;

-- 1. Componentes de cada combo -----------------------------------------
create table if not exists public.st_sku_combo (
  producto_id text not null,
  pres_id     text not null,
  categoria   text not null default 'producto',
  codigo      text not null,
  cantidad    numeric not null default 1 check (cantidad > 0),
  updated_at  timestamptz not null default now(),
  primary key (producto_id, pres_id, categoria, codigo)
);

alter table public.st_sku_combo enable row level security;

drop policy if exists "st_sku_combo lectura" on public.st_sku_combo;
create policy "st_sku_combo lectura"
  on public.st_sku_combo for select to authenticated using (public.st_can_read());

drop policy if exists "st_sku_combo escritura admin" on public.st_sku_combo;
create policy "st_sku_combo escritura admin"
  on public.st_sku_combo for all to authenticated
  using (public.st_is_admin()) with check (public.st_is_admin());

-- 2. st_sync_pedido con combos ---------------------------------------------
CREATE OR REPLACE FUNCTION public.st_sync_pedido(p_order_id text, p_revertir boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  fila         record;
  it           jsonb;
  comp         jsonb;
  comps        jsonb;
  objetivo     jsonb := '{}'::jsonb;   -- clave "categoria|codigo" → cantidad
  yatenemos    jsonb := '{}'::jsonb;
  sin_mapear   jsonb := '[]'::jsonb;
  lineas       jsonb := '[]'::jsonb;
  clave        text;
  k            text;
  cant_obj     numeric;
  cant_ya      numeric;
  delta        numeric;
  viejo        numeric;
  es_interno   boolean := false;
  se_ignora    boolean := false;
  sin_mover    boolean := coalesce(current_setting('st.sin_mover', true), '') = 'on';
  tipo_mov     text;
  nota_mov     text;
  nombre_it    text;
  qty          numeric;
  descr        text;
  cat          text;
  cod          text;
  v_pid        text;    -- productId de la línea (o el deducido por descripción)
  v_prid       text;    -- presId de la línea (o el deducido por descripción)
  v_cat        text;    -- categoría resuelta de un componente
  v_cod        text;    -- código resuelto de un componente
  v_cant_comp  numeric; -- cantidad del componente por unidad vendida
  hubo_link    boolean; -- ¿algún componente de la receta ad-hoc se pudo aplicar?
begin
  select * into fila from public.ss_orders where id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'El pedido no existe');
  end if;

  es_interno := coalesce((fila.data ->> 'consumoInterno')::boolean, false);

  -- Lo que este pedido ya tiene descontado (según nuestro registro)
  select coalesce(p.lineas, '[]'::jsonb), coalesce(p.ignorar, false)
    into lineas, se_ignora
    from public.st_pedidos p where p.order_id = p_order_id;

  lineas    := coalesce(lineas, '[]'::jsonb);      -- si el pedido es nuevo para nosotros
  se_ignora := coalesce(se_ignora, false);

  -- Pedido marcado como "ya lo descontamos a mano": no se toca nunca más solo.
  if se_ignora then
    return jsonb_build_object('ok', true, 'aplicado', false, 'ignorado', true);
  end if;

  for it in select value from jsonb_array_elements(coalesce(lineas, '[]'::jsonb)) as t(value) loop
    clave := (it ->> 'categoria') || '|' || (it ->> 'codigo');
    yatenemos := jsonb_set(
      yatenemos, array[clave],
      to_jsonb(coalesce((yatenemos -> clave)::numeric, 0) + coalesce((it ->> 'cantidad')::numeric, 0)),
      true
    );
  end loop;

  -- Objetivo: lo que el pedido debería tener descontado ahora
  if not p_revertir then
    for it in select value from jsonb_array_elements(coalesce(fila.data -> 'items', '[]'::jsonb)) as t(value) loop
      qty := coalesce((it ->> 'qty')::numeric, 0);
      descr := coalesce(nullif(it ->> 'productName', ''), it ->> 'desc', '(sin descripción)');
      if qty <= 0 then continue; end if;

      comps := coalesce(it -> 'stockComponentes', '[]'::jsonb);
      -- Compatibilidad con el vínculo simple anterior (un solo ítem, sin array).
      if jsonb_array_length(comps) = 0
         and coalesce(it ->> 'stockCategoria', '') <> ''
         and coalesce(it ->> 'stockCodigo', '') <> '' then
        comps := jsonb_build_array(jsonb_build_object(
          'categoria', it ->> 'stockCategoria', 'codigo', it ->> 'stockCodigo', 'cantidad', 1
        ));
      end if;

      if jsonb_array_length(comps) > 0 then
        -- Línea con receta ad-hoc: uno o más ítems del inventario, cada uno
        -- con su cantidad por unidad vendida. Se salta st_sku_map: ya dice
        -- exactamente qué descontar.
        hubo_link := false;
        for comp in select value from jsonb_array_elements(comps) as t(value) loop
          v_cat := comp ->> 'categoria';
          v_cod := comp ->> 'codigo';
          v_cant_comp := coalesce((comp ->> 'cantidad')::numeric, 0);
          if coalesce(v_cat, '') = '' or coalesce(v_cod, '') = '' or v_cant_comp = 0 then continue; end if;

          perform 1 from public.st_items i where i.categoria = v_cat and i.codigo = v_cod;
          if not found then
            sin_mapear := sin_mapear || jsonb_build_object(
              'producto_id', it ->> 'productId',
              'pres_id',     it ->> 'presId',
              'descripcion', descr,
              'cantidad',    qty,
              'motivo',      'El ítem ' || v_cod || ' (de la receta ad-hoc) ya no está en el inventario'
            );
            continue;
          end if;

          hubo_link := true;
          clave := v_cat || '|' || v_cod;
          objetivo := jsonb_set(
            objetivo, array[clave],
            to_jsonb(coalesce((objetivo -> clave)::numeric, 0) + qty * v_cant_comp),
            true
          );
        end loop;
        if not hubo_link then continue; end if;
      else
        -- Sin receta ad-hoc: catálogo web, vía st_sku_map.
        v_pid  := coalesce(it ->> 'productId', '');
        v_prid := coalesce(it ->> 'presId', '');

        -- Línea sin productId pero con la descripción exacta de una
        -- presentación del catálogo ("Melena de León — Extracto en gotas —
        -- 60 ml"): es ese producto, que perdió el vínculo en el remito. Una
        -- descripción con agregados o cambiada NO se adivina.
        if v_pid = '' then
          select p ->> 'id', pr ->> 'id' into v_pid, v_prid
            from public.ss_store s,
                 jsonb_array_elements(coalesce(s.products::jsonb, '[]'::jsonb)) as p,
                 jsonb_array_elements(coalesce(p -> 'presentations', '[]'::jsonb)) as pr
           where s.id = 1
             and public.st_norm_linea((p ->> 'name') || ' — ' || coalesce(pr ->> 'label', ''))
                 = public.st_norm_linea(descr)
           limit 1;
          v_pid  := coalesce(v_pid, '');
          v_prid := coalesce(v_prid, '');
        end if;

        -- Combo de la tienda (st_sku_combo): una unidad vendida descuenta
        -- cada uno de sus componentes. Va antes que st_sku_map.
        if exists (select 1 from public.st_sku_combo c
                    where c.producto_id = v_pid and c.pres_id = v_prid) then
          hubo_link := false;
          for v_cat, v_cod, v_cant_comp in
            select c.categoria, c.codigo, c.cantidad from public.st_sku_combo c
             where c.producto_id = v_pid and c.pres_id = v_prid
             order by c.codigo
          loop
            perform 1 from public.st_items i where i.categoria = v_cat and i.codigo = v_cod;
            if not found then
              sin_mapear := sin_mapear || jsonb_build_object(
                'producto_id', v_pid,
                'pres_id',     v_prid,
                'descripcion', descr,
                'cantidad',    qty,
                'motivo',      'El ítem ' || v_cod || ' (componente del combo) ya no está en el inventario'
              );
              continue;
            end if;
            hubo_link := true;
            clave := v_cat || '|' || v_cod;
            objetivo := jsonb_set(
              objetivo, array[clave],
              to_jsonb(coalesce((objetivo -> clave)::numeric, 0) + qty * v_cant_comp),
              true
            );
          end loop;
          continue;
        end if;

        select m.categoria, m.codigo, m.unidades into v_cat, v_cod, v_cant_comp
          from public.st_sku_map m
         where m.producto_id = v_pid
           and m.pres_id     = v_prid
           and m.activo;

        if not found then
          sin_mapear := sin_mapear || jsonb_build_object(
            'producto_id', nullif(v_pid, ''),
            'pres_id',     nullif(v_prid, ''),
            'descripcion', descr,
            'cantidad',    qty,
            'motivo',      case
                             when v_pid = ''
                               then 'Línea cargada a mano, sin producto del catálogo ni receta ad-hoc'
                             else 'El SKU no está vinculado a ningún ítem del inventario'
                           end
          );
          continue;
        end if;

        perform 1 from public.st_items i where i.categoria = v_cat and i.codigo = v_cod;
        if not found then
          sin_mapear := sin_mapear || jsonb_build_object(
            'producto_id', v_pid,
            'pres_id',     v_prid,
            'descripcion', descr,
            'cantidad',    qty,
            'motivo',      'El ítem ' || v_cod || ' ya no está en el inventario'
          );
          continue;
        end if;

        clave := v_cat || '|' || v_cod;
        objetivo := jsonb_set(
          objetivo, array[clave],
          to_jsonb(coalesce((objetivo -> clave)::numeric, 0) + qty * coalesce(v_cant_comp, 1)),
          true
        );
      end if;
    end loop;
  end if;

  -- Aplicar SOLO la diferencia contra lo ya descontado.
  -- Ordenado por clave para tomar los locks en el mismo orden que st_aplicar y
  -- no trabarse con una venta simultánea cargada desde la plataforma.
  -- En modo reparación (st.sin_mover = 'on') no se toca el stock: solo se
  -- registra más abajo qué corresponde a este pedido.
  if not sin_mover then
    for k in
      select key from jsonb_object_keys(objetivo || yatenemos) as t(key) order by key
    loop
      cat := split_part(k, '|', 1);
      cod := split_part(k, '|', 2);
      cant_obj := coalesce((objetivo -> k)::numeric, 0);
      cant_ya  := coalesce((yatenemos -> k)::numeric, 0);
      delta    := cant_ya - cant_obj;          -- lo que hay que SUMAR al stock
      if delta = 0 then continue; end if;

      select actual into viejo
        from public.st_items
       where categoria = cat and codigo = cod
         for update;
      if not found then continue; end if;

      update public.st_items
         set actual = viejo + delta, updated_at = now(), updated_by = 'tienda'
       where categoria = cat and codigo = cod;

      nombre_it := coalesce(
        (select i.nombre from public.st_items i where i.categoria = cat and i.codigo = cod), cod
      );

      -- El movimiento SIEMPRE es del mismo tipo que la operación original (venta
      -- o consumo interno), con la cantidad firmada: positiva cuando salió y
      -- NEGATIVA cuando volvió.
      tipo_mov := case when es_interno then 'consumo_interno' else 'venta' end;
      if cant_ya = 0 then
        nota_mov := 'Pedido ' || p_order_id ||
                    coalesce(' · ' || nullif(fila.data ->> 'name', ''), '') ||
                    case when es_interno then ' · consumo interno' else '' end;
      elsif cant_obj = 0 then
        nota_mov := 'Pedido ' || p_order_id || ' anulado: vuelven ' || cant_ya || ' al stock';
      else
        nota_mov := 'Pedido ' || p_order_id || ' editado: pasó de ' || cant_ya || ' a ' || cant_obj;
      end if;

      insert into public.st_movimientos
        (id, fecha, tipo, categoria, codigo, nombre, cantidad, nota, componentes,
         usuario, origen, referencia, anterior, resultante, incidencia)
      values (
        p_order_id || '-' || cod || '-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text,
        now(), tipo_mov, cat, cod,
        nombre_it,
        cant_obj - cant_ya,   -- lo que salió (+) o volvió (−) con este cambio
        nota_mov,
        jsonb_build_array(jsonb_build_object(
          'categoria',  cat,
          'codigo',     cod,
          'nombre',     nombre_it,
          'cantidad',   abs(cant_obj - cant_ya),
          'anterior',   viejo,
          'resultante', viejo + delta,
          'faltante',   (viejo + delta) < 0
        )),
        'tienda', 'tienda', p_order_id,
        viejo,
        viejo + delta,
        null
      )
      on conflict (id) do nothing;
    end loop;
  end if;

  -- Dejar registrado qué quedó descontado por este pedido
  lineas := '[]'::jsonb;
  for k in select key from jsonb_object_keys(objetivo) as t(key) loop
    lineas := lineas || jsonb_build_object(
      'categoria', split_part(k, '|', 1),
      'codigo',    split_part(k, '|', 2),
      'cantidad',  (objetivo -> k)::numeric
    );
  end loop;

  insert into public.st_pedidos (order_id, estado, interno, aplicado, lineas, sin_mapear, aplicado_at, nota, updated_at)
  values (
    p_order_id, fila.status, es_interno,
    jsonb_array_length(lineas) > 0,
    lineas, sin_mapear,
    case when jsonb_array_length(lineas) > 0 then now() else null end,
    case when sin_mover then 'Reparado el 2026-09-23 sin mover stock (ver stock_vinculo_remito_2026-09-23.sql)' else null end,
    now()
  )
  on conflict (order_id) do update set
    estado      = excluded.estado,
    interno     = excluded.interno,
    aplicado    = excluded.aplicado,
    lineas      = excluded.lineas,
    sin_mapear  = excluded.sin_mapear,
    aplicado_at = coalesce(excluded.aplicado_at, public.st_pedidos.aplicado_at),
    nota        = excluded.nota,
    updated_at  = now();

  return jsonb_build_object(
    'ok', true,
    'aplicado', jsonb_array_length(lineas) > 0,
    'lineas', lineas,
    'sin_mapear', sin_mapear
  );
end;
$function$;

-- 3. El remito y la disponibilidad de la tienda ----------------------------
create or replace function public.ss_stock_para_remito()
 returns json
 language plpgsql
 stable security definer
 set search_path to 'public'
as $function$
begin
  if not (
    public.st_can_read()
    or exists (
      select 1 from public.ss_users u
       where u.email = lower(auth.jwt() ->> 'email') and u.activo
    )
  ) then
    return null;
  end if;

  return json_build_object(
    'items', coalesce((
      select json_agg(json_build_object(
               'categoria', i.categoria, 'codigo', i.codigo, 'nombre', i.nombre,
               'actual', i.actual, 'data', i.data))
        from public.st_items i), '[]'::json),
    'map', coalesce((
      select json_agg(json_build_object(
               'producto_id', m.producto_id, 'pres_id', m.pres_id,
               'categoria', m.categoria, 'codigo', m.codigo, 'activo', m.activo))
        from public.st_sku_map m), '[]'::json),
    'combos', coalesce((
      select json_agg(json_build_object(
               'producto_id', c.producto_id, 'pres_id', c.pres_id,
               'categoria', c.categoria, 'codigo', c.codigo, 'cantidad', c.cantidad))
        from public.st_sku_combo c), '[]'::json)
  );
end;
$function$;

-- Un combo hay mientras haya de su componente más escaso.
create or replace function public.ss_disponibilidad()
 returns table(producto_id text, pres_id text, disponible integer)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select m.producto_id,
         m.pres_id,
         least(
           greatest(floor(coalesce(i.actual, 0) / coalesce(nullif(m.unidades, 0), 1))::int, 0),
           20
         ) as disponible
    from public.st_sku_map m
    join public.st_items i
      on i.categoria = m.categoria and i.codigo = m.codigo
   where m.activo
     and not exists (select 1 from public.st_sku_combo c
                      where c.producto_id = m.producto_id and c.pres_id = m.pres_id)
  union all
  select c.producto_id,
         c.pres_id,
         least(greatest(min(floor(coalesce(i.actual, 0) / c.cantidad))::int, 0), 20)
    from public.st_sku_combo c
    join public.st_items i
      on i.categoria = c.categoria and i.codigo = c.codigo
   group by c.producto_id, c.pres_id;
$function$;

commit;

-- Verificación (después de combos_stock_datos_2026-12-10.sql):
--   select order_id, estado, lineas, reservado, sin_mapear from st_pedidos
--    where order_id in (select o.id from ss_orders o, jsonb_array_elements(o.data->'items') i
--                        where i->>'productId' like 'combo-%');
