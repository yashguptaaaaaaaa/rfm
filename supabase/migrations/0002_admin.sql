-- re-frame: host admin. Read-only overview, pricing settings, manual balance changes.
-- Like the money functions, these run only with the service role, and the server
-- checks the caller is an admin before calling them.

-- Everything the admin page shows, in one call.
create or replace function public.admin_overview(p_rows int default 50)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'settings', (select json_build_object(
        'fx_inr_per_usd', s.fx_inr_per_usd, 'markup_pct', s.markup_pct,
        'min_topup_paise', s.min_topup_paise, 'max_topup_paise', s.max_topup_paise,
        'signups_open', s.signups_open, 'updated_at', s.updated_at)
      from public.settings s where s.id = 1),
    'totals', (select json_build_object(
        'people', (select count(*) from public.profiles),
        -- What users hold right now: money the muapi float must be able to cover.
        'balances_paise', (select coalesce(sum(balance_paise), 0) from public.profiles),
        'held_paise', (select coalesce(sum(held_paise), 0) from public.profiles),
        'topped_up_paise', (select coalesce(sum(amount_paise), 0) from public.wallet_entries where kind = 'topup'),
        'charged_paise', (select coalesce(-sum(amount_paise), 0) from public.wallet_entries where kind = 'run'),
        'model_cost_usd', (select coalesce(sum(cost_usd), 0) from public.runs where status = 'completed'),
        'runs', (select count(*) from public.runs),
        'runs_24h', (select count(*) from public.runs where created_at > now() - interval '24 hours'))),
    'people', coalesce((select json_agg(x order by x.balance_paise desc, x.created_at) from (
        select p.id, p.email, p.balance_paise, p.held_paise, p.is_admin, p.created_at,
          (select count(*) from public.runs r where r.user_id = p.id) as runs,
          (select coalesce(-sum(e.amount_paise), 0) from public.wallet_entries e where e.user_id = p.id and e.kind = 'run') as spent_paise,
          (select max(r.created_at) from public.runs r where r.user_id = p.id) as last_run_at
        from public.profiles p) x), '[]'::json),
    'recent_runs', coalesce((select json_agg(y order by y.created_at desc) from (
        select r.id, p.email, r.kind, r.model, r.status, r.held_paise, r.charged_paise, r.cost_usd, r.error,
          r.created_at, r.finished_at
        from public.runs r join public.profiles p on p.id = r.user_id
        order by r.created_at desc
        limit greatest(1, least(p_rows, 500))) y), '[]'::json),
    'recent_entries', coalesce((select json_agg(z order by z.created_at desc) from (
        select e.id, p.email, e.kind, e.amount_paise, e.balance_after_paise, e.ref, e.note, e.created_at
        from public.wallet_entries e join public.profiles p on p.id = e.user_id
        where e.kind <> 'run'
        order by e.created_at desc
        limit greatest(1, least(p_rows, 500))) z), '[]'::json)
  );
$$;

-- Change settings; nulls leave a value as it is.
create or replace function public.admin_update_settings(
  p_fx numeric, p_markup numeric, p_min_topup bigint, p_max_topup bigint, p_signups boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_fx is not null and (p_fx <= 0 or p_fx > 1000) then raise exception 'BAD_AMOUNT'; end if;
  if p_markup is not null and (p_markup < 0 or p_markup > 500) then raise exception 'BAD_AMOUNT'; end if;
  if p_min_topup is not null and p_min_topup < 100 then raise exception 'BAD_AMOUNT'; end if;
  if p_max_topup is not null and p_max_topup > 100000000 then raise exception 'BAD_AMOUNT'; end if;
  update public.settings set
    fx_inr_per_usd = coalesce(p_fx, fx_inr_per_usd),
    markup_pct = coalesce(p_markup, markup_pct),
    min_topup_paise = coalesce(p_min_topup, min_topup_paise),
    max_topup_paise = coalesce(p_max_topup, max_topup_paise),
    signups_open = coalesce(p_signups, signups_open),
    updated_at = now()
  where id = 1;
  if (select min_topup_paise > max_topup_paise from public.settings where id = 1) then
    raise exception 'BAD_AMOUNT';
  end if;
end $$;

revoke all on function public.admin_overview(int) from public, anon, authenticated;
revoke all on function public.admin_update_settings(numeric, numeric, bigint, bigint, boolean) from public, anon, authenticated;
revoke all on function public.price_paise(numeric) from public, anon, authenticated;
grant execute on function public.admin_overview(int) to service_role;
grant execute on function public.admin_update_settings(numeric, numeric, bigint, bigint, boolean) to service_role;
grant execute on function public.price_paise(numeric) to service_role;
