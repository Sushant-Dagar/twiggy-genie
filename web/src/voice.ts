/** Speech in and out with the browser's Web Speech API (Chrome, Edge, Safari). */
const Recognition: any = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const canListen = Boolean(Recognition);

export function listen(lang: string, onText: (t: string) => void, onEnd: () => void) {
  const rec = new Recognition();
  rec.lang = lang;
  rec.onresult = (e: any) => onText(e.results[0][0].transcript);
  rec.onend = onEnd;
  rec.onerror = onEnd;
  rec.start();
  return () => rec.stop();
}

export function speak(text: string, lang: string) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/[•*]/g, '').replace(/₹(\d+)/g, '$1 rupees'));
  u.lang = lang;
  speechSynthesis.speak(u);
}
