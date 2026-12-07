/* /api/news — rassegna stampa «Sapienza nei giornali», da Google News
   GET /api/news → {edition, items:[{title, link, source, date}]}
   Una nuova edizione al giorno alle 7 (ora di Roma), come si aspetta loadPress() in index.html.
   Non serve un archivio: ogni edizione rilegge le ultime 8 settimane, una ricerca per settimana,
   quindi dopo un'interruzione recupera da sola gli articoli persi.
   Se Google non risponde per qualche settimana l'edizione esce parziale e scade dopo 15 minuti. */
const FEED = 'https://news.google.com/rss/search';
const PRESS_HOUR = 7;
const WEEKS = 8;
const PER_WEEK = 10;
const VERSION = 'v1';
const DAY = 864e5;

const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
  return m ? unescapeXml(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim() : '';
};
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/* edizione in corso: prima delle 7 vale quella di ieri */
export function edition(now = Date.now()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const today = `${p.year}-${p.month}-${p.day}`;
  return Number(p.hour) >= PRESS_HOUR ? today : iso(Date.parse(today) - DAY);
}

export function parseFeed(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const source = tag(it, 'source');
    let title = tag(it, 'title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const ms = Date.parse(tag(it, 'pubDate'));
    return { title, link: tag(it, 'link'), source, date: Number.isNaN(ms) ? '' : new Date(ms).toISOString() };
  }).filter((n) => n.title && n.date && n.link.startsWith('https://')
    /* solo titoli che citano la Sapienza, e non le pagine del sito di Ateneo: è una rassegna dei giornali */
    && /sapienza/i.test(n.title) && !/^sapienza universit/i.test(n.source));
}

async function week(to) {
  const q = `"Sapienza" università Roma after:${iso(to - 7 * DAY)} before:${iso(to)}`;
  const r = await fetch(`${FEED}?${new URLSearchParams({ q, hl: 'it', gl: 'IT', ceid: 'IT:it' })}`, { headers: { accept: 'application/rss+xml' } });
  if (!r.ok) throw new Error(`Google News ${r.status}`);
  const xml = await r.text();
  if (!xml.includes('<rss')) throw new Error('Google News: formato');
  return parseFeed(xml).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, PER_WEEK);
}

export async function build(ed) {
  const end = Date.parse(ed) + DAY; /* fine dell'edizione: nessun articolo oltre il suo giorno */
  const cutoff = end;
  const res = await Promise.allSettled(Array.from({ length: WEEKS }, (_, i) => week(end - i * 7 * DAY)));
  const failed = res.filter((r) => r.status === 'rejected');
  failed.forEach((r) => console.log('news', String(r.reason)));
  const seen = new Set();
  const items = res.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    .filter((n) => Date.parse(n.date) < cutoff)
    .filter((n) => { const k = n.title.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  /* «error» dice al telefono di non tenere in memoria questa edizione */
  const empty = items.length === 0;
  return { edition: ed, items, ...(failed.length || empty ? { error: true } : {}) };
}

export async function onRequestGet({ request, waitUntil }) {
  const ed = edition();
  const key = new Request(`${new URL(request.url).origin}/api/news?ed=${ed}&${VERSION}`);
  const cache = caches.default;
  const hit = await cache.match(key);
  const body = hit ? await hit.text() : JSON.stringify(await build(ed));
  if (!hit) {
    const ttl = JSON.parse(body).error ? 900 : 86400;
    waitUntil(cache.put(key, new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${ttl}` } })));
  }
  return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' } });
}
