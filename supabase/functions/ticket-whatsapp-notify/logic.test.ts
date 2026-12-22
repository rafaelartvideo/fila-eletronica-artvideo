import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { canonicalMobile, classifyCrmResponse, signEnvelope, trackingLink, validPublicBase } from './logic';

const source = readFileSync('supabase/functions/ticket-whatsapp-notify/index.ts', 'utf8');
const migration = readFileSync('supabase/migrations/20261222120000_ticket_whatsapp_notifications.sql', 'utf8');
const config = readFileSync('supabase/config.toml', 'utf8');

describe('notification phone', () => {
  it('normalizes with and without country code and ninth digit', () => {
    expect(canonicalMobile('(11) 91234-5678')).toBe('5511912345678');
    expect(canonicalMobile('+55 11 91234-5678')).toBe('5511912345678');
    expect(canonicalMobile('11 8123-4567')).toBe('5511981234567');
    expect(canonicalMobile('(11) 3812-3456')).toBeNull();
    expect(canonicalMobile('123')).toBeNull();
    expect(canonicalMobile('+1 415 555 2671')).toBeNull();
  });
});

describe('individual tracking link', () => {
  const token = '11111111-1111-4111-8111-111111111111';
  it('uses the production base and the same /acompanhar/<token> path as the QR Code', () => {
    expect(trackingLink(undefined, token)).toBe(`https://fila.unionworld.com.br/acompanhar/${token}`);
    expect(trackingLink('https://fila.unionworld.com.br/', token)).toBe(`https://fila.unionworld.com.br/acompanhar/${token}`);
  });
  it('accepts only a clean HTTPS origin as the public base', () => {
    expect(validPublicBase('https://fila.unionworld.com.br')).toBe(true);
    for (const bad of ['http://fila.unionworld.com.br', 'https://u:p@fila.unionworld.com.br', 'https://fila.unionworld.com.br:444', 'https://fila.unionworld.com.br/x', 'https://fila.unionworld.com.br/?a=1', 'nope']) {
      expect(validPublicBase(bad)).toBe(false);
    }
  });
});

describe('CRM answers', () => {
  it('only a confirmed delivery counts as sent; doubtful answers are never retried automatically', () => {
    expect(classifyCrmResponse(200, { ok: true, delivered: true })).toEqual({ status: 'sent', reason: null });
    expect(classifyCrmResponse(200, { ok: true, delivered: false, reason: 'channel_unavailable' })).toEqual({ status: 'not_delivered', reason: 'channel_unavailable' });
    expect(classifyCrmResponse(200, { ok: true, delivered: false, reason: 'not_registered' })).toEqual({ status: 'not_delivered', reason: 'not_registered' });
    expect(classifyCrmResponse(200, { ok: true, delivered: false, reason: 'pending_confirmation' })).toEqual({ status: 'pending', reason: 'pending_confirmation' });
    expect(classifyCrmResponse(null, {})).toEqual({ status: 'pending', reason: 'crm_unreachable' });
    expect(classifyCrmResponse(502, {})).toEqual({ status: 'pending', reason: 'crm_error' });
    expect(classifyCrmResponse(200, { ok: false })).toEqual({ status: 'pending', reason: 'crm_error' });
    expect(classifyCrmResponse(401, {})).toEqual({ status: 'not_delivered', reason: 'crm_unauthorized' });
    expect(classifyCrmResponse(400, { error: 'invalid_phone' })).toEqual({ status: 'not_delivered', reason: 'invalid_phone' });
    expect(classifyCrmResponse(200, { ok: true, delivered: false, reason: '<script>' }).reason).toBe('delivery_failed');
  });
});

describe('envelope signature', () => {
  it('is deterministic HMAC-SHA256 over timestamp.nonce.body', async () => {
    const a = await signEnvelope('s'.repeat(40), '1', 'n', '{}');
    expect(a).toMatch(/^[a-f0-9]{64}$/);
    expect(await signEnvelope('s'.repeat(40), '1', 'n', '{}')).toBe(a);
    expect(await signEnvelope('s'.repeat(40), '1', 'n', '{ }')).not.toBe(a);
  });
});

describe('edge function contract', () => {
  it('requires a staff session with ticket-issuing permission and never an anonymous kiosk user', () => {
    expect(config).toMatch(/\[functions\.ticket-whatsapp-notify\]\s+verify_jwt = true/);
    expect(source).toContain('user.is_anonymous');
    expect(source).toContain("['system.admin', 'queue.issue']");
  });
  it('builds the link on the server from the ticket token and never trusts a client-supplied URL, name or ticket number', () => {
    expect(source).toContain('trackingLink(publicBase, String(ticket.tracking_token))');
    expect(source).not.toMatch(/body\??\.(tracking|url|ticket_number|customer_name)/);
  });
  it('keeps the secret server-side and sends one idempotent request per ticket', () => {
    expect(source).toContain("Deno.env.get('CRM_NOTIFY_SECRET')");
    expect(source).toContain('idempotency_key: `ticket:${ticket.id}:issued`');
    expect(source).toContain("onConflict: 'ticket_id,event'");
    expect(source).not.toMatch(/console\.(log|error)\([^)]*(phone|secret|token)/i);
  });
  it('stores only a phone hash, in a table with no browser access', () => {
    expect(migration).toContain('phone_sha256');
    expect(migration).not.toMatch(/\bphone text\b/);
    expect(migration).toContain('enable row level security');
    expect(migration).toMatch(/revoke all on table public\.ticket_whatsapp_notifications from public, anon, authenticated/);
    expect(migration).not.toMatch(/create policy/i);
    expect(migration).not.toMatch(/\bdrop\b|\bdelete from\b|\btruncate\b/i);
  });
});
