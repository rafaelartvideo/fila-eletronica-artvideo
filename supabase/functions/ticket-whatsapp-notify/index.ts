import { createClient } from 'npm:@supabase/supabase-js@2.117.2';
import { canonicalMobile, classifyCrmResponse, sha256Hex, signEnvelope, trackingLink, validPublicBase } from './logic.ts';

// Notificação automática da senha pelo WhatsApp do Union World CRM (módulo Atendimentos).
// Só a equipe autenticada com a permissão de gerar senhas chama esta função. O navegador nunca recebe o
// segredo do CRM, o endereço da ponte nem o telefone gravado: o número viaja uma vez, nesta chamada.
// O link enviado é o mesmo do QR Code do comprovante: /acompanhar/<tracking_token> da própria senha.

const url = Deno.env.get('SUPABASE_URL')!;
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

const admin = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Uma notificação só vale para uma senha recém-emitida: impede usar a função como disparador de mensagens avulsas.
const MAX_TICKET_AGE_MS = 2 * 60 * 60 * 1000;
const STALE_SENDING_MS = 2 * 60 * 1000;

async function caller(req: Request) {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const result = await authClient.auth.getUser(token);
  const user = result.error ? null : result.data.user;
  return user && !user.is_anonymous ? user : null;
}

async function canIssue(userId: string) {
  const { data: queueUser, error } = await admin.from('queue_users').select('role_id,is_active').eq('user_id', userId).maybeSingle();
  if (error || !queueUser || queueUser.is_active === false) return false;
  const { data, error: permissionError } = await admin.from('queue_role_permissions').select('permission_key')
    .eq('role_id', queueUser.role_id).in('permission_key', ['system.admin', 'queue.issue']).limit(1);
  if (permissionError) throw permissionError;
  return Boolean(data?.length);
}

function formatTicketNumber(value: string) {
  const normalized = value.trim();
  return normalized.includes('-') ? normalized : normalized.replace(/^([A-Z]+)(\d+)$/i, '$1-$2');
}

async function callCrm(payload: Record<string, unknown>) {
  const target = Deno.env.get('CRM_NOTIFY_URL')?.trim() || '';
  const secret = Deno.env.get('CRM_NOTIFY_SECRET')?.trim() || '';
  let endpoint: URL;
  try { endpoint = new URL(target); } catch { return { configured: false as const }; }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || secret.length < 32) return { configured: false as const };
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const nonce = crypto.randomUUID();
  const signature = await signEnvelope(secret, timestamp, nonce, body);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 25_000);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Union-Timestamp': timestamp, 'X-Union-Nonce': nonce, 'X-Union-Signature': signature },
      body,
      signal: abort.signal,
    });
    return { configured: true as const, status: response.status, payload: await response.json().catch(() => ({})) };
  } catch {
    return { configured: true as const, status: null, payload: {} };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ success: false, error: 'Método não permitido.' }, 405);

  try {
    const current = await caller(req);
    if (!current) return json({ success: false, error: 'Sua sessão expirou. Entre novamente para continuar.', code: 'session_invalid' }, 401);
    if (!await canIssue(current.id)) return json({ success: false, error: 'Você não possui permissão para gerar senhas.' }, 403);

    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const ticketId = String(body?.ticket_id ?? '');
    const phone = canonicalMobile(String(body?.phone ?? ''));
    if (!uuidPattern.test(ticketId)) return json({ success: false, error: 'Senha inválida.' }, 400);
    if (!phone) return json({ success: false, error: 'Informe um celular brasileiro com DDD.', code: 'invalid_phone' }, 400);

    const organizationId = Deno.env.get('CRM_ORGANIZATION_ID')?.trim() || '';
    const publicBase = Deno.env.get('PUBLIC_APP_URL')?.trim() || '';
    if (!uuidPattern.test(organizationId) || !validPublicBase(publicBase)) {
      return json({ success: true, delivered: false, reason: 'not_configured' });
    }

    const { data: ticket, error: ticketError } = await admin.from('tickets')
      .select('id,ticket_number,tracking_token,customer_name,created_at,status').eq('id', ticketId).maybeSingle();
    if (ticketError) throw ticketError;
    if (!ticket || !ticket.tracking_token) return json({ success: false, error: 'Senha não encontrada.' }, 404);
    if (Date.now() - Date.parse(ticket.created_at) > MAX_TICKET_AGE_MS || ticket.status === 'cancelled') {
      return json({ success: false, error: 'Esta senha não aceita mais notificações.', code: 'ticket_expired' }, 409);
    }

    // Uma notificação por senha; o número só é aceito se for o mesmo da primeira solicitação.
    const phoneHash = await sha256Hex(phone);
    const now = new Date().toISOString();
    const { data: claimed, error: claimError } = await admin.from('ticket_whatsapp_notifications')
      .upsert({ ticket_id: ticket.id, event: 'ticket_issued', phone_sha256: phoneHash, status: 'sending', requested_by: current.id },
        { onConflict: 'ticket_id,event', ignoreDuplicates: true })
      .select('ticket_id').maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: previous, error: previousError } = await admin.from('ticket_whatsapp_notifications')
        .select('phone_sha256,status,reason,updated_at').eq('ticket_id', ticket.id).eq('event', 'ticket_issued').single();
      if (previousError || !previous) throw previousError ?? new Error('notification_missing');
      const stale = Date.now() - Date.parse(previous.updated_at) > STALE_SENDING_MS;
      // Só uma tentativa que comprovadamente não enviou nada (não entregue) aceita corrigir o número.
      if (previous.phone_sha256 !== phoneHash && previous.status !== 'not_delivered') {
        return json({ success: false, error: 'Esta senha já foi notificada para outro número.', code: 'phone_mismatch' }, 409);
      }
      if (previous.status === 'sent') return json({ success: true, delivered: true, duplicate: true });
      if (previous.status === 'pending') return json({ success: true, delivered: false, reason: previous.reason || 'pending_confirmation' });
      if (previous.status === 'sending' && !stale) return json({ success: true, delivered: false, reason: 'pending_confirmation' });
      // Nada saiu antes (não entregue ou envio parado): pode tentar de novo. O CRM ainda bloqueia duplicidade.
      const { data: reclaimed, error: reclaimError } = await admin.from('ticket_whatsapp_notifications')
        .update({ status: 'sending', reason: null, phone_sha256: phoneHash, requested_by: current.id, updated_at: now })
        .eq('ticket_id', ticket.id).eq('event', 'ticket_issued').eq('status', previous.status).select('ticket_id').maybeSingle();
      if (reclaimError) throw reclaimError;
      if (!reclaimed) return json({ success: true, delivered: false, reason: 'pending_confirmation' });
    }

    const crm = await callCrm({
      action: 'ticket_issued',
      organization_id: organizationId,
      idempotency_key: `ticket:${ticket.id}:issued`,
      phone,
      ticket_number: formatTicketNumber(String(ticket.ticket_number)),
      tracking_url: trackingLink(publicBase, String(ticket.tracking_token)),
      customer_name: ticket.customer_name ?? '',
    });
    const outcome = crm.configured
      ? classifyCrmResponse(crm.status, crm.payload)
      : { status: 'not_delivered' as const, reason: 'not_configured' };

    const { error: finishError } = await admin.from('ticket_whatsapp_notifications')
      .update({ status: outcome.status, reason: outcome.reason, updated_at: new Date().toISOString() })
      .eq('ticket_id', ticket.id).eq('event', 'ticket_issued');
    if (finishError) console.error('ticket-whatsapp-notify', 'record_update_failed');

    return json({ success: true, delivered: outcome.status === 'sent', ...(outcome.reason ? { reason: outcome.reason } : {}) });
  } catch (error) {
    console.error('ticket-whatsapp-notify', error instanceof Error ? error.name : 'unknown');
    return json({ success: false, error: 'Não foi possível enviar a notificação agora.' }, 500);
  }
});
