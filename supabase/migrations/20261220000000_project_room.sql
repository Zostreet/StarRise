-- StarRise Project Room (Dec 20, 2026)
--
-- Flowthru-style pre-release collaboration workspace: versions,
-- timestamped feedback, collaborator invites, credits + splits
-- collected while the music is made, release-prep checklist.
--
-- Honest limits: StarRise prepares credits/splits/release information.
-- It does not register copyright and does not register songs with
-- ASCAP/BMI/SESAC/The MLC/SoundExchange for the artist. Copyright
-- belongs to the creator from creation.
--
-- Audio files are NOT stored by this migration. A storage bucket
-- (e.g. project-room-audio, private, owner/collaborator policies)
-- is the follow-up that enables cross-device streaming/downloads.
-- Until then the client plays files from the artist's device and
-- records version metadata here.
--
-- RLS: owner full access to own rooms; invited collaborators
-- (matched by auth email) can read the room, its versions and
-- comments, and add comments. Append-friendly: comments/versions
-- have no client delete policy.

create table if not exists public.project_rooms (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  project_type text not null default 'song',
  artist_name text not null,
  credits jsonb not null default '[]'::jsonb,
  checklist jsonb not null default '{}'::jsonb,
  constraint project_rooms_title_length
    check (char_length(btrim(title)) between 1 and 300),
  constraint project_rooms_artist_length
    check (char_length(btrim(artist_name)) between 1 and 200),
  constraint project_rooms_type
    check (project_type in ('song', 'beat', 'ep', 'album', 'other')),
  constraint project_rooms_credits_array
    check (jsonb_typeof(credits) = 'array'),
  constraint project_rooms_checklist_object
    check (jsonb_typeof(checklist) = 'object')
);

create table if not exists public.project_room_versions (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  project_id uuid not null references public.project_rooms(id) on delete cascade,
  label text not null,
  file_name text,
  file_size bigint,
  file_type text,
  storage_path text,
  is_final boolean not null default false,
  downloads_enabled boolean not null default true,
  constraint project_room_versions_label_length
    check (char_length(btrim(label)) between 1 and 160),
  constraint project_room_versions_file_size
    check (file_size is null or file_size >= 0)
);

create table if not exists public.project_room_collaborators (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  project_id uuid not null references public.project_rooms(id) on delete cascade,
  name text not null,
  email text,
  role text,
  constraint project_room_collaborators_name_length
    check (char_length(btrim(name)) between 1 and 200),
  constraint project_room_collaborators_email_format
    check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

create table if not exists public.project_room_comments (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  project_id uuid not null references public.project_rooms(id) on delete cascade,
  version_id uuid references public.project_room_versions(id) on delete set null,
  author_id uuid references auth.users(id) on delete set null,
  author_name text not null default 'Artist',
  timestamp_seconds numeric not null,
  body text not null,
  constraint project_room_comments_timestamp
    check (timestamp_seconds >= 0),
  constraint project_room_comments_body_length
    check (char_length(btrim(body)) between 1 and 2000)
);

create index if not exists project_rooms_owner_created_idx
  on public.project_rooms (owner_id, created_at desc);
create index if not exists project_room_versions_project_idx
  on public.project_room_versions (project_id, created_at);
create index if not exists project_room_collaborators_project_idx
  on public.project_room_collaborators (project_id);
create index if not exists project_room_collaborators_email_idx
  on public.project_room_collaborators (lower(email));
create index if not exists project_room_comments_project_idx
  on public.project_room_comments (project_id, timestamp_seconds);

alter table public.project_rooms enable row level security;
alter table public.project_room_versions enable row level security;
alter table public.project_room_collaborators enable row level security;
alter table public.project_room_comments enable row level security;

-- Helper predicates are inlined per policy (no security-definer
-- functions): owner check, or collaborator-by-email check.

drop policy if exists "Owners manage their project rooms" on public.project_rooms;
create policy "Owners manage their project rooms"
on public.project_rooms for all to authenticated
using (owner_id = (select auth.uid()))
with check (owner_id = (select auth.uid()));

drop policy if exists "Collaborators can view invited rooms" on public.project_rooms;
create policy "Collaborators can view invited rooms"
on public.project_rooms for select to authenticated
using (exists (
  select 1 from public.project_room_collaborators c
  where c.project_id = project_rooms.id
    and lower(c.email) = lower((select auth.jwt() ->> 'email'))
));

drop policy if exists "Owners manage versions" on public.project_room_versions;
create policy "Owners manage versions"
on public.project_room_versions for all to authenticated
using (exists (
  select 1 from public.project_rooms p
  where p.id = project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.project_rooms p
  where p.id = project_id and p.owner_id = (select auth.uid())
));

drop policy if exists "Collaborators can view versions" on public.project_room_versions;
create policy "Collaborators can view versions"
on public.project_room_versions for select to authenticated
using (exists (
  select 1 from public.project_room_collaborators c
  where c.project_id = project_room_versions.project_id
    and lower(c.email) = lower((select auth.jwt() ->> 'email'))
));

drop policy if exists "Owners manage collaborators" on public.project_room_collaborators;
create policy "Owners manage collaborators"
on public.project_room_collaborators for all to authenticated
using (exists (
  select 1 from public.project_rooms p
  where p.id = project_id and p.owner_id = (select auth.uid())
))
with check (exists (
  select 1 from public.project_rooms p
  where p.id = project_id and p.owner_id = (select auth.uid())
));

drop policy if exists "Room members can view comments" on public.project_room_comments;
create policy "Room members can view comments"
on public.project_room_comments for select to authenticated
using (
  exists (
    select 1 from public.project_rooms p
    where p.id = project_id and p.owner_id = (select auth.uid())
  )
  or exists (
    select 1 from public.project_room_collaborators c
    where c.project_id = project_room_comments.project_id
      and lower(c.email) = lower((select auth.jwt() ->> 'email'))
  )
);

drop policy if exists "Room members can add comments" on public.project_room_comments;
create policy "Room members can add comments"
on public.project_room_comments for insert to authenticated
with check (
  author_id = (select auth.uid())
  and (
    exists (
      select 1 from public.project_rooms p
      where p.id = project_id and p.owner_id = (select auth.uid())
    )
    or exists (
      select 1 from public.project_room_collaborators c
      where c.project_id = project_room_comments.project_id
        and lower(c.email) = lower((select auth.jwt() ->> 'email'))
    )
  )
);

-- No client delete policies for versions/comments on purpose:
-- feedback and version history are append-friendly proof of how
-- the record was made. Owners can still delete the whole room.
