-- ============================================================
-- UniGo agents: people who sell seats with a referral code and earn commission.
-- Run once in the Supabase SQL editor. Safe to re-run.
--
-- How it works
--   * An admin adds an agent in the dashboard (Agents page) and shares their
--     link: https://unigotransport.com/?agent=CODE
--   * The site pre-fills the code at checkout; the backend checks it against
--     this table and saves agent_id + referral_code on the booking.
--   * When the booking is paid, the backend freezes the agent's commission on
--     the booking (agent_commission), so later rate changes never rewrite history.
--   * The dashboard marks commissions paid (agent_commission_status = 'settled').
-- ============================================================

create table if not exists agents (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9_-]{2,32}$'),
  name text not null,
  phone text,
  -- 'fixed' = GH₵ per seat sold, 'percentage' = % of the amount paid
  commission_type text not null default 'fixed' check (commission_type in ('fixed', 'percentage')),
  commission_value numeric not null default 0 check (commission_value >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table bookings add column if not exists referral_code text;
alter table bookings add column if not exists agent_id uuid references agents(id);
alter table bookings add column if not exists agent_commission numeric;
alter table bookings add column if not exists agent_commission_status text; -- 'unpaid' | 'settled'

create index if not exists bookings_agent_id_idx on bookings (agent_id) where agent_id is not null;

-- Admin-only access. The public site never reads this table directly: it asks
-- the backend (service role) to check a code, so phone numbers and rates stay
-- private. Same posture as promo_codes / partners.
alter table agents enable row level security;

drop policy if exists "Auth read agents" on agents;
drop policy if exists "Auth insert agents" on agents;
drop policy if exists "Auth update agents" on agents;

create policy "Auth read agents" on agents
  for select using (auth.role() = 'authenticated');
create policy "Auth insert agents" on agents
  for insert with check (auth.role() = 'authenticated');
create policy "Auth update agents" on agents
  for update using (auth.role() = 'authenticated');

-- No delete policy on purpose: bookings.agent_id references this table.
-- Deactivate an agent instead (the dashboard toggle does this).
