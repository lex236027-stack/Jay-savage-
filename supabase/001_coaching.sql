begin;
create schema if not exists coaching_private;

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  stripe_subscription text unique not null,
  stripe_customer text not null,
  owner_email text not null,
  owner_id uuid unique references auth.users(id),
  plan text not null check (plan in ('Starter','Pro','Pro+ Vault')),
  status text not null check (status in ('active','past_due','canceled','pending')),
  synced_at timestamptz not null,
  welcome_sent_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id),
  name text not null check (char_length(name) between 1 and 80),
  email text not null check (char_length(email) between 3 and 254),
  unique (workspace_id,email)
);

create table public.workouts (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 100),
  instructions text not null check (char_length(instructions) between 1 and 3000),
  sets_target smallint not null check (sets_target between 1 and 100),
  sets_completed smallint not null default 0 check (sets_completed between 0 and sets_target),
  created_at timestamptz not null default now()
);

create table public.checkins (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  message text not null check (char_length(message) between 1 and 1800),
  created_at timestamptz not null default now()
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  requested_for timestamptz not null,
  status text not null default 'requested' check (status in ('requested','confirmed','declined')),
  created_at timestamptz not null default now()
);

create table coaching_private.auth_rate (
  key text primary key,
  allowed_after timestamptz not null
);

create index on public.clients(user_id);
create index on public.clients(email);
create index on public.workspaces(owner_email);
create index on public.workouts(client_id);
create index on public.checkins(client_id);
create index on public.bookings(client_id);

create function coaching_private.owns_active_workspace(target uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.workspaces w
  where w.id=target and w.owner_id=(select auth.uid()) and w.status='active') $$;

create function coaching_private.client_access(target uuid, as_client boolean)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists(select 1 from public.clients c join public.workspaces w on w.id=c.workspace_id
  where c.id=target and w.status='active' and (
    (as_client and c.user_id=(select auth.uid())) or
    (not as_client and w.owner_id=(select auth.uid()))
  )) $$;

revoke all on schema coaching_private from public, anon, authenticated;
grant usage on schema coaching_private to authenticated;
revoke all on all functions in schema coaching_private from public, anon, authenticated;
grant execute on function coaching_private.owns_active_workspace(uuid),coaching_private.client_access(uuid,boolean) to authenticated;

alter table public.workspaces enable row level security;
alter table public.clients enable row level security;
alter table public.workouts enable row level security;
alter table public.checkins enable row level security;
alter table public.bookings enable row level security;
revoke all on public.workspaces,public.clients,public.workouts,public.checkins,public.bookings from anon,authenticated;
grant select (id,owner_id,plan,status,created_at) on public.workspaces to authenticated;
grant select on public.clients,public.workouts,public.checkins,public.bookings to authenticated;
grant insert (workspace_id,name,email) on public.clients to authenticated;
grant insert (client_id,title,instructions,sets_target) on public.workouts to authenticated;
grant insert (client_id,message) on public.checkins to authenticated;
grant insert (client_id,requested_for) on public.bookings to authenticated;
grant select, insert, update on public.workspaces,public.clients to service_role;

create policy workspace_owner on public.workspaces for select to authenticated
using (owner_id=(select auth.uid()));
create policy client_read on public.clients for select to authenticated
using (coaching_private.client_access(id,true) or coaching_private.owns_active_workspace(workspace_id));
create policy owner_add_client on public.clients for insert to authenticated
with check (user_id is null and coaching_private.owns_active_workspace(workspace_id));
create policy workout_read on public.workouts for select to authenticated
using (coaching_private.client_access(client_id,true) or coaching_private.client_access(client_id,false));
create policy owner_add_workout on public.workouts for insert to authenticated
with check (sets_completed=0 and coaching_private.client_access(client_id,false));
create policy checkin_read on public.checkins for select to authenticated
using (coaching_private.client_access(client_id,true) or coaching_private.client_access(client_id,false));
create policy client_add_checkin on public.checkins for insert to authenticated
with check (coaching_private.client_access(client_id,true));
create policy booking_read on public.bookings for select to authenticated
using (coaching_private.client_access(client_id,true) or coaching_private.client_access(client_id,false));
create policy client_add_booking on public.bookings for insert to authenticated
with check (status='requested' and requested_for > now() and coaching_private.client_access(client_id,true));

create function public.claim_coaching_access()
returns void language plpgsql security definer set search_path=''
as $$
declare viewer uuid := auth.uid(); verified_email text;
begin
  if viewer is null then return; end if;
  select lower(email) into verified_email from auth.users where id=viewer and email_confirmed_at is not null;
  if verified_email is null then return; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(viewer::text,0));
  if not exists (select 1 from public.workspaces where owner_id=viewer) then
    update public.workspaces set owner_id=viewer where id=(
      select id from public.workspaces where owner_email=verified_email and owner_id is null and status='active'
      order by created_at,id limit 1 for update
    );
  end if;
  update public.clients set user_id=viewer where email=verified_email and user_id is null;
end $$;

create function public.log_workout_sets(target uuid, total integer)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  update public.workouts w set sets_completed=total
  where w.id=target and total between 0 and w.sets_target and coaching_private.client_access(w.client_id,true);
  return found;
end $$;

create function public.may_send_coaching_login(rate_key text)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  insert into coaching_private.auth_rate(key,allowed_after) values (rate_key,now()+interval '90 seconds')
  on conflict (key) do update set allowed_after=excluded.allowed_after
  where coaching_private.auth_rate.allowed_after <= now();
  return found;
end $$;

create function public.sync_coaching_subscription(sub text, customer text, buyer text, plan_name text, new_status text, snapshot_at timestamptz)
returns uuid language plpgsql security definer set search_path=''
as $$
declare workspace_id uuid;
begin
  if buyer is not null then
    insert into public.workspaces(stripe_subscription,stripe_customer,owner_email,plan,status,synced_at)
    values(sub,customer,lower(buyer),plan_name,new_status,snapshot_at)
    on conflict(stripe_subscription) do nothing;
  end if;
  update public.workspaces set status=new_status,synced_at=snapshot_at
  where stripe_subscription=sub and stripe_customer=customer
    and snapshot_at >= synced_at and (status<>'canceled' or new_status='canceled');
  select id into workspace_id from public.workspaces where stripe_subscription=sub and stripe_customer=customer;
  return workspace_id;
end $$;

revoke all on function public.claim_coaching_access(),public.log_workout_sets(uuid,integer),
  public.may_send_coaching_login(text),public.sync_coaching_subscription(text,text,text,text,text,timestamptz)
from public,anon,authenticated;
grant execute on function public.claim_coaching_access(),public.log_workout_sets(uuid,integer) to authenticated;
grant execute on function public.may_send_coaching_login(text),public.sync_coaching_subscription(text,text,text,text,text,timestamptz) to service_role;
commit;
