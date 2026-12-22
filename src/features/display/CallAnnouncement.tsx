import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Volume2, VolumeX } from 'lucide-react';
import { Button } from '../../components/ui';
import type { DisplayCall } from '../../domain/queue';

const VOICE_STORAGE_KEY = 'fila-display-call-voice';
const callKey = (call: DisplayCall) => `${call.id}-${call.calledAt}`;

function readVoicePreference() {
  try { return window.localStorage.getItem(VOICE_STORAGE_KEY) !== 'off'; }
  catch { return true; }
}

export function CallAnnouncement({ call }: { call: DisplayCall | null }) {
  const [voiceEnabled, setVoiceEnabled] = useState(readVoicePreference);
  const [voiceNeedsRetry, setVoiceNeedsRetry] = useState(false);
  const voiceAvailable = !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function';
  const lastAttempt = useRef('');
  const lastSpoken = useRef('');
  const openedAt = useRef(Date.now());
  const firstCallSeen = useRef(false);
  const utterance = useRef<SpeechSynthesisUtterance | null>(null);

  const stop = useCallback(() => {
    // Ignore callbacks from the utterance deliberately interrupted by a new call.
    utterance.current = null;
    window.speechSynthesis?.cancel();
  }, []);

  const announce = useCallback((nextCall: DisplayCall) => {
    if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== 'function') return;
    stop();
    const key = callKey(nextCall);
    lastAttempt.current = key;
    const speech = new window.SpeechSynthesisUtterance(`Senha ${nextCall.ticketNumber}. ${nextCall.serviceTypeName}. ${nextCall.counterLabel ?? ''}`);
    speech.lang = 'pt-BR';
    speech.rate = 0.9;
    utterance.current = speech;
    const started = () => {
      if (utterance.current !== speech) return;
      lastSpoken.current = key;
      setVoiceNeedsRetry(false);
    };
    speech.onstart = started;
    speech.onend = () => {
      started();
      if (utterance.current === speech) utterance.current = null;
    };
    speech.onerror = () => {
      if (utterance.current !== speech) return;
      utterance.current = null;
      // An autoplay rejection must not be mistaken for an announcement played.
      setVoiceNeedsRetry(true);
    };
    try { window.speechSynthesis.speak(speech); }
    catch {
      utterance.current = null;
      setVoiceNeedsRetry(true);
    }
  }, [stop]);

  useEffect(() => {
    if (!call) return;
    const key = callKey(call);
    if (!firstCallSeen.current) {
      firstCallSeen.current = true;
      // Do not announce an old historical ticket just because the screen opened.
      if (Date.parse(call.calledAt) < openedAt.current - 30_000) {
        lastAttempt.current = key;
        return;
      }
    }
    if (voiceEnabled && voiceAvailable && lastSpoken.current !== key && lastAttempt.current !== key) announce(call);
  }, [call, voiceEnabled, voiceAvailable, announce]);

  useEffect(() => {
    if (!voiceEnabled || !voiceNeedsRetry || !call) return;
    const retry = (event: Event) => {
      // The voice button handles its own click. Other user gestures can unlock speech.
      if (event.target instanceof Element && event.target.closest('.voice-toggle')) return;
      if (event instanceof KeyboardEvent && event.repeat) return;
      if (lastSpoken.current !== callKey(call) && !utterance.current) announce(call);
    };
    window.addEventListener('click', retry);
    window.addEventListener('keydown', retry);
    return () => {
      window.removeEventListener('click', retry);
      window.removeEventListener('keydown', retry);
    };
  }, [voiceEnabled, voiceNeedsRetry, call, announce]);

  useEffect(() => () => {
    // StrictMode may mount effects twice; allow an interrupted, unplayed call to retry.
    if (utterance.current && lastSpoken.current !== lastAttempt.current) lastAttempt.current = '';
    stop();
  }, [stop]);

  function toggleVoice() {
    const enabled = !voiceEnabled;
    setVoiceEnabled(enabled);
    setVoiceNeedsRetry(false);
    try { window.localStorage.setItem(VOICE_STORAGE_KEY, enabled ? 'on' : 'off'); } catch {}
    if (!enabled) stop();
    else if (call) announce(call);
  }

  const voiceLabel = !voiceAvailable ? 'Voz indisponível' : voiceEnabled ? 'Desativar voz' : 'Ativar voz';

  return <section className="display-callout" aria-live="polite" aria-atomic="true">
    <div className="display-callout-head"><span><Bell size={16} /> SENHA CHAMADA</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {voiceEnabled && voiceAvailable && voiceNeedsRetry && call && <Button className="voice-toggle" variant="ghost" size="sm" onClick={() => announce(call)}>Liberar voz</Button>}
      <Button className="voice-toggle" variant="ghost" size="sm" disabled={!voiceAvailable} onClick={toggleVoice} aria-label={voiceLabel} startIcon={voiceEnabled && voiceAvailable && !voiceNeedsRetry ? <Volume2 size={16} /> : <VolumeX size={16} />}>
        {voiceEnabled && voiceAvailable ? (voiceNeedsRetry ? 'Voz bloqueada' : 'Voz ativada') : voiceLabel}
      </Button>
      </div>
    </div>
    {call ? <div key={callKey(call)} className="display-current-call display-current-call-animated"><strong>{call.ticketNumber}</strong><div><span>{call.serviceTypeName}</span><small>{call.counterLabel || 'Dirija-se ao balcão'}</small></div></div> : <div className="display-no-call"><span className="display-pulse" />Aguardando a próxima chamada</div>}
  </section>;
}
