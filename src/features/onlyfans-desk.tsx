import { useEffect, useRef, useState } from "react";
import { listCreatorChats, liveViewAccounts, saveFanNote, saveFanProfile, type CreatorChatList } from "@/lib/of-sessions";
import { useCrm } from "@/lib/crm";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import { sessionErrorText } from "@/lib/use-creator-sessions";
import { useChatFanCards } from "@/lib/use-chat-fan-cards";
import { deskNotices, deskThreadFor, liveOffReason, pickLiveCreator, ppvAverageCents, type DeskAccount } from "@/lib/live-desk";
import { LiveOnlyFans, type LiveDesk } from "@/features/live-onlyfans";
import { DeskRail } from "@/features/desk-rail";
import { InsightPane, RealChatsPage } from "@/features/real-chats";
import { VaultBrowser } from "@/features/vault-browser";

/**
 * Mensajes: la pantalla nativa de OnlyFans en directo y, encima, la capa de Fanlink
 * (ficha del fan, avisos, guiones y bóveda). La bandeja es la de OnlyFans.
 * Si la vista en directo está apagada para la cuenta, queda la bandeja del CRM como respaldo.
 */
export function MensajesPage() {
  const creatorId = useCrm((s) => s.creatorId);
  const [accounts, setAccounts] = useState<DeskAccount[] | null>(null);

  useEffect(() => {
    let alive = true;
    void liveViewAccounts().then((list) => {
      if (alive) setAccounts(list);
    }).catch(() => {
      if (alive) setAccounts([]);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (accounts == null) return <div className="grid h-full place-items-center text-sm text-[#6d7585]">Cargando…</div>;
  const off = liveOffReason(accounts, creatorId);
  if (off) {
    return (
      <div className="absolute inset-0 flex min-h-0 flex-col">
        <p role="status" className="shrink-0 border-b border-[#f0d9a8] bg-[#fff8e8] px-3 py-1 text-xs text-[#8a5a12]">
          Pantalla nativa de OnlyFans no disponible: {off}. Se muestra la bandeja del CRM como respaldo.
        </p>
        <div className="relative min-h-0 flex-1">
          <RealChatsPage />
        </div>
      </div>
    );
  }
  return <OnlyFansDesk accounts={accounts} />;
}

function OnlyFansDesk({ accounts }: { accounts: DeskAccount[] }) {
  const creators = useCrm((s) => s.creators);
  const menuCreatorId = useCrm((s) => s.creatorId);
  const scripts = useCrm((s) => s.scripts);
  const crmFans = useCrm((s) => s.fans);
  const saveNote = useCrm((s) => s.saveNote);
  const user = useCurrentUser();
  const [picked, setPicked] = useState<string | null>(null);
  const [data, setData] = useState<CreatorChatList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nativeChat, setNativeChat] = useState<string | null>(null);
  const [canType, setCanType] = useState(false);
  const [pasteNote, setPasteNote] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<"ficha" | "vault" | null>(null);
  const deskRef = useRef<LiveDesk | null>(null);
  const liveCreatorId = pickLiveCreator(accounts, menuCreatorId, picked);
  const choices = accounts.filter((account) => account.enabled).map((account) => account.creatorId);

  async function refresh() {
    try {
      setData(await listCreatorChats());
      setError(null);
    } catch (err) {
      setError(sessionErrorText(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (!liveCreatorId) return;
    const params = new URLSearchParams({ creatorId: liveCreatorId });
    if (nativeChat) params.set("threadKey", nativeChat);
    const source = new EventSource(`/api/chat-live?${params.toString()}`);
    source.addEventListener("chats", () => {
      void refresh();
    });
    return () => source.close();
  }, [liveCreatorId, nativeChat]);
  useEffect(() => {
    if (!overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOverlay(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [overlay]);

  const threads = data?.threads ?? [];
  const thread = deskThreadFor(threads, liveCreatorId, nativeChat);
  const fanCards = useChatFanCards(thread ? [thread] : []);
  const messages = (data?.messages ?? [])
    .filter((message) => thread && message.creatorId === thread.creatorId && message.threadKey === thread.threadKey)
    .sort((left, right) => left.sentAt.localeCompare(right.sentAt));
  const notices = deskNotices(data?.pending ?? [], thread, user?.id ?? null);
  const fanNote = thread?.fanKey
    ? (data?.notes ?? []).find((note) => note.creatorId === thread.creatorId && note.fanKey === thread.fanKey)?.body ?? null
    : null;

  return (
    <div className="absolute inset-0 flex min-h-0 overflow-hidden bg-white text-[#1c2333]">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e6e8ee] px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <p className="truncate text-sm font-medium">{creators.find((creator) => creator.id === liveCreatorId)?.name ?? "OnlyFans"}</p>
            {menuCreatorId === "all" && choices.length > 1 ? (
              <div className="flex shrink-0 gap-1">
                {choices.map((id) => (
                  <button key={id} type="button" className={`rounded-md px-2 py-1 text-xs ${liveCreatorId === id ? "bg-[#eef2ff] font-medium text-[#2456c7]" : "text-[#6d7585]"}`} onClick={() => { setPicked(id); setNativeChat(null); }}>
                    {creators.find((creator) => creator.id === id)?.name ?? "Cuenta"}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {error ? <p className="truncate text-xs text-[#b42318]">{error}</p> : null}
        </header>
        {liveCreatorId ? (
          <LiveOnlyFans key={liveCreatorId} creatorId={liveCreatorId} threadKey="inbox" fanKey={null} deskRef={deskRef} onCanType={setCanType} onChat={setNativeChat} />
        ) : null}
      </section>
      <DeskRail
        name={thread?.fanName ?? null}
        handle={thread?.fanHandle ?? null}
        spentCents={thread?.spentCents ?? null}
        ppvAvgCents={ppvAverageCents(messages)}
        canType={canType}
        pasteNote={pasteNote}
        scripts={scripts}
        notices={notices}
        fanNote={fanNote}
        onPaste={(text) => {
          const pasted = deskRef.current?.paste(text) ?? false;
          setPasteNote(pasted ? "Pegado en OnlyFans. Revisa el precio en la página antes de Send." : "Toma el control para pegar el guion.");
        }}
        onOpenFicha={() => setOverlay("ficha")}
        onOpenVault={() => setOverlay("vault")}
      />
      {overlay ? (
        <div className="fixed inset-0 z-50">
          <button type="button" className="absolute inset-0 bg-black/30" aria-label="Cerrar" onClick={() => setOverlay(null)} />
          <div role="dialog" aria-label={overlay === "ficha" ? "Ficha del fan" : "Bóveda"} className={`absolute inset-y-0 right-0 flex min-h-0 flex-col bg-white shadow-xl ${overlay === "ficha" ? "w-[min(100%,380px)]" : "w-[min(100%,760px)]"}`}>
            <div className="flex shrink-0 items-center justify-between border-b border-[#e6e8ee] px-3 py-1">
              <p className="text-xs text-[#6d7585]">{overlay === "vault" ? "Se adjunta en la página de OnlyFans. Aquí ves reglas, NO VENDER y lo ya enviado a este fan." : thread?.fanName ?? "Elige un chat en OnlyFans"}</p>
              <button type="button" aria-label="Cerrar" className="rounded px-2 py-1 text-sm" onClick={() => setOverlay(null)}>X</button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
              {overlay === "ficha" && thread ? (
                <InsightPane
                  thread={thread}
                  cards={fanCards.fans}
                  crmFans={crmFans}
                  messages={messages}
                  profiles={data?.profiles ?? []}
                  notes={data?.notes ?? []}
                  onNotes={saveNote}
                  onProfile={(profile) => { void saveFanProfile({ data: profile }).then(() => refresh()); }}
                  onCopyDraft={(body) => {
                    const pasted = deskRef.current?.paste(body) ?? false;
                    setPasteNote(pasted ? "Pegado en OnlyFans. Pon el precio en la página antes de Send." : "Toma el control para pegar el texto.");
                    setOverlay(null);
                  }}
                  onCreatorNote={(body) => { if (!thread.fanKey) return; void saveFanNote({ data: { creatorId: thread.creatorId, fanKey: thread.fanKey, body } }).then(() => refresh()); }}
                />
              ) : null}
              {overlay === "ficha" && !thread ? <p className="p-4 text-sm text-[#6d7585]">Abre un chat en la página de OnlyFans y aquí sale su ficha.</p> : null}
              {overlay === "vault" && liveCreatorId ? <VaultBrowser creatorId={liveCreatorId} fanKey={thread?.fanKey ?? null} /> : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
