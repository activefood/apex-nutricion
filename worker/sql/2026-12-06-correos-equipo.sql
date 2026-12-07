-- Correos del equipo: reciben los correos del newsletter igual que todos, pero NO cuentan en las cifras del portal de Marketing.
-- La lista vive en tienda.config (clave 'correos_equipo', correos en minúscula separados por coma; igual que 'telefonos_equipo').
-- Los correos NO van en este archivo (el repo es público para el equipo): se cargan aparte con
--   insert into tienda.config (clave, valor) values ('correos_equipo', '<correo1>,<correo2>,...') on conflict (clave) do update set valor = excluded.valor;
create or replace function public.newsletter_resumen(p_token text, p_desde date, p_hasta date)
 returns jsonb language plpgsql stable security definer set search_path to ''
as $function$
declare v jsonb; v_eq text[];
begin
  if not tienda.token_valido(p_token) then raise exception 'no autorizado'; end if;
  select coalesce(string_to_array(valor, ','), '{}') into v_eq from tienda.config where clave = 'correos_equipo'; v_eq := coalesce(v_eq, '{}');
  select jsonb_build_object(
    'activos', (select count(*) from marketing.newsletter where baja_en is null and email <> all (v_eq)),
    'bajas', (select count(*) from marketing.newsletter where baja_en is not null and email <> all (v_eq)),
    'nuevos', (select count(*) from marketing.newsletter where email <> all (v_eq) and (creado_en at time zone 'America/Caracas')::date between p_desde and p_hasta),
    'con_vistas', (select count(distinct email) from marketing.newsletter_vistas where email <> all (v_eq) and (visto_en at time zone 'America/Caracas')::date between p_desde and p_hasta),
    'vistas', (select count(*) from marketing.newsletter_vistas where email <> all (v_eq) and (visto_en at time zone 'America/Caracas')::date between p_desde and p_hasta),
    'avisos', (select count(*) from marketing.newsletter_envios where email <> all (v_eq) and estado = 'enviado' and tipo = 'producto-visto' and (enviado_en at time zone 'America/Caracas')::date between p_desde and p_hasta),
    'descuentos_usados', (select count(*) from marketing.newsletter where email <> all (v_eq) and descuento_usado_en is not null and (descuento_usado_en at time zone 'America/Caracas')::date between p_desde and p_hasta),
    'top', coalesce((select jsonb_agg(to_jsonb(t) order by t.vistas desc) from (
        select ruta, max(titulo) as titulo, count(*)::int as vistas, count(distinct email)::int as suscriptores
        from marketing.newsletter_vistas where email <> all (v_eq) and (visto_en at time zone 'America/Caracas')::date between p_desde and p_hasta group by ruta order by count(*) desc limit 8) t), '[]'::jsonb),
    'ultimo_aviso', (select max(enviado_en) from marketing.newsletter_envios where email <> all (v_eq) and estado = 'enviado' and tipo = 'producto-visto')
  ) into v;
  return v;
end $function$;
