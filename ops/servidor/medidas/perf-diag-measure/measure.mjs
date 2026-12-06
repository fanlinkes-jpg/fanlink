import { PGlite } from "/workspace/pr-check/notifs/node_modules/@electric-sql/pglite/dist/index.js";
import { readdirSync, readFileSync } from "node:fs";
const REPO = "/workspace/pr-check/perf-diag";
const { listChats, saveChatRead, listPendingOutbounds, listRecentMatches } = await import(`${REPO}/server/of-sessions/sync/chat-store.ts`);
const [C, T, M] = process.argv.slice(2).map(Number);
const pg = new PGlite();
await pg.waitReady;
for (const f of readdirSync(`${REPO}/migrations`).filter((x) => x.endsWith(".sql")).sort()) {
  await pg.exec(readFileSync(`${REPO}/migrations/${f}`, "utf8"));
}
const sql = {
  query: async (text, params = []) => (await pg.query(text, params)).rows,
  isolate: async (fn) => fn({ query: async (t, p = []) => (await pg.query(t, p)).rows }),
};
const ids = Array.from({ length: C }, (_, i) => `creator-${i}`);
for (const c of ids) {
  await pg.query(`insert into of_chat_thread (creator_id, thread_key, fan_key, fan_name, last_message_at, excerpt, unread, synced_at, last_from_fan)
    select $1, 'fan'||g, 'fan'||g, 'Fan '||g, now() - (g||' minutes')::interval, 'hola que tal', 0, now(), true from generate_series(1,$2) g`, [c, T]);
  await pg.query(`insert into of_chat_message (creator_id, message_key, thread_key, fan_key, from_fan, body, sent_at, synced_at)
    select $1, 'm'||t||'_'||m, 'fan'||t, 'fan'||t, (m % 2 = 0), repeat('texto de mensaje ', 6), now() - ((t*100+m)||' seconds')::interval, now()
    from generate_series(1,$2) t, generate_series(1,$3) m`, [c, T, M]);
}
await pg.exec("analyze");
const total = (await pg.query("select count(*)::int n from of_chat_message")).rows[0].n;
async function time(label, fn, runs = 5) {
  await fn();
  const ts = [];
  for (let i = 0; i < runs; i++) { const s = performance.now(); await fn(); ts.push(performance.now() - s); }
  ts.sort((a, b) => a - b);
  console.log(`${label}: mediana ${ts[Math.floor(runs / 2)].toFixed(1)} ms (min ${ts[0].toFixed(1)}, max ${ts.at(-1).toFixed(1)})`);
}
console.log(`ESCALA creadoras=${C} hilos/creadora=${T} msgs/hilo=${M} total_mensajes=${total}`);
const open = { creatorId: ids[0], threadKey: "fan1" };
let res;
await time("listChats digest (todas las creadoras)", async () => { res = await listChats(sql, ids, { messages: "digest", open }); });
console.log(`  JSON hilos=${(JSON.stringify(res.threads).length/1024).toFixed(0)} KB, mensajes=${(JSON.stringify(res.messages).length/1024).toFixed(0)} KB`);
console.log(`  filas hilos=${res.threads.length} mensajes digest=${res.messages.length} JSON=${(JSON.stringify(res).length / 1024).toFixed(0)} KB`);
await time("  solo las 6 consultas information_schema", async () => {
  for (const [t, c] of [["of_chat_thread","last_seen_at"],["of_chat_thread","sub_started_at"],["of_chat_message","hidden"],["of_chat_message","pinned"],["of_chat_message","bookmarked"],["of_chat_message","unsended"]])
    await pg.query("select column_name from information_schema.columns where table_name = $1 and column_name = $2", [t, c]);
});
await time("  solo select hilos", async () => { await pg.query("select * from of_chat_thread where creator_id = any($1) order by last_message_at desc nulls last", [ids]); });
await time("cursor SSE max(synced_at) x3 tablas", async () => { await pg.query(`select greatest((select max(synced_at) from of_chat_message),(select max(synced_at) from of_chat_thread),(select max(updated_at) from of_fan_note))::text as cursor`); });
await time("saveChatRead: select message_key de la creadora", async () => { await pg.query("select message_key from of_chat_message where creator_id = $1", [ids[0]]); });
await time("pendientes+matches", async () => { await listPendingOutbounds(sql, ids); await listRecentMatches(sql, ids); });
// saveChatRead con 20 mensajes iguales (re-lectura sin cambios) y comprobacion del cursor
const msgs = Array.from({ length: 20 }, (_, i) => ({ messageKey: `m1_${i + 1}`, threadKey: "fan1", fanKey: "fan1", fromFan: i % 2 === 0, body: "texto de mensaje", sentAt: new Date(Date.now() - i * 1000).toISOString(), priceCents: null, purchased: null, seen: null, automatic: null }));
const thr = [{ threadKey: "fan1", fanKey: "fan1", fanHandle: null, fanName: "Fan 1", lastMessageAt: new Date().toISOString(), excerpt: "x", unread: 0, lastFromFan: true }];
const cur = async () => (await pg.query(`select greatest((select max(synced_at) from of_chat_message),(select max(synced_at) from of_chat_thread))::text c`)).rows[0].c;
const before = await cur();
let n = 0; const orig = pg.query.bind(pg); pg.query = async (...a) => { n++; return orig(...a); };
await time("saveChatRead 20 msgs idénticos (hilo abierto)", async () => { await saveChatRead(sql, ids[0], { threads: thr, messages: msgs, reason: null, jsonPaths: [], list: "none" }, new Date()); }, 3);
console.log(`  consultas por llamada≈${Math.round(n / 4)}`);
pg.query = orig;
const after = await cur();
console.log(`  cursor SSE antes=${before} despues=${after} cambia=${before !== after} (datos idénticos)`);
// alternativa: digest con LATERAL / DISTINCT ON
await time("ALT digest: 1 ventana + índice (sin los 3 rank)", async () => {
  await pg.query(`select * from (select m.*, row_number() over (partition by m.creator_id, m.thread_key order by m.sent_at desc) rn from of_chat_message m where creator_id = any($1)) x where rn = 1`, [ids]);
});
// efecto de índices candidatos
await pg.exec("create index perf_msg_thread on of_chat_message (creator_id, thread_key, sent_at desc)");
await pg.exec("create index perf_msg_synced on of_chat_message (synced_at)");
await pg.exec("create index perf_thr_synced on of_chat_thread (synced_at)");
await pg.exec("analyze");
await time("CON índices: listChats digest", async () => { await listChats(sql, ids, { messages: "digest", open }); });
await time("ALT digest CON índice: lateral 1 por hilo", async () => {
  await pg.query(`select m.* from of_chat_thread t cross join lateral (select * from of_chat_message m where m.creator_id=t.creator_id and m.thread_key=t.thread_key order by sent_at desc limit 1) m where t.creator_id = any($1)`, [ids]);
});
await time("CON índices: cursor SSE", async () => { await pg.query(`select greatest((select max(synced_at) from of_chat_message),(select max(synced_at) from of_chat_thread),(select max(updated_at) from of_fan_note))::text as cursor`); });
