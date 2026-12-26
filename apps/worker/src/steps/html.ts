/** A small HTML-to-text converter for "Read a web page". No dependencies; good enough for articles and docs pages. */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', trade: '™',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', bull: '•', middot: '·', rarr: '→', larr: '←', times: '×', euro: '€', pound: '£', rupee: '₹', deg: '°',
};
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const DROP = ['title', 'script', 'style', 'noscript', 'svg', 'template', 'iframe', 'object', 'canvas', 'nav', 'footer', 'form', 'select', 'button', 'head'];
const BLOCK = 'p|div|section|article|main|aside|header|blockquote|pre|table|thead|tbody|tfoot|tr|ul|ol|dl|dt|dd|figure|figcaption|address|details|summary|hr';

/** Title and readable text of an HTML page. Headings become "# Heading", list items "- item", links keep their text. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim());
  let s = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ' ').replace(/<!doctype[^>]*>/gi, ' ');
  for (const tag of DROP) s = s.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}\\s*>`, 'gi'), ' ').replace(new RegExp(`<${tag}\\b[^>]*\\/?>`, 'gi'), ' ');
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_m, l: string, inner: string) => `\n\n${'#'.repeat(Number(l))} ${inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n\n`);
  s = s.replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(td|th)\b[^>]*>/gi, ' ')
    .replace(new RegExp(`<\\/?(${BLOCK})\\b[^>]*>`, 'gi'), '\n\n').replace(/<img\b[^>]*\balt=["']([^"']+)["'][^>]*>/gi, ' $1 ')
    .replace(/<[^>]+>/g, '');
  s = decodeEntities(s).replace(/\r/g, '').replace(/[ \t\f\v ]+/g, ' ').split('\n').map(l => l.trim()).join('\n')
    .replace(/\n(- \n)+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, text: s };
}
