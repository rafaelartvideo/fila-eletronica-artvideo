-- Controle das notificações de senha enviadas pelo WhatsApp do Union World CRM.
--
-- Uma linha por senha e por evento: garante que a mesma senha não gere duas mensagens e impede trocar o
-- destinatário depois do primeiro envio. O telefone NÃO é gravado (a tela de emissão continua sem guardá-lo);
-- só o hash SHA-256 serve para detectar uma tentativa com outro número.
-- Migration não destrutiva: apenas cria uma tabela nova, acessível somente pelo service_role.

create table if not exists public.ticket_whatsapp_notifications (
  ticket_id uuid not null references public.tickets (id) on delete cascade,
  event text not null check (event in ('ticket_issued')),
  phone_sha256 text not null check (phone_sha256 ~ '^[a-f0-9]{64}$'),
  status text not null default 'sending' check (status in ('sending', 'sent', 'not_delivered', 'pending')),
  reason text check (reason is null or reason ~ '^[a-z0-9_]{3,80}$'),
  requested_by uuid,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  primary key (ticket_id, event)
);

alter table public.ticket_whatsapp_notifications enable row level security;

-- Sem política: nenhum navegador lê ou grava aqui. Só a Edge Function ticket-whatsapp-notify, com a chave de serviço.
revoke all on table public.ticket_whatsapp_notifications from public, anon, authenticated;
grant select, insert, update on table public.ticket_whatsapp_notifications to service_role;

comment on table public.ticket_whatsapp_notifications is
  'Uma notificação de senha por WhatsApp por senha e evento. Guarda só o hash do telefone, nunca o número.';
