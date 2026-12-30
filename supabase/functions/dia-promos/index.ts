// dia-promos: las promos bancarias que valen en Día y las que tildó cada cuenta (la usa la app Precios Día).
//   ?do=promos                          día, mínimo, tope y vigencia de cada una
//   POST {do:'ajustes', pase, ajustes?}  lo tildado en esa cuenta: sin ajustes lo devuelve, con ajustes lo guarda
// Va aparte de dia-precios para no tocar la que da los precios. El pase de la cuenta es el mismo (lo firma dia-precios).

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const hoyAR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);   // fecha de Argentina (UTC-3)

const SB_URL = Deno.env.get("SUPABASE_URL") || "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
async function db(ruta: string, init: RequestInit = {}) {
  const r = await fetch(`${SB_URL}/rest/v1/${ruta}`, {
    ...init, headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" },
  });
  if (!r.ok) throw new Error(`base de datos ${r.status}`);
  const txt = await r.text();
  return txt ? JSON.parse(txt) : null;
}
class Aviso extends Error {}   // errores para mostrar tal cual
class SinSesion extends Aviso {}
async function cuentaDe(c: any): Promise<string> {
  const [cuerpo, f] = String(c.pase || "").split("."), enc = new TextEncoder();
  const llave = await crypto.subtle.importKey("raw", enc.encode("precios-dia:" + SB_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const firma = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", llave, enc.encode(cuerpo || "")))))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!cuerpo || !f || f !== firma) throw new SinSesion("Entrá con tu cuenta");
  const d = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(cuerpo.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0))));
  if (!d.u || !(d.e > Date.now())) throw new SinSesion("Tu sesión venció: entrá de nuevo");
  return d.u;
}

/* ---------- Promos bancarias en Día (30/12/2026) ----------
   La página de Día (medios-de-pago-y-promociones) quedó con las condiciones de mayo y con legales cruzados entre bancos:
   no se usa. Se le pregunta a cada uno que da el beneficio, que tiene día, mínimo, tope y vigencia de verdad:
   MODO (con los bancos que pagan por MODO), Cuenta DNI y Personal Pay. Sólo salen las que tienen por delante algún día
   en que se puedan usar. La clave de cada una no cambia al renovarse, así lo tildado sigue valiendo mes a mes. */
const HDR_WEB = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) precios-dia", "Accept": "application/json, text/html" };
async function pedirWeb(url: string) {
  const r = await fetch(url, { headers: HDR_WEB, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).host} contestó ${r.status}`);
  return r;
}
const sinTildes = (s: unknown) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const esDia = (s: unknown) => /^(super ?(mercados?)? ?|tiendas? )?dia( online)?$/.test(sinTildes(s));   // no "Día de la Madre" ni "Sorteo DIA"
const DIAS_ES = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];
const DIAS_EN = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const plataNum = (s: unknown) => Number(String(s ?? "").replace(/[^\d,]/g, "").replace(",", ".")) || 0;
// El primer día, de hoy en adelante, en que la promo se puede usar ("" si ya no queda ninguno)
function proximoDia(dias: number[], desde: string, hasta: string, hoy: string) {
  let d = new Date((desde > hoy ? desde : hoy) + "T12:00:00Z");
  for (let i = 0; i < 7; i++, d = new Date(d.getTime() + 864e5)) {
    const f = d.toISOString().slice(0, 10);
    if (hasta && f > hasta) return "";
    if (dias.includes(d.getUTCDay())) return f;
  }
  return "";
}

const MODO = "https://www.modo.com.ar/promos/api/rewards";
async function promosModo() {
  const buscar = async (n: number) => (await pedirWeb(`${MODO}/v2/search?query=dia${n > 1 ? "&page=" + n : ""}`)).json();
  const p1 = await buscar(1);
  const otras = await Promise.all(Array.from({ length: Math.min(p1.pagination?.total_pages || 1, 5) - 1 }, (_, i) => buscar(i + 2)));
  const ids = new Set<string>();
  for (const c of [p1, ...otras].flatMap((x: any) => x.cards || []))
    if (esDia(c.card?.validity_place) && String(c.benefit?.conditions?.schedule?.stop_date || "") >= hoyAR()) ids.add(c.benefit.id);
  const out = await Promise.all([...ids].map(async (id) => {
    const [d, b] = await Promise.all([
      pedirWeb(`${MODO}/v2/benefit/${id}`).then((r) => r.json()), pedirWeb(`${MODO}/v2/benefit/${id}/banks`).then((r) => r.json()),
    ]);
    // con varios niveles se toma el menor: nunca prometer de más
    const of = (d.offers || []).filter((o: any) => o.outcomes?.cashback?.amount_type === "percent" && o.outcomes.cashback.amount > 0 && o.outcomes.cashback.amount < 100)
      .sort((x: any, y: any) => x.outcomes.cashback.amount - y.outcomes.cashback.amount)[0];
    if (!of) return null;
    const bancos = (b.banks || []).map((x: any) => String(x.name));
    const med = (d.conditions?.payment_methods?.methods || []) as { type: string; issuer: string }[];
    const marcas = [...new Set(med.map((m) => m.issuer))], tipos = new Set(med.map((m) => m.type));
    const MARCA: Record<string, string> = { master: "Mastercard", visa: "Visa", cabal: "Cabal", american_express: "American Express", maestro: "Maestro" };
    const tipoTxt = [tipos.has("credit_card") ? "crédito" : "", tipos.has("debit_card") ? "débito" : ""].filter(Boolean).join(" o ");
    const adicional = /adicional/i.test(`${d.name} ${d.card?.validity_place}`);
    const uno = bancos.length > 0 && bancos.length <= 2;
    const per = of.limits?.period_cap || {}, tr = of.limits?.transaction_cap?.amount_by_transaction || 0;
    const flujos = d.conditions?.payment_flow?.flows || [];
    return {
      clave: "modo:" + (uno ? (b.banks || []).map((x: any) => x.hub_bank_id || sinTildes(x.name)).sort().join("+") : "todos") + (adicional ? ":adicional" : ""),
      fuente: "MODO", nombre: (uno ? bancos.join(" y ") : "MODO") + (adicional ? " (adicional)" : ""),
      pct: of.outcomes.cashback.amount, dias: (d.conditions.schedule.days_of_week || []).map((x: string) => DIAS_EN.indexOf(x)).filter((x: number) => x >= 0),
      minimo: of.requirements?.amount_range?.min || 0,
      tope: per.amount_by_period || tr || null, topePor: per.amount_by_period ? per.reset_by : tr ? "transaction" : null, porBanco: per.aggregate_by === "bank" && !!per.amount_by_period,
      topeCompra: per.amount_by_period && tr ? tr : null,
      desde: d.conditions.schedule.start_date, hasta: d.conditions.schedule.stop_date,
      como: `Pagando con MODO, tarjeta de ${tipoTxt || "crédito o débito"}` + (marcas.length && marcas.length <= 3 ? ` ${marcas.map((m) => MARCA[m] || m).join(", ")}` : ""),
      bancos: uno ? [] : bancos, tienda: flujos.some((f: string) => f.startsWith("instore")), online: flujos.includes("online"),
      link: `https://www.modo.com.ar/promos/${d.slug || ""}`,
    };
  }));
  return out.filter(Boolean);
}

async function promosCuentaDni() {
  const B = "https://www.bancoprovincia.com.ar/cuentadni";
  const h = await (await pedirWeb(`${B}/contenidos/cdniBeneficios/`)).text();
  const ids = [...new Set([...h.matchAll(/id="dia-(\d+)"/gi)].map((m) => m[1]))];
  const out = await Promise.all(ids.map(async (id) => {
    const b = (await (await pedirWeb(`${B}/Home/GetBeneficioData2?idBeneficio=${id}`)).json())?.Entity?.Beneficio;
    if (!b || !(b.porcentaje > 0)) return null;
    const legal = String(b.legal || ""), dicho = sinTildes(b.titulo_fecha);
    const fecha = (x: string, resta = 0) => new Date(Number(/\d+/.exec(String(x))?.[0] || 0) - resta - 3 * 3600e3).toISOString().slice(0, 10);
    const sinTope = /sin tope/i.test(legal) || /no hay tope|sin tope/i.test(`${b.subtitulo} ${b.bajada}`);
    const tope = sinTope ? 0 : plataNum(/tope[^$]{0,80}\$\s?([\d.]+)/i.exec(legal)?.[1]);
    return {
      clave: "cuentadni" + (ids.length > 1 ? ":" + b.porcentaje : ""), fuente: "Cuenta DNI", nombre: "Cuenta DNI", pct: b.porcentaje,
      dias: /todos/.test(dicho) ? [0, 1, 2, 3, 4, 5, 6] : DIAS_ES.map((n, i) => dicho.includes(n) ? i : -1).filter((i) => i >= 0),
      minimo: plataNum(/(?:m[ií]nim[oa] de compra|compra m[ií]nima)[^$]{0,60}\$\s?([\d.]+)/i.exec(legal)?.[1]),
      tope: tope || null, topePor: tope ? (/por mes|mensual/i.test(legal) ? "month" : /por semana|semanal/i.test(legal) ? "week" : /por d[ií]a/i.test(legal) ? "day" : "transaction") : null,
      topeSinDato: !sinTope && !tope, porBanco: false, topeCompra: null,
      desde: fecha(b.fecha_desde), hasta: fecha(b.fecha_hasta, 1), como: String(b.bajada || "Pagando con la app Cuenta DNI").replace(/\.\s*$/, ""),
      bancos: [], tienda: true, online: false, link: `${B}/contenidos/cdniBeneficios/`,
    };
  }));
  return out.filter(Boolean);
}

async function promosPersonalPay() {
  const L = "https://www.personalpay.com.ar/beneficios";
  const h = await (await pedirWeb(L)).text();
  const m = /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(h);
  if (!m) throw new Error("Personal Pay cambió su página");
  const hallados = new Map<string, any>();
  (function ver(x: any) {
    if (!x || typeof x !== "object") return;
    if (x.title && x.discounts && x.days && esDia(x.title)) hallados.set(String(x.id), x);
    for (const k in x) ver(x[k]);
  })(JSON.parse(m[1]));
  return [...hallados.values()].map((x) => {
    const n = (x.levels || []).find((l: any) => l.code === "LVL00") || x.levels?.[0] || {};
    const tope = plataNum(n.limitAmount ?? x.limitAmount);
    const dicho = sinTildes((x.days || []).join(" "));
    return {
      clave: "personalpay", fuente: "Personal Pay", nombre: "Personal Pay", pct: plataNum(n.value ?? x.discounts),
      dias: /todos/.test(dicho) ? [0, 1, 2, 3, 4, 5, 6] : DIAS_ES.map((d, i) => dicho.includes(d) ? i : -1).filter((i) => i >= 0),
      minimo: Number(n.paymentMin) || 0, tope: tope || null, topePor: tope ? (/semana/i.test(n.usageLimit || "") ? "week" : "month") : null, porBanco: false, topeCompra: null,
      desde: hoyAR(), hasta: String(x.dueDate || "").slice(0, 10),
      como: "Con QR, tarjeta Visa o NFC de Personal Pay" + (n.usageLimit ? `, ${String(n.usageLimit).toLowerCase()}` : ""),
      bancos: [], tienda: true, online: true, link: L,
    };
  }).filter((x) => x.pct > 0 && x.pct < 100);
}

let promosCache: { t: number; ms: number; d: any } | null = null;
async function promos() {
  if (promosCache && Date.now() - promosCache.t < promosCache.ms && promosCache.d.dia === hoyAR()) return promosCache.d;
  const F: [string, () => Promise<any[]>][] = [["MODO", promosModo], ["Cuenta DNI", promosCuentaDni], ["Personal Pay", promosPersonalPay]];
  const r = await Promise.allSettled(F.map(([, f]) => f()));
  const faltan = F.filter((_, i) => r[i].status === "rejected").map(([n]) => n);   // la app sigue con lo último que vio de esas
  r.forEach((x, i) => { if (x.status === "rejected") console.error("promos", F[i][0], String(x.reason)); });
  const hoy = hoyAR(), porClave = new Map<string, any>();
  for (const p of r.flatMap((x) => x.status === "fulfilled" ? x.value : [])) {
    p.proximo = proximoDia(p.dias, p.desde, p.hasta, hoy);
    if (!p.proximo) continue;
    // dos con la misma clave (la de este mes y la que viene): queda la que se puede usar antes
    const ya = porClave.get(p.clave); if (!ya || p.proximo < ya.proximo) porClave.set(p.clave, p);
  }
  const d = { dia: hoy, hora: new Date().toISOString(), faltan, promos: [...porClave.values()].sort((a, b) => a.proximo < b.proximo ? -1 : a.proximo > b.proximo ? 1 : b.pct - a.pct) };
  promosCache = { t: Date.now(), ms: faltan.length ? 5 * 60e3 : 3 * 3600e3, d };
  return d;
}

// Lo que cada cuenta tildó (y las promos que cargó a mano), para verlo igual en la computadora y en el celular
async function ajustes(c: any) {
  const yo = await cuentaDe(c);
  if (c.ajustes && typeof c.ajustes === "object") {
    if (JSON.stringify(c.ajustes).length > 8000) throw new Aviso("Son demasiadas promos para guardar");
    await db(`pd_cuentas?id=eq.${yo}`, { method: "PATCH", body: JSON.stringify({ ajustes: c.ajustes }) });
    return { ok: true };
  }
  const [f] = await db(`pd_cuentas?select=ajustes&id=eq.${yo}`) || [];
  return { ajustes: f?.ajustes || null };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const c = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const accion = new URL(req.url).searchParams.get("do") || c.do;
    if (accion === "promos") return json(await promos());
    if (accion === "ajustes") return json(await ajustes(c));
    return json({ error: "Acción desconocida" }, 400);
  } catch (e) {
    if (e instanceof Aviso) return json({ error: e.message, sesion: e instanceof SinSesion }, 400);
    return json({ error: String((e as Error).message || e) }, 502);
  }
});
