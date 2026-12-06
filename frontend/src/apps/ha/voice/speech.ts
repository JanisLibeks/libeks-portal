import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Web Speech API (SpeechRecognition / webkitSpeechRecognition), Latvian. Chrome on Android sends the
 * audio to its own speech service; nothing goes through the portal. The portal only gets the text.
 */

interface Alternative {
  transcript: string;
}
interface ResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: Alternative;
}
interface ResultEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [i: number]: ResultLike };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((ev: ResultEvent) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type RecognitionCtor = new () => Recognition;

function ctor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const speechSupported = () => ctor() !== null;

/** Error codes of the Web Speech API we tell apart (others = 'generic'). */
export type SpeechError = 'not-allowed' | 'no-speech' | 'audio-capture' | 'network' | 'language-not-supported' | 'generic';

export function speechErrorCode(error: string): SpeechError | null {
  switch (error) {
    case 'aborted':
      return null; // we stopped it ourselves
    case 'not-allowed':
    case 'service-not-allowed':
      return 'not-allowed';
    case 'no-speech':
    case 'audio-capture':
    case 'network':
    case 'language-not-supported':
      return error;
    default:
      return 'generic';
  }
}

/** Final alternatives (best first) and the interim text of a result event. */
export function readResults(ev: ResultEvent): { interim: string; finals: string[] } {
  let interim = '';
  let finals: string[] = [];
  for (let i = ev.resultIndex; i < ev.results.length; i++) {
    const r = ev.results[i]!;
    if (r.isFinal) {
      finals = [];
      for (let j = 0; j < r.length; j++) {
        const text = r[j]?.transcript.trim();
        if (text) finals.push(text);
      }
    } else interim += r[0]?.transcript ?? '';
  }
  return { interim: interim.trim(), finals };
}

export type ListenState = 'idle' | 'listening';

/**
 * Listens once (until the user stops talking) and calls `onFinal` with the alternatives
 * (best first). `start()` must usually be called from a tap; `tryAutoStart()` attempts it without one.
 */
export function useSpeech(onFinal: (alternatives: string[]) => void) {
  const [state, setState] = useState<ListenState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<SpeechError | null>(null);
  const rec = useRef<Recognition | null>(null);
  const finalRef = useRef(onFinal);
  useEffect(() => {
    finalRef.current = onFinal;
  }, [onFinal]);

  const start = useCallback((): boolean => {
    const Ctor = ctor();
    if (!Ctor) return false;
    rec.current?.abort();
    const r = new Ctor();
    r.lang = 'lv-LV';
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 3;
    r.onstart = () => setState('listening');
    r.onresult = (ev) => {
      const { interim: text, finals } = readResults(ev);
      setInterim(finals[0] ?? text);
      if (finals.length > 0) finalRef.current(finals);
    };
    r.onerror = (ev) => setError(speechErrorCode(ev.error));
    r.onend = () => {
      if (rec.current === r) rec.current = null;
      setState('idle');
    };
    rec.current = r;
    setError(null);
    setInterim('');
    try {
      r.start();
      setState('listening');
      return true;
    } catch {
      rec.current = null;
      setState('idle');
      return false;
    }
  }, []);

  const stop = useCallback(() => rec.current?.stop(), []);

  useEffect(() => () => rec.current?.abort(), []);

  return { state, interim, error, start, stop, supported: speechSupported() };
}
