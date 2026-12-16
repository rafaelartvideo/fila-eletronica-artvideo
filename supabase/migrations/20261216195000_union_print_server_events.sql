begin;
-- Existing clients continue using the legacy RPCs until the local cutover.
alter table private.print_agents add column if not exists realtime_user_id uuid references auth.users(id) on delete set null;
create or replace function private.clear_print_agent_binding() returns trigger language plpgsql set search_path='' as $$
begin if new.agent_token is distinct from old.agent_token or not new.is_active then new.realtime_user_id:=null; end if; return new; end;
$$;
create trigger clear_print_agent_binding before update of agent_token,is_active on private.print_agents for each row execute function private.clear_print_agent_binding();

create or replace function public.bind_union_fila_print_server(p_agent_slug text,p_agent_token text)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
 if auth.uid() is null or coalesce(auth.jwt()->>'is_anonymous','false')='true' then raise exception 'Dedicated authenticated print server required'; end if;
 update private.print_agents a set realtime_user_id=auth.uid(),last_seen_at=clock_timestamp()
 where a.slug=p_agent_slug and a.agent_token=p_agent_token and a.is_active and (a.realtime_user_id is null or a.realtime_user_id=auth.uid()) returning a.id into v_id;
 if v_id is null then raise exception 'Invalid or already bound print server'; end if;
 return v_id;
end; $$;
create or replace function private.can_receive_union_fila_print_wake(p_topic text)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from private.print_agents a where a.realtime_user_id=auth.uid() and a.is_active and p_topic='union-print-fila:'||a.id::text)
$$;
revoke all on function private.can_receive_union_fila_print_wake(text) from public,anon,authenticated;
grant execute on function private.can_receive_union_fila_print_wake(text) to authenticated;
create policy union_fila_print_receive on realtime.messages for select to authenticated using (
 extension='broadcast' and private.can_receive_union_fila_print_wake(realtime.topic())
);
create or replace function private.wake_union_fila_print_server() returns trigger language plpgsql security definer set search_path='' as $$
begin
 -- Never put ticket numbers, access codes, tokens or any job payload into Realtime.
 begin perform realtime.send('{}'::jsonb,'wake','union-print-fila:'||new.agent_id::text,true);
 exception when others then raise warning 'Print wake unavailable; durable job retained'; end;
 return new;
end; $$;
revoke all on function private.wake_union_fila_print_server() from public,anon,authenticated;
create trigger wake_union_fila_print_server after insert on private.print_jobs for each row execute function private.wake_union_fila_print_server();

create or replace function public.claim_union_fila_print_job(p_agent_slug text,p_agent_token text)
returns table(job_id uuid,ticket_number text,service_type_name text,issued_at timestamptz,os_access_code text)
language plpgsql security definer set search_path='' as $$
declare a private.print_agents%rowtype; j private.print_jobs%rowtype;
begin
 select * into a from private.print_agents pa where pa.slug=p_agent_slug and pa.agent_token=p_agent_token and pa.realtime_user_id=auth.uid() and pa.is_active;
 if not found then raise exception 'Invalid print server credentials'; end if;
 update private.print_agents pa set last_seen_at=clock_timestamp() where pa.id=a.id and (pa.last_seen_at is null or pa.last_seen_at<clock_timestamp()-interval '4 minutes');
 -- An interrupted spool submission may have printed. Never automatically reprint it.
 update private.print_jobs pj set status='error',completed_at=clock_timestamp(),error_message='Envio interrompido; confira a impressora antes de reimprimir.'
 where pj.agent_id=a.id and pj.status='processing' and pj.claimed_at<clock_timestamp()-interval '5 minutes';
 select * into j from private.print_jobs pj where pj.agent_id=a.id and pj.status='pending' order by pj.created_at,pj.id for update skip locked limit 1;
 if not found then return; end if;
 update private.print_jobs pj set status='processing',attempts=pj.attempts+1,claimed_at=clock_timestamp(),error_message=null where pj.id=j.id;
 return query select j.id,j.ticket_number,j.service_type_name,j.issued_at,j.os_access_code;
end; $$;
create or replace function public.complete_union_fila_print_job(p_agent_slug text,p_agent_token text,p_job_id uuid,p_success boolean,p_error_message text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if not exists(select 1 from private.print_agents a where a.slug=p_agent_slug and a.agent_token=p_agent_token and a.realtime_user_id=auth.uid() and a.is_active) then raise exception 'Invalid print server credentials'; end if;
 return public.complete_print_job(p_agent_slug,p_agent_token,p_job_id,p_success,p_error_message);
end; $$;
revoke all on function public.bind_union_fila_print_server(text,text),public.claim_union_fila_print_job(text,text),public.complete_union_fila_print_job(text,text,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.bind_union_fila_print_server(text,text),public.claim_union_fila_print_job(text,text),public.complete_union_fila_print_job(text,text,uuid,boolean,text) to authenticated;
create or replace function public.claim_next_print_job(
  p_agent_slug text,
  p_agent_token text
)
returns table (
  job_id uuid,
  ticket_number text,
  service_type_name text,
  issued_at timestamptz,
  os_access_code text
)
language plpgsql
security definer
set search_path = ''
as $
declare
  v_agent record;
  v_job record;
begin
  select *
    into v_agent
  from private.print_agents as agent
  where agent.slug = p_agent_slug
    and agent.agent_token = p_agent_token
    and agent.is_active;

  if not found then
    raise exception using errcode = 'P0001', message = 'Invalid print agent credentials';
  end if;

  -- An already paired universal agent is the sole consumer.
  if v_agent.realtime_user_id is not null then return; end if;

  update private.print_agents
    set last_seen_at = pg_catalog.clock_timestamp()
    where id = v_agent.id;

  update private.print_jobs
    set status = 'pending',
        claimed_at = null,
        error_message = 'Recovered after agent timeout'
    where agent_id = v_agent.id
      and status = 'processing'
      and claimed_at < pg_catalog.clock_timestamp() - interval '2 minutes'
      and attempts < 3;

  update private.print_jobs
    set status = 'error',
        completed_at = pg_catalog.clock_timestamp(),
        error_message = 'Print agent stopped while processing'
    where agent_id = v_agent.id
      and status = 'processing'
      and claimed_at < pg_catalog.clock_timestamp() - interval '2 minutes'
      and attempts >= 3;

  select *
    into v_job
  from private.print_jobs as job
  where job.agent_id = v_agent.id
    and job.status = 'pending'
  order by job.created_at
  for update skip locked
  limit 1;

  if not found then return; end if;

  update private.print_jobs
    set status = 'processing',
        attempts = attempts + 1,
        claimed_at = pg_catalog.clock_timestamp(),
        error_message = null
    where id = v_job.id
  returning * into v_job;

  return query
    select
      v_job.id,
      v_job.ticket_number,
      v_job.service_type_name,
      v_job.issued_at,
      v_job.os_access_code;
end
$;

notify pgrst,'reload schema';
commit;
