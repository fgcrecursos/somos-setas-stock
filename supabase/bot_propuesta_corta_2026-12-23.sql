-- =====================================================================
-- Bot de stock: propuesta corta — 23/12/2026
--
-- La materia prima está desactualizada y cada producción traía una lista
-- larga de descuentos en negativo. La propuesta ahora muestra solo el
-- movimiento. AL CONFIRMAR SE DESCUENTA LA RECETA IGUAL QUE SIEMPRE.
--
-- PARA VOLVER A MOSTRAR EL DETALLE (cuando la materia prima esté al día):
--   create or replace function public.st_bot_detalle_receta()
--   returns boolean language sql immutable as 'select true';
--
-- Va después de bot_sin_etiquetar_2026-12-23.sql.
-- =====================================================================
begin;

create or replace function public.st_bot_detalle_receta()
returns boolean language sql immutable as 'select false';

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
  -- Mostrar qué descuenta la receta (ver st_bot_detalle_receta)
  detalle  boolean := public.st_bot_detalle_receta();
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
        continue when not detalle;
        if comp.nombre is null then
          avisos := avisos || format('La etiqueta %s no está en el inventario: no se descuenta.', comp.codigo);
          continue;
        end if;
        ant_c := coalesce((sim ->> ('etiqueta|' || comp.codigo))::numeric, comp.actual);
        sim := sim || jsonb_build_object('etiqueta|' || comp.codigo, ant_c - comp.consumo);
        lineas := lineas || format('    descuenta %s etiquetas %s → queda %s%s', public.st_bot_num(comp.consumo), comp.nombre,
          public.st_bot_num(ant_c - comp.consumo), case when ant_c - comp.consumo < 0 then ' ⚠️' else '' end);
      end loop;
      if n_dest = 0 and detalle then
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
      if detalle and jsonb_array_length(coalesce(it.data -> 'bom', '[]'::jsonb)) = 0 then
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
        -- La simulación sigue: si la misma propuesta cuenta un insumo, el número cierra.
        if not detalle then
          sim := sim || jsonb_build_object(comp.categoria || '|' || comp.codigo,
            coalesce((sim ->> (comp.categoria || '|' || comp.codigo))::numeric, comp.actual, 0) - comp.consumo);
          continue;
        end if;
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

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'service_role') then return; end if;
  revoke all on function public.st_bot_detalle_receta() from public;
  revoke all on function public.st_bot_detalle_receta() from anon, authenticated;
  grant execute on function public.st_bot_detalle_receta() to service_role;
end $$;

commit;
