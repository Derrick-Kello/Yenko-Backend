-- How many times the owner has regenerated a booking's ticket from the dashboard.
-- The backend allows at most 2 (POST /api/payment/ticket/:reference/regenerate).
-- Run once in the Supabase SQL editor. Safe to re-run.
alter table bookings add column if not exists ticket_regenerations integer not null default 0;
