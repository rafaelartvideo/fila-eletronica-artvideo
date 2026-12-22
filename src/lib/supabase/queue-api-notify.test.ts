import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke, getUser } = vi.hoisted(() => ({ invoke: vi.fn(), getUser: vi.fn() }));
vi.mock('./client', () => ({ supabase: {}, requireSupabase: () => ({ functions: { invoke }, auth: { getUser, signOut: vi.fn() } }) }));

import { notifyTicketWhatsApp } from './queue-api';

describe('notifyTicketWhatsApp', () => {
  beforeEach(() => {
    invoke.mockReset();
    getUser.mockReset().mockResolvedValue({ data: { user: { id: 'staff-1' } }, error: null });
  });

  it('sends only the ticket id and the typed phone to the server function', async () => {
    invoke.mockResolvedValue({ data: { success: true, delivered: true }, error: null });
    await expect(notifyTicketWhatsApp({ ticketId: 't1', phone: '(11) 91234-5678' })).resolves.toEqual({ delivered: true, reason: null, duplicate: false });
    expect(invoke).toHaveBeenCalledWith('ticket-whatsapp-notify', { body: { ticket_id: 't1', phone: '(11) 91234-5678' } });
  });

  it('reports why nothing was delivered so the screen can offer the manual link', async () => {
    invoke.mockResolvedValue({ data: { success: true, delivered: false, reason: 'channel_unavailable' }, error: null });
    await expect(notifyTicketWhatsApp({ ticketId: 't1', phone: '11912345678' })).resolves.toEqual({ delivered: false, reason: 'channel_unavailable', duplicate: false });
  });

  it('treats a duplicate request as already delivered', async () => {
    invoke.mockResolvedValue({ data: { success: true, delivered: true, duplicate: true }, error: null });
    await expect(notifyTicketWhatsApp({ ticketId: 't1', phone: '11912345678' })).resolves.toMatchObject({ delivered: true, duplicate: true });
  });

  it('fails without a session and never calls the function', async () => {
    getUser.mockResolvedValue({ data: { user: null }, error: { message: 'expired' } });
    await expect(notifyTicketWhatsApp({ ticketId: 't1', phone: '11912345678' })).rejects.toThrow('Sua sessão expirou');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('surfaces a server failure as an error (the screen then asks for confirmation instead of resending)', async () => {
    invoke.mockResolvedValue({ data: null, error: new Error('boom') });
    await expect(notifyTicketWhatsApp({ ticketId: 't1', phone: '11912345678' })).rejects.toThrow();
  });
});
