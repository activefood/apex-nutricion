-- Campañas únicas del newsletter (2026-12-31): a quién le falta recibir una campaña (la primera: el saludo 'feliz-2027').
-- Proyecto Supabase "Active Food" (ngbrcbweduazaoidavza). Aditivo: 1 función nueva de solo lectura; no crea tablas ni cambia datos.
-- Suscriptores activos (sin baja) que no tienen un envío 'enviado' de ese tipo en marketing.newsletter_envios. El Worker anota cada envío con newsletter_marcar_envio, así nadie lo recibe dos veces.
-- p_limite = 0 devuelve solo las cantidades.
create or replace function public.newsletter_campana_candidatos(p_token text, p_tipo text, p_limite integer default 0)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare v_total int; v_enviados int; v_lista jsonb;
begin
  if not tienda.token_valido(p_token) then raise exception 'no autorizado'; end if;
  if p_tipo is null or p_tipo !~ '^[a-z0-9-]{3,30}$' or p_tipo in ('producto-visto', 'bienvenida', 'reposicion', 'prueba') then raise exception 'campaña no válida'; end if;
  select count(*) into v_enviados from (select distinct email from marketing.newsletter_envios where tipo = p_tipo and estado = 'enviado') e;
  select count(*) into v_total from marketing.newsletter n
    where n.baja_en is null and not exists (select 1 from marketing.newsletter_envios e where e.email = n.email and e.tipo = p_tipo and e.estado = 'enviado');
  select coalesce(jsonb_agg(jsonb_build_object('email', x.email, 'clave', x.clave)), '[]'::jsonb) into v_lista from (
    select n.email, n.clave from marketing.newsletter n
    where n.baja_en is null and not exists (select 1 from marketing.newsletter_envios e where e.email = n.email and e.tipo = p_tipo and e.estado = 'enviado')
    order by n.email limit least(greatest(coalesce(p_limite, 0), 0), 50)) x;
  return jsonb_build_object('pendientes', v_total, 'enviados', v_enviados, 'lista', v_lista);
end $function$;
