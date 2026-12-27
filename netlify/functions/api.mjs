// HomeStay PMS - API (Netlify Functions v2 + Netlify Blobs)
// Tetapkan ADMIN_PASSWORD di Netlify: Site configuration > Environment variables
import { getStore } from "@netlify/blobs";
import { createHash, timingSafeEqual, randomBytes, randomInt, scryptSync } from "node:crypto";

export const config = { path: "/api" };

const J = (d, s = 200) =>
  new Response(JSON.stringify(d), {
    status: s,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
const err = (e, s = 400) => J({ e }, s);
const todayKL = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date());
const okImg = (s) =>
  typeof s === "string" && /^data:image\/(jpeg|png|webp);base64,/.test(s) && s.length < 1500000;
const store = (name) => getStore({ name, consistency: "strong" });
const h = (s) => createHash("sha256").update(String(s)).digest();
const mask = (n) => {
  const p = String(n || "").trim().split(/\s+/);
  return p.length > 1 ? p[0] + " " + p.slice(1).map((w) => w[0] + ".").join(" ") : p[0];
};
const p4ok = (x, b) => {
  const d = String(x.ph || "").replace(/\D/g, "");
  return d.length >= 4 && String(b.p4 || "") === d.slice(-4);
};

const hashPw = (p, salt) => scryptSync(String(p), salt, 32).toString("hex");
const pwOk = (r, p) => { try { return timingSafeEqual(Buffer.from(hashPw(p, r.salt), "hex"), Buffer.from(r.hash, "hex")); } catch { return false; } };
const pwStrong = (p) => String(p).length >= 10 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p);
const UID = /^[a-z0-9._-]{3,20}$/;
const ROLES = ["admin", "staff", "cleaner"];

const phase = (x) => {
  const e = new Date(x.o + "T00:00:00Z"); e.setUTCDate(e.getUTCDate() + 7);
  return todayKL() <= e.toISOString().slice(0, 10) ? "stay" : "plat";
};
const sendWA = async (to, code) => {
  const t = process.env.WA_TOKEN, pid = process.env.WA_PHONE_ID;
  if (!t || !pid) throw new Error("WhatsApp belum disambung");
  const r = await fetch(`https://graph.facebook.com/v21.0/${pid}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: "Bearer " + t },
    body: JSON.stringify({
      messaging_product: "whatsapp", to, type: "template",
      template: {
        name: process.env.WA_TEMPLATE || "otp_hms", language: { code: process.env.WA_LANG || "ms" },
        components: [
          { type: "body", parameters: [{ type: "text", text: code }] },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
        ],
      },
    }),
  });
  if (!r.ok) throw new Error("WA " + r.status);
};

const ALLR = (d) => [...d.rooms, ...(d.orooms || [])];
const addDay = (s, n) => { const t = new Date(s + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// sama seperti kalendar admin: tutup manual, atau ada tempahan
const badNight = (d, id, s) => {
  const ov = ((d.bcst || {})[id] || {})[s];
  const any = d.bk.some((z) => z.rm === id && z.s !== "batal" && z.i <= s && z.o > s);
  const act = d.bk.some((z) => z.rm === id && z.s !== "batal" && z.s !== "keluar" && z.i <= s && z.o > s);
  return (ov ? ov !== "o" : any) || act;
};
const ranges = (d, id, T) => {
  const out = []; let st = null;
  for (let k = 0; k < 400; k++) {
    const s = addDay(T, k), bad = badNight(d, id, s);
    if (bad && st === null) st = s;
    if (!bad && st !== null) { out.push([st, s]); st = null; }
  }
  if (st !== null) out.push([st, addDay(T, 400)]);
  return out;
};

export default async (req) => {
  const url = new URL(req.url);
  const a = url.searchParams.get("a");
  const S = store("hms-state"), C = store("hms-checkin"), F = store("hms-fix"), I = store("hms-id"), R = store("hms-rl"), O = store("hms-otp"), RCI = store("hms-rcimg"), RCM = store("hms-rcm"), COI = store("hms-coimg"), COM = store("hms-com"), RQM = store("hms-rq"), U = store("hms-users");

  const pw = (process.env.ADMIN_PASSWORD || process.env["ADMIN-PASSWORD"] || "").trim();
  const xa = req.headers.get("x-admin") || "";
  let role = pw && timingSafeEqual(h(xa), h(pw)) ? "admin" : "";
  const ip = (req.headers.get("x-nf-client-connection-ip") || "x").replace(/[^\w.:]/g, "_");

  // had cubaan gagal: 5 kali / 10 minit
  const blocked = async (k, m = 5) => {
    const r = await R.get(k, { type: "json" });
    return !!r && Date.now() - r.t < 6e5 && r.n >= m;
  };
  const fail = async (k) => {
    const r = await R.get(k, { type: "json" });
    const n = r && Date.now() - r.t < 6e5 ? r.n + 1 : 1;
    await R.setJSON(k, { n, t: Date.now() });
  };

  let b = {};
  if (req.method === "POST") {
    try { b = await req.json(); } catch { return err("Data tidak sah"); }
  }

  // sesi log masuk berperanan (admin / staf / pembersih)
  if (!role && /^[0-9a-f]{32}$/.test(xa)) {
    const ss = await O.get("as-" + xa, { type: "json" });
    if (ss && ss.exp > Date.now()) {
      const ur = ss.u === "admin" ? { role: "admin" } : await U.get("u-" + ss.u, { type: "json" });
      if (ur) role = ur.role;
    }
  }

  const state = async () => (await S.get("state", { type: "json" })) || { v: 0, data: null };
  const all = async (st) => {
    const { blobs } = await st.list();
    const rows = await Promise.all(blobs.map((x) => st.get(x.key, { type: "json" })));
    return rows.filter(Boolean);
  };

  try {
    // semakan status kata laluan (tidak mendedahkan nilai): buka /api?a=pwstatus
    if (a === "pwstatus") {
      const raw = process.env.ADMIN_PASSWORD || process.env["ADMIN-PASSWORD"] || "";
      let blobs = "ok";
      try { await S.get("state"); } catch (e) { blobs = String((e && e.name) || "Error") + ": " + String((e && e.message) || e).slice(0, 200); }
      return J({ set: raw.length > 0, spaces: raw !== raw.trim(), blobs });
    }

    // ---------- AWAM (halaman tetamu) ----------
    // ---------- halaman awam #tempah ----------
    if (a === "pub") {
      const T = todayKL(), d = (await state()).data;
      if (!d) return err("Sistem belum sedia", 409);
      const busy = {};
      for (const r of d.rooms) busy[r.id] = ranges(d, r.id, T);
      return J({ t: T, n: d.site?.n || "", rooms: d.rooms.map((r) => ({ id: r.id, n: r.n, r: r.r })), busy });
    }
    if (a === "pubreq" && req.method === "POST") {
      const T = todayKL(), d = (await state()).data;
      if (!d) return err("Sistem belum sedia", 409);
      if (await blocked("pub-" + ip, 3)) return err("Terlalu banyak permintaan. Cuba lagi sebentar", 429);
      const g = String(b.g || "").trim().slice(0, 60), ph = String(b.ph || "").trim().slice(0, 20);
      const rm = +b.rm, i = String(b.i || ""), o = String(b.o || "");
      const nn = Math.round((new Date(o) - new Date(i)) / 864e5);
      if (!g || ph.replace(/\D/g, "").length < 9) return err("Isi nama dan no. telefon yang sah");
      if (!d.rooms.some((r) => r.id === rm) || !/^\d{4}-\d\d-\d\d$/.test(i) || !/^\d{4}-\d\d-\d\d$/.test(o) || i < T || !(nn >= 1 && nn <= 30)) return err("Tarikh atau bilik tidak sah");
      for (let t = i; t < o; t = addDay(t, 1)) if (badNight(d, rm, t)) return err("Bilik tidak tersedia pada tarikh itu. Cuba tarikh lain");
      if ((await all(RQM)).length >= 50) return err("Sila hubungi kami terus");
      await fail("pub-" + ip);
      const k = "rq-" + Date.now();
      await RQM.setJSON(k, { k, tk: ph, g, ph, rm, i, o, pax: Math.min(20, Math.max(1, +b.pax || 1)), note: String(b.note || "").slice(0, 300), t: new Date().toISOString() });
      return J({ ok: 1 });
    }

    if (a === "guest") {
      const T = todayKL(), s = await state(), d = s.data;
      if (!d) return J({ t: T, n: "", list: [], inn: [] });
      const ci = new Set((await all(C)).map((r) => r.id));
      // hanya tetamu hari ini, bilik sedia, ada no. telefon; nama disamarkan
      const list = d.bk
        .filter((x) => x.s === "tempah" && x.i <= addDay(T, 14) && x.o > T && x.ph && !ci.has(x.id))
        .sort((p, q) => p.i.localeCompare(q.i))
        .map((x) => ({ id: x.id, g: mask(x.g), i: x.i, r: !!x.rd && x.i <= T }));
      const inn = d.bk
        .filter((x) => (ci.has(x.id) || (x.s === "masuk" && x.v)) && x.s !== "keluar" && x.o >= T && x.ph)
        .map((x) => ({ id: x.id, g: mask(x.g) }));
      const rcs = await all(RCM), cos = new Set((await all(COM)).map((r) => r.id));
      const rows = d.bk
        .filter((x) => x.ph && x.s === "tempah" && !ci.has(x.id) && x.rd && x.i <= T && x.o >= T)
        .map((x) => ({
          id: x.id, g: mask(x.g), i: x.i, o: x.o, dep: +x.dep || 0, rc: rcs.filter((r) => r.id === x.id).length,
          st: cos.has(x.id) ? "out" : x.s === "masuk" || ci.has(x.id) ? "masuk" : "tiba",
        }));
      return J({ t: T, n: (d.site && d.site.n) || "", rows, list, inn });
    }

    if (a === "checkin" && req.method === "POST") {
      const id = +b.id, T = todayKL(), d = (await state()).data;
      if (!d) return err("Sistem belum sedia", 409);
      const x = d.bk.find((z) => z.id === id);
      if (!x || x.s !== "tempah") return err("Tempahan tidak ditemui atau sudah daftar masuk", 409);
      if (!x.rd || x.i > T) return err("Bilik belum siap", 409);
      if (await blocked("p4-" + id)) return err("Terlalu banyak cubaan. Cuba lagi sebentar", 429);
      if (!p4ok(x, b)) { await fail("p4-" + id); return err("4 digit telefon tidak sepadan", 403); }
      if (!okImg(b.img)) return err("Gambar ID tidak sah atau terlalu besar");
      if (await C.get("ci-" + id)) return err("Sudah daftar masuk", 409);
      await I.set("img-" + id, b.img);
      await C.setJSON("ci-" + id, {
        id, dt: String(b.dt || "").slice(0, 40), ci: new Date().toISOString(), img: true,
      });
      const r = ALLR(d).find((z) => z.id === x.rm) || { n: "", r: 0 };
      const n = Math.max(1, Math.round((new Date(x.o) - new Date(x.i)) / 864e5));
      const tot = n * r.r + (x.ch || []).reduce((p, c) => p + (+c.a || 0), 0);
      return J({ ok: 1, room: r.n, o: x.o, bal: Math.max(0, tot - (x.p || 0)) });
    }

    if (a === "fix" && req.method === "POST") {
      const id = +b.id, d = (await state()).data;
      if (!d) return err("Sistem belum sedia", 409);
      const x = d.bk.find((z) => z.id === id);
      const c = await C.get("ci-" + id, { type: "json" });
      if (!x || !(c || (x.s === "masuk" && x.v))) return err("Tetamu tidak ditemui", 409);
      if (await blocked("p4-" + id)) return err("Terlalu banyak cubaan. Cuba lagi sebentar", 429);
      if (!p4ok(x, b)) { await fail("p4-" + id); return err("4 digit telefon tidak sepadan", 403); }
      const note = String(b.note || "").slice(0, 300);
      if (!note && !b.img) return err("Tulis pembetulan atau muat naik gambar");
      if (b.img) {
        if (!okImg(b.img)) return err("Gambar ID tidak sah atau terlalu besar");
        await I.set("img-" + id, b.img);
        if (c) await C.setJSON("ci-" + id, { ...c, img: true });
      }
      await F.setJSON("fix-" + id, { id, note, img: !!b.img, t: new Date().toISOString() });
      return J({ ok: 1 });
    }

    // ---------- PAPAN TETAMU: resit deposit dan check out ----------
    if ((a === "gdep" || a === "gco") && req.method === "POST") {
      const id = +b.id, d = (await state()).data;
      if (!d) return err("Sistem belum sedia", 409);
      const x = d.bk.find((z) => z.id === id);
      if (!x || x.s === "batal" || x.s === "keluar" || !x.ph) return err("Tempahan tidak ditemui", 409);
      if (await blocked("p4-" + id)) return err("Terlalu banyak cubaan. Cuba lagi sebentar", 429);
      if (!p4ok(x, b)) { await fail("p4-" + id); return err("4 digit telefon tidak sepadan", 403); }
      const imgs = Array.isArray(b.imgs) ? b.imgs : [];
      if (imgs.length < 1 || imgs.length > 5 || !imgs.every(okImg)) return err("Muat naik 1 hingga 5 gambar yang sah");
      if (imgs.join("").length > 5e6) return err("Gambar terlalu besar");
      if (a === "gdep") {
        const { blobs } = await RCM.list({ prefix: "rc-" + id + "-" });
        if (blobs.length + imgs.length > 5) return err("Had 5 resit. Baki ruang: " + (5 - blobs.length));
        for (let i = 0; i < imgs.length; i++) {
          const k = "rc-" + id + "-" + (Date.now() + i);
          await RCI.set(k, imgs[i]);
          await RCM.setJSON(k, { k, id, t: new Date().toISOString() });
        }
        return J({ ok: 1 });
      }
      if (!((await C.get("ci-" + id)) || x.s === "masuk")) return err("Belum daftar masuk", 409);
      if (await COM.get("co-" + id)) return err("Sudah check out", 409);
      for (let i = 0; i < imgs.length; i++) await COI.set("co-" + id + "-" + (i + 1), imgs[i]);
      await COM.setJSON("co-" + id, { id, t: new Date().toISOString(), note: String(b.note || "").slice(0, 500), n: imgs.length });
      return J({ ok: 1 });
    }

    // ---------- PORTAL TETAMU (OTP WhatsApp) ----------
    const nm = (n) => { const d = String(n || "").replace(/\D/g, ""); return d[0] === "0" ? "6" + d : d; };
    const live = (x) => !!x && x.s !== "batal";
    const byTk = async (tk) => {
      const d = (await state()).data;
      return d && /^[0-9a-f]{16}$/.test(String(tk)) ? { d, x: d.bk.find((z) => z.tk === tk) } : {};
    };
    // ---------- #extetamu: padanan no. telefon dalam folio ----------
    const T0 = todayKL();
    const mineOf = async (ph) => {
      const d = (await state()).data, me = nm(ph);
      return me.length < 9 || !d ? [] : d.bk.filter((z) => z.ph && nm(z.ph) === me && z.s !== "batal");
    };
    const pick = (mine) => {
      const sc = (z) => (z.i <= T0 && T0 <= z.o ? 0 : z.i > T0 ? 1 : 2);
      return mine.filter((z) => phase(z) === "stay")
        .sort((p, q) => sc(p) - sc(q) || (sc(p) === 1 ? p.i.localeCompare(q.i) : q.o.localeCompare(p.o)))[0];
    };
    if (a === "extlogin" && req.method === "POST") {
      if (await blocked("ex-" + ip, 8)) return err("Terlalu banyak cubaan. Cuba lagi dalam 10 minit", 429);
      const mine = await mineOf(b.ph), me = nm(b.ph);
      if (!mine.length) { await fail("ex-" + ip); return err("No. telefon tidak dijumpai dalam tempahan", 403); }
      const cur = pick(mine);
      if (cur) {
        const s = randomBytes(16).toString("hex");
        await O.setJSON("ses-" + s, { id: cur.id, ph: me, exp: Date.now() + 6 * 36e5, otp: false });
        return J({ s });
      }
      if (await blocked("otp-" + me, 3)) return err("Terlalu banyak permintaan OTP. Cuba lagi dalam 10 minit", 429);
      await fail("otp-" + me);
      const code = String(randomInt(100000, 1000000));
      await O.setJSON("otp-" + me, { h: h(code + me).toString("hex"), exp: Date.now() + 3e5, n: 0 });
      try { await sendWA(me, code); } catch (e) { console.error(e); return err("Tidak dapat hantar OTP. Hubungi tuan rumah", 502); }
      return J({ otp: 1 });
    }
    if (a === "extver" && req.method === "POST") {
      const mine = await mineOf(b.ph), me = nm(b.ph);
      if (!mine.length) return err("No. telefon tidak dijumpai dalam tempahan", 403);
      const o = await O.get("otp-" + me, { type: "json" });
      if (!o || o.exp < Date.now() || o.n >= 5) return err("Kod OTP tamat tempoh. Minta kod baharu", 403);
      if (h(String(b.code) + me).toString("hex") !== o.h) {
        await O.setJSON("otp-" + me, { ...o, n: o.n + 1 });
        return err("Kod OTP salah", 403);
      }
      await O.delete("otp-" + me);
      const last = mine.sort((p, q) => q.o.localeCompare(p.o))[0];
      const s = randomBytes(16).toString("hex");
      await O.setJSON("ses-" + s, { id: last.id, ph: me, exp: Date.now() + 6 * 36e5, otp: true });
      return J({ s });
    }
    if (a === "portal" || ((a === "rcup" || a === "pco" || a === "tbreq") && req.method === "POST")) {
      const sid = String((a === "portal" ? url.searchParams.get("s") : b.s) || "");
      const ss = /^[0-9a-f]{32}$/.test(sid) ? await O.get("ses-" + sid, { type: "json" }) : null;
      const d = (await state()).data;
      const x = ss && ss.exp > Date.now() && d ? d.bk.find((z) => z.id === ss.id) : null;
      if (!live(x)) return err("Sesi tamat. Sila sahkan semula", 401);
      if (phase(x) === "plat" && !ss.otp) return err("Sesi tamat. Sila sahkan semula dengan OTP", 401);
      if (phase(x) === "plat") {
        const T = todayKL();
        if (a === "tbreq") {
          const rm = +b.rm, i = String(b.i || ""), o = String(b.o || "");
          const r = d.rooms.find((z) => z.id === rm);
          const nn = Math.round((new Date(o) - new Date(i)) / 864e5);
          if (!r || !/^\d{4}-\d\d-\d\d$/.test(i) || !/^\d{4}-\d\d-\d\d$/.test(o) || i < T || !(nn >= 1 && nn <= 30)) return err("Tarikh atau bilik tidak sah");
          let shut = false;
          for (let t = i; t < o && !shut; t = addDay(t, 1)) if (badNight(d, rm, t)) shut = true;
          if (shut) return err("Bilik tidak tersedia pada tarikh itu. Cuba tarikh lain");
          if ((await all(RQM)).filter((q) => q.tk === ss.ph).length >= 3) return err("Anda sudah ada 3 permintaan menunggu. Kami akan hubungi anda");
          const k = "rq-" + Date.now();
          await RQM.setJSON(k, { k, tk: ss.ph, g: x.g, ph: x.ph, rm, i, o, pax: Math.min(20, Math.max(1, +b.pax || 1)), note: String(b.note || "").slice(0, 300), t: new Date().toISOString() });
          return J({ ok: 1 });
        }
        if (a !== "portal") return err("Pautan ini hanya untuk tetamu semasa penginapan", 403);
        const me = ss.ph;
        const stays = d.bk.filter((z) => nm(z.ph) === me && z.s !== "batal").sort((p, q) => q.i.localeCompare(p.i)).slice(0, 20).map((z) => {
          const r = ALLR(d).find((y) => y.id === z.rm) || { n: "" };
          return { i: z.i, o: z.o, room: r.n, s: z.s, n: Math.max(1, Math.round((new Date(z.o) - new Date(z.i)) / 864e5)) };
        });
        const busy = {};
        for (const r of d.rooms) busy[r.id] = ranges(d, r.id, T);
        const st = d.site || {};
        return J({ ph: "plat", t: T, n: st.n || "", w: st.w || "", bk: st.bk || "", sv: st.sv || null, g: x.g, rooms: d.rooms.map((r) => ({ id: r.id, n: r.n, t: r.t, r: r.r })), busy, stays });
      }
      if (a === "tbreq") return err("Tempahan terus dibuka selepas penginapan anda tamat", 403);
      const { blobs } = await RCM.list({ prefix: "rc-" + x.id + "-" });
      if (a === "rcup") {
        if (blobs.length >= 5) return err("Had 5 resit dicapai. Hubungi tuan rumah");
        if (!okImg(b.img)) return err("Gambar tidak sah atau terlalu besar");
        const k = "rc-" + x.id + "-" + Date.now();
        await RCI.set(k, b.img);
        await RCM.setJSON(k, { k, id: x.id, t: new Date().toISOString() });
        return J({ ok: 1 });
      }
      if (a === "pco") {
        const imgs = Array.isArray(b.imgs) ? b.imgs : [];
        if (imgs.length < 1 || imgs.length > 5 || !imgs.every(okImg) || imgs.join("").length > 5e6) return err("Muat naik 1 hingga 5 gambar yang sah");
        if (!((await C.get("ci-" + x.id)) || x.s === "masuk")) return err("Belum daftar masuk", 409);
        if (await COM.get("co-" + x.id)) return err("Sudah check out", 409);
        for (let i = 0; i < imgs.length; i++) await COI.set("co-" + x.id + "-" + (i + 1), imgs[i]);
        await COM.setJSON("co-" + x.id, { id: x.id, t: new Date().toISOString(), note: String(b.note || "").slice(0, 500), n: imgs.length });
        return J({ ok: 1 });
      }
      const rc = (await Promise.all(blobs.map((z) => RCM.get(z.key, { type: "json" })))).filter(Boolean).map((z) => ({ t: z.t }));
      const r = ALLR(d).find((z) => z.id === x.rm) || { n: "", r: 0 };
      const n = Math.max(1, Math.round((new Date(x.o) - new Date(x.i)) / 864e5)), c = x.ch || [];
      return J({
        n: (d.site && d.site.n) || "", w: (d.site && d.site.w) || "", g: x.g, room: r.n, i: x.i, o: x.o,
        ph: "stay", nights: n, s: x.s, inh: x.s === "masuk" || !!(await C.get("ci-" + x.id)), co: !!(await COM.get("co-" + x.id)), rate: r.r, ch: c, tot: n * r.r + c.reduce((p, z) => p + (+z.a || 0), 0), p: x.p || 0, rc,
      });
    }

    // ---------- LOG MASUK BERPERANAN ----------
    if (a === "login" && req.method === "POST") {
      const u = String(b.u || "").trim().toLowerCase().slice(0, 20), p = String(b.p || "");
      if (await blocked("lg-" + ip, 8)) return err("Terlalu banyak cubaan. Cuba lagi dalam 10 minit", 429);
      let ok = null;
      if (u === "admin") { if (pw && timingSafeEqual(h(p), h(pw))) ok = { u: "admin", n: "Pemilik", role: "admin" }; }
      else {
        const r = UID.test(u) ? await U.get("u-" + u, { type: "json" }) : null;
        if (r && pwOk(r, p)) ok = r;
      }
      if (!ok) { await fail("lg-" + ip); return err("ID atau kata laluan salah", 401); }
      const s = randomBytes(16).toString("hex");
      await O.setJSON("as-" + s, { u: ok.u, exp: Date.now() + 12 * 36e5 });
      return J({ s, role: ok.role, n: ok.n, u: ok.u });
    }

    // ---------- ADMIN ----------
    if (!role) {
      if (await blocked("ip-" + ip)) return err("Terlalu banyak cubaan. Cuba lagi dalam 10 minit", 429);
      if (req.headers.get("x-admin")) await fail("ip-" + ip);
      return err("Tidak dibenarkan", 401);
    }

    if (a === "ping") return J({ ok: 1, role });
    if (a === "logout") { if (/^[0-9a-f]{32}$/.test(xa)) await O.delete("as-" + xa); return J({ ok: 1 }); }

    // pembersih: hanya lihat status bilik dan tandakan bersih
    if (role === "cleaner") {
      if (a === "load") {
        const s = await state(), d = s.data;
        const cd = d ? {
          rooms: d.rooms.map((r) => ({ id: r.id, n: r.n, t: r.t, r: 0, k: r.k })),
          bk: d.bk.filter((x) => x.s !== "batal" && x.s !== "keluar").map((x) => ({ id: x.id, rm: x.rm, i: x.i, o: x.o, s: x.s, ch: [] })),
          orooms: [], ch: {}, nid: 1, site: { n: (d.site && d.site.n) || "" }, bcst: {},
        } : null;
        return J({ v: s.v, data: cd, ci: [], fix: [], rc: [], co: [], rq: [] });
      }
      if (a === "clean" && req.method === "POST") {
        const s = await state(), d = s.data, r = d && ALLR(d).find((z) => z.id === +b.id);
        if (!r) return err("Bilik tidak ditemui", 404);
        r.k = 0;
        await S.setJSON("state", { v: s.v + 1, data: d });
        return J({ v: s.v + 1 });
      }
      return err("Tidak dibenarkan untuk peranan ini", 403);
    }

    // pengurusan pengguna: admin sahaja
    if (/^u(list|add|del|pw)$/.test(a)) {
      if (role !== "admin") return err("Hanya admin boleh urus pengguna", 403);
      if (a === "ulist") {
        const rows = await all(U);
        return J({ list: rows.map((x) => ({ u: x.u, n: x.n, role: x.role })).sort((p, q) => p.u.localeCompare(q.u)) });
      }
      const u = String(b.u || "").trim().toLowerCase();
      if (!UID.test(u) || u === "admin") return err("ID mesti 3-20 aksara (huruf kecil, nombor, titik, sempang) dan bukan 'admin'");
      if (a === "uadd") {
        if (!ROLES.includes(b.role)) return err("Peranan tidak sah");
        if (!pwStrong(b.p)) return err("Kata laluan mesti 10+ aksara dengan huruf besar, kecil dan nombor");
        if (await U.get("u-" + u)) return err("ID sudah wujud", 409);
        const salt = randomBytes(16).toString("hex");
        await U.setJSON("u-" + u, { u, n: String(b.n || u).slice(0, 40), role: b.role, salt, hash: hashPw(b.p, salt), t: new Date().toISOString() });
        return J({ ok: 1 });
      }
      const r = await U.get("u-" + u, { type: "json" });
      if (!r) return err("ID tidak ditemui", 404);
      if (a === "upw") {
        if (!pwStrong(b.p)) return err("Kata laluan mesti 10+ aksara dengan huruf besar, kecil dan nombor");
        const salt = randomBytes(16).toString("hex");
        await U.setJSON("u-" + u, { ...r, salt, hash: hashPw(b.p, salt) });
        return J({ ok: 1 });
      }
      await U.delete("u-" + u);
      return J({ ok: 1 });
    }

    if (a === "load") {
      const s = await state();
      return J({ v: s.v, data: s.data, ci: await all(C), fix: await all(F), rc: await all(RCM), co: await all(COM), rq: await all(RQM) });
    }

    if (a === "save" && req.method === "POST") {
      const d = b.data;
      if (!d || !Array.isArray(d.bk) || !Array.isArray(d.rooms)) return err("Data tidak sah");
      const s = await state();
      if (s.v !== +b.bv) return J({ e: "Konflik", v: s.v }, 409);
      await S.setJSON("state", { v: s.v + 1, data: d });
      // simpan gambar ID 30 hari selepas tarikh check out, kemudian padam (PDPA)
      const had = new Date(new Date(todayKL()) - 30 * 864e5).toISOString().slice(0, 10);
      const out = new Set(d.bk.filter((x) => x.s === "keluar" && x.o < had).map((x) => x.id));
      if (out.size) {
        const { blobs } = await I.list({ prefix: "img-" });
        for (const { key } of blobs) {
          const id = +key.slice(4);
          if (!out.has(id)) continue;
          await I.delete(key);
          const c = await C.get("ci-" + id, { type: "json" });
          if (c) await C.setJSON("ci-" + id, { ...c, img: false });
        }
      }
      return J({ v: s.v + 1 });
    }

    if (a === "img") {
      const img = await I.get("img-" + +url.searchParams.get("id"));
      return J({ img: img || null });
    }

    if (a === "idput" && req.method === "POST") {
      const id = +b.id;
      if (!(await state()).data?.bk.some((x) => x.id === id)) return err("Tempahan tidak ditemui", 404);
      if (!okImg(b.img)) return err("Gambar ID tidak sah atau terlalu besar");
      await I.set("img-" + id, b.img);
      const c = await C.get("ci-" + id, { type: "json" });
      if (c) await C.setJSON("ci-" + id, { ...c, img: true });
      return J({ ok: 1 });
    }

    if (a === "delimg" && req.method === "POST") {
      const id = +b.id;
      await I.delete("img-" + id);
      const c = await C.get("ci-" + id, { type: "json" });
      if (c) await C.setJSON("ci-" + id, { ...c, img: false });
      return J({ ok: 1 });
    }

    if (a === "delfix" && req.method === "POST") {
      await F.delete("fix-" + +b.id);
      return J({ ok: 1 });
    }

    if (a === "rcadd" && req.method === "POST") {
      const id = +b.id, imgs = Array.isArray(b.imgs) ? b.imgs : [];
      if (!imgs.length || !imgs.every(okImg) || imgs.join("").length > 5e6) return err("Gambar tidak sah atau terlalu besar");
      const { blobs } = await RCM.list({ prefix: "rc-" + id + "-" });
      if (blobs.length + imgs.length > 5) return err("Had 5 resit. Baki ruang: " + (5 - blobs.length));
      const rc = [];
      for (let i = 0; i < imgs.length; i++) {
        const k = "rc-" + id + "-" + (Date.now() + i), m = { k, id, t: new Date().toISOString() };
        await RCI.set(k, imgs[i]); await RCM.setJSON(k, m); rc.push(m);
      }
      return J({ ok: 1, rc });
    }
    if (a === "rqdel" && req.method === "POST") {
      const k = String(b.k);
      if (!/^rq-\d+$/.test(k)) return err("Tidak sah");
      await RQM.delete(k);
      return J({ ok: 1 });
    }
    if (a === "coimg") {
      const k = String(url.searchParams.get("k"));
      if (!/^co-\d+-\d+$/.test(k)) return err("Tidak sah");
      return J({ img: (await COI.get(k)) || null });
    }
    if (a === "rcimg") {
      const k = String(url.searchParams.get("k"));
      if (!/^rc-\d+-\d+$/.test(k)) return err("Tidak sah");
      return J({ img: (await RCI.get(k)) || null });
    }
    if (a === "rcdel" && req.method === "POST") {
      const k = String(b.k);
      if (!/^rc-\d+-\d+$/.test(k)) return err("Tidak sah");
      await RCI.delete(k); await RCM.delete(k);
      return J({ ok: 1 });
    }

    return err("Tindakan tidak dikenali", 404);
  } catch (e) {
    console.error(e);
    return err("Ralat pelayan", 500);
  }
};
