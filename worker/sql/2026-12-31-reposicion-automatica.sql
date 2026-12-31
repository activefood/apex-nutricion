-- Reposición automática (2026-12-31, pedido del dueño): a quién le toca hoy el correo "¡Tenemos tu reposición lista!", 25 días después del CIERRE de su última compra
-- (tienda.pedidos.confirmado_en: cuando el pedido se confirma en el panel).
-- Proyecto Supabase "Active Food" (ngbrcbweduazaoidavza). 1 función nueva y 1 reemplazada (reposicion_candidatos, solo para que devuelva también la foto de cada producto); las dos son de solo lectura: no crea tablas ni cambia datos.
-- Solo compras con hidratante Going (bolsa de 300 g, sobres, cajas y kits de hidratantes) o con proteína en polvo Going: chocolate de 600 g, o sobres de
-- chocolate o vainilla (pedido del dueño, 2026-12-31). La vainilla de 600 g no entra porque no está disponible; se distingue por la foto guardada en el carrito.
-- Reglas: suscriptor activo; su última compra web de esos productos, confirmada y con el carrito guardado, ligada a él por el pedido, su clave o el correo que aceptó (nunca solo por teléfono, para no mandar
-- datos de otra persona); si tiene un pedido más nuevo de esos productos que no esté cancelado (suyo, o con su mismo teléfono y nombre) no se le manda; una sola vez por compra (cuenta también lo enviado a mano
-- desde el portal) y como máximo 3 intentos si el envío falla.
create or replace function public.reposicion_automatica_candidatos(p_token text, p_dias integer default 25, p_limite integer default 5)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
begin
  if not tienda.token_valido(p_token) then raise exception 'no autorizado'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('email', c.email, 'clave', c.clave, 'nombre', c.cliente, 'oc', c.oc,
             'items', (select coalesce(jsonb_agg(jsonb_build_object('name', x->>'name', 'quantity', x->'quantity', 'photo', x->>'photo')), '[]'::jsonb) from jsonb_array_elements(c.carrito) x)) order by c.confirmado_en)
    from (
      select n.email, n.clave, u.cliente, u.oc, u.carrito, u.confirmado_en
      from marketing.newsletter n
      cross join lateral (
        select p.oc, p.cliente, p.telefono, p.creado_en, p.confirmado_en, e.carrito
        from tienda.pedido_extra e
        join tienda.pedidos p on p.oc = e.oc and p.origen = 'web' and p.estado = 'Completed' and p.confirmado_en is not null
        where e.carrito is not null and (e.oc = n.ultimo_pedido_oc or e.clave = n.clave or (e.acepta_correos and e.correo = n.email))
          and exists (select 1 from jsonb_array_elements(e.carrito) x where x->>'name' ~* 'hidratante'
                      or (x->>'name' ~* '^prote.na en polvo' and coalesce(x->>'photo', '') !~ 'proteina-tarro-vainilla' and x->>'name' !~* 'vainilla.*600'))
        order by p.creado_en desc limit 1) u
      where n.baja_en is null
        and u.confirmado_en <= now() - make_interval(days => greatest(coalesce(p_dias, 25), 1))
        and not exists (
          select 1 from tienda.pedidos q left join tienda.pedido_extra qe on qe.oc = q.oc
          where q.creado_en > u.creado_en and q.estado <> 'Canceled'
            and exists (select 1 from tienda.pedido_items i where i.pedido_id = q.id and i.producto ~* '(hidratante|^prote.na en polvo)')
            and (q.oc = n.ultimo_pedido_oc or qe.clave = n.clave or (qe.acepta_correos and qe.correo = n.email)
                 or (tienda.telefono10(q.telefono) = tienda.telefono10(u.telefono) and tienda.nombre_normalizado(q.cliente) = tienda.nombre_normalizado(u.cliente))))
        and not exists (select 1 from marketing.newsletter_envios v where v.email = n.email and v.tipo = 'reposicion' and v.estado = 'enviado' and v.enviado_en > u.confirmado_en)
        and (select count(*) from marketing.reposicion_enlaces r where r.email = n.email and r.oc = u.oc and r.canal = 'correo') < 3
      order by u.confirmado_en
      limit least(greatest(coalesce(p_limite, 5), 1), 50)) c), '[]'::jsonb);
end $function$;

-- Envío a mano desde el portal: igual que en 2026-11-28-reposicion.sql, más la foto de cada producto.
create or replace function public.reposicion_candidatos(p_token text, p_limite integer default 100)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
begin
  if not tienda.token_valido(p_token) then raise exception 'no autorizado'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('email', n.email, 'clave', n.clave, 'nombre', n.nombre, 'oc', n.ultimo_pedido_oc,
             'items', (select coalesce(jsonb_agg(jsonb_build_object('name', x->>'name', 'quantity', x->'quantity', 'photo', x->>'photo')), '[]'::jsonb) from jsonb_array_elements(e.carrito) x)) order by n.email)
    from marketing.newsletter n
    join tienda.pedidos p on p.oc = n.ultimo_pedido_oc and p.origen = 'web' and p.estado = 'Completed'
    join tienda.pedido_extra e on e.oc = p.oc and e.carrito is not null
    where n.baja_en is null and n.ultimo_pedido_oc is not null
      and not exists (select 1 from marketing.reposicion_enlaces r where r.email = n.email and r.canal = 'correo' and r.creado_en > now() - interval '14 days')
    limit least(greatest(coalesce(p_limite, 100), 1), 500)), '[]'::jsonb);
end $function$;
