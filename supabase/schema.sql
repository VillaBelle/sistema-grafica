-- Sistema Gráfica — schema Supabase
-- Rode no SQL Editor do Supabase (idempotente: pode rodar de novo sem apagar dados).
-- Papéis: admin (Alê: aprova Novos, marca enviado, lotes, gráficas),
--         vendas (cadastra/edita pedidos a enviar, sobe imagem da arte),
--         visualizacao (só leitura).

create extension if not exists pgcrypto;

-- ============ Tabelas ============

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nome text,
  email text,
  role text not null default 'visualizacao'
    check (role in ('admin', 'vendas', 'visualizacao')),
  created_at timestamptz not null default now()
);

create table if not exists public.graficas (
  id uuid primary key default gen_random_uuid(),
  nome text not null unique,
  ativo boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.pedidos (
  id uuid primary key default gen_random_uuid(),
  cliente text not null,
  produto text not null,
  ml int,
  quantidade int not null check (quantidade > 0),
  vendedora text,
  marca text,
  status text not null default 'a_enviar'
    check (status in ('a_enviar', 'enviado', 'arquivado')),
  grafica_id uuid references public.graficas (id),
  tipo_impressao text check (tipo_impressao in ('a3', 'rolo')),
  lote text,                       -- lote da fábrica (só A3; rolo = sem lote)
  imagem_path text,                -- caminho no bucket 'artes'
  report_date date,                -- data do relatório Salesforce (base do atraso)
  sent_at timestamptz,
  urgente boolean not null default false,
  prazo date,
  observacao text,
  origem text,                     -- 'manual' | 'salesforce' | 'migracao'
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.import_batches (
  id uuid primary key default gen_random_uuid(),
  report_date date not null,
  source text not null default 'salesforce',
  total_records int not null default 0,
  created_at timestamptz not null default now(),
  unique (report_date, source)
);

create table if not exists public.import_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.import_batches (id) on delete cascade,
  cliente text not null,
  produto text not null,
  ml int,
  quantidade int not null default 0,
  vendedora text,
  marca text,
  status text not null default 'candidato'
    check (status in ('candidato', 'descartado', 'aprovado', 'rejeitado')),
  discard_reason text,
  possible_duplicate boolean not null default false,
  report_date date,
  pedido_id uuid references public.pedidos (id),
  created_at timestamptz not null default now()
);

create table if not exists public.day_lots (
  id uuid primary key default gen_random_uuid(),
  produto text not null,           -- ex.: 'Limpa Lentes', 'Limpa Telas'
  ml int not null,
  lote text not null,
  hidden boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (produto, ml)
);

create index if not exists pedidos_status_idx on public.pedidos (status);
create index if not exists pedidos_report_date_idx on public.pedidos (report_date);
create index if not exists import_items_status_idx on public.import_items (status);

-- updated_at automático
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists pedidos_updated_at on public.pedidos;
create trigger pedidos_updated_at before update on public.pedidos
  for each row execute function public.set_updated_at();

drop trigger if exists day_lots_updated_at on public.day_lots;
create trigger day_lots_updated_at before update on public.day_lots
  for each row execute function public.set_updated_at();

-- Perfil automático ao criar usuário no Auth (entra como visualizacao;
-- promova para admin/vendas em Table Editor > profiles).
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, nome)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'nome', new.email))
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============ Papéis / RLS ============

create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select role from public.profiles where id = auth.uid()), 'visualizacao')
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select public.my_role() = 'admin'
$$;

create or replace function public.can_write()
returns boolean language sql stable security definer set search_path = public as $$
  select public.my_role() in ('admin', 'vendas')
$$;

alter table public.profiles enable row level security;
alter table public.graficas enable row level security;
alter table public.pedidos enable row level security;
alter table public.import_batches enable row level security;
alter table public.import_items enable row level security;
alter table public.day_lots enable row level security;

-- profiles: cada um vê o próprio; admin vê e altera todos
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- leitura geral para quem está logado
drop policy if exists graficas_select on public.graficas;
create policy graficas_select on public.graficas for select to authenticated using (true);
drop policy if exists pedidos_select on public.pedidos;
create policy pedidos_select on public.pedidos for select to authenticated using (true);
drop policy if exists batches_select on public.import_batches;
create policy batches_select on public.import_batches for select to authenticated using (true);
drop policy if exists items_select on public.import_items;
create policy items_select on public.import_items for select to authenticated using (true);
drop policy if exists lots_select on public.day_lots;
create policy lots_select on public.day_lots for select to authenticated using (true);

-- pedidos: admin e vendas criam/editam; só admin exclui
drop policy if exists pedidos_insert on public.pedidos;
create policy pedidos_insert on public.pedidos for insert to authenticated
  with check (public.can_write());
drop policy if exists pedidos_update on public.pedidos;
create policy pedidos_update on public.pedidos for update to authenticated
  using (public.can_write()) with check (public.can_write());
drop policy if exists pedidos_delete on public.pedidos;
create policy pedidos_delete on public.pedidos for delete to authenticated
  using (public.is_admin());

-- aprovar/rejeitar em Novos, lotes e gráficas: só admin
drop policy if exists items_update on public.import_items;
create policy items_update on public.import_items for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists lots_write on public.day_lots;
create policy lots_write on public.day_lots for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists graficas_write on public.graficas;
create policy graficas_write on public.graficas for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- importação manual pela tela (botão Importar relatório): só admin cria
-- lote/itens e atualiza o lote; a importação automática continua podendo
-- entrar pela service_role key (ignora RLS).
drop policy if exists batches_insert on public.import_batches;
create policy batches_insert on public.import_batches for insert to authenticated
  with check (public.is_admin());
drop policy if exists batches_update on public.import_batches;
create policy batches_update on public.import_batches for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists items_insert on public.import_items;
create policy items_insert on public.import_items for insert to authenticated
  with check (public.is_admin());

-- A publishable key é pública: quem tiver a chave alcança a API, então o RLS
-- acima é a única barreira. Sem login, nenhuma tabela responde (todas as
-- policies são "to authenticated"). Além disso, este gatilho garante no
-- banco — não só na tela — que só admin muda status/envio de um pedido
-- (aprovar em Novos já é admin pela policy de import_items) e que vendas
-- não edita pedido já enviado/arquivado.
create or replace function public.proteger_status_pedido()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.status is distinct from old.status
       or new.sent_at is distinct from old.sent_at then
      raise exception 'Só o admin pode mudar o status/envio do pedido';
    end if;
    if old.status <> 'a_enviar' then
      raise exception 'Pedido já enviado/arquivado só pode ser alterado pelo admin';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists pedidos_proteger_status on public.pedidos;
create trigger pedidos_proteger_status before update on public.pedidos
  for each row execute function public.proteger_status_pedido();

-- ============ Storage: imagens das artes ============

insert into storage.buckets (id, name, public)
values ('artes', 'artes', false)
on conflict (id) do nothing;

drop policy if exists artes_select on storage.objects;
create policy artes_select on storage.objects for select to authenticated
  using (bucket_id = 'artes');
drop policy if exists artes_insert on storage.objects;
create policy artes_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'artes' and public.can_write());
drop policy if exists artes_update on storage.objects;
create policy artes_update on storage.objects for update to authenticated
  using (bucket_id = 'artes' and public.can_write())
  with check (bucket_id = 'artes' and public.can_write());
drop policy if exists artes_delete on storage.objects;
create policy artes_delete on storage.objects for delete to authenticated
  using (bucket_id = 'artes' and public.is_admin());

-- Gráficas já usadas no painel atual (grafia Flycoop/Flycopy a confirmar)
insert into public.graficas (nome) values ('Flycoop'), ('R&B')
on conflict (nome) do nothing;
