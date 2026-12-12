// Вход в админку и смена своего пароля — с ограничением числа неудачных попыток.
//
// Пароль проверяет эта функция (bcrypt в таблице staff). Пароль в Supabase Auth у всех
// пользователей — случайная строка, которую никто не знает, поэтому в обход функции
// (напрямую в /auth/v1/token) войти нельзя.
//
// Лимиты (скользящее окно 7 суток), считаются только НЕУДАЧНЫЕ попытки и не обнуляются успешным входом:
//   • 20 на один логин со всех адресов вместе (подбор с меняющихся IP не обходит лимит);
//   • 20 с одного IP-адреса на все логины (перебор логинов с одного устройства).
// Пользователю число попыток не показываем: на неверный пароль и на блокировку — один и тот же ответ.
// Снять блокировку вручную: delete from public.login_attempts;
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const DOMAIN = "we-link.picta.cc";
const MAX_PER_IP = 20;
const MAX_PER_LOGIN = 20;
const WINDOW_MS = 7 * 24 * 3600 * 1000;
const GENERIC = "Неверный логин или пароль";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function clientIp(req: Request) {
  const h = req.headers;
  const xff = (h.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return h.get("cf-connecting-ip") ?? h.get("x-real-ip") ?? xff[xff.length - 1] ?? "unknown";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  try {
    const body = await req.json().catch(() => ({}));
    const ip = clientIp(req);
    const since = new Date(Date.now() - WINDOW_MS).toISOString();

    // проверка пароля с учётом лимитов; возвращает true, если пароль верный и лимит не исчерпан
    async function checkPassword(login: string, password: string): Promise<boolean> {
      const key = login.slice(0, 64);
      const [a, b] = await Promise.all([
        admin.from("login_attempts").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", since),
        admin.from("login_attempts").select("id", { count: "exact", head: true }).eq("login", key).gte("at", since),
      ]);
      const blocked = (a.count ?? 0) >= MAX_PER_IP || (b.count ?? 0) >= MAX_PER_LOGIN;
      if (blocked) return false;
      const { data } = await admin.rpc("verify_staff_password", { p_login: login, p_password: password });
      if (data === true) return true;
      await admin.from("login_attempts").insert({ ip, login: key });
      if (Math.random() < 0.05) await admin.from("login_attempts").delete().lt("at", new Date(Date.now() - 2 * WINDOW_MS).toISOString());
      return false;
    }
    const fail = async () => { await sleep(600 + Math.random() * 400); return json({ error: GENERIC }, 401); };

    const action = body.action ?? "login";

    if (action === "login") {
      const login = String(body.login ?? "").trim().toLowerCase().replace(/@we-link\.picta\.cc$/, "").slice(0, 64);
      const password = String(body.password ?? "").slice(0, 200);
      if (!login || !password) return await fail();
      if (!(await checkPassword(login, password))) return await fail();

      // Пароль верный — выдаём сессию через одноразовую ссылку входа (письмо не отправляется)
      const email = `${login}@${DOMAIN}`;
      const { data: link, error: e1 } = await admin.auth.admin.generateLink({ type: "magiclink", email });
      if (e1 || !link?.properties?.hashed_token) return json({ error: "Не удалось войти, попробуйте позже" }, 500);
      const anon = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
      const { data: v, error: e2 } = await anon.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: "email" });
      if (e2 || !v.session) return json({ error: "Не удалось войти, попробуйте позже" }, 500);
      const s = v.session;
      return json({ session: { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at, expires_in: s.expires_in, user: { email: s.user.email } } });
    }

    if (action === "change_password") {
      const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      const { data: { user } } = await admin.auth.getUser(jwt);
      if (!user?.email) return json({ error: "Сессия истекла, войдите заново" }, 401);
      const { data: st } = await admin.from("staff").select("login").eq("email", user.email).maybeSingle();
      if (!st) return json({ error: "Нет доступа" }, 403);
      const next = String(body.new_password ?? "");
      if (next.length < 12) return json({ error: "Новый пароль — минимум 12 символов" }, 400);
      if (!(await checkPassword(st.login, String(body.old_password ?? "").slice(0, 200)))) {
        await sleep(600 + Math.random() * 400);
        return json({ error: "Текущий пароль указан неверно" }, 400);
      }
      await admin.rpc("set_staff_password", { p_login: st.login, p_password: next });
      return json({ ok: true });
    }

    return json({ error: "Неизвестное действие" }, 400);
  } catch {
    return json({ error: "Не удалось войти, попробуйте позже" }, 500);
  }
});
