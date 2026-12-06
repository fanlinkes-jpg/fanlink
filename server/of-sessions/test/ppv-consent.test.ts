import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { buildPpvPost, deliverPpvPost, ppvLogLine, withPpvExtras, type PpvApiBody } from "../send/ppv-api.ts";
import { onlineMessageBody } from "../send/online-broadcast.ts";
import {
  clearConsentFacts,
  consentAcceptedFor,
  consentFactsFor,
  consentFactsLine,
  consentFactsOf,
  rememberConsentFacts,
} from "../sync/consent-facts.ts";
import { rejectReason } from "../send/reject-body.ts";
import {
  loadMediaReleaseForms,
  mergeReleaseFormRefs,
  parseReleaseFormsResponse,
  releaseFormsBatchPath,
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

test("loadMediaReleaseForms: una sola lectura en lote, ruta del cliente web (Sin probar contra OnlyFans)", async () => {
  const paths: string[] = [];
  const load = await loadMediaReleaseForms(["4120165814", "4782319944", "4120165814"], async (p) => {
    paths.push(p);
    return { status: 200, json: [{ id: 12, type: "guest" }, { id: 11, type: "user" }, { id: 11, type: "user" }], retryAfterMs: 0 };
  });
  assert.deepEqual(paths, ["/api2/v2/vault/media/release-forms?media_ids=4120165814,4782319944"]);
  assert.deepEqual(load, { ok: true, forms: [{ id: 12, type: "guest" }, { id: 11, type: "user" }] });
  assert.equal(releaseFormsBatchPath([]), null);
  assert.equal(releaseFormsBatchPath(["12", "x"]), null);
});

test("loadMediaReleaseForms: más de 50 medios se parten en lotes", async () => {
  const ids = Array.from({ length: 120 }, (_, i) => String(1000 + i));
  const sizes: number[] = [];
  const load = await loadMediaReleaseForms(ids, async (p) => {
    sizes.push((p.split("media_ids=")[1] ?? "").split(",").length);
    return { status: 200, json: [], retryAfterMs: 0 };
  });
  assert.deepEqual(sizes, [50, 50, 20]);
  assert.deepEqual(load, { ok: true, forms: [] });
});

test("parseReleaseFormsResponse: lista, vacío y formas que no se entienden (no se envía en silencio)", () => {
  assert.deepEqual(parseReleaseFormsResponse([]), { ok: true, forms: [] });
  assert.deepEqual(parseReleaseFormsResponse(null), { ok: true, forms: [] });
  assert.deepEqual(parseReleaseFormsResponse({}), { ok: true, forms: [] });
  assert.deepEqual(parseReleaseFormsResponse([{ id: 5, type: "user" }]), { ok: true, forms: [{ id: 5, type: "user" }] });
  // Por medio, con los formularios dentro: se aplanan.
  assert.deepEqual(parseReleaseFormsResponse([{ id: 99, releaseForms: [{ id: 5, type: "user" }, { id: 6, type: "guest" }] }]), {
    ok: true, forms: [{ id: 5, type: "user" }, { id: 6, type: "guest" }],
  });
  const odd = parseReleaseFormsResponse([{ foo: 1, bar: "secreto" }]);
  assert.equal(odd.ok, false);
  if (!odd.ok) {
    assert.match(odd.detail, /foo,bar/);
    assert.ok(!odd.detail.includes("secreto"));
  }
  const obj = parseReleaseFormsResponse({ list: [{ id: 1, type: "user" }] });
  assert.equal(obj.ok, false);
  if (!obj.ok) assert.match(obj.detail, /claves=list/);
});

test("loadMediaReleaseForms: un fallo corta, no sigue y no envía sin etiquetas", async () => {
  let calls = 0;
  const ids = Array.from({ length: 60 }, (_, i) => String(1 + i));
  const failed = await loadMediaReleaseForms(ids, async () => {
    calls += 1;
    return { status: 500, json: null, retryAfterMs: 0 };
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.reason, RELEASE_FORMS_UNREADABLE);
  assert.equal(calls, 1);
  const limited = await loadMediaReleaseForms(["1"], async () => ({ status: 429, json: null, retryAfterMs: 1500 }));
  assert.equal(limited.ok, false);
  const thrown = await loadMediaReleaseForms(["1"], async () => { throw new Error("fetch failed"); });
  assert.equal(thrown.ok, false);
  const bad = await loadMediaReleaseForms(["abc"], async () => ({ status: 200, json: [], retryAfterMs: 0 }));
  assert.equal(bad.ok, false);
  const shape = await loadMediaReleaseForms(["1"], async () => ({ status: 200, json: { x: 1 }, retryAfterMs: 0 }));
  assert.equal(shape.ok, false);
});

// users/me: fixture con los nombres que lee el cliente web (authUser.needConsent...). NO es una respuesta real: Sin probar contra OnlyFans.
const ME_NEEDS = { id: 5, username: "alexa", isPerformer: true, needConsent: true, needConsentState: "NC", consentStatus: "viewed", ivStatus: "approved", cookie: "no", token: "no" };

test("users/me: solo se guardan needConsent, estado, consentStatus, ivStatus e isPerformer", () => {
  assert.deepEqual(consentFactsOf(ME_NEEDS), { needConsent: true, needConsentState: "NC", consentStatus: "viewed", ivStatus: "approved", isPerformer: true });
  assert.deepEqual(consentFactsOf({ user: { id: 1, needConsent: true } }), { needConsent: true, needConsentState: null, consentStatus: null, ivStatus: null, isPerformer: null });
  assert.equal(consentFactsOf({ id: 2 })?.needConsent, false);
  assert.equal(consentFactsOf({ needConsent: "true", id: 2 })?.needConsent, false);
  assert.equal(consentFactsOf(null), null);
  assert.equal(consentFactsOf([]), null);
  assert.equal(consentFactsOf({ foo: 1 }), null);
  assert.equal(consentFactsOf({ id: 1, needConsentState: "<script>x</script>" })?.needConsentState, null);
  const line = consentFactsLine("acc-1", consentFactsOf(ME_NEEDS)!);
  assert.equal(line, "[fanlink:consent] cuenta=acc-1 needConsent=true estado=NC consentStatus=viewed ivStatus=approved performer=true");
});

test("rememberConsentFacts: guarda lo último y solo escribe en el log si cambió", () => {
  clearConsentFacts();
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  rememberConsentFacts("acc-1", ME_NEEDS, log);
  rememberConsentFacts("acc-1", ME_NEEDS, log);
  assert.equal(lines.length, 1);
  rememberConsentFacts("acc-1", { ...ME_NEEDS, needConsent: false }, log);
  assert.equal(lines.length, 2);
  rememberConsentFacts(undefined, ME_NEEDS, log);
  rememberConsentFacts("acc-2", { nada: 1 }, log);
  assert.equal(lines.length, 2);
  assert.equal(consentFactsFor("acc-1")?.needConsent, false);
  assert.equal(consentFactsFor("acc-2"), null);
  assert.equal(consentFactsFor(null), null);
  assert.ok(lines.every((line) => !/cookie|token/i.test(line)));
  clearConsentFacts();
});

test("consentAcceptedFor: automático con needConsent, por lista, y FANLINK_CONSENT_AUTO=false lo apaga", () => {
  clearConsentFacts();
  const acc = { creatorId: "3dx98yg", accountId: "acc-9", handle: "gaby", userId: "77", label: "Gaby" };
  assert.equal(consentAcceptedFor({}, acc), false);
  rememberConsentFacts("acc-9", ME_NEEDS, () => {});
  assert.equal(consentAcceptedFor({}, acc), true);
  assert.equal(consentAcceptedFor({ FANLINK_CONSENT_AUTO: " FALSE " }, acc), false);
  assert.equal(consentAcceptedFor({ FANLINK_CONSENT_AUTO: "false", FANLINK_CONSENT_ACCEPTED_ACCOUNTS: "3dx98yg" }, acc), true);
  rememberConsentFacts("acc-9", { ...ME_NEEDS, needConsent: false }, () => {});
  assert.equal(consentAcceptedFor({}, acc), false);
  assert.equal(consentAcceptedFor({ FANLINK_CONSENT_ACCEPTED_ACCOUNTS: "gaby" }, acc), true);
  rememberConsentFacts("acc-3", ME_NEEDS, () => {});
  assert.equal(consentAcceptedFor({}, { ...acc, accountId: "acc-3" }), true);
  assert.equal(consentAcceptedFor({}, { ...acc, accountId: null }), false);
  clearConsentFacts();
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

const CONSENT_400 = JSON.stringify({ error: { code: 0, message: "Consent not accepted" } });

test("«Consent not accepted» sin la marca: un reintento con isConsentAccepted, mismo cuerpo, y la cuenta se recuerda (Sin probar contra OnlyFans)", async () => {
  const bodies: PpvApiBody[] = [];
  let remembered = 0;
  const out = await deliverPpvPost({
    fanId: "88", text: "Desbloquea bb", priceCents: 5900, mediaIds: ["4782319944"], previewIds: [],
    onConsentRequired: () => { remembered += 1; },
    dryRun: false,
    log: () => {},
    request: async (_path, body) => {
      bodies.push(body);
      return bodies.length === 1
        ? { status: 400, json: null, retryAfterMs: 0, errorText: CONSENT_400 }
        : { status: 200, json: { id: 901 }, retryAfterMs: 0 };
    },
  });
  assert.equal(out.messageId, "901");
  assert.equal(bodies.length, 2);
  assert.equal("isConsentAccepted" in bodies[0]!, false);
  assert.equal(bodies[1]?.isConsentAccepted, true);
  assert.deepEqual({ ...bodies[1], isConsentAccepted: undefined }, { ...bodies[0], isConsentAccepted: undefined });
  assert.equal(remembered, 1);
});

test("el reintento por consentimiento es uno solo: si vuelve a fallar sale el mensaje en español y no hay un tercer POST", async () => {
  let posts = 0;
  const out = await deliverPpvPost({
    fanId: "88", text: "x", priceCents: 5900, mediaIds: ["7"], previewIds: [],
    onConsentRequired: () => {},
    dryRun: false,
    log: () => {},
    request: async () => {
      posts += 1;
      return { status: 400, json: null, retryAfterMs: 0, errorText: CONSENT_400 };
    },
  });
  assert.equal(posts, 2);
  assert.equal(out.messageId, null);
  assert.equal(out.reason, CONSENT_REJECTED_REASON);
});

test("sin reintento: ya llevaba la marca, no hay función de aviso, o el rechazo es otro", async () => {
  const run = async (opts: { consentAccepted?: boolean; withHook: boolean; errorText: string; status?: number }) => {
    let posts = 0;
    await deliverPpvPost({
      fanId: "88", text: "x", priceCents: 5900, mediaIds: ["7"], previewIds: [],
      consentAccepted: opts.consentAccepted,
      onConsentRequired: opts.withHook ? () => {} : undefined,
      dryRun: false,
      log: () => {},
      request: async () => {
        posts += 1;
        return { status: opts.status ?? 400, json: null, retryAfterMs: 0, errorText: opts.errorText };
      },
    });
    return posts;
  };
  assert.equal(await run({ consentAccepted: true, withHook: true, errorText: CONSENT_400 }), 1);
  assert.equal(await run({ withHook: false, errorText: CONSENT_400 }), 1);
  assert.equal(await run({ withHook: true, errorText: JSON.stringify({ error: { message: "Insufficient price" } }) }), 1);
  assert.equal(await run({ withHook: true, errorText: CONSENT_400, status: 500 }), 1);
  assert.equal(await run({ withHook: true, errorText: CONSENT_400, status: 429 }), 1);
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
  assert.equal(friendlyOfReason(rejectReason(raw) ?? ""), CONSENT_REJECTED_REASON);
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

test("cableado: 1:1, PPV y masivo en línea usan consentAcceptedFor, el lector de etiquetas y el reintento", async () => {
  const runtime = await readFile(path.join(here, "../../../src/lib/of-sessions-runtime.server.ts"), "utf8");
  assert.equal(runtime.split("consentAccepted: consentAcceptedFor(process.env,").length - 1, 2);
  assert.equal(runtime.split("onConsentRequired: consentAutoEnabled(process.env)").length - 1, 2);
  assert.match(runtime, /loadReleaseForms: releaseFormsLoader\(sessions, account\.id, rules, auth\)/);
  assert.match(runtime, /sendFlagEnabled\(process\.env\.FANLINK_PPV_RELEASE_FORMS\)/);
  assert.match(runtime, /loadMediaReleaseForms\(mediaIds/);
  // El GET de etiquetas no cuenta entre los dos POST de envío con tope (cdf49-reservas).
  assert.equal(runtime.split("AbortSignal.timeout(SEND_POST_TIMEOUT_MS)").length - 1, 2);
  const notifications = await readFile(path.join(here, "../sync/of-notifications-api.ts"), "utf8");
  assert.equal(notifications.split("rememberConsentFacts(deps.accountId, mePage.body)").length - 1, 2);
});

