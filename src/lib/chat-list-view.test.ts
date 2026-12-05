import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_LIST_VIEW_KEY, chatListKeeps, chatListViewChanges, DEFAULT_CHAT_LIST_VIEW, ofUnreadForView, parseChatListView, readChatListView, threadsForCounts, writeChatListView } from "./chat-list-view.ts";
import { inboxPillCounts, matchesInboxPill } from "../../server/of-sessions/sync/chat-pills.ts";
import { inboxByRecent } from "./inbox-selection.ts";

test("la vista por defecto es más recientes primero y sin filtros", () => {
  assert.deepEqual(DEFAULT_CHAT_LIST_VIEW, { order: "newest", hideMuted: false, hideCreators: false });
  assert.deepEqual(parseChatListView(null), DEFAULT_CHAT_LIST_VIEW);
  assert.deepEqual(parseChatListView("no es json"), DEFAULT_CHAT_LIST_VIEW);
  assert.deepEqual(parseChatListView([1, 2]), DEFAULT_CHAT_LIST_VIEW);
  assert.deepEqual(parseChatListView({ order: "sideways", hideMuted: "yes", hideCreators: 1 }), DEFAULT_CHAT_LIST_VIEW);
  assert.deepEqual(parseChatListView('{"order":"oldest","hideMuted":true,"hideCreators":true,"extra":1}'), { order: "oldest", hideMuted: true, hideCreators: true });
  assert.equal(chatListViewChanges(DEFAULT_CHAT_LIST_VIEW), 0);
  assert.equal(chatListViewChanges({ order: "oldest", hideMuted: true, hideCreators: false }), 2);
});

test("la vista se guarda y se lee del navegador; sin almacenamiento no rompe", () => {
  const data = new Map<string, string>();
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
  writeChatListView(storage, { order: "oldest", hideMuted: true, hideCreators: false });
  assert.ok(data.has(CHAT_LIST_VIEW_KEY));
  assert.deepEqual(readChatListView(storage), { order: "oldest", hideMuted: true, hideCreators: false });
  assert.deepEqual(readChatListView(null), DEFAULT_CHAT_LIST_VIEW);
  const broken = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("bloqueado"); } };
  assert.deepEqual(readChatListView(broken), DEFAULT_CHAT_LIST_VIEW);
  assert.doesNotThrow(() => writeChatListView(broken, DEFAULT_CHAT_LIST_VIEW));
});

test("ocultar silenciados quita los de OnlyFans y los del CRM; ocultar creadoras quita solo las que OnlyFans marca", () => {
  const muted = { notificationsMuted: true, withCreator: false };
  const creator = { notificationsMuted: false, withCreator: true };
  const plain = { notificationsMuted: false, withCreator: false };
  const unknown = { notificationsMuted: null, withCreator: null };
  const none = DEFAULT_CHAT_LIST_VIEW;
  const hideMuted = { ...none, hideMuted: true };
  const hideCreators = { ...none, hideCreators: true };
  assert.deepEqual([muted, creator, plain, unknown].map((row) => chatListKeeps(row, none)), [true, true, true, true]);
  assert.deepEqual([muted, creator, plain, unknown].map((row) => chatListKeeps(row, hideMuted)), [false, true, true, true]);
  assert.equal(chatListKeeps(plain, hideMuted, true), false, "silenciado solo en el CRM también se oculta");
  assert.equal(chatListKeeps(plain, none, true), true, "sin el filtro, el silencio del CRM no oculta");
  assert.deepEqual([muted, creator, plain, unknown].map((row) => chatListKeeps(row, hideCreators)), [true, false, true, true]);
  assert.deepEqual([muted, creator, plain].map((row) => chatListKeeps(row, { ...none, hideMuted: true, hideCreators: true })), [false, false, true]);
  assert.equal(chatListKeeps({}, { ...none, hideMuted: true, hideCreators: true }), true, "sin datos no se oculta nada");
});

test("el orden más antiguo primero deja los fijados arriba y los chats sin fecha al final", () => {
  const rows = [
    { id: "a", lastMessageAt: "2026-12-03T10:00:00Z" },
    { id: "b", lastMessageAt: "2026-12-05T10:00:00Z" },
    { id: "c", lastMessageAt: null },
    { id: "d", lastMessageAt: "2026-12-01T10:00:00Z" },
  ];
  assert.deepEqual(inboxByRecent(rows).map((row) => row.id), ["b", "a", "d", "c"]);
  assert.deepEqual(inboxByRecent(rows, undefined, "newest").map((row) => row.id), ["b", "a", "d", "c"]);
  assert.deepEqual(inboxByRecent(rows, undefined, "oldest").map((row) => row.id), ["d", "a", "b", "c"]);
  const pinned = (row: { id: string }) => (row.id === "b" ? "2026-12-04T00:00:00Z" : null);
  assert.deepEqual(inboxByRecent(rows, pinned, "oldest").map((row) => row.id), ["b", "d", "a", "c"]);
});

test("las pastillas cuentan lo que se ve: con un filtro puesto, cada cifra sale de los chats que deja pasar", () => {
  const threads = [
    { threadKey: "1", unread: 2, tipsCents: 500, notificationsMuted: true, withCreator: false },
    { threadKey: "2", unread: 0, tipsCents: null, notificationsMuted: false, withCreator: true },
    { threadKey: "3", unread: 1, tipsCents: null, notificationsMuted: null, withCreator: null },
    { threadKey: "4", unread: 4, tipsCents: 100, notificationsMuted: false, withCreator: false },
  ];
  const crmMuted = (thread: { threadKey: string }) => thread.threadKey === "3";
  const tipped = new Set(["1", "4"]);
  const none = DEFAULT_CHAT_LIST_VIEW;
  const views = [none, { ...none, hideMuted: true }, { ...none, hideCreators: true }, { ...none, hideMuted: true, hideCreators: true }];
  for (const [index, view] of views.entries()) {
    const counts = inboxPillCounts({ status: "ready", threads: threadsForCounts(threads, view, crmMuted), messages: [], ofUnread: ofUnreadForView(view, 9) });
    // Lo que sale en la lista con cada pastilla.
    const shown = (pill: "todos" | "sin-leer" | "propinas") => threads.filter((thread) => matchesInboxPill(thread, pill, tipped) && chatListKeeps(thread, view, crmMuted(thread))).length;
    assert.equal(counts.todos, shown("todos"), `todos, vista ${index}`);
    assert.equal(counts.propinas, shown("propinas"), `propinas, vista ${index}`);
    if (view === none) assert.equal(counts.sinLeer, 9, "sin filtro manda la cifra de OnlyFans");
    else assert.equal(counts.sinLeer, shown("sin-leer"), `sin leer, vista ${index}`);
  }
  const fixed = inboxPillCounts({ status: "ready", threads: threadsForCounts(threads, { ...none, hideMuted: true, hideCreators: true }, crmMuted), messages: [], ofUnread: null });
  assert.deepEqual(fixed, { todos: 1, sinLeer: 1, propinas: 1 });
  assert.equal(ofUnreadForView(none, 9), 9);
  assert.equal(ofUnreadForView({ ...none, hideCreators: true }, 9), null);
  assert.equal(ofUnreadForView({ ...none, hideMuted: true }, null), null);
});
