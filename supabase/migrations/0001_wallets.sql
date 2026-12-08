-- re-frame: prepaid rupee wallets.
-- Users add money, runs are paid from their balance. All money is in paise
-- (bigint). Every movement is a row in wallet_entries. All writes go through
-- these functions, called only by the server with the service role, so a
-- browser can never change a balance.

-- One row of settings.
create table public.settings (
  id int primary key default 1 check (id = 1),
  fx_inr_per_usd numeric(10, 4) not null default 90 check (fx_inr_per_usd > 0),
  markup_pct numeric(6, 2) not null default 25 check (markup_pct >= 0),
  min_topup_paise bigint not null default 10000,
  max_topup_paise bigint not null default 1000000,
  signups_open boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.settings default values;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  balance_paise bigint not null default 0 check (balance_paise >= 0),
  -- Held for runs that haven't finished; part of the balance, not spendable.
  held_paise bigint not null default 0 check (held_paise >= 0),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  model text not null,
  request_id text,
  held_paise bigint not null,
  cost_usd numeric(10, 4),
  charged_paise bigint,
  status text not null default 'reserved' check (status in ('reserved', 'submitted', 'completed', 'failed')),
  output_url text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index runs_user_created on public.runs (user_id, created_at desc);

-- Every change to a balance: top-ups, runs, refunds, manual adjustments.
create table public.wallet_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('topup', 'run', 'adjust')),
  amount_paise bigint not null,
  balance_after_paise bigint not null,
  -- Payment id, run id, or admin note reference. Unique per top-up so a
  -- payment gateway retrying its webhook can't credit twice.
  ref text,
  note text,
  created_at timestamptz not null default now()
);
create index wallet_entries_user on public.wallet_entries (user_id, created_at desc);
create unique index wallet_entries_topup_ref on public.wallet_entries (ref) where kind = 'topup';

-- The one pricing rule, matching src/core/pricing.ts: dollars x rate x (1 + margin),
-- rounded up to whole rupees, in paise.
create or replace function public.price_paise(p_usd numeric)
returns bigint language sql stable set search_path = public as $$
  select case when p_usd is null or p_usd <= 0 then 0
    else (ceil(p_usd * s.fx_inr_per_usd * (1 + s.markup_pct / 100) - 0.000000001) * 100)::bigint end
  from public.settings s where s.id = 1;
$$;

-- New sign-ups get an empty wallet, unless sign-ups are closed.
create or replace function public.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not (select signups_open from public.settings where id = 1) then
    raise exception 'SIGNUPS_CLOSED' using hint = 'Sign-ups are closed right now.';
  end if;
  insert into public.profiles (id, email) values (new.id, new.email);
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.on_auth_user_created();

-- Add (or, negative, remove) money and record it. Locks the profile row.
create or replace function public.credit_wallet(p_user uuid, p_amount bigint, p_kind text, p_ref text, p_note text)
returns bigint language plpgsql security definer set search_path = public as $$
declare p public.profiles;
begin
  if p_kind not in ('topup', 'adjust') then raise exception 'BAD_KIND'; end if;
  if p_amount = 0 then raise exception 'BAD_AMOUNT'; end if;
  if p_kind = 'topup' and p_amount < 0 then raise exception 'BAD_AMOUNT'; end if;
  if p_kind = 'topup' and p_ref is not null and exists (select 1 from public.wallet_entries where kind = 'topup' and ref = p_ref) then
    -- Already credited (a retried webhook): do nothing, report the balance.
    return (select balance_paise from public.profiles where id = p_user);
  end if;
  select * into p from public.profiles where id = p_user for update;
  if not found then raise exception 'NO_PROFILE'; end if;
  if p.balance_paise + p_amount < p.held_paise then raise exception 'INSUFFICIENT_FUNDS'; end if;
  update public.profiles set balance_paise = balance_paise + p_amount where id = p_user;
  insert into public.wallet_entries (user_id, kind, amount_paise, balance_after_paise, ref, note)
    values (p_user, p_kind, p_amount, p.balance_paise + p_amount, p_ref, p_note);
  return p.balance_paise + p_amount;
end $$;

-- Hold `p_hold` (the worst-case price) for a new run if the person can afford it.
create or replace function public.reserve_run(p_user uuid, p_kind text, p_model text, p_hold bigint)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  p public.profiles;
  run_id uuid;
begin
  if p_hold <= 0 then raise exception 'BAD_AMOUNT'; end if;
  select * into p from public.profiles where id = p_user for update;
  if not found then raise exception 'NO_PROFILE'; end if;
  if p.balance_paise - p.held_paise < p_hold then raise exception 'INSUFFICIENT_FUNDS'; end if;
  update public.profiles set held_paise = held_paise + p_hold where id = p_user;
  insert into public.runs (user_id, kind, model, held_paise) values (p_user, p_kind, p_model, p_hold)
    returning id into run_id;
  return run_id;
end $$;

-- The provider accepted the job.
create or replace function public.attach_request(p_run uuid, p_request text)
returns void language sql security definer set search_path = public as $$
  update public.runs set request_id = p_request, status = 'submitted'
  where id = p_run and status = 'reserved';
$$;

-- Finish a run once: release the hold and charge the real price (from muapi's
-- real dollar cost, or the hold if it didn't say). Failed runs cost nothing.
-- The charge never takes the balance below zero. Safe to call twice.
create or replace function public.settle_run(p_run uuid, p_status text, p_cost_usd numeric, p_output text, p_error text)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  r public.runs;
  p public.profiles;
  charge bigint := 0;
begin
  if p_status not in ('completed', 'failed') then raise exception 'BAD_STATUS'; end if;
  select * into r from public.runs where id = p_run for update;
  if not found or r.status in ('completed', 'failed') then return coalesce(r.charged_paise, 0); end if;
  select * into p from public.profiles where id = r.user_id for update;
  if p_status = 'completed' then
    charge := case when p_cost_usd is null then r.held_paise else public.price_paise(p_cost_usd) end;
    charge := least(charge, p.balance_paise);
  end if;
  update public.profiles
    set held_paise = greatest(0, held_paise - r.held_paise),
        balance_paise = balance_paise - charge
    where id = r.user_id;
  update public.runs
    set status = p_status, cost_usd = p_cost_usd, charged_paise = charge, output_url = p_output,
        error = p_error, finished_at = now()
    where id = p_run;
  if charge > 0 then
    insert into public.wallet_entries (user_id, kind, amount_paise, balance_after_paise, ref, note)
      values (r.user_id, 'run', -charge, p.balance_paise - charge, p_run::text, r.model);
  end if;
  return charge;
end $$;

-- What one person sees: their wallet, the pricing, recent entries.
create or replace function public.get_me(p_user uuid)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'email', p.email,
    'is_admin', p.is_admin,
    'balance_paise', p.balance_paise,
    'held_paise', p.held_paise,
    'fx_inr_per_usd', s.fx_inr_per_usd,
    'markup_pct', s.markup_pct,
    'min_topup_paise', s.min_topup_paise,
    'max_topup_paise', s.max_topup_paise,
    'signups_open', s.signups_open,
    'entries', coalesce((select json_agg(e order by e.created_at desc) from (
        select kind, amount_paise, balance_after_paise, note, created_at
        from public.wallet_entries where user_id = p.id order by created_at desc limit 20) e), '[]'::json)
  )
  from public.profiles p, public.settings s
  where p.id = p_user and s.id = 1;
$$;

-- Lock everything down: no direct writes from browsers.
alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.runs enable row level security;
alter table public.wallet_entries enable row level security;

create policy "read own profile" on public.profiles for select to authenticated using (id = auth.uid());
create policy "read own runs" on public.runs for select to authenticated using (user_id = auth.uid());
create policy "read own entries" on public.wallet_entries for select to authenticated using (user_id = auth.uid());

revoke all on function public.credit_wallet(uuid, bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.reserve_run(uuid, text, text, bigint) from public, anon, authenticated;
revoke all on function public.attach_request(uuid, text) from public, anon, authenticated;
revoke all on function public.settle_run(uuid, text, numeric, text, text) from public, anon, authenticated;
revoke all on function public.get_me(uuid) from public, anon, authenticated;
grant execute on function public.credit_wallet(uuid, bigint, text, text, text) to service_role;
grant execute on function public.reserve_run(uuid, text, text, bigint) to service_role;
grant execute on function public.attach_request(uuid, text) to service_role;
grant execute on function public.settle_run(uuid, text, numeric, text, text) to service_role;
grant execute on function public.get_me(uuid) to service_role;
