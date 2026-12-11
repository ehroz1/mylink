// Достаёт заголовок и обложку статьи по ссылке. Доступно только вошедшим сотрудникам.
import { createClient } from "npm:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";
const MAX_HTML = 4 * 1024 * 1024;
const MAX_IMG = 6 * 1024 * 1024;

class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

async function requireStaff(req: Request) {
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) throw new HttpError(401, "Нужно войти");
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: { user } } = await admin.auth.getUser(jwt);
  if (!user?.email) throw new HttpError(401, "Сессия истекла, войдите заново");
  const { data: s } = await admin.from("staff").select("role").eq("email", user.email).maybeSingle();
  if (!s) throw new HttpError(403, "Нет доступа");
}

// --- защита от обращений во внутреннюю сеть ---
function privateIPv4(h: string) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const [a, b] = [+m[1], +m[2]];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}
async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, "Некорректная ссылка"); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, "Нужна ссылка http(s)");
  const h = u.hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.includes(":") || privateIPv4(h)) {
    throw new HttpError(400, "Эта ссылка недоступна");
  }
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    try {
      const ips = await Deno.resolveDns(h, "A");
      if (ips.some(privateIPv4)) throw new HttpError(400, "Эта ссылка недоступна");
    } catch (e) { if (e instanceof HttpError) throw e; }
  }
  return u;
}
async function safeFetch(raw: string, accept: string): Promise<{ res: Response; url: URL }> {
  let url = await assertPublicUrl(raw);
  for (let i = 0; i < 5; i++) {
    const res = await fetch(url, {
      redirect: "manual",
      headers: { "user-agent": UA, accept, "accept-language": "ru,en;q=0.8" },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = await assertPublicUrl(new URL(res.headers.get("location")!, url).href);
      continue;
    }
    if (!res.ok) throw new HttpError(422, `Сайт ответил ${res.status}`);
    return { res, url };
  }
  throw new HttpError(422, "Слишком много перенаправлений");
}
async function readLimited(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel(); throw new HttpError(422, "Файл слишком большой"); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// --- разбор страницы ---
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", laquo: "«", raquo: "»", ndash: "–", mdash: "—", hellip: "…" };
function decodeEntities(s: string) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);
}
function meta(html: string, key: string) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const k = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase();
    if (k !== key) continue;
    const v = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (v) return decodeEntities(v[1] ?? v[2] ?? "").replace(/\s+/g, " ").trim();
  }
  return "";
}
function decodeHtml(bytes: Uint8Array, contentType: string) {
  let label = /charset=([\w-]+)/i.exec(contentType)?.[1];
  if (!label) {
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
    label = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try { return new TextDecoder(label ?? "utf-8").decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}
function firstImage(html: string, base: URL) {
  for (const m of html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+\.(?:jpe?g|png|webp)(?:\?[^"']*)?)["'][^>]*>/gi)) {
    if (/logo|icon|pixel|avatar|sprite/i.test(m[0])) continue;
    try { return new URL(decodeEntities(m[1]), base).href; } catch { /* skip */ }
  }
  return "";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    await requireStaff(req);
    const { url } = await req.json().catch(() => ({}));
    if (typeof url !== "string") throw new HttpError(400, "Нет ссылки");

    const { res, url: finalUrl } = await safeFetch(url.trim(), "text/html,application/xhtml+xml");
    const html = decodeHtml(await readLimited(res, MAX_HTML), res.headers.get("content-type") ?? "");

    let title = meta(html, "og:title") || meta(html, "twitter:title");
    if (!title) title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
    title = title.replace(/\s+[-–—|]\s+[\w.-]+\.(?:media|com|ru|kz|uz|org|net|io)\s*$/i, "");
    if (!title) throw new HttpError(422, "Не нашёл заголовок на странице");

    let imageUrl = meta(html, "og:image") || meta(html, "twitter:image");
    imageUrl = imageUrl ? new URL(imageUrl, finalUrl).href : firstImage(html, finalUrl);

    let image_b64: string | null = null;
    let image_type: string | null = null;
    if (imageUrl) {
      try {
        const { res: ir } = await safeFetch(imageUrl, "image/*");
        const type = (ir.headers.get("content-type") ?? "").split(";")[0].trim();
        if (type.startsWith("image/")) {
          image_b64 = encodeBase64(await readLimited(ir, MAX_IMG));
          image_type = type;
        }
      } catch { /* заголовок всё равно вернём */ }
    }
    return json({ title, url: finalUrl.href, image_url: imageUrl || null, image_b64, image_type });
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: "Не удалось прочитать страницу" }, 500);
  }
});
