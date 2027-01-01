-- OAuth 2.1 authorization server state for the MCP endpoint.
-- Only hashes of codes and tokens are stored; raw values exist only in transit.

create table public.oauth_clients (
  client_id text primary key,
  client_name text not null default '',
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

-- One row per authorization attempt, between /oauth/authorize and the consent POST.
create table public.oauth_pending (
  id text primary key,                 -- sha256 of the internal state sent to GitHub
  client_id text not null,
  client_name text not null default '',
  redirect_uri text not null,
  code_challenge text not null,
  client_state text,
  scope text not null,
  login text,                          -- set after the GitHub callback
  consent_hash text,                   -- sha256 of the one-time consent form token
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.oauth_codes (
  code_hash text primary key,
  client_id text not null,
  redirect_uri text not null,
  code_challenge text not null,
  login text not null,
  scope text not null,
  family_id uuid not null default gen_random_uuid(),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.oauth_tokens (
  token_hash text primary key,
  kind text not null check (kind in ('access', 'refresh')),
  client_id text not null,
  login text not null,
  scope text not null,
  family_id uuid not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index oauth_tokens_family_idx on public.oauth_tokens (family_id);

alter table public.oauth_clients enable row level security;
alter table public.oauth_pending enable row level security;
alter table public.oauth_codes enable row level security;
alter table public.oauth_tokens enable row level security;

revoke all on table
  public.oauth_clients, public.oauth_pending, public.oauth_codes, public.oauth_tokens
  from anon, authenticated;
grant all on table
  public.oauth_clients, public.oauth_pending, public.oauth_codes, public.oauth_tokens
  to service_role;
