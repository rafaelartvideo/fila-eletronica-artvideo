import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { notifyTicketWhatsApp } = vi.hoisted(() => ({ notifyTicketWhatsApp: vi.fn() }));
vi.mock('../../lib/supabase/queue-api', () => ({ notifyTicketWhatsApp }));
import type { QueueTicket } from '../../domain/queue';
import { stateForReason, TicketWhatsAppDelivery } from './TicketWhatsAppDelivery';

const ticket = { id: 'ticket-1', ticketNumber: 'C-008', serviceTypeName: 'Conserto', trackingToken: '11111111-1111-4111-8111-111111111111', osAccessCode: null } as unknown as QueueTicket;

describe('ticket WhatsApp delivery', () => {
  beforeEach(() => { notifyTicketWhatsApp.mockReset(); });

  it('maps every CRM answer to the right screen state', () => {
    expect(stateForReason(true, null).phase).toBe('sent');
    expect(stateForReason(false, 'not_registered').phase).toBe('not_registered');
    for (const reason of ['pending_confirmation', 'crm_unreachable', 'crm_error']) expect(stateForReason(false, reason).phase).toBe('unconfirmed');
    for (const reason of ['not_configured', 'integration_disabled', 'channel_unavailable', 'bridge_unavailable', 'verification_unavailable', null]) {
      expect(stateForReason(false, reason).phase).toBe('unavailable');
    }
  });

  it('notifies once per ticket and confirms the delivery', async () => {
    notifyTicketWhatsApp.mockResolvedValue({ delivered: true, reason: null, duplicate: false });
    const { rerender } = render(<TicketWhatsAppDelivery ticket={ticket} phone="(11) 91234-5678" />);
    expect(await screen.findByText(/Senha enviada pelo WhatsApp da loja/i)).toBeInTheDocument();
    rerender(<TicketWhatsAppDelivery ticket={ticket} phone="(11) 91234-5678" />);
    expect(notifyTicketWhatsApp).toHaveBeenCalledTimes(1);
    expect(notifyTicketWhatsApp).toHaveBeenCalledWith({ ticketId: 'ticket-1', phone: '(11) 91234-5678' });
  });

  it('keeps the manual link (with the individual tracking link) when the integration is unavailable', async () => {
    notifyTicketWhatsApp.mockResolvedValue({ delivered: false, reason: 'channel_unavailable', duplicate: false });
    render(<TicketWhatsAppDelivery ticket={ticket} phone="11912345678" />);
    const link = await screen.findByRole('link', { name: /Enviar pelo WhatsApp/i });
    expect(decodeURIComponent((link as HTMLAnchorElement).href)).toContain(`/acompanhar/${ticket.trackingToken}`);
    notifyTicketWhatsApp.mockResolvedValue({ delivered: true, reason: null, duplicate: false });
    fireEvent.click(screen.getByRole('button', { name: /Tentar envio automático/i }));
    expect(await screen.findByText(/Senha enviada pelo WhatsApp da loja/i)).toBeInTheDocument();
  });

  it('warns instead of pushing a second message when the delivery cannot be confirmed', async () => {
    notifyTicketWhatsApp.mockRejectedValue(new Error('rede'));
    render(<TicketWhatsAppDelivery ticket={ticket} phone="11912345678" />);
    expect(await screen.findByText(/Confira antes de enviar de novo/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tentar envio automático/i })).not.toBeInTheDocument();
  });

  it('tells the operator when the number is not on WhatsApp and offers no manual link', async () => {
    notifyTicketWhatsApp.mockResolvedValue({ delivered: false, reason: 'not_registered', duplicate: false });
    render(<TicketWhatsAppDelivery ticket={ticket} phone="11912345678" />);
    expect(await screen.findByText(/não está no WhatsApp/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Enviar pelo WhatsApp/i })).not.toBeInTheDocument();
  });

  it('does nothing without a phone and flags an invalid number without calling the CRM', async () => {
    const { container, rerender } = render(<TicketWhatsAppDelivery ticket={ticket} phone="" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<TicketWhatsAppDelivery ticket={ticket} phone="123" />);
    expect(await screen.findByText(/Número inválido/i)).toBeInTheDocument();
    await waitFor(() => expect(notifyTicketWhatsApp).not.toHaveBeenCalled());
  });
});
