import { useEffect, useRef, useState } from 'react';
import { MessageCircle, RotateCcw } from 'lucide-react';
import { Button, Notice } from '../../components/ui';
import type { QueueTicket } from '../../domain/queue';
import { ticketWhatsAppUrl } from '../../domain/whatsapp';
import { notifyTicketWhatsApp } from '../../lib/supabase/queue-api';

type DeliveryState =
  | { phase: 'idle' }
  | { phase: 'sending' }
  | { phase: 'sent' }
  | { phase: 'unavailable' }
  | { phase: 'not_registered' }
  | { phase: 'unconfirmed' };

// Falta de confirmação (rede, tempo esgotado, erro do CRM ou envio já em andamento): a mensagem pode ter saído.
const UNCONFIRMED = new Set(['pending_confirmation', 'crm_unreachable', 'crm_error']);

export function stateForReason(delivered: boolean, reason: string | null): DeliveryState {
  if (delivered) return { phase: 'sent' };
  if (reason === 'not_registered') return { phase: 'not_registered' };
  if (reason && UNCONFIRMED.has(reason)) return { phase: 'unconfirmed' };
  // Integração inativa, canal desconectado ou ponte fora do ar: nada saiu e o envio manual continua disponível.
  return { phase: 'unavailable' };
}

/**
 * Envia a senha pelo WhatsApp do módulo Atendimentos (CRM) assim que ela é emitida, no mesmo momento em que
 * antes aparecia o botão manual. Se a integração estiver indisponível, o botão "Enviar pelo WhatsApp" continua.
 * Cada senha dispara no máximo uma notificação; o servidor também impede duplicidade.
 */
export function TicketWhatsAppDelivery({ ticket, phone }: { ticket: QueueTicket; phone: string }) {
  const manualUrl = phone ? ticketWhatsAppUrl(phone, ticket) : null;
  const [state, setState] = useState<DeliveryState>({ phase: 'idle' });
  const startedFor = useRef<string | null>(null);

  async function send() {
    setState({ phase: 'sending' });
    try {
      const result = await notifyTicketWhatsApp({ ticketId: ticket.id, phone });
      setState(stateForReason(result.delivered, result.reason));
    } catch {
      setState({ phase: 'unconfirmed' });
    }
  }

  useEffect(() => {
    if (!manualUrl || startedFor.current === ticket.id) return;
    startedFor.current = ticket.id;
    void send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticket.id, manualUrl]);

  if (phone && !manualUrl) return <Notice tone="warning" className="phone-error">Número inválido. Use DDD + número brasileiro para enviar pelo WhatsApp.</Notice>;
  if (!manualUrl) return null;

  const manualButton = <a className="ui-button ui-button--success ui-button--md whatsapp-button" href={manualUrl} target="_blank" rel="noopener noreferrer"><MessageCircle size={18} /> <span className="ui-button__label">Enviar pelo WhatsApp</span></a>;

  if (state.phase === 'idle' || state.phase === 'sending') return <Notice tone="info" className="whatsapp-delivery">Enviando a senha pelo WhatsApp…</Notice>;
  if (state.phase === 'sent') return <Notice tone="success" className="whatsapp-delivery">Senha enviada pelo WhatsApp da loja, com o link para acompanhar a fila.</Notice>;
  if (state.phase === 'not_registered') return <Notice tone="warning" className="whatsapp-delivery">Este número não está no WhatsApp. Confira o DDD e o número.</Notice>;
  if (state.phase === 'unconfirmed') {
    return <>
      <Notice tone="warning" className="whatsapp-delivery">Não foi possível confirmar o envio automático. Confira antes de enviar de novo para não duplicar a mensagem.</Notice>
      {manualButton}
    </>;
  }
  return <>
    <Button variant="secondary" size="sm" onClick={() => void send()} startIcon={<RotateCcw size={15} />}>Tentar envio automático</Button>
    {manualButton}
  </>;
}
