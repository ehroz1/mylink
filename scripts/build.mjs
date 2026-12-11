// Собирает index.html из links.txt: тянет заголовок и обложку каждой статьи.
// Запуск: node scripts/build.mjs   (нужен Node 18+, зависимостей нет)
import { readFile, writeFile, mkdir, readdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function decode(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', laquo: '«', raquo: '»', ndash: '–', mdash: '—', hellip: '…' };
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m);
}

function meta(html, key) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const k = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (k !== key) continue;
    const v = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (v) return decode(v[1] ?? v[2]).replace(/\s+/g, ' ').trim();
  }
  return '';
}

// Типографика: короткие слова и числа не висят в конце строки, тире не начинает строку.
const typo = (t) => t
  .replace(/(^|[\s«(])([а-яёa-z\d]{1,2})\s+/gi, '$1$2\u00A0')
  .replace(/(^|[\s«(])([а-яёa-z\d]{1,2})\s+/gi, '$1$2\u00A0')
  .replace(/\s+([—–])\s/g, '\u00A0$1 ');

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'ru,en;q=0.8' }, redirect: 'follow', signal: AbortSignal.timeout(25000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

async function readArticle(url) {
  const html = await (await get(url)).text();
  let title = meta(html, 'og:title') || meta(html, 'twitter:title');
  if (!title) title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  title = title.replace(/\s+[-–—|]\s+weproject\.media\s*$/i, '');
  let image = meta(html, 'og:image') || meta(html, 'twitter:image');
  if (!image) image = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+\.(?:jpe?g|png|webp))["']/i.exec(html)?.[1] ?? '';
  if (image) image = new URL(decode(image), url).href;
  if (!title) throw new Error('не нашёл заголовок');
  return { url, title, image };
}

// Скачивает обложку и кадрирует под карточку (6:5) с упором на людей/лица, WebP.
// Карточка на телефоне ~140px шириной, 480px хватает и для экранов 3x.
const PIC_W = 480, PIC_H = 400;
async function saveImage(src, id, focus) {
  const r = await get(src);
  const name = `${id}.webp`;
  const buf = await sharp(Buffer.from(await r.arrayBuffer())).rotate().toBuffer();
  let img = sharp(buf);
  if (focus) {
    // Ручной кадр: окно нужной пропорции с центром в точке фокуса
    const { width: w, height: h } = await sharp(buf).metadata();
    const k = PIC_W / PIC_H;
    const cw = Math.round(Math.min(w, h * k) * focus.z), ch = Math.round(Math.min(h, w / k) * focus.z);
    const left = Math.max(0, Math.min(w - cw, Math.round(focus.fx * w - cw / 2)));
    const top = Math.max(0, Math.min(h - ch, Math.round(focus.fy * h - ch / 2)));
    img = img.extract({ left, top, width: cw, height: ch });
  }
  await img
    .resize(PIC_W, PIC_H, { fit: 'cover', position: sharp.strategy.attention })
    .webp({ quality: 74, effort: 5 })
    .toFile(path.join(ROOT, 'img', name));
  return `img/${name}`;
}

const config = JSON.parse(await readFile(path.join(ROOT, 'config.json'), 'utf8'));
const urls = (await readFile(path.join(ROOT, 'links.txt'), 'utf8'))
  .split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  .map((l) => {
    // «ссылка | 0.3 0.5 0.8» — необязательно: точка фокуса (доли ширины, высоты) и приближение (1 = максимум кадра, 0.8 = ближе)
    const [url, f] = l.split('|').map((x) => x.trim());
    const [fx, fy, z] = (f || '').split(/\s+/).map(Number);
    return { url, focus: Number.isFinite(fx) ? { fx, fy: Number.isFinite(fy) ? fy : 0.4, z: Number.isFinite(z) ? z : 1 } : null };
  });

await mkdir(path.join(ROOT, 'img'), { recursive: true });
const cards = [];
const keep = new Set();
for (const { url, focus } of urls) {
  try {
    const a = await readArticle(url);
    const id = createHash('sha1').update(url).digest('hex').slice(0, 10);
    let img = '';
    if (a.image) {
      try { img = await saveImage(a.image, id, focus); keep.add(path.basename(img)); }
      catch (e) { console.warn(`  ! фото не скачалось (${e.message}): ${a.image}`); }
    }
    cards.push({ ...a, img });
    console.log(`✓ ${a.title}`);
  } catch (e) {
    console.warn(`✗ ${url} — ${e.message}`);
  }
}
for (const f of await readdir(path.join(ROOT, 'img'))) if (!keep.has(f)) await rm(path.join(ROOT, 'img', f));

const cardHtml = cards.map((c, i) => `      <a class="card" href="${esc(c.url)}" target="_blank" rel="noopener" style="--i:${i}">
        <h2 class="card__title">${esc(typo(c.title))}</h2>
        <span class="card__pic">${c.img ? `<img src="${c.img}" alt="" width="480" height="400" ${i < 4 ? '' : 'loading="lazy" '}decoding="async">` : ''}</span>
      </a>`).join('\n');

// В title символ | — перенос строки
const titleHtml = esc(config.title.toUpperCase()).replace(/\s*\|\s*/g, '<br>');

const tpl = await readFile(path.join(ROOT, 'scripts', 'template.html'), 'utf8');
const out = tpl
  .replaceAll('{{PAGE_TITLE}}', esc(config.pageTitle))
  .replaceAll('{{TITLE}}', titleHtml)
  .replaceAll('{{SITE}}', esc(config.site))
  .replaceAll('{{SITE_URL}}', esc(config.siteUrl))
  .replace('{{CARDS}}', cardHtml);
await writeFile(path.join(ROOT, 'index.html'), out);
console.log(`\nГотово: index.html, карточек: ${cards.length}`);
