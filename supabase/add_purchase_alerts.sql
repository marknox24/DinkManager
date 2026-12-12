-- Email the site owner when a plan purchase is submitted. The database calls
-- the notify-purchase edge function with the new request's id; pg_net sends it
-- after the insert commits, so it never slows or blocks a purchase.
alter table subscription_requests add column if not exists admin_notified_at timestamptz;

create extension if not exists pg_net;

create or replace function notify_plan_purchase()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.admin_notified_at := null;
  -- The admin's own quick upgrade is not a purchase to be told about.
  if new.screenshot_path = 'admin-manual-upgrade' then
    return new;
  end if;
  begin
    perform net.http_post(
      url := 'https://dypycavkxxamhamhauca.supabase.co/functions/v1/notify-purchase',
      body := jsonb_build_object('requestId', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb
    );
  exception when others then
    raise warning 'notify_plan_purchase could not queue the alert: %', sqlerrm;
  end;
  return new;
end;
$$;

drop trigger if exists on_plan_purchase_notify on subscription_requests;
create trigger on_plan_purchase_notify
  before insert on subscription_requests
  for each row execute function notify_plan_purchase();
