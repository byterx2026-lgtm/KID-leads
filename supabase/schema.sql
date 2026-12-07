-- KID Leads — esquema do Supabase
-- Rode este arquivo no SQL Editor do Supabase (projeto novo, plano gratuito ok).
-- Depois configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no servidor.
-- Nenhuma Key real está neste arquivo.

create table if not exists public.keys (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  type text not null check (type in ('cliente', 'admin')),
  label text not null default 'Sem rótulo',
  active boolean not null default true,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

-- Se a tabela já existia sem expires_at (versão anterior), adiciona a coluna.
alter table public.keys add column if not exists expires_at timestamptz;

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null unique,
  status text not null default 'Novo'
    check (status in ('Novo', 'Mensagem enviada', 'Respondeu', 'Interessado', 'Cliente', 'Descartado')),
  region text,
  niche text,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- Índices úteis para a busca por telefone, por status e por expiração.
create index if not exists keys_active_idx on public.keys (active);
create index if not exists keys_expires_at_idx on public.keys (expires_at);
create index if not exists leads_status_idx on public.leads (status);

-- RLS (Row Level Security):
-- Estas tabelas são acessadas SOMENTE pelo servidor, com a
-- SUPABASE_SERVICE_ROLE_KEY, que ignora o RLS.
-- Por segurança, ative o RLS e NÃO crie políticas públicas de leitura/escrita.
-- O frontend nunca fala direto com o Supabase; ele fala com /api/*,
-- e é o servidor que valida a Key antes de tocar no banco.
alter table public.keys enable row level security;
alter table public.leads enable row level security;

-- Sem políticas públicas: nenhuma leitura/escrita anônima é permitida.
-- Se no futuro quiser acesso direto pelo frontend com a chave anon,
-- crie políticas restritas e revise com cuidado antes de publicar.

-- Permissões da chave do servidor (service_role): sem isto, o servidor
-- recebe "permission denied for table keys" mesmo com a chave certa.
-- O service_role ignora o RLS, mas ainda precisa do GRANT na tabela.
grant all on table public.keys to service_role;
grant all on table public.leads to service_role;
grant all on all sequences in schema public to service_role;
