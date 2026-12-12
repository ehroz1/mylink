// Сохраняет копию списка в data/links.json (запасной вариант, если база недоступна).
// Запуск: node scripts/snapshot.mjs   (Node 18+, без зависимостей). Ключ публичный.
import { writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cfg = readFileSync(path.join(ROOT, 'assets/config.js'), 'utf8');
const get = (k) => new RegExp(`${k}:\\s*'([^']+)'`).exec(cfg)[1];
const BASE = get('SUPABASE_URL'), KEY = get('SUPABASE_KEY'), BUCKET = get('BUCKET');
const h = { apikey: KEY };

const r = await fetch(`${BASE}/rest/v1/rpc/page_data`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' }, body: '{}' });
if (!r.ok) throw new Error('page_data ' + r.status);
const { links, settings } = await r.json();
const out = {
  settings,
  links: links.map((l) => ({ id: l.id, url: l.url, title: l.title, focus_x: l.focus_x, focus_y: l.focus_y, image: l.image_path ? `${BASE}/storage/v1/object/public/${BUCKET}/${l.image_path}` : null })),
};
await mkdir(path.join(ROOT, 'data'), { recursive: true });
await writeFile(path.join(ROOT, 'data/links.json'), JSON.stringify(out, null, 1) + '\n');
console.log(`snapshot: ${out.links.length} ссылок`);
