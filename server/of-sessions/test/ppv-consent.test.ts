import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildPpvPost, deliverPpvPost, ppvLogLine, withPpvExtras, type PpvApiBody } from "../send/ppv-api.ts";
import { onlineMessageBody } from "../send/online-broadcast.ts";
import { rejectReason } from "../send/reject-body.ts";
import {
  loadMediaReleaseForms,
  mergeReleaseFormRefs,
  RELEASE_FORMS_UNREADABLE,
  releaseFormFields,
  releaseFormRefs,
} from "../send/release-forms.ts";
import { CONSENT_REJECTED_REASON, friendlyOfReason, isConsentRejected } from "../../../src/lib/of-reject-reason.ts";
import { bubbleCaption } from "../../../src/lib/send-queue.ts";
import { chatterReason } from "../../../src/lib/chat-send-session.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

// Fixture con la forma que lee el cliente web (lista de {id, type}). NO viene de una respuesta real:
// Sin probar contra OnlyFans.
const FORMS_FIXTURE = [
  { id: 11, type: "user", name: "Ana", user: { id: 77, username: "ana" } },
  { id: 12, type: "guest", name: "Invitada" },
  { id: 13, type: "link" },
  { id: 14, type: "document" },
  { id: 11, type: "user" },
  { id: 15, type: "otra-cosa" },
  { id: "x", type: "user" },
  null,
];

test("los release forms se leen con id y tipo conocidos, sin repetir (forma del cliente web, sin probar contra OnlyFans)", () => {
  const refs = releaseFormRefs(FORMS_FIXTURE);
  assert.deepEqual(refs, [
    { id: 11, type: "user" },
    { id: 12, type: "guest" },
    { id: 13, type: "link" },
    { id: 14, type: "document" },
  ]);
  assert.deepEqual(releaseFormRefs("x"), []);
  assert.deepEqual(releaseFormRefs({ list: [] }), []);
  assert.deepEqual(releaseFormRefs([{ id: "21", type: "user" }]), [{ id: 21, type: "user" }]);
});

test("rfTag, rfGuest y rfPartner salen por tipo como en el cliente web", () => {
  assert.deepEqual(releaseFormFields(releaseFormRefs(FORMS_FIXTURE)), { rfTag: [11], rfGuest: [12], rfPartner: [13, 14] });
  assert.deepEqual(releaseFormFields([]), { rfTag: [], rfGuest: [], rfPartner: [] });
  const merged = mergeReleaseFormRefs([[{ id: 1, type: "user" }], [{ id: 1, type: "user" }, { id: 2, type: "guest" }]]);
  assert.deepEqual(merged, [{ id: 1, type: "user" }, { id: 2, type: "guest" }]);
});

test("sin consentimiento ni etiquetas el cuerpo es el de siempre", () => {
  const body = onlineMessageBody({ text: "hola", mediaIds: [44], price: 59 });
  assert.deepEqual(body, {
    text: "hola", lockedText: false, mediaFiles: [44], price: 59, previews: [], rfTag: [], rfGuest: [], rfPartner: [], isForward: false,
  });
  assert.equal("isConsentAccepted" in body, false);
  const built = buildPpvPost({ fanId: "9", text: "x", priceCents: 5900, mediaIds: ["4782319944"], previewIds: [] });
  assert.ok(built.ok);
  if (built.ok) assert.equal("isConsentAccepted" in built.body, false);
});

test("isConsentAccepted solo con medios y solo si se pide (el cliente web lo manda con needConsent y medios)", () => {
  const withMedia = onlineMessageBody({ text: "x", mediaIds: [1], price: 3, consentAccepted: true });
  assert.equal(withMedia.isConsentAccepted, true);
  const noMedia = onlineMessageBody({ text: "x", mediaIds: [], price: 0, consentAccepted: true });
  assert.equal("isConsentAccepted" in noMedia, false);
  const off = onlineMessageBody({ text: "x", mediaIds: [1], price: 3, consentAccepted: false });
  assert.equal("isConsentAccepted" in off, false);
});

test("buildPpvPost mete las etiquetas del medio y el consentimiento", () => {
  const built = buildPpvPost({
    fanId: "9", text: "Desbloquea bb", priceCents: 5900, mediaIds: ["4782319944"], previewIds: [],
    releaseForms: releaseFormRefs(FORMS_FIXTURE), consentAccepted: true,
  });
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.deepEqual(built.body.mediaFiles, [4782319944]);
  assert.equal(built.body.price, 59);
  assert.deepEqual(built.body.rfTag, [11]);
  assert.deepEqual(built.body.rfGuest, [12]);
  assert.deepEqual(built.body.rfPartner, [13, 14]);
  assert.equal(built.body.isConsentAccepted, true);
  assert.match(ppvLogLine(built.body), /rf=1\/1\/2 consent=true$/);
});

test("withPpvExtras añade lo mismo a un cuerpo ya armado y no toca uno sin medios", () => {
  const base = onlineMessageBody({ text: "x", mediaIds: [5], price: 4 });
  const extra = withPpvExtras(base, { releaseForms: releaseFormRefs(FORMS_FIXTURE), consentAccepted: true });
  assert.deepEqual(extra.rfTag, [11]);
  assert.equal(extra.isConsentAccepted, true);
  assert.equal("isConsentAccepted" in base, false);
  const text = onlineMessageBody({ text: "x", mediaIds: [], price: 0 });
  assert.equal(withPpvExtras(text, { releaseForms: releaseFormRefs(FORMS_FIXTURE), consentAccepted: true }), text);
});

test("loadMediaReleaseForms: un GET por medio sin repetir, ruta exacta del cliente web", async () => {
  const paths: string[] = [];
  const load = await loadMediaReleaseForms(["4120165814", "4782319944", "4120165814"], async (p) => {
    paths.push(p);
    return { status: 200, json: p.includes("4120165814") ? [{ id: 11, type: "user" }] : [{ id: 12, type: "guest" }, { id: 11, type: "user" }], retryAfterMs: 0 };
  });
  assert.deepEqual(paths, ["/api2/v2/vault/media/4120165814/release-forms", "/api2/v2/vault/media/4782319944/release-forms"]);
  assert.ok(load.ok);
  if (load.ok) assert.deepEqual(load.forms, [{ id: 11, type: "user" }, { id: 12, type: "guest" }]);
});

test("loadMediaReleaseForms: un 200 que no es lista es «sin etiquetas»; un fallo corta y no sigue", async () => {
  const none = await loadMediaReleaseForms(["1"], async () => ({ status: 200, json: { x: 1 }, retryAfterMs: 0 }));
  assert.deepEqual(none, { ok: true, forms: [] });
  let calls = 0;
  const failed = await loadMediaReleaseForms(["1", "2"], async () => {
    calls += 1;
    return { status: 500, json: null, retryAfterMs: 0 };
  });
  assert.deepEqual(failed, { ok: false, reason: RELEASE_FORMS_UNREADABLE });
  assert.equal(calls, 1);
  const limited = await loadMediaReleaseForms(["1"], async () => ({ status: 429, json: null, retryAfterMs: 1500 }));
  assert.equal(limited.ok, false);
  const thrown = await loadMediaReleaseForms(["1"], async () => { throw new Error("fetch failed"); });
  assert.equal(thrown.ok, false);
  const bad = await loadMediaReleaseForms(["abc"], async () => ({ status: 200, json: [], retryAfterMs: 0 }));
  assert.equal(bad.ok, false);
});

test("deliverPpvPost con lectura de etiquetas: el POST lleva rf* y consentimiento", async () => {
  const bodies: PpvApiBody[] = [];
  const lines: string[] = [];
  const out = await deliverPpvPost({
    fanId: "88", text: "Desbloquea bb", priceCents: 5900, mediaIds: ["4782319944"], previewIds: [],
    consentAccepted: true,
    loadReleaseForms: async () => ({ ok: true, forms: releaseFormRefs(FORMS_FIXTURE) }),
    dryRun: false,
    log: (line) => lines.push(line),
    request: async (_path, body) => {
      bodies.push(body);
      return { status: 200, json: { id: 777 }, retryAfterMs: 0 };
    },
  });
  assert.equal(out.messageId, "777");
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0]?.rfTag, [11]);
  assert.deepEqual(bodies[0]?.rfPartner, [13, 14]);
  assert.equal(bodies[0]?.isConsentAccepted, true);
});

test("deliverPpvPost: si no se pueden leer las etiquetas no hay POST", async () => {
  let posts = 0;
  const out = await deliverPpvPost({
    fanId: "88", text: "x", priceCents: 5900, mediaIds: ["7"], previewIds: [],
    loadReleaseForms: async () => ({ ok: false, reason: RELEASE_FORMS_UNREADABLE }),
    dryRun: false,
    request: async () => {
      posts += 1;
      return { status: 200, json: { id: 1 }, retryAfterMs: 0 };
    },
  });
  assert.equal(posts, 0);
  assert.equal(out.reason, RELEASE_FORMS_UNREADABLE);
  assert.equal(out.messageId, null);
});

test("400 «Consent not accepted» sale en español para el chatter y el log solo lleva status, code y mensaje", async () => {
  const lines: string[] = [];
  const raw = JSON.stringify({ error: { code: 0, message: "Consent not accepted" } });
  const out = await deliverPpvPost({
    fanId: "88", text: "Desbloquea bb", priceCents: 5900, mediaIds: ["4782319944"], previewIds: [],
    dryRun: false,
    log: (line) => lines.push(line),
    request: async () => ({ status: 400, json: null, retryAfterMs: 0, errorText: raw }),
  });
  assert.equal(out.reason, CONSENT_REJECTED_REASON);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /ppv rechazado status=400 code=0 mensaje=Consent not accepted$/);
  assert.equal(rejectReason(raw), CONSENT_REJECTED_REASON);
  assert.equal(rejectReason(JSON.stringify({ error: { code: 0, message: "Wrong price" } })), "OnlyFans dice: Wrong price");
});

test("el mensaje de consentimiento no está en inglés, dice qué hacer y cabe en el límite del chatter", () => {
  assert.doesNotMatch(CONSENT_REJECTED_REASON, /not accepted|\bConsent\b/);
  assert.match(CONSENT_REJECTED_REASON, /consentimiento/);
  assert.match(CONSENT_REJECTED_REASON, /Avisa al responsable/);
  assert.ok(CONSENT_REJECTED_REASON.length <= 180);
  assert.equal(chatterReason(CONSENT_REJECTED_REASON), CONSENT_REJECTED_REASON);
});

test("filas viejas con el texto en inglés también se ven en español (burbuja y motivo del chatter)", () => {
  for (const text of ["OnlyFans dice: Consent not accepted", "Consent not accepted", "consent not accepted."]) {
    assert.equal(isConsentRejected(text), true);
    assert.equal(friendlyOfReason(text), CONSENT_REJECTED_REASON);
    assert.equal(bubbleCaption("error", text), `No se envió: ${CONSENT_REJECTED_REASON}`);
    assert.equal(chatterReason(text), CONSENT_REJECTED_REASON);
  }
  assert.equal(friendlyOfReason("OnlyFans dice: Wrong price"), "OnlyFans dice: Wrong price");
  assert.equal(bubbleCaption("error", "OnlyFans dice: Wrong price"), "No se envió: OnlyFans dice: Wrong price");
  assert.equal(isConsentRejected(null), false);
});

test("cableado: el envío 1:1 lee FANLINK_CONSENT_ACCEPTED_ACCOUNTS y FANLINK_PPV_RELEASE_FORMS", async () => {
  const runtime = await readFile(path.join(here, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  assert.match(runtime, /consentAccepted: accountOnAllowlist\(process\.env\.FANLINK_CONSENT_ACCEPTED_ACCOUNTS/);
  assert.match(runtime, /sendFlagEnabled\(process\.env\.FANLINK_PPV_RELEASE_FORMS\)/);
  assert.match(runtime, /loadMediaReleaseForms\(mediaIds/);
});
