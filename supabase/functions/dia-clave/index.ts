// dia-clave: cambia la contraseña de una cuenta de Precios Día desde un equipo donde la sesión ya está abierta.
//   POST {pase, clave}   el pase lo firma dia-precios al entrar; la clave se guarda cifrada igual que allá (PBKDF2)
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const SB_URL = Deno.env.get("SUPABASE_URL") || "", SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const enc = new TextEncoder();
const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function cuentaDe(pase: string): Promise<string> {
  const [cuerpo, f] = pase.split(".");
  const k = await crypto.subtle.importKey("raw", enc.encode("precios-dia:" + SB_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  if (!cuerpo || !f || f !== b64u(await crypto.subtle.sign("HMAC", k, enc.encode(cuerpo)))) return "";
  const d = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(cuerpo.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0))));
  return d.u && d.e > Date.now() ? String(d.u) : "";
}
async function hashClave(clave: string, sal: string) {
  const k = await crypto.subtle.importKey("raw", enc.encode(clave), "PBKDF2", false, ["deriveBits"]);
  return b64u(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(sal), iterations: 100000 }, k, 256));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const c = await req.json().catch(() => ({})), clave = String(c.clave || "");
    const id = await cuentaDe(String(c.pase || ""));
    if (!id) return json({ error: "Tu sesión venció: entrá de nuevo", sesion: true }, 400);
    if (clave.length < 6 || clave.length > 200) return json({ error: "La contraseña tiene que tener al menos 6 caracteres" }, 400);
    const sal = b64u(crypto.getRandomValues(new Uint8Array(16)));
    const r = await fetch(`${SB_URL}/rest/v1/pd_cuentas?id=eq.${encodeURIComponent(id)}&select=usuario`, {
      method: "PATCH", headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json", Prefer: "return=representation" },
      body: JSON.stringify({ sal, hash: await hashClave(clave, sal) }),
    });
    const f = r.ok ? await r.json() : [];
    if (!f.length) return json({ error: "No se pudo guardar la contraseña" }, 502);
    return json({ ok: true, usuario: f[0].usuario });
  } catch (e) { console.error(String(e)); return json({ error: "No se pudo guardar la contraseña" }, 502); }
});
