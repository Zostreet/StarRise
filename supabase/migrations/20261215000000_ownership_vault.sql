-- StarRise Artist Ownership Vault (Dec 15, 2026)
--
-- Every artist who joins StarRise — whether they create in the app or
-- upload their music — gets automatic, timestamped proof of ownership.
-- Copyright arises on creation and the artist keeps 100% ownership;
-- this table stores the proof record (SHA-256 fingerprint computed in
-- the artist's browser, ownership + splits declaration, timestamp).
-- It is NOT a government Copyright Office registration and must never
-- be described as one.
--
-- The work file itself is not stored here. Owner-only RLS: an artist
-- can create and read only their own vault records. Records are
-- append-only from the client (no update/delete policies) so a vault
-- record cannot be quietly rewritten after the fact.

create table if not exists public.ownership_vault (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  user_id uuid not null references auth.users(id) on delete cascade,
  certificate_id text not null unique,
  title text not null,
  work_type text not null default 'song',
  source text not null default 'uploaded_file',
  creator_name text not null,
  collaborators jsonb not null default '[]'::jsonb,
  creation_date date,
  file_name text,
  file_size bigint,
  file_type text,
  fingerprint_sha256 text not null,
  ownership_declared boolean not null default false,
  vaulted_at timestamptz not null default now(),
  constraint ownership_vault_certificate_id_length
    check (char_length(certificate_id) between 8 and 80),
  constraint ownership_vault_title_length
    check (char_length(btrim(title)) between 1 and 300),
  constraint ownership_vault_creator_length
    check (char_length(btrim(creator_name)) between 1 and 200),
  constraint ownership_vault_work_type
    check (work_type in ('song', 'beat', 'lyrics', 'cover_art', 'video', 'document', 'other')),
  constraint ownership_vault_source
    check (source in ('uploaded_file', 'created_in_starrise')),
  constraint ownership_vault_fingerprint_format
    check (fingerprint_sha256 ~ '^[a-f0-9]{64}$'),
  constraint ownership_vault_declared
    check (ownership_declared = true),
  constraint ownership_vault_collaborators_array
    check (jsonb_typeof(collaborators) = 'array'),
  constraint ownership_vault_file_size
    check (file_size is null or file_size >= 0)
);

create index if not exists ownership_vault_user_created_idx
  on public.ownership_vault (user_id, created_at desc);

create index if not exists ownership_vault_fingerprint_idx
  on public.ownership_vault (fingerprint_sha256);

alter table public.ownership_vault enable row level security;

drop policy if exists "Artists can vault their own work" on public.ownership_vault;
create policy "Artists can vault their own work"
on public.ownership_vault
for insert
to authenticated
with check (user_id = (select auth.uid()));

drop policy if exists "Artists can view their own vault" on public.ownership_vault;
create policy "Artists can view their own vault"
on public.ownership_vault
for select
to authenticated
using (user_id = (select auth.uid()));

-- No update/delete policies on purpose: vault records are append-only
-- proof. Corrections are made by vaulting a new record.
