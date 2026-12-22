import { describe, expect, it } from 'vitest';
import { ticketWhatsAppUrl } from './whatsapp';

describe('ticket WhatsApp link', () => {
  const ticket = { ticketNumber: 'C008', serviceTypeName: 'Conserto', osAccessCode: '5831' };
  it('accepts a Brazilian mobile number and includes the issued ticket', () => {
    const url = new URL(ticketWhatsAppUrl('(11) 91234-5678', ticket)!);
    expect(url.pathname).toBe('/5511912345678');
    expect(url.searchParams.get('text')).toContain('C008');
    expect(url.searchParams.get('text')).toContain('Conserto');
    expect(url.searchParams.get('text')).toContain('5831');
  });
  it('does not make a link for an invalid phone', () => {
    expect(ticketWhatsAppUrl('123', ticket)).toBeNull();
  });
});

describe('ticket WhatsApp link tracking URL', () => {
  const token = '11111111-1111-4111-8111-111111111111';
  it('sends the same individual link the receipt QR Code uses', () => {
    const text = new URL(ticketWhatsAppUrl('11912345678', { ticketNumber: 'C-008', serviceTypeName: 'Conserto', trackingToken: token })!).searchParams.get('text')!;
    expect(text).toContain(`${window.location.origin}/acompanhar/${token}`);
    expect(text).toContain('Acompanhe sua posição na fila');
  });
  it('keeps the previous wording when the ticket has no tracking token', () => {
    const text = new URL(ticketWhatsAppUrl('11912345678', { ticketNumber: 'C-008', serviceTypeName: 'Conserto' })!).searchParams.get('text')!;
    expect(text).toContain('Acompanhe a chamada no painel de atendimento.');
  });
});
