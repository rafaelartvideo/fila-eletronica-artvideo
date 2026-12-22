import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallAnnouncement } from './CallAnnouncement';
import type { DisplayCall } from '../../domain/queue';

class FakeUtterance {
  lang = '';
  rate = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

const speak = vi.fn<(speech: FakeUtterance) => void>();
const cancel = vi.fn();
const ticket = (id = '1', calledAt = new Date().toISOString()): DisplayCall => ({
  id, calledAt, ticketNumber: 'A001', serviceTypeName: 'Atendimento', counterLabel: 'Balcão 1',
});

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('speechSynthesis', { speak, cancel });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('display call voice', () => {
  it('announces new calls by default without a click and does not repeat on render', () => {
    const current = ticket();
    const { rerender } = render(<CallAnnouncement call={null} />);
    expect(screen.getByText('Voz ativada')).toBeInTheDocument();
    rerender(<CallAnnouncement call={current} />);
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak.mock.calls[0][0].text).toContain('Senha A001');
    expect(speak.mock.calls[0][0].lang).toBe('pt-BR');
    rerender(<CallAnnouncement call={{ ...current }} />);
    expect(speak).toHaveBeenCalledTimes(1);
    rerender(<CallAnnouncement call={ticket('2')} />);
    expect(speak).toHaveBeenCalledTimes(2);
  });

  it('does not speak a historic ticket on startup', () => {
    const historic = ticket('old', new Date(Date.now() - 60_000).toISOString());
    const { rerender } = render(<CallAnnouncement call={historic} />);
    rerender(<CallAnnouncement call={{ ...historic }} />);
    expect(speak).not.toHaveBeenCalled();
    rerender(<CallAnnouncement call={ticket()} />);
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it('persists mute and restores the preference when reopening', () => {
    const { unmount } = render(<CallAnnouncement call={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Desativar voz' }));
    unmount();
    render(<CallAnnouncement call={ticket()} />);
    expect(speak).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Ativar voz' }));
    expect(speak).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('fila-display-call-voice')).toBe('on');
  });

  it('retries blocked speech on a user interaction and keeps mute available', () => {
    render(<CallAnnouncement call={ticket()} />);
    act(() => speak.mock.calls[0][0].onerror?.());
    expect(screen.getByRole('button', { name: 'Liberar voz' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desativar voz' })).toBeInTheDocument();
    fireEvent.click(screen.getByText('SENHA CHAMADA'));
    expect(speak).toHaveBeenCalledTimes(2);
    act(() => speak.mock.calls[1][0].onstart?.());
    expect(screen.queryByRole('button', { name: 'Liberar voz' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('SENHA CHAMADA'));
    expect(speak).toHaveBeenCalledTimes(2);
  });
});
