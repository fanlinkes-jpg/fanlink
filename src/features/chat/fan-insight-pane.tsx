import { useEffect, useState } from "react";
import { readFanPurchases, type CreatorChatList } from "@/lib/of-sessions";
import { chatFanCardFor, fanCardTransactions } from "@/lib/chat-fan-cards";
import { FanInsights } from "@/features/fan-insights";
import { mergePpvSources } from "@/lib/ppv-timeline";

export function InsightPane({
  thread,
  cards,
  crmFans,
  messages,
  profiles,
  notes,
  onNotes,
  onProfile,
  onCopyDraft,
  onCreatorNote,
  initialTab,
}: {
  thread: {
    creatorId: string;
    threadKey?: string | null;
    fanKey: string | null;
    fanName: string | null;
    fanHandle: string | null;
    spentCents: number | null;
    tipsCents: number | null;
    subscribesCents?: number | null;
    postsCents?: number | null;
    messagesCents?: number | null;
    subPriceCents: number | null;
    subExpiresAt: string | null;
    subStartedAt?: string | null;
    subMonths?: number | null;
    renewAuto: boolean | null;
    lists?: string[] | null;
  };
  cards: Parameters<typeof chatFanCardFor>[0];
  crmFans: Array<{ id: string; creatorId: string; handle: string; name: string; notes: string }>;
  messages: Array<{ messageKey: string; body: string; sentAt: string; fromFan: boolean; priceCents: number | null; purchased: boolean | null; mediaCount?: number | null; mediaSeconds?: number | null; mediaPreview?: string | null }>;
  profiles: CreatorChatList["profiles"];
  notes: CreatorChatList["notes"];
  onNotes: (fanId: string, notes: string) => void;
  onProfile: (profile: CreatorChatList["profiles"][number]) => void;
  onCopyDraft: (body: string, priceCents: number) => void;
  onCreatorNote: (body: string) => void;
  initialTab?: "Insights" | "Ventas" | "Notas";
}) {
  const card = chatFanCardFor(cards, thread.creatorId, thread.fanKey);
  const [stored, setStored] = useState<Awaited<ReturnType<typeof readFanPurchases>> | null>(null);
  const threadKey = thread.threadKey ?? thread.fanKey;
  useEffect(() => {
    setStored(null);
    if (!threadKey) return;
    let stop = false;
    // Lectura de la base local. No llama a OnlyFans.
    void readFanPurchases({ data: { creatorId: thread.creatorId, threadKey } })
      .then((value) => { if (!stop) setStored(value); })
      .catch(() => { if (!stop) setStored(null); });
    return () => { stop = true; };
  }, [thread.creatorId, threadKey, messages.length]);
  const allPpvs = mergePpvSources(messages, stored?.ppvs);
  const tipSum = card && card.tips.length > 0 ? card.tips.reduce((sum, tip) => sum + tip.amountCents, 0) : null;
  const crm = crmFans.find((fan) => {
    if (fan.creatorId !== thread.creatorId) return false;
    if (thread.fanHandle && fan.handle.replace(/^@/, "") === thread.fanHandle.replace(/^@/, "")) return true;
    return thread.fanName != null && fan.name === thread.fanName;
  });
  return (
    <FanInsights
      initialTab={initialTab}
      name={thread.fanName}
      handle={thread.fanHandle}
      spentCents={thread.spentCents ?? card?.spentCents ?? null}
      tipsCents={thread.tipsCents ?? tipSum}
      status={card?.status ?? null}
      expiresAt={thread.subExpiresAt ?? card?.expiresAt ?? null}
      subscribedAt={card?.subscribedAt ?? thread.subStartedAt ?? null}
      subMonths={thread.subMonths ?? null}
      rank={stored?.rank ?? null}
      chargebacks={stored?.chargebacks ?? null}
      renewAuto={thread.renewAuto ?? card?.renewAuto ?? null}
      subPriceCents={thread.subPriceCents}
      messagesCents={thread.messagesCents ?? null}
      subscribesCents={thread.subscribesCents ?? null}
      postsCents={thread.postsCents ?? null}
      purchases={stored ? stored.points : null}
      notes={crm?.notes ?? ""}
      notesEditable={crm != null}
      onNotes={(value) => {
        if (crm) onNotes(crm.id, value);
      }}
      transactions={fanCardTransactions(card)}
      ppvPrices={messages.flatMap((message) => (
        !message.fromFan && message.purchased === true && message.priceCents != null && message.priceCents > 0 ? [message.priceCents] : []
      ))}
      lists={thread.lists ?? null}
      ppvFor={thread.fanKey ? { creatorId: thread.creatorId, fanKey: thread.fanKey } : null}
      profile={thread.fanKey ? profiles.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey) ?? { creatorId: thread.creatorId, fanKey: thread.fanKey, nickname: null, birthday: null, timezone: null, source: null, salaryCents: null, lastPayDate: null } : null}
      onProfile={onProfile}
      threadMessages={allPpvs}
      onCopyDraft={onCopyDraft}
      creatorNote={thread.fanKey ? (notes.find((item) => item.creatorId === thread.creatorId && item.fanKey === thread.fanKey) ?? null) : null}
      onCreatorNote={onCreatorNote}
    />
  );
}
