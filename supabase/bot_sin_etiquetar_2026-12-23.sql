-- =====================================================================
-- Bot de stock: productos SIN ETIQUETAR — 23/12/2026
--
-- PROBLEMA
--   La versión sin etiquetar y la etiquetada se llaman igual ("Melena de
--   León" EXT-24 y EXT-09) y el bot no recibía cuál era cuál. La propuesta
--   de una producción decía "estante 39 → 49", se leía como un conteo y el
--   equipo la cancelaba. Tampoco había forma de avisar que se etiquetaron
--   frascos que ya estaban hechos.
--
-- QUÉ HACE (solo funciones del bot; no toca datos)
--   * Buscar y ver ítem: informan sin_etiquetar y presentacion. "sin
--     etiqueta", "sin etiquetar" o "s/e" pone primero esas versiones.
--   * Propuesta y confirmación: el nombre va con su tipo y "SIN ETIQUETA",
--     y se lee "se suman 10 · el sistema pasa de 39 a 49".
--   * Movimiento nuevo "etiquetar": resta del sin etiquetar, suma al
--     etiquetado y descuenta la etiqueta (como en la plataforma).
--
-- Va después de bot_stock_telegram_2026-11-22.sql. Se puede correr de nuevo.
-- =====================================================================
begin;

-- "Melena de León · Extracto SIN ETIQUETA (EXT-24)"
create or replace function public.st_bot_rotulo(p_nombre text, p_codigo text, p_categoria text, p_data jsonb)
returns text language sql immutable as $$
  select trim(p_nombre)
      || case when p_categoria = 'producto' and coalesce(p_data ->> 'tipo', '') <> '' then ' · ' || trim(p_data ->> 'tipo') else '' end
      || case when p_categoria = 'producto' and p_data ->> 'sinEtiquetar' = 'true' then ' SIN ETIQUETA' else '' end
      || ' (' || p_codigo || ')'
$$;

-- El nombre sin lo que distingue a la versión sin etiquetar ni el tipo, para emparejarlas.
create or replace function public.st_bot_nombre_base(p text)
returns text language sql stable set search_path = public, extensions as $$
  select trim(regexp_replace(regexp_replace(public.st_bot_norm(p),
           '(\ms/e\M|\msin\s+etiq[a-z]*|\mextractos?\M)', ' ', 'g'), '\s+', ' ', 'g'))
$$;

create or replace function public.st_bot_buscar(p_texto text, p_categoria text default null, p_limite int default 8)
returns jsonb
language plpgsql stable security definer set search_path = public, extensions as $$
declare
  crudo text := public.st_bot_norm(p_texto);
  -- "sin etiqueta" / "sin etiquetar" / "s/e" dice QUÉ versión quieren, no es
  -- parte del nombre: se saca para comparar y se usa para ordenar.
  sin_etq text := '(\msin\s+etiq[a-z]*|\ms/e\M)';
  quiere_sin boolean := crudo ~ sin_etq;
  q   text := trim(regexp_replace(regexp_replace(crudo, sin_etq, ' ', 'g'), '\s+', ' ', 'g'));
  pc  text := nullif(trim(coalesce(p_categoria, '')), '');
  qc  text := public.st_bot_compactar(q);
  res jsonb;
begin
  if q = '' and not quiere_sin then
    return '[]'::jsonb;
  end if;

  with r as (select * from public.st_bot_reservados()),
       d as (select * from public.st_bot_por_despachar()),
       base as (
    select i.categoria, i.codigo, i.nombre, i.actual, i.minimo, i.data,
           coalesce(r.cantidad, 0) as reservado,
           coalesce(d.cantidad, 0) as por_despachar,
           (i.categoria = 'producto' and coalesce(i.data ->> 'sinEtiquetar', '') = 'true') as sin_etiquetar,
           greatest(
             extensions.similarity(public.st_bot_norm(i.nombre), q),
             extensions.word_similarity(q, public.st_bot_norm(i.nombre)),
             case when public.st_bot_compactar(i.codigo) = qc then 1.0
                  when length(qc) >= 3 and public.st_bot_compactar(i.codigo) like qc || '%' then 0.8
                  else 0 end,
             -- pidieron "lo que está sin etiqueta", sin decir de qué
             case when q = '' and i.categoria = 'producto' and i.data ->> 'sinEtiquetar' = 'true' then 1.0 else 0 end,
             -- todas las palabras tipeadas aparecen en el nombre o el tipo ("melena extracto")
             case when exists (select 1 from regexp_split_to_table(q, '\s+') w where length(w) > 1)
                   and not exists (
                    select 1 from regexp_split_to_table(q, '\s+') w
                     where length(w) > 1 and position(w in public.st_bot_norm(i.nombre || ' ' || coalesce(i.data ->> 'tipo', ''))) = 0
                  ) then 0.7 else 0 end
           ) as parecido
      from public.st_items i
      left join r on r.categoria = i.categoria and r.codigo = i.codigo
      left join d on d.categoria = i.categoria and d.codigo = i.codigo
     where pc is null or i.categoria = pc
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'categoria',     b.categoria,
           'codigo',        b.codigo,
           'nombre',        b.nombre,
           'tipo',          b.data ->> 'tipo',
           'presentacion',  b.data ->> 'presentacion',
           'sin_etiquetar', b.sin_etiquetar,
           'unidad',        public.st_bot_unidad(b.categoria, b.data),
           'en_estante',    b.actual,
           'reservado',     b.reservado,
           'disponible',    b.actual - b.reservado,
           'por_despachar', b.por_despachar,
           'minimo',        b.minimo,
           'parecido',      round(b.parecido::numeric, 2)
         ) order by (quiere_sin and b.sin_etiquetar) desc, b.parecido desc, b.nombre, b.sin_etiquetar), '[]'::jsonb)
    into res
    from (select * from base where parecido >= 0.25 order by (quiere_sin and sin_etiquetar) desc, parecido desc, nombre, sin_etiquetar limit greatest(1, least(p_limite, 20))) b;

  return res;
end;
$$;

create or replace function public.st_bot_item(p_categoria text, p_codigo text)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  it  record;
  res jsonb;
begin
  select * into it from public.st_items where categoria = p_categoria and codigo = p_codigo;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'No existe ' || p_categoria || ' ' || p_codigo);
  end if;

  select jsonb_build_object(
    'ok', true,
    'categoria', it.categoria, 'codigo', it.codigo, 'nombre', it.nombre,
    'tipo', it.data ->> 'tipo',
    'presentacion', it.data ->> 'presentacion',
    'sin_etiquetar', coalesce(it.data ->> 'sinEtiquetar', '') = 'true',
    'unidad', public.st_bot_unidad(it.categoria, it.data),
    'en_estante', it.actual,
    'reservado', coalesce((select cantidad from public.st_bot_reservados() r where r.categoria = it.categoria and r.codigo = it.codigo), 0),
    'por_despachar', coalesce((select cantidad from public.st_bot_por_despachar() d where d.categoria = it.categoria and d.codigo = it.codigo), 0),
    'minimo', it.minimo,
    'actualizado', it.updated_at,
    'receta', coalesce((
      select jsonb_agg(jsonb_build_object(
               'categoria', b.categoria, 'codigo', b.codigo,
               'nombre', coalesce(c.nombre, '(no está en el inventario)'),
               'por_unidad', b.cantidad,
               'unidad', public.st_bot_unidad(b.categoria, c.data),
               'en_estante', c.actual))
        from (select l ->> 'categoria' as categoria, l ->> 'codigo' as codigo,
                     sum((l ->> 'cantidad')::numeric) as cantidad
                from jsonb_array_elements(coalesce(it.data -> 'bom', '[]'::jsonb)) l
               group by 1, 2) b
        left join public.st_items c on c.categoria = b.categoria and c.codigo = b.codigo
    ), '[]'::jsonb),
    'ultimos_movimientos', coalesce((
      select jsonb_agg(m order by m ->> 'fecha' desc) from (
        select jsonb_build_object(
                 'id', mv.id,
                 'fecha', to_char(mv.fecha at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI'),
                 'tipo', mv.tipo, 'cantidad', mv.cantidad, 'usuario', mv.usuario,
                 'origen', mv.origen, 'referencia', mv.referencia,
                 'antes', mv.anterior, 'despues', mv.resultante, 'nota', mv.nota) as m
          from public.st_movimientos mv
         where mv.categoria = it.categoria and mv.codigo = it.codigo
           and mv.tipo not in ('alta', 'edicion', 'baja')
         order by mv.fecha desc limit 8) x
    ), '[]'::jsonb)
  ) into res;
  return res;
end;
$$;

create or replace function public.st_bot_preparar(p_chat_id bigint, p_acciones jsonb, p_nota text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  usr      jsonb := public.st_bot_usuario(p_chat_id);
  a        jsonb;
  tipo     text;
  cat      text;
  cod      text;
  cant     numeric;
  it       record;
  ped      record;
  mv       record;
  lineas   text[] := '{}';
  errores  text[] := '{}';
  avisos   text[] := '{}';
  limpias  jsonb := '[]'::jsonb;
  comp     record;
  unidad   text;
  tok      uuid;
  resumen  text;
  vistos   text[] := '{}';
  sim      jsonb := '{}'::jsonb;
  ant      numeric;
  ant_c    numeric;
  dest     record;
  rotulo   text;
  opciones text;
  n_dest   int;
begin
  if usr is null then
    return jsonb_build_object('ok', false, 'errores', jsonb_build_array('Este chat no está habilitado para cargar stock.'));
  end if;
  if jsonb_typeof(p_acciones) <> 'array' or jsonb_array_length(p_acciones) = 0 then
    return jsonb_build_object('ok', false, 'errores', jsonb_build_array('No hay nada para cargar.'));
  end if;
  if jsonb_array_length(p_acciones) > 25 then
    return jsonb_build_object('ok', false, 'errores', jsonb_build_array('Son demasiados movimientos juntos: mandalos en tandas de hasta 25.'));
  end if;

  for a in select value from jsonb_array_elements(p_acciones) loop
    tipo := lower(coalesce(a ->> 'tipo', ''));

    -- ----- pasar un pedido de la web a En preparación -----
    if tipo = 'pasar_a_preparacion' then
      select o.*, p.reservado into ped
        from public.ss_orders o left join public.st_pedidos p on p.order_id = o.id
       where o.id = a ->> 'pedido';
      if not found then
        errores := errores || format('No encuentro el pedido %s.', a ->> 'pedido');
      elsif ped.status <> 'confirmado' then
        errores := errores || format('El pedido %s está en "%s", no en Confirmado: no hace falta pasarlo.', ped.id, ped.status);
      elsif ped.id = any (vistos) then
        errores := errores || format('El pedido %s está repetido.', ped.id);
      else
        vistos := vistos || ped.id;
        lineas := lineas || format('• Pasar el pedido web %s (%s) a En preparación → la plataforma descuenta: %s',
          ped.id,
          coalesce(nullif(split_part(trim(coalesce(ped.data ->> 'name', '')), ' ', 1), ''), 'sin nombre'),
          coalesce((select string_agg(format('%s × %s', public.st_bot_num((l ->> 'cantidad')::numeric), coalesce(l ->> 'descripcion', l ->> 'codigo')), ', ')
                      from jsonb_array_elements(coalesce(ped.reservado, '[]'::jsonb)) l), 'nada vinculado al stock'));
        limpias := limpias || jsonb_build_object('tipo', tipo, 'pedido', ped.id);
      end if;
      continue;
    end if;

    -- ----- deshacer un movimiento -----
    if tipo = 'revertir' then
      select * into mv from public.st_movimientos where id = a ->> 'movimiento';
      if not found then
        errores := errores || format('No encuentro el movimiento %s.', a ->> 'movimiento');
      elsif mv.origen <> 'plataforma' then
        errores := errores || format('El movimiento %s viene de un pedido de la web: se corrige cambiando el estado del pedido %s en el panel.', mv.id, coalesce(mv.referencia, ''));
      elsif mv.tipo not in ('produccion', 'venta', 'consumo_interno', 'ingreso', 'ajuste') then
        errores := errores || format('El movimiento %s es de tipo "%s" y no se deshace desde el bot.', mv.id, mv.tipo);
      elsif exists (select 1 from public.st_bot_reversiones r where r.mov_id = mv.id) then
        errores := errores || format('El movimiento %s ya fue deshecho.', mv.id);
      elsif exists (select 1 from public.st_bot_reversiones r where r.reversion_id = mv.id) then
        errores := errores || format('El movimiento %s ya es una corrección: si querés volver atrás, cargá el movimiento de nuevo.', mv.id);
      elsif mv.id = any (vistos) then
        errores := errores || format('El movimiento %s está repetido.', mv.id);
      else
        vistos := vistos || mv.id;
        lineas := lineas || format('• Deshacer %s del %s: %s %s de %s (%s)%s',
          case mv.tipo when 'produccion' then 'la producción' when 'venta' then 'la venta'
                       when 'consumo_interno' then 'el consumo interno' when 'ingreso' then 'el ingreso'
                       else 'el ajuste' end,
          to_char(mv.fecha at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI'),
          case when mv.tipo in ('venta', 'consumo_interno') then 'vuelven' when mv.tipo = 'ajuste' then 'se corrige en' else 'se quitan' end,
          public.st_bot_num(abs(mv.cantidad)),
          mv.nombre, mv.codigo,
          case when mv.tipo = 'produccion' and jsonb_array_length(mv.componentes) > 0
               then ' y se devuelven los insumos de la receta' else '' end);
        limpias := limpias || jsonb_build_object('tipo', tipo, 'movimiento', mv.id);
      end if;
      continue;
    end if;

    -- ----- etiquetar: pasar unidades sin etiquetar a su versión etiquetada -----
    if tipo = 'etiquetar' then
      select * into it from public.st_items
       where categoria = 'producto' and public.st_bot_compactar(codigo) = public.st_bot_compactar(a ->> 'codigo') limit 1;
      if not found then
        errores := errores || format('No existe el producto %s. Buscalo primero.', coalesce(a ->> 'codigo', '(sin código)'));
        continue;
      end if;
      if coalesce(it.data ->> 'sinEtiquetar', '') <> 'true' then
        errores := errores || format('%s (%s) no es un producto sin etiquetar: en codigo va la versión sin etiquetar.', it.nombre, it.codigo);
        continue;
      end if;
      begin
        cant := (a ->> 'cantidad')::numeric;
      exception when others then
        cant := null;
      end;
      if cant is null or cant <= 0 or cant > 100000
         or (not public.st_bot_acepta_decimales(it.categoria, it.data) and cant <> trunc(cant)) then
        errores := errores || format('La cantidad de %s no es válida.', it.nombre);
        continue;
      end if;

      if coalesce(a ->> 'hacia', '') <> '' then
        select * into dest from public.st_items
         where categoria = 'producto' and public.st_bot_compactar(codigo) = public.st_bot_compactar(a ->> 'hacia') limit 1;
        if not found then
          errores := errores || format('No existe el producto etiquetado %s.', a ->> 'hacia');
          continue;
        end if;
        if coalesce(dest.data ->> 'sinEtiquetar', '') = 'true' then
          errores := errores || format('%s (%s) también está sin etiquetar: en hacia va la versión etiquetada.', dest.nombre, dest.codigo);
          continue;
        end if;
      else
        -- La versión etiquetada: mismo nombre y tipo. Si no hay una sola, se pregunta.
        select count(*), string_agg(x.nombre || ' (' || x.codigo || ')', ', ') into n_dest, opciones
          from public.st_items x
         where x.categoria = 'producto' and coalesce(x.data ->> 'sinEtiquetar', '') <> 'true'
           and public.st_bot_nombre_base(x.nombre) = public.st_bot_nombre_base(it.nombre)
           and lower(coalesce(x.data ->> 'tipo', '')) = lower(coalesce(it.data ->> 'tipo', ''));
        if n_dest <> 1 then
          errores := errores || format('No sé a qué producto etiquetado pasar %s (%s)%s: indicá el código en hacia.',
            it.nombre, it.codigo, coalesce(' entre ' || opciones, ''));
          continue;
        end if;
        select * into dest from public.st_items x
         where x.categoria = 'producto' and coalesce(x.data ->> 'sinEtiquetar', '') <> 'true'
           and public.st_bot_nombre_base(x.nombre) = public.st_bot_nombre_base(it.nombre)
           and lower(coalesce(x.data ->> 'tipo', '')) = lower(coalesce(it.data ->> 'tipo', ''));
      end if;

      ant   := coalesce((sim ->> ('producto|' || it.codigo))::numeric, it.actual);
      ant_c := coalesce((sim ->> ('producto|' || dest.codigo))::numeric, dest.actual);
      lineas := lineas || format(E'• Etiquetar %s %s: pasan a %s\n    %s: %s → %s\n    %s: %s → %s',
        public.st_bot_num(cant), public.st_bot_rotulo(it.nombre, it.codigo, it.categoria, it.data),
        public.st_bot_rotulo(dest.nombre, dest.codigo, dest.categoria, dest.data),
        it.codigo, public.st_bot_num(ant), public.st_bot_num(ant - cant),
        dest.codigo, public.st_bot_num(ant_c), public.st_bot_num(ant_c + cant));
      sim := sim || jsonb_build_object('producto|' || it.codigo, ant - cant, 'producto|' || dest.codigo, ant_c + cant);
      if ant - cant < 0 then
        avisos := avisos || format('Sin etiquetar figuran %s y querés etiquetar %s: falta cargar producción o hay que contar.',
          public.st_bot_num(ant), public.st_bot_num(cant));
      end if;
      n_dest := 0;
      for comp in
        select b.codigo, b.cantidad * cant as consumo, c.nombre, c.actual
          from (select l ->> 'codigo' as codigo, sum((l ->> 'cantidad')::numeric) as cantidad
                  from jsonb_array_elements(coalesce(dest.data -> 'bom', '[]'::jsonb)) l
                 where l ->> 'categoria' = 'etiqueta' group by 1) b
          left join public.st_items c on c.categoria = 'etiqueta' and c.codigo = b.codigo
      loop
        n_dest := n_dest + 1;
        if comp.nombre is null then
          avisos := avisos || format('La etiqueta %s no está en el inventario: no se descuenta.', comp.codigo);
          continue;
        end if;
        ant_c := coalesce((sim ->> ('etiqueta|' || comp.codigo))::numeric, comp.actual);
        sim := sim || jsonb_build_object('etiqueta|' || comp.codigo, ant_c - comp.consumo);
        lineas := lineas || format('    descuenta %s etiquetas %s → queda %s%s', public.st_bot_num(comp.consumo), comp.nombre,
          public.st_bot_num(ant_c - comp.consumo), case when ant_c - comp.consumo < 0 then ' ⚠️' else '' end);
      end loop;
      if n_dest = 0 then
        avisos := avisos || format('%s no tiene etiqueta en la receta: no se descuenta ninguna.', dest.codigo);
      end if;
      limpias := limpias || jsonb_build_object('tipo', tipo, 'categoria', 'producto', 'codigo', it.codigo, 'nombre', it.nombre,
        'hacia', dest.codigo, 'cantidad', cant, 'nota', nullif(trim(coalesce(a ->> 'nota', p_nota, '')), ''));
      continue;
    end if;

    -- ----- movimientos de stock -----
    if tipo not in ('produccion', 'venta', 'consumo_interno', 'ingreso', 'ajuste') then
      errores := errores || format('No sé qué es el movimiento "%s".', a ->> 'tipo');
      continue;
    end if;

    cat := coalesce(nullif(a ->> 'categoria', ''), 'producto');
    cod := a ->> 'codigo';
    if tipo in ('produccion', 'venta') then cat := 'producto'; end if;

    select * into it from public.st_items where categoria = cat and codigo = cod;
    if not found then
      -- Tolerar el código escrito con otros separadores ("pol 39").
      select * into it from public.st_items
       where categoria = cat and public.st_bot_compactar(codigo) = public.st_bot_compactar(cod)
       limit 1;
    end if;
    if not found then
      errores := errores || format('No existe el ítem %s en %s. Buscalo primero.', coalesce(cod, '(sin código)'), cat);
      continue;
    end if;

    begin
      cant := (a ->> 'cantidad')::numeric;
    exception when others then
      cant := null;
    end;
    unidad := public.st_bot_unidad(it.categoria, it.data);
    rotulo := public.st_bot_rotulo(it.nombre, it.codigo, it.categoria, it.data);

    if cant is null or cant < 0 or (cant = 0 and tipo <> 'ajuste') then
      errores := errores || format('La cantidad de %s tiene que ser un número mayor a cero.', it.nombre);
      continue;
    end if;
    if cant > 100000 then
      errores := errores || format('La cantidad de %s (%s) parece un error de tipeo.', it.nombre, cant);
      continue;
    end if;
    if not public.st_bot_acepta_decimales(it.categoria, it.data) and cant <> trunc(cant) then
      errores := errores || format('%s se cuenta en unidades enteras: %s no es válido.', it.nombre, cant);
      continue;
    end if;

    -- Stock "simulado": si la misma tanda toca dos veces un ítem (p. ej. una
    -- producción que gasta frascos y después el conteo de frascos), la vista
    -- previa muestra lo que va a quedar en el orden en que se aplica.
    ant := coalesce((sim ->> (it.categoria || '|' || it.codigo))::numeric, it.actual);

    if tipo = 'produccion' then
      lineas := lineas || format('• Producción: se suman %s de %s · el sistema pasa de %s a %s',
        public.st_bot_num(cant), rotulo,
        public.st_bot_num(ant), public.st_bot_num(ant + cant));
      sim := sim || jsonb_build_object(it.categoria || '|' || it.codigo, ant + cant);
      if jsonb_array_length(coalesce(it.data -> 'bom', '[]'::jsonb)) = 0 then
        avisos := avisos || format('%s no tiene receta: la producción no descuenta insumos.', it.nombre);
      end if;
      for comp in
        select b.categoria, b.codigo, b.cantidad * cant as consumo, c.nombre, c.actual, c.data
          from (select l ->> 'categoria' as categoria, l ->> 'codigo' as codigo,
                       sum((l ->> 'cantidad')::numeric) as cantidad
                  from jsonb_array_elements(coalesce(it.data -> 'bom', '[]'::jsonb)) l
                 group by 1, 2) b
          left join public.st_items c on c.categoria = b.categoria and c.codigo = b.codigo
      loop
        if comp.nombre is null then
          avisos := avisos || format('La receta de %s pide %s, que no está en el inventario: no se descuenta.', it.nombre, comp.codigo);
        else
          ant_c := coalesce((sim ->> (comp.categoria || '|' || comp.codigo))::numeric, comp.actual);
          sim := sim || jsonb_build_object(comp.categoria || '|' || comp.codigo, ant_c - comp.consumo);
          lineas := lineas || format('    descuenta %s%s de %s → queda %s%s',
            public.st_bot_num(comp.consumo),
            case when public.st_bot_unidad(comp.categoria, comp.data) = 'u' then ''
                 else ' ' || public.st_bot_unidad(comp.categoria, comp.data) end,
            comp.nombre, public.st_bot_num(ant_c - comp.consumo),
            case when ant_c - comp.consumo < 0 then ' ⚠️' else '' end);
          if ant_c - comp.consumo < 0 then
            avisos := avisos || format('%s quedaría en negativo (%s): conviene contarlo.', comp.nombre,
              public.st_bot_num(ant_c - comp.consumo));
          end if;
        end if;
      end loop;
    elsif tipo = 'ajuste' then
      lineas := lineas || format('• Conteo físico: %s · el sistema dice %s y contaron %s en total (%s%s)',
        rotulo, public.st_bot_num(ant), public.st_bot_num(cant),
        case when cant - ant >= 0 then '+' else '' end, public.st_bot_num(cant - ant));
      sim := sim || jsonb_build_object(it.categoria || '|' || it.codigo, cant);
      if cant = ant then
        avisos := avisos || format('%s ya tiene %s en el sistema: el conteo no cambia nada.', it.nombre, public.st_bot_num(cant));
      end if;
    else
      lineas := lineas || format('• %s: %s%s%s %s · el sistema pasa de %s a %s',
        case tipo when 'venta' then 'Venta fuera de la web' when 'consumo_interno' then 'Consumo interno' else 'Llegó compra' end,
        case when tipo = 'ingreso' then '+' else '−' end,
        public.st_bot_num(cant), case when unidad = 'u' then '' else ' ' || unidad end,
        rotulo, public.st_bot_num(ant),
        public.st_bot_num(case when tipo = 'ingreso' then ant + cant else ant - cant end));
      sim := sim || jsonb_build_object(it.categoria || '|' || it.codigo,
                                       case when tipo = 'ingreso' then ant + cant else ant - cant end);
      if tipo <> 'ingreso' and ant - cant < 0 then
        avisos := avisos || format('%s quedaría en negativo: ¿seguro que salieron %s?', it.nombre, public.st_bot_num(cant));
      end if;
      if tipo = 'ingreso' and it.categoria = 'producto' then
        avisos := avisos || format('Un ingreso de %s no descuenta receta. Si lo fabricaron ustedes, es una producción.', it.nombre);
      end if;
    end if;

    limpias := limpias || jsonb_build_object(
      'tipo', tipo, 'categoria', it.categoria, 'codigo', it.codigo, 'nombre', it.nombre,
      'cantidad', cant, 'nota', nullif(trim(coalesce(a ->> 'nota', p_nota, '')), ''));
  end loop;

  if array_length(errores, 1) > 0 then
    return jsonb_build_object('ok', false, 'errores', to_jsonb(errores), 'avisos', to_jsonb(avisos));
  end if;

  resumen := array_to_string(lineas, E'\n');
  if array_length(avisos, 1) > 0 then
    resumen := resumen || E'\n\n⚠️ ' || array_to_string(avisos, E'\n⚠️ ');
  end if;

  -- Una sola propuesta abierta por chat: la anterior queda vencida.
  update public.st_bot_pendientes
     set estado = 'vencido', resuelto_at = now()
   where chat_id = p_chat_id and estado = 'pendiente';

  insert into public.st_bot_pendientes (chat_id, email, acciones, resumen)
  values (p_chat_id, usr ->> 'email', limpias, resumen)
  returning token into tok;

  return jsonb_build_object(
    'ok', true,
    'token', tok,
    'resumen', resumen,
    'avisos', to_jsonb(avisos),
    'importante', 'Todavía NO se cargó nada. Abajo de tu respuesta aparecen los botones Confirmar / Cancelar.'
  );
end;
$$;

create or replace function public.st_bot_confirmar(p_token uuid, p_chat_id bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  pend      record;
  usr       jsonb := public.st_bot_usuario(p_chat_id);
  a         jsonb;
  it        record;
  mv        record;
  deltas    jsonb;
  comps     jsonb;
  movid     text;
  r         jsonb;
  hechos    text[] := '{}';
  previo    text := coalesce(current_setting('request.jwt.claims', true), '');
  n         int;
  dest      record;
begin
  select * into pend from public.st_bot_pendientes where token = p_token for update;
  if not found or pend.chat_id <> p_chat_id then
    return jsonb_build_object('ok', false, 'error', 'No encuentro esa propuesta.');
  end if;
  if pend.estado <> 'pendiente' then
    return jsonb_build_object('ok', false, 'error',
      case pend.estado
        when 'confirmado' then 'Esa propuesta ya estaba confirmada: no la cargo dos veces.'
        when 'cancelado'  then 'Esa propuesta fue cancelada.'
        when 'vencido'    then 'Esa propuesta quedó vieja (hubo otra después). Pedímela de nuevo.'
        else 'Esa propuesta no se pudo cargar antes. Pedímela de nuevo.' end);
  end if;
  if pend.created_at < now() - interval '3 hours' then
    update public.st_bot_pendientes set estado = 'vencido', resuelto_at = now() where token = p_token;
    return jsonb_build_object('ok', false, 'error', 'Pasaron más de 3 horas y el stock pudo cambiar. Pedime la propuesta de nuevo.');
  end if;
  if usr is null or usr ->> 'email' <> pend.email then
    return jsonb_build_object('ok', false, 'error', 'Este chat ya no está habilitado para cargar stock.');
  end if;

  begin
    -- st_aplicar toma el usuario del token: el movimiento queda a nombre de quien confirmó.
    perform set_config('request.jwt.claims',
      jsonb_build_object('email', pend.email, 'role', 'authenticated')::text, true);

    for a in select value from jsonb_array_elements(pend.acciones) loop

      if a ->> 'tipo' = 'pasar_a_preparacion' then
        update public.ss_orders
           set status = 'preparacion',
               data   = jsonb_set(data, '{status}', '"preparacion"')
         where id = a ->> 'pedido' and status = 'confirmado';
        get diagnostics n = row_count;
        if n = 0 then
          raise exception 'El pedido % cambió de estado mientras tanto: no lo toqué.', a ->> 'pedido';
        end if;
        hechos := hechos || format('Pedido %s → En preparación (la plataforma descontó el stock).', a ->> 'pedido');
        continue;
      end if;

      if a ->> 'tipo' = 'revertir' then
        select * into mv from public.st_movimientos where id = a ->> 'movimiento';
        if not found or exists (select 1 from public.st_bot_reversiones x where x.mov_id = mv.id) then
          raise exception 'El movimiento % ya no se puede deshacer.', a ->> 'movimiento';
        end if;
        movid := 'bot-' || gen_random_uuid()::text;
        if mv.tipo = 'produccion' then
          deltas := jsonb_build_array(jsonb_build_object('categoria', mv.categoria, 'codigo', mv.codigo, 'delta', -mv.cantidad));
          select coalesce(jsonb_agg(jsonb_build_object('categoria', c ->> 'categoria', 'codigo', c ->> 'codigo', 'delta', (c ->> 'cantidad')::numeric)), '[]'::jsonb),
                 coalesce(jsonb_agg(jsonb_build_object('categoria', c ->> 'categoria', 'codigo', c ->> 'codigo', 'nombre', c ->> 'nombre', 'cantidad', -(c ->> 'cantidad')::numeric)), '[]'::jsonb)
            into r, comps
            from jsonb_array_elements(mv.componentes) c
           where not coalesce((c ->> 'inexistente')::boolean, false);
          deltas := deltas || r;
        elsif mv.tipo in ('venta', 'consumo_interno') then
          deltas := jsonb_build_array(jsonb_build_object('categoria', mv.categoria, 'codigo', mv.codigo, 'delta', mv.cantidad));
          comps := '[]'::jsonb;
        else -- ingreso y ajuste: cantidad = lo que sumó (o restó) de verdad
          deltas := jsonb_build_array(jsonb_build_object('categoria', mv.categoria, 'codigo', mv.codigo, 'delta', -mv.cantidad));
          comps := '[]'::jsonb;
        end if;
        r := public.st_aplicar(deltas, jsonb_build_object(
          'id', movid, 'tipo', mv.tipo, 'categoria', mv.categoria, 'codigo', mv.codigo,
          'nombre', mv.nombre, 'cantidad', -mv.cantidad, 'componentes', comps,
          'nota', format('[bot] Deshace el movimiento del %s (%s)',
                         to_char(mv.fecha at time zone 'America/Argentina/Buenos_Aires', 'DD/MM HH24:MI'), mv.id),
          'origen', 'plataforma', 'referencia', mv.id));
        insert into public.st_bot_reversiones (mov_id, reversion_id, token) values (mv.id, movid, p_token);
        hechos := hechos || format('Deshecho: %s de %s (%s → %s).', mv.tipo, mv.nombre,
          public.st_bot_num((r ->> 'anterior')::numeric), public.st_bot_num((r ->> 'resultante')::numeric));
        continue;
      end if;

      -- Etiquetar: igual que "Pasar a etiquetado" de la plataforma. Queda como
      -- producción del etiquetado; gasta las unidades sin etiquetar y las etiquetas.
      if a ->> 'tipo' = 'etiquetar' then
        select * into it from public.st_items where categoria = 'producto' and codigo = a ->> 'codigo';
        if not found then
          raise exception 'El ítem % ya no existe en el inventario.', a ->> 'codigo';
        end if;
        select * into dest from public.st_items where categoria = 'producto' and codigo = a ->> 'hacia';
        if not found then
          raise exception 'El ítem % ya no existe en el inventario.', a ->> 'hacia';
        end if;
        movid := 'bot-' || gen_random_uuid()::text;
        select jsonb_agg(jsonb_build_object('categoria', z.categoria, 'codigo', z.codigo, 'delta', -z.cantidad)),
               jsonb_agg(jsonb_build_object('categoria', z.categoria, 'codigo', z.codigo, 'nombre', z.nombre, 'cantidad', z.cantidad))
          into deltas, comps
          from (select 'producto' as categoria, it.codigo as codigo, it.nombre as nombre, (a ->> 'cantidad')::numeric as cantidad
                union all
                select 'etiqueta', b.codigo, coalesce(c.nombre, '(no encontrado)'), b.cantidad * (a ->> 'cantidad')::numeric
                  from (select l ->> 'codigo' as codigo, sum((l ->> 'cantidad')::numeric) as cantidad
                          from jsonb_array_elements(coalesce(dest.data -> 'bom', '[]'::jsonb)) l
                         where l ->> 'categoria' = 'etiqueta' group by 1) b
                  left join public.st_items c on c.categoria = 'etiqueta' and c.codigo = b.codigo) z;
        deltas := deltas || jsonb_build_object('categoria', 'producto', 'codigo', dest.codigo, 'delta', (a ->> 'cantidad')::numeric);
        r := public.st_aplicar(deltas, jsonb_build_object(
          'id', movid, 'tipo', 'produccion', 'categoria', 'producto', 'codigo', dest.codigo,
          'nombre', dest.nombre, 'cantidad', (a ->> 'cantidad')::numeric, 'componentes', comps,
          'nota', trim(format('[bot] Etiquetado: %s de %s %s (sin etiquetar) %s',
                              public.st_bot_num((a ->> 'cantidad')::numeric), it.codigo, it.nombre, coalesce(a ->> 'nota', ''))),
          'origen', 'plataforma'));
        hechos := hechos || (format('Etiquetado: %s de %s pasaron a %s (%s → %s)', public.st_bot_num((a ->> 'cantidad')::numeric),
          it.codigo, public.st_bot_rotulo(dest.nombre, dest.codigo, dest.categoria, dest.data),
          public.st_bot_num((r ->> 'anterior')::numeric), public.st_bot_num((r ->> 'resultante')::numeric))
          || coalesce(' · ' || (r ->> 'incidencia'), ''));
        continue;
      end if;

      -- produccion / venta / consumo_interno / ingreso / ajuste
      select * into it from public.st_items where categoria = a ->> 'categoria' and codigo = a ->> 'codigo';
      if not found then
        raise exception 'El ítem % ya no existe en el inventario.', a ->> 'codigo';
      end if;
      movid := 'bot-' || gen_random_uuid()::text;
      comps := '[]'::jsonb;

      if a ->> 'tipo' = 'produccion' then
        deltas := jsonb_build_array(jsonb_build_object('categoria', 'producto', 'codigo', it.codigo, 'delta', (a ->> 'cantidad')::numeric));
        select coalesce(jsonb_agg(jsonb_build_object('categoria', b.categoria, 'codigo', b.codigo, 'delta', -b.cantidad * (a ->> 'cantidad')::numeric)), '[]'::jsonb),
               coalesce(jsonb_agg(jsonb_build_object('categoria', b.categoria, 'codigo', b.codigo,
                                                     'nombre', coalesce(c.nombre, '(no encontrado)'),
                                                     'cantidad', b.cantidad * (a ->> 'cantidad')::numeric)), '[]'::jsonb)
          into r, comps
          from (select l ->> 'categoria' as categoria, l ->> 'codigo' as codigo, sum((l ->> 'cantidad')::numeric) as cantidad
                  from jsonb_array_elements(coalesce(it.data -> 'bom', '[]'::jsonb)) l group by 1, 2) b
          left join public.st_items c on c.categoria = b.categoria and c.codigo = b.codigo;
        deltas := deltas || r;
      elsif a ->> 'tipo' in ('venta', 'consumo_interno') then
        deltas := jsonb_build_array(jsonb_build_object('categoria', it.categoria, 'codigo', it.codigo, 'delta', -(a ->> 'cantidad')::numeric));
      elsif a ->> 'tipo' = 'ingreso' then
        deltas := jsonb_build_array(jsonb_build_object('categoria', it.categoria, 'codigo', it.codigo, 'delta', (a ->> 'cantidad')::numeric));
      else -- ajuste: el conteo manda
        deltas := jsonb_build_array(jsonb_build_object('categoria', it.categoria, 'codigo', it.codigo, 'set', (a ->> 'cantidad')::numeric));
      end if;

      r := public.st_aplicar(deltas, jsonb_build_object(
        'id', movid, 'tipo', a ->> 'tipo', 'categoria', it.categoria, 'codigo', it.codigo,
        'nombre', it.nombre, 'cantidad', (a ->> 'cantidad')::numeric, 'componentes', comps,
        'nota', trim('[bot] ' || coalesce(a ->> 'nota', '')), 'origen', 'plataforma'));

      hechos := hechos || (format('%s: %s %s → %s',
        case a ->> 'tipo' when 'produccion' then 'Producción' when 'venta' then 'Venta'
                         when 'consumo_interno' then 'Consumo interno' when 'ingreso' then 'Ingreso' else 'Conteo' end,
        public.st_bot_rotulo(it.nombre, it.codigo, it.categoria, it.data),
        public.st_bot_num((r ->> 'anterior')::numeric),
        public.st_bot_num((r ->> 'resultante')::numeric))
        || coalesce(' · ' || (r ->> 'incidencia'), ''));
    end loop;

    perform set_config('request.jwt.claims', previo, true);
  exception when others then
    -- Todo o nada: si una línea falla, no queda cargada ninguna.
    perform set_config('request.jwt.claims', previo, true);
    update public.st_bot_pendientes
       set estado = 'fallido', resuelto_at = now(), resultado = jsonb_build_object('error', sqlerrm)
     where token = p_token;
    return jsonb_build_object('ok', false, 'error', 'No se cargó nada: ' || sqlerrm);
  end;

  update public.st_bot_pendientes
     set estado = 'confirmado', resuelto_at = now(), resultado = jsonb_build_object('hechos', to_jsonb(hechos))
   where token = p_token;
  perform public.st_bot_checkin(p_chat_id, false);

  return jsonb_build_object('ok', true, 'hechos', to_jsonb(hechos), 'texto', array_to_string(hechos, E'\n'));
end;
$$;

do $$
declare f text;
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then return; end if;
  foreach f in array array['public.st_bot_rotulo(text, text, text, jsonb)', 'public.st_bot_nombre_base(text)'] loop
    execute format('revoke all on function %s from public', f);
    execute format('revoke all on function %s from anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

commit;
