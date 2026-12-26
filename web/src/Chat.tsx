import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from './api';
import type { Order } from './Cart';
import { canListen, listen, speak } from './voice';

interface Trace { name: string; args: unknown; ok?: boolean; summary?: string }
interface Msg { from: 'you' | 'genie' | 'status'; text: string; trace: Trace[]; preview?: boolean }

export function Chat({ updates, onCartChange }: { updates: Order[]; onCartChange: () => void }) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voice, setVoice] = useState(false);
  const [lang, setLang] = useState('en-IN');
  const [hints, setHints] = useState<{ ideas: string[]; weather: string | null }>({ ideas: [], weather: null });
  const end = useRef<HTMLDivElement>(null);
  const seen = useRef(0);

  useEffect(() => void api('/suggestions').then(setHints), []);
  useEffect(() => {
    // Some browsers return a promise here, which React would treat as a cleanup function.
    end.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);
  useEffect(() => {
    const fresh = updates.slice(seen.current);
    seen.current = updates.length;
    if (fresh.length) {
      setMessages((m) => [
        ...m,
        ...fresh.map((o) => ({ from: 'status' as const, text: `🛵 ${o.restaurant_name}: ${o.status.replaceAll('_', ' ').toLowerCase()}`, trace: [] })),
      ]);
    }
  }, [updates]);

  async function send(text: string) {
    if (!text.trim() || busy) return;
    setBusy(true);
    setInput('');
    const reply: Msg = { from: 'genie', text: '', trace: [] };
    setMessages((m) => [...m, { from: 'you', text, trace: [] }, reply]);
    const update = () => setMessages((m) => [...m.filter((x) => x !== reply && x !== shown), (shown = { ...reply, trace: [...reply.trace] })]);
    let shown: Msg = reply;
    try {
      await streamChat(text, (e) => {
        if (e.type === 'text') reply.text += e.text;
        else if (e.type === 'retract') reply.text = '';
        else if (e.type === 'tool_call') reply.trace.push({ name: e.name, args: e.args });
        else if (e.type === 'tool_result') Object.assign(reply.trace.findLast((t) => t.name === e.name && t.ok === undefined)!, { ok: e.ok, summary: e.summary });
        else if (e.type === 'preview') reply.preview = true;
        else if (e.type === 'cart') onCartChange();
        else if (e.type === 'error') reply.text += e.message;
        update();
      });
    } catch (e) {
      reply.text = (e as Error).message;
      update();
    }
    if (voice) speak(reply.text, lang);
    onCartChange();
    setBusy(false);
  }

  const mic = () => {
    if (listening) return;
    setListening(true);
    setVoice(true);
    listen(lang, (t) => void send(t), () => setListening(false));
  };

  return (
    <section className="chat">
      <div className="log" aria-live="polite">
        {messages.length === 0 && <p className="muted center">Try “something spicy under ₹300 in 30 minutes, no peanuts”.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.from}`}>
            {m.trace.length > 0 && (
              <details open className="trace">
                <summary>{m.trace.length} tool call{m.trace.length > 1 ? 's' : ''}</summary>
                {m.trace.map((t, j) => (
                  <div key={j}>
                    {t.ok === undefined ? '⏳' : t.ok ? '✓' : '✕'} <code>{t.name}</code>
                    <span className="muted"> {JSON.stringify(t.args)}</span>
                    {t.summary && <div className="muted">→ {t.summary}</div>}
                  </div>
                ))}
              </details>
            )}
            <div className="bubble">{m.text || '…'}</div>
            {m.preview && i === messages.length - 1 && !busy && (
              <div className="row">
                <button className="primary" onClick={() => void send('yes')}>Yes, place it</button>
                <button onClick={() => void send('no')}>No</button>
              </div>
            )}
          </div>
        ))}
        <div ref={end} />
      </div>
      <div className="chips">
        {hints.weather && <span className="muted">{hints.weather}</span>}
        {hints.ideas.map((h) => <button key={h} onClick={() => void send(h)} disabled={busy}>{h}</button>)}
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        {canListen && <button type="button" onClick={mic} aria-label="Speak">{listening ? '🔴' : '🎤'}</button>}
        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Voice language">
          <option value="en-IN">EN</option>
          <option value="hi-IN">हिं</option>
        </select>
        <button type="button" onClick={() => setVoice((v) => !v)} aria-label="Read replies aloud">{voice ? '🔊' : '🔇'}</button>
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Order in English or Hinglish…" maxLength={1000} />
        <button className="primary" disabled={busy}>Send</button>
        <button type="button" onClick={() => api('/chat', 'DELETE').then(() => { setMessages([]); onCartChange(); })}>New</button>
      </form>
    </section>
  );
}
