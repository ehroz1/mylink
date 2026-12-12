// Управление сотрудниками (логины/пароли). Только для владельца.
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const DOMAIN = "we-link.picta.cc";
class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  try {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: { user } } = await admin.auth.getUser(jwt);
    if (!user?.email) throw new HttpError(401, "Сессия истекла, войдите заново");
    const { data: me } = await admin.from("staff").select("role").eq("email", user.email).maybeSingle();
    if (me?.role !== "owner") throw new HttpError(403, "Только владелец управляет доступом");

    const body = await req.json().catch(() => ({}));
    const login = String(body.login ?? "").trim().toLowerCase();
    const email = `${login}@${DOMAIN}`;
    const checkLogin = () => {
      if (!/^[a-z0-9._-]{2,32}$/.test(login)) throw new HttpError(400, "Логин: 2–32 символа, латиница, цифры, . _ -");
    };
    const checkPassword = () => {
      if (typeof body.password !== "string" || body.password.length < 12) throw new HttpError(400, "Пароль — минимум 12 символов");
    };
    const findUser = async () => {
      const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (error) throw new HttpError(500, "Не удалось получить пользователей");
      const u = data.users.find((x) => x.email === email);
      if (!u) throw new HttpError(404, "Такого пользователя нет");
      return u;
    };

    switch (body.action) {
      case "list": {
        const { data } = await admin.from("staff").select("login,role,created_at").order("created_at");
        return json({ staff: data ?? [] });
      }
      case "create": {
        checkLogin(); checkPassword();
        const { error: e1 } = await admin.from("staff").insert({ email, login, role: "editor" });
        if (e1) throw new HttpError(409, "Такой логин уже есть");
        // пароль в Supabase Auth — случайный и никому не известный; настоящий хранится у нас (см. функцию login)
        const unusable = crypto.randomUUID() + crypto.randomUUID();
        const { error: e2 } = await admin.auth.admin.createUser({ email, password: unusable, email_confirm: true });
        if (e2) {
          await admin.from("staff").delete().eq("email", email);
          throw new HttpError(400, e2.message);
        }
        await admin.rpc("set_staff_password", { p_login: login, p_password: body.password });
        return json({ ok: true });
      }
      case "set_password": {
        checkLogin(); checkPassword();
        const { data: t } = await admin.from("staff").select("login").eq("email", email).maybeSingle();
        if (!t) throw new HttpError(404, "Такого пользователя нет");
        await admin.rpc("set_staff_password", { p_login: login, p_password: body.password });
        return json({ ok: true });
      }
      case "delete": {
        checkLogin();
        if (email === user.email) throw new HttpError(400, "Себя удалить нельзя");
        const { data: target } = await admin.from("staff").select("role").eq("email", email).maybeSingle();
        if (!target) throw new HttpError(404, "Такого пользователя нет");
        if (target.role === "owner") throw new HttpError(400, "Владельца удалить нельзя");
        const u = await findUser();
        await admin.auth.admin.deleteUser(u.id);
        await admin.from("staff").delete().eq("email", email);
        return json({ ok: true });
      }
      default:
        throw new HttpError(400, "Неизвестное действие");
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    return json({ error: "Ошибка сервера" }, 500);
  }
});
