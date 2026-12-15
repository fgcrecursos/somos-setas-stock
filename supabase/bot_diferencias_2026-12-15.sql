-- =====================================================================
-- BOT DE STOCK: "¿por qué el sistema dice X si en el estante hay Y?"
--
-- st_bot_diferencia arma, para un ítem, lo mismo que se revisa a mano:
--   - el último conteo (ajuste) y qué decía el sistema en ese momento,
--   - todo lo que se movió desde ese conteo, agrupado (producciones,
--     ventas web, ventas fuera de la web, consumo interno, ingresos,
--     lo que se usó como componente de otras producciones, correcciones),
--   - cuándo fue la última producción cargada,
--   - los pedidos En preparación (ya descontados, quizá todavía en el estante),
--   - los componentes de la receta que están en negativo,
--   - y, si se pasa el conteo de hoy, la diferencia contra el sistema.
--
-- Solo lee. Las correcciones las sigue proponiendo st_bot_preparar y las
-- confirma la persona con el botón (cualquier persona habilitada en el bot,
-- conteos incluidos: decisión de Frani del 15/12/2026).
--
-- Requiere: bot_stock_telegram_2026-11-22.sql. Se puede correr de nuevo.
-- =====================================================================

create or replace function public.st_bot_diferencia(p_categoria text, p_codigo text, p_conteo numeric default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  it         record;
  conteo     record;
  desde      timestamptz;
  ult_prod   record;
  por_desp   numeric;
  reservado  numeric;
  res        jsonb;
  tz constant text := 'America/Argentina/Buenos_Aires';
begin
  select * into it from public.st_items where categoria = p_categoria and codigo = p_codigo;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'No existe ' || p_categoria || ' ' || p_codigo);
  end if;

  -- Último conteo del estante (ajuste) de este ítem.
  select mv.* into conteo
    from public.st_movimientos mv
   where mv.categoria = it.categoria and mv.codigo = it.codigo and mv.tipo = 'ajuste'
   order by mv.fecha desc limit 1;

  -- Sin conteo, se mira los últimos 60 días.
  desde := coalesce(conteo.fecha, now() - interval '60 days');

  select mv.fecha, mv.cantidad, mv.usuario into ult_prod
    from public.st_movimientos mv
   where mv.categoria = it.categoria and mv.codigo = it.codigo and mv.tipo = 'produccion' and mv.cantidad > 0
   order by mv.fecha desc limit 1;

  por_desp  := coalesce((select cantidad from public.st_bot_por_despachar() d where d.categoria = it.categoria and d.codigo = it.codigo), 0);
  reservado := coalesce((select cantidad from public.st_bot_reservados()   r where r.categoria = it.categoria and r.codigo = it.codigo), 0);

  with propios as (
    -- Movimientos del ítem mismo después del conteo.
    select mv.*,
           case
             when mv.tipo = 'produccion'                                   then 'producciones'
             when mv.tipo = 'venta' and mv.origen = 'tienda'               then 'ventas_web'
             when mv.tipo = 'consumo_interno' and mv.origen = 'tienda'     then 'consumo_interno_web'
             when mv.tipo = 'venta'                                        then 'ventas_fuera_de_la_web'
             when mv.tipo = 'consumo_interno'                              then 'consumo_interno'
             when mv.tipo = 'ingreso'                                      then 'ingresos'
             when mv.tipo = 'ajuste'                                       then 'otros_conteos'
             when mv.tipo = 'edicion'                                      then 'cambios_de_ficha'
             else mv.tipo end as grupo,
           -- Lo que el movimiento le hizo al stock (las ventas restan).
           case when mv.tipo in ('venta', 'consumo_interno') then -mv.cantidad else mv.cantidad end as efecto
      from public.st_movimientos mv
     where mv.categoria = it.categoria and mv.codigo = it.codigo
       and mv.fecha > desde
       and mv.tipo not in ('alta', 'baja')
       and not (mv.tipo = 'edicion' and coalesce(mv.cantidad, 0) = 0)
  ),
  como_componente as (
    -- Lo que se descontó de este ítem al producir otros productos (materia prima, etiquetas, envases).
    select mv.fecha, mv.codigo as producto, mv.nombre as producto_nombre, mv.cantidad as producidas,
           mv.usuario, -(c ->> 'cantidad')::numeric as efecto
      from public.st_movimientos mv
      cross join lateral jsonb_array_elements(mv.componentes) c
     where mv.tipo = 'produccion' and mv.fecha > desde
       and c ->> 'categoria' = it.categoria and c ->> 'codigo' = it.codigo
       and not coalesce((c ->> 'inexistente')::boolean, false)
  )
  select jsonb_build_object(
    'ok', true,
    'categoria', it.categoria, 'codigo', it.codigo, 'nombre', it.nombre,
    'unidad', public.st_bot_unidad(it.categoria, it.data),
    'en_sistema', it.actual,
    'reservado', reservado,
    'por_despachar', por_desp,
    'ultimo_conteo', case when conteo.id is null then null else jsonb_build_object(
        'fecha', to_char(conteo.fecha at time zone tz, 'DD/MM/YYYY HH24:MI'),
        'dias', (public.st_bot_hoy() - (conteo.fecha at time zone tz)::date),
        'usuario', conteo.usuario,
        'el_sistema_decia', coalesce(conteo.anterior, conteo.resultante - conteo.cantidad),
        'quedo_en', coalesce(conteo.resultante, conteo.anterior + conteo.cantidad),
        'diferencia_que_corrigio', conteo.cantidad,
        'nota', conteo.nota) end,
    'mirando_desde', case when conteo.id is null then 'sin conteos: últimos 60 días' else 'el último conteo' end,
    'resumen_desde_conteo', coalesce((
        select jsonb_object_agg(grupo, jsonb_build_object('total', total, 'movimientos', n))
          from (select grupo, sum(efecto) as total, count(*) as n from propios group by grupo) g), '{}'::jsonb)
      || coalesce((
        select jsonb_build_object('usado_en_recetas', jsonb_build_object('total', sum(efecto), 'movimientos', count(*)))
          from como_componente having count(*) > 0), '{}'::jsonb),
    'producciones_desde_conteo', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'fecha', to_char(p.fecha at time zone tz, 'DD/MM HH24:MI'),
                 'cantidad', p.cantidad, 'usuario', p.usuario, 'nota', p.nota) order by p.fecha)
          from propios p where p.tipo = 'produccion'), '[]'::jsonb),
    'ultima_produccion', case when ult_prod.fecha is null then null else jsonb_build_object(
        'fecha', to_char(ult_prod.fecha at time zone tz, 'DD/MM/YYYY HH24:MI'),
        'dias', (public.st_bot_hoy() - (ult_prod.fecha at time zone tz)::date),
        'cantidad', ult_prod.cantidad, 'usuario', ult_prod.usuario) end,
    'pedidos_por_despachar', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'pedido', o.id,
                 'cliente', split_part(trim(coalesce(o.data ->> 'name', '')), ' ', 1),
                 'cantidad', (l ->> 'cantidad')::numeric))
          from public.st_pedidos p
          join public.ss_orders o on o.id = p.order_id and o.status = 'preparacion'
          cross join lateral jsonb_array_elements(p.lineas) l
         where p.aplicado and not p.ignorar
           and l ->> 'categoria' = it.categoria and l ->> 'codigo' = it.codigo), '[]'::jsonb),
    'receta_en_negativo', coalesce((
        select jsonb_agg(jsonb_build_object('categoria', c.categoria, 'codigo', c.codigo, 'nombre', c.nombre,
                                            'en_sistema', c.actual, 'unidad', public.st_bot_unidad(c.categoria, c.data)))
          from (select distinct l ->> 'categoria' as categoria, l ->> 'codigo' as codigo
                  from jsonb_array_elements(coalesce(it.data -> 'bom', '[]'::jsonb)) l) b
          join public.st_items c on c.categoria = b.categoria and c.codigo = b.codigo
         where c.actual < 0), '[]'::jsonb),
    'conteo_de_hoy', p_conteo,
    'diferencia', case when p_conteo is null then null else p_conteo - it.actual end,
    -- Si contaron también lo apartado para pedidos En preparación, eso no es faltante del sistema.
    'diferencia_sin_lo_por_despachar', case when p_conteo is null then null else p_conteo - it.actual - por_desp end,
    'movimientos_desde_conteo', coalesce((
        select jsonb_agg(m order by m ->> 'orden') from (
          select jsonb_build_object(
                   'orden', to_char(x.fecha, 'YYYYMMDDHH24MISS'),
                   'fecha', to_char(x.fecha at time zone tz, 'DD/MM HH24:MI'),
                   'tipo', x.grupo, 'efecto', x.efecto, 'usuario', x.usuario,
                   'nota', left(coalesce(x.nota, ''), 80)) as m
            from propios x order by x.fecha desc limit 60) y), '[]'::jsonb)
  ) into res;

  return res;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise notice 'No existe el rol service_role (¿no es Supabase?): no se otorgan permisos.';
    return;
  end if;
  revoke all on function public.st_bot_diferencia(text, text, numeric) from public;
  revoke all on function public.st_bot_diferencia(text, text, numeric) from anon, authenticated;
  grant execute on function public.st_bot_diferencia(text, text, numeric) to service_role;
end $$;
