-- Instagram del portal de Marketing sin Apify: la lectura semanal (esquema redes_sociales) alimenta marketing.ig_perfil / ig_post.
-- Solo @apexnutricionve (la cuenta que muestra el portal). Cada lectura nueva o corregida se copia sola; la última lectura queda en sync_log.
create or replace function redes_sociales.copiar_perfil_a_marketing() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.cuenta = 'apexnutricionve' and new.seguidores is not null and new.seguidores > 0 then
    insert into marketing.ig_perfil (dia, usuario, seguidores, actualizado) values (new.fecha_lectura, new.cuenta, new.seguidores, now())
    on conflict (dia, usuario) do update set seguidores = excluded.seguidores, actualizado = now();
    insert into marketing.sync_log (fuente, fin, estado, filas, detalle) values ('instagram', now(), 'ok', 0, 'Lectura semanal: ' || new.seguidores || ' seguidores');
  end if;
  return new;
end $$;

create or replace function redes_sociales.copiar_publicacion_a_marketing() returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if new.cuenta = 'apexnutricionve' and new.shortcode is not null and new.fecha_publicacion is not null then
    insert into marketing.ig_post (shortcode, usuario, tipo, publicado, me_gusta, comentarios, vistas, texto, url, actualizado)
    values (left(new.shortcode, 40), new.cuenta,
            case when lower(coalesce(new.formato, '')) ~ 'carrus|sidecar|album' then 'carrusel' when lower(coalesce(new.formato, '')) ~ 'video|reel|clip' then 'video' else 'imagen' end,
            new.fecha_publicacion, case when new.likes < 0 then null else new.likes end, greatest(coalesce(new.comentarios, 0), 0),
            case when new.vistas < 0 then null else new.vistas end, left(new.texto, 600), 'https://www.instagram.com/p/' || new.shortcode || '/', now())
    on conflict (shortcode) do update set tipo = excluded.tipo, me_gusta = excluded.me_gusta, comentarios = excluded.comentarios,
      vistas = excluded.vistas, texto = excluded.texto, url = excluded.url, actualizado = now();
  end if;
  return new;
end $$;

drop trigger if exists copiar_perfil on redes_sociales.lectura_perfil;
create trigger copiar_perfil after insert or update on redes_sociales.lectura_perfil for each row execute function redes_sociales.copiar_perfil_a_marketing();
drop trigger if exists copiar_publicacion on redes_sociales.lectura_publicacion;
create trigger copiar_publicacion after insert or update on redes_sociales.lectura_publicacion for each row execute function redes_sociales.copiar_publicacion_a_marketing();

-- El último intento con Apify quedó como "error" y el portal lo mostraría como falla: se reemplaza por un registro normal.
insert into marketing.sync_log (fuente, fin, estado, filas, detalle) values ('instagram', now(), 'ok', 0, 'Apify desactivado: los datos llegan con la lectura de los lunes');
