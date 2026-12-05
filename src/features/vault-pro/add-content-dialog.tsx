import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, CircleDollarSign, FileWarning, Image as ImageIcon, Loader2, Music, Plus, Search, Send, Tag, Trash2, UploadCloud, Video, X } from "lucide-react";
import { CreatorMark } from "@/components/creator-mark";
import { SfwMedia } from "@/components/sfw-media";
import { vaultMediaSrc } from "@/lib/chat-media";
import { sendChatMessage } from "@/lib/of-sessions";
import { chatSendFromClientResult, chatSendFromThrown } from "@/lib/chat-send-transport";
import { discardVaultProUploads, searchVaultProFans, sendVaultProMessage, type VaultProFan, type VaultProGate } from "@/lib/vault-pro-api";
import {
  checkMessage,
  checkUpload,
  duplicateMessage,
  durationLabel,
  formatBytes,
  moneyLabel,
  parsePriceInput,
  unassignedFiles,
  UPLOAD_LIMITS,
  type ComposedMessage,
  type UploadKind,
} from "@/lib/vault-pro";

const BRAND = "#3b6cff";

type Entry = {
  id: string;
  source: "archivo" | "boveda";
  name: string;
  kind: UploadKind | null;
  size: number | null;
  width: number | null;
  height: number | null;
  seconds: number | null;
  previewUrl: string | null;
  state: "midiendo" | "valido" | "subiendo" | "listo" | "error";
  progress: number;
  reason: string | null;
  uploadId: string | null;
  file: File | null;
};

type SendState = { state: "pendiente" | "enviando" | "enviado" | "error"; reason: string | null };

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function measure(file: File, kind: UploadKind): Promise<{ width: number | null; height: number | null; seconds: number | null; url: string | null }> {
  const url = URL.createObjectURL(file);
  if (kind === "audio") {
    return new Promise((resolve) => {
      const audio = document.createElement("audio");
      audio.preload = "metadata";
      audio.onloadedmetadata = () => resolve({ width: null, height: null, seconds: Number.isFinite(audio.duration) ? audio.duration : null, url: null });
      audio.onerror = () => resolve({ width: null, height: null, seconds: null, url: null });
      audio.src = url;
    });
  }
  if (kind === "video") {
    return new Promise((resolve) => {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      const timer = window.setTimeout(() => resolve({ width: null, height: null, seconds: null, url }), 8_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve({ width: video.videoWidth || null, height: video.videoHeight || null, seconds: Number.isFinite(video.duration) ? video.duration : null, url });
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        resolve({ width: null, height: null, seconds: null, url });
      };
      video.src = url;
    });
  }
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth || null, height: image.naturalHeight || null, seconds: null, url });
    image.onerror = () => resolve({ width: null, height: null, seconds: null, url });
    image.src = url;
  });
}

function uploadFile(creatorId: string, file: File, onProgress: (pct: number) => void): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/vault-upload?creatorId=${encodeURIComponent(creatorId)}`);
    xhr.setRequestHeader("content-type", file.type || "application/octet-stream");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.setRequestHeader("x-file-size", String(file.size));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText) as { ok?: boolean; id?: string; reason?: string };
        if (xhr.status >= 200 && xhr.status < 300 && body.ok && body.id) resolve({ ok: true, id: body.id });
        else resolve({ ok: false, reason: body.reason ?? `Error ${xhr.status}` });
      } catch {
        resolve({ ok: false, reason: `Error ${xhr.status}` });
      }
    };
    xhr.onerror = () => resolve({ ok: false, reason: "Se cortó la subida" });
    xhr.send(file);
  });
}

export function AddContentDialog({
  creator,
  gate,
  vaultItems,
  onClose,
}: {
  creator: { id: string; name: string; hue: number; avatarUrl: string | null };
  gate: VaultProGate | null;
  vaultItems: Array<{ id: string; title: string; kind: UploadKind | null; seconds: number | null }>;
  onClose: (changed: boolean) => void;
}) {
  const fromVault = vaultItems.length > 0;
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [fan, setFan] = useState<VaultProFan | null>(null);
  const [entries, setEntries] = useState<Entry[]>(() => vaultItems.map((item) => ({
    id: item.id,
    source: "boveda",
    name: item.title,
    kind: item.kind,
    size: null,
    width: null,
    height: null,
    seconds: item.seconds,
    previewUrl: null,
    state: "listo",
    progress: 100,
    reason: null,
    uploadId: null,
    file: null,
  })));
  const [messages, setMessages] = useState<ComposedMessage[]>([]);
  const [sending, setSending] = useState<Record<string, SendState>>({});
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState(false);
  const uploadOn = gate?.uploadEnabled === true;
  const realSend = gate?.realSend === true;

  useEffect(() => () => {
    for (const entry of entries) if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
  // Solo al cerrar.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const goodEntries = entries.filter((entry) => entry.state === "listo" || entry.state === "valido");
  const pendingUpload = entries.some((entry) => entry.state === "midiendo" || entry.state === "subiendo");

  useEffect(() => {
    // Un mensaje con todo al entrar al paso 3; los archivos nuevos caen en el primero.
    setMessages((current) => {
      const ids = goodEntries.map((entry) => entry.id);
      if (current.length === 0) return ids.length > 0 ? [{ id: newId(), text: "", priceRaw: "", tagHandle: "", fileIds: ids }] : [];
      const cleaned = current.map((message) => ({ ...message, fileIds: message.fileIds.filter((id) => ids.includes(id)) }));
      const loose = unassignedFiles(ids, cleaned);
      if (loose.length === 0) return cleaned;
      return cleaned.map((message, index) => (index === 0 ? { ...message, fileIds: [...message.fileIds, ...loose] } : message));
    });
    // goodEntries cambia con entries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries]);

  function close() {
    const uploaded = entries.flatMap((entry) => (entry.uploadId && sending[entry.id]?.state !== "enviado" ? [entry.uploadId] : []));
    if (uploaded.length > 0) void discardVaultProUploads({ data: { uploadIds: uploaded } }).catch(() => undefined);
    onClose(changed);
  }

  async function addFiles(files: File[]) {
    const room = UPLOAD_LIMITS.maxFiles - entries.length;
    const accepted = files.slice(0, Math.max(0, room));
    const fresh: Entry[] = accepted.map((file) => ({
      id: newId(),
      source: "archivo",
      name: file.name,
      kind: null,
      size: file.size,
      width: null,
      height: null,
      seconds: null,
      previewUrl: null,
      state: "midiendo",
      progress: 0,
      reason: null,
      uploadId: null,
      file,
    }));
    setEntries((current) => [...current, ...fresh]);
    for (const entry of fresh) {
      const file = entry.file as File;
      const first = checkUpload({ name: file.name, type: file.type, size: file.size });
      if (!first.ok) {
        patch(entry.id, { state: "error", reason: first.reason });
        continue;
      }
      const measured = await measure(file, first.kind);
      const full = checkUpload({ name: file.name, type: file.type, size: file.size, width: measured.width, height: measured.height });
      patch(entry.id, { kind: first.kind, width: measured.width, height: measured.height, seconds: measured.seconds, previewUrl: measured.url });
      if (!full.ok) {
        patch(entry.id, { state: "error", reason: full.reason });
        continue;
      }
      if (!uploadOn) {
        patch(entry.id, { state: "valido" });
        continue;
      }
      patch(entry.id, { state: "subiendo", progress: 0 });
      const result = await uploadFile(creator.id, file, (pct) => patch(entry.id, { progress: pct }));
      if (result.ok) patch(entry.id, { state: "listo", uploadId: result.id, progress: 100 });
      else patch(entry.id, { state: "error", reason: result.reason });
    }
  }

  function patch(id: string, partial: Partial<Entry>) {
    setEntries((current) => current.map((entry) => (entry.id === id ? { ...entry, ...partial } : entry)));
  }

  function removeEntry(id: string) {
    const entry = entries.find((item) => item.id === id);
    if (entry?.uploadId) void discardVaultProUploads({ data: { uploadIds: [entry.uploadId] } }).catch(() => undefined);
    if (entry?.previewUrl) URL.revokeObjectURL(entry.previewUrl);
    setEntries((current) => current.filter((item) => item.id !== id));
  }

  const checks = messages.map((message) => checkMessage(message));
  const loose = unassignedFiles(goodEntries.map((entry) => entry.id), messages);
  const duplicate = duplicateMessage(messages);
  const totalCents = checks.reduce((sum, check) => sum + (check.ok ? (check.priceCents ?? 0) : 0), 0);
  const sendBlock = !realSend
    ? (gate?.reason ?? "Envío real desactivado")
    : !fromVault && !uploadOn
      ? "Subida a OnlyFans desactivada"
      : null;
  const readyToSend = fan != null && messages.length > 0 && checks.every((check) => check.ok) && loose.length === 0 && !duplicate && !pendingUpload;

  async function sendAll() {
    if (!fan || !readyToSend || sendBlock) return;
    setBusy(true);
    for (const message of messages) {
      if (sending[message.id]?.state === "enviado") continue;
      const check = checkMessage(message);
      if (!check.ok) continue;
      setSending((current) => ({ ...current, [message.id]: { state: "enviando", reason: null } }));
      const picked = entries.filter((entry) => message.fileIds.includes(entry.id));
      try {
        const result = fromVault
          ? await sendChatMessage({
            data: {
              creatorId: creator.id,
              fanKey: fan.fanKey,
              threadKey: fan.threadKey,
              body: message.text.trim(),
              priceCents: check.priceCents,
              vaultItemIds: picked.map((entry) => entry.id),
              tagHandle: message.tagHandle.trim().replace(/^@/, "") || null,
              clientId: newId(),
            },
          })
          : await sendVaultProMessage({
            data: {
              creatorId: creator.id,
              fanKey: fan.fanKey,
              threadKey: fan.threadKey,
              body: message.text.trim(),
              priceCents: check.priceCents,
              uploadIds: picked.flatMap((entry) => (entry.uploadId ? [entry.uploadId] : [])),
              tagHandle: message.tagHandle.trim().replace(/^@/, "") || null,
              clientId: newId(),
            },
          });
        const mapped = chatSendFromClientResult(result);
        if (mapped.sent) {
          setChanged(true);
          setSending((current) => ({ ...current, [message.id]: { state: "enviado", reason: null } }));
        } else {
          setSending((current) => ({ ...current, [message.id]: { state: "error", reason: mapped.reason ?? "No se envió" } }));
          break;
        }
      } catch (error) {
        const mapped = chatSendFromThrown(error);
        setSending((current) => ({ ...current, [message.id]: { state: "error", reason: mapped.reason ?? "No se envió" } }));
        break;
      }
    }
    setBusy(false);
  }

  const allSent = messages.length > 0 && messages.every((message) => sending[message.id]?.state === "enviado");

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-[#0b0f1a]/55 p-4 md:p-8" role="dialog" aria-label="Añadir contenido">
      <button type="button" aria-label="Cerrar" className="absolute inset-0 cursor-default" onClick={() => { if (!busy) close(); }} />
      <div className="relative z-10 flex w-full max-w-4xl flex-col overflow-hidden rounded-3xl bg-white shadow-2xl">
        <header className="flex items-center gap-3 border-b border-[#eef0f5] px-6 py-4">
          <CreatorMark name={creator.name} hue={creator.hue} avatarUrl={creator.avatarUrl} size="lg" />
          <div className="min-w-0">
            <p className="font-display text-lg font-semibold">{fromVault ? "Enviar contenido de la bóveda" : "Añadir contenido"}</p>
            <p className="truncate text-xs text-[#6b7385]">{creator.name} · {fromVault ? `${vaultItems.length} medios elegidos` : "se sube con el mensaje y queda en su bóveda de OnlyFans"}</p>
          </div>
          <button type="button" aria-label="Cerrar" disabled={busy} onClick={close} className="ml-auto grid h-9 w-9 place-items-center rounded-full text-[#5a6377] hover:bg-[#f1f3f8] disabled:opacity-40"><X className="h-5 w-5" /></button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <ol className="relative">
            <StepBlock
              index={1}
              title="Vincular cuenta de fan"
              subtitle="Obligatorio. El contenido se envía a este fan."
              active={step === 1}
              done={fan != null}
              last={false}
              onOpen={() => setStep(1)}
              summary={fan ? <FanChip fan={fan} /> : null}
            >
              <FanSearch creatorId={creator.id} selected={fan} onPick={(value) => { setFan(value); setStep(2); }} />
            </StepBlock>

            <StepBlock
              index={2}
              title="Seleccionar contenido"
              subtitle={fromVault ? "Medios de la bóveda elegidos en la cuadrícula." : "Fotos, vídeos, GIF o audios. Se comprueban antes de subir."}
              active={step === 2}
              done={goodEntries.length > 0 && step === 3}
              last={false}
              onOpen={() => (fan ? setStep(2) : undefined)}
              locked={!fan}
              summary={goodEntries.length > 0 ? <span className="text-sm text-[#4a5265]">{goodEntries.length} {goodEntries.length === 1 ? "archivo" : "archivos"} listos</span> : null}
            >
              {fromVault ? null : <DropZone onFiles={(files) => void addFiles(files)} disabled={entries.length >= UPLOAD_LIMITS.maxFiles} />}
              {!fromVault ? (
                <ul className="mt-3 grid gap-x-6 gap-y-1 rounded-xl bg-[#f6f8fd] px-4 py-3 text-[12px] text-[#4a5265] sm:grid-cols-3">
                  <li className="flex items-center gap-1.5"><Video className="h-3.5 w-3.5" style={{ color: BRAND }} />Vídeo y audio: hasta 14 GB</li>
                  <li className="flex items-center gap-1.5"><ImageIcon className="h-3.5 w-3.5" style={{ color: BRAND }} />Imagen y GIF: hasta 100 MB</li>
                  <li className="flex items-center gap-1.5"><FileWarning className="h-3.5 w-3.5" style={{ color: BRAND }} />Dimensiones: de 16 a 10.000 px</li>
                </ul>
              ) : null}
              {!fromVault && !uploadOn ? (
                <p className="mt-2 flex items-start gap-1.5 text-[12px] text-[#9a5b00]"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />Los archivos se comprueban aquí, pero no se suben al servidor ni a OnlyFans hasta que se active la subida.</p>
              ) : null}
              {entries.length > 0 ? (
                <ul className="mt-4 space-y-2">
                  {entries.map((entry) => (
                    <FileRow key={entry.id} entry={entry} creatorId={creator.id} onRemove={fromVault ? null : () => removeEntry(entry.id)} />
                  ))}
                </ul>
              ) : null}
              <div className="mt-4 flex justify-end">
                <button
                  type="button"
                  disabled={goodEntries.length === 0 || pendingUpload}
                  onClick={() => setStep(3)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full px-5 text-sm font-semibold text-white disabled:opacity-40"
                  style={{ background: BRAND }}
                >
                  {pendingUpload ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Continuar
                </button>
              </div>
            </StepBlock>

            <StepBlock
              index={3}
              title="Editar contenido"
              subtitle="Etiqueta a quien sale, pon texto y precio. Reparte en uno o varios mensajes."
              active={step === 3}
              done={allSent}
              last
              onOpen={() => (fan && goodEntries.length > 0 ? setStep(3) : undefined)}
              locked={!fan || goodEntries.length === 0}
              summary={null}
            >
              <div className="space-y-4">
                {messages.map((message, index) => (
                  <MessageEditor
                    key={message.id}
                    index={index}
                    message={message}
                    entries={goodEntries}
                    creatorId={creator.id}
                    status={sending[message.id] ?? null}
                    check={checks[index] ?? null}
                    canRemove={messages.length > 1}
                    onChange={(next) => setMessages((current) => current.map((item) => (item.id === message.id ? next : item)))}
                    onRemove={() => setMessages((current) => {
                      const rest = current.filter((item) => item.id !== message.id);
                      return rest.map((item, position) => (position === 0 ? { ...item, fileIds: [...item.fileIds, ...message.fileIds] } : item));
                    })}
                    onToggleFile={(fileId) => setMessages((current) => current.map((item) => {
                      if (item.id === message.id) {
                        return item.fileIds.includes(fileId) ? { ...item, fileIds: item.fileIds.filter((id) => id !== fileId) } : { ...item, fileIds: [...item.fileIds, fileId] };
                      }
                      return { ...item, fileIds: item.fileIds.filter((id) => id !== fileId) };
                    }))}
                  />
                ))}
                <button
                  type="button"
                  disabled={messages.length >= Math.max(1, goodEntries.length)}
                  onClick={() => setMessages((current) => [...current, { id: newId(), text: "", priceRaw: "", tagHandle: "", fileIds: [] }])}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-dashed border-[#b9c7f2] px-4 text-sm font-medium text-[#2a4fd6] hover:bg-[#f5f8ff] disabled:opacity-40"
                >
                  <Plus className="h-4 w-4" /> Añadir otro mensaje
                </button>
                {loose.length > 0 ? <p className="text-xs text-[#c4314b]">{loose.length} {loose.length === 1 ? "archivo no está" : "archivos no están"} en ningún mensaje.</p> : null}
                {duplicate ? <p className="text-xs text-[#c4314b]">{duplicate}</p> : null}
              </div>
            </StepBlock>
          </ol>
        </div>

        <footer className="flex flex-wrap items-center gap-3 border-t border-[#eef0f5] bg-[#fbfcfe] px-6 py-4">
          <div className="min-w-0 text-sm">
            {fan ? <p className="truncate">Para <b>@{fan.handle ?? fan.name ?? fan.threadKey}</b> · {messages.length} {messages.length === 1 ? "mensaje" : "mensajes"} · {goodEntries.length} {goodEntries.length === 1 ? "archivo" : "archivos"}</p> : <p className="text-[#6b7385]">Elige un fan para empezar.</p>}
            {totalCents > 0 ? <p className="text-xs text-[#6b7385]">Si compra todo: <b className="text-[#17804a]">{moneyLabel(totalCents)}</b></p> : null}
            {sendBlock ? <p className="mt-0.5 flex items-center gap-1 text-xs text-[#9a5b00]"><AlertTriangle className="h-3.5 w-3.5" />{sendBlock}: no se envía nada a OnlyFans.</p> : null}
          </div>
          <div className="ml-auto flex gap-2">
            <button type="button" disabled={busy} onClick={close} className="h-10 rounded-full px-4 text-sm font-medium text-[#4a5265] hover:bg-[#f1f3f8] disabled:opacity-40">{allSent ? "Cerrar" : "Cancelar"}</button>
            {allSent ? null : (
              <button
                type="button"
                disabled={!readyToSend || busy || sendBlock != null}
                onClick={() => void sendAll()}
                title={sendBlock ?? undefined}
                className="inline-flex h-10 items-center gap-2 rounded-full px-5 text-sm font-semibold text-white shadow-[0_8px_20px_-8px_rgba(59,108,255,0.8)] disabled:opacity-40 disabled:shadow-none"
                style={{ background: BRAND }}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {messages.length > 1 ? `Enviar ${messages.length} mensajes` : "Enviar al fan"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

function StepBlock({
  index,
  title,
  subtitle,
  active,
  done,
  last,
  locked = false,
  onOpen,
  summary,
  children,
}: {
  index: number;
  title: string;
  subtitle: string;
  active: boolean;
  done: boolean;
  last: boolean;
  locked?: boolean;
  onOpen: () => void;
  summary: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li className="relative flex gap-4 pb-6">
      {!last ? <span className="absolute left-[17px] top-10 bottom-0 w-[2px] rounded-full" style={{ background: done ? BRAND : "#e3e7ef" }} /> : null}
      <span
        className={`relative z-10 grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-bold ${done ? "text-white" : active ? "text-white" : "border-2 border-[#e3e7ef] bg-white text-[#8a93a6]"}`}
        style={done || active ? { background: BRAND } : undefined}
      >
        {done && !active ? <Check className="h-4 w-4" /> : index}
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <button type="button" disabled={locked} onClick={onOpen} className="flex w-full items-start justify-between gap-3 text-left disabled:cursor-not-allowed">
          <span>
            <span className={`block font-semibold ${locked ? "text-[#a0a7b6]" : ""}`}>{title}{index === 1 ? <span className="ml-1 text-[#d7334f]">*</span> : null}</span>
            <span className="block text-[13px] text-[#6b7385]">{subtitle}</span>
          </span>
          {!active && summary ? <span className="shrink-0">{summary}</span> : null}
        </button>
        {active ? <div className="mt-4">{children}</div> : null}
      </div>
    </li>
  );
}

function initials(fan: VaultProFan): string {
  const base = (fan.name ?? fan.handle ?? "?").trim();
  return base.slice(0, 1).toUpperCase() || "?";
}

function FanChip({ fan }: { fan: VaultProFan }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-[#eef3ff] py-1 pl-1 pr-3 text-sm font-medium text-[#1d3fbf]">
      <span className="grid h-6 w-6 place-items-center rounded-full bg-white text-[11px] font-bold">{initials(fan)}</span>
      @{fan.handle ?? fan.name ?? fan.threadKey}
    </span>
  );
}

function FanSearch({ creatorId, selected, onPick }: { creatorId: string; selected: VaultProFan | null; onPick: (fan: VaultProFan) => void }) {
  const [query, setQuery] = useState("");
  const [fans, setFans] = useState<VaultProFan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    const handle = setTimeout(() => {
      void searchVaultProFans({ data: { creatorId, query } }).then((result) => {
        if (!alive) return;
        setFans(result.fans);
        setError(null);
      }).catch((err) => {
        if (!alive) return;
        setFans([]);
        setError(err instanceof Error ? err.message : "Sin datos");
      }).finally(() => {
        if (alive) setLoading(false);
      });
    }, 200);
    return () => {
      alive = false;
      clearTimeout(handle);
    };
  }, [creatorId, query]);
  return (
    <div>
      <div className="flex h-11 items-center gap-2 rounded-xl border border-[#d6def2] bg-white px-3 focus-within:border-[#3b6cff] focus-within:ring-4 focus-within:ring-[#3b6cff]/10">
        <Search className="h-4 w-4 text-[#8a93a6]" />
        <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar fan por usuario o nombre" className="h-full min-w-0 flex-1 bg-transparent text-sm outline-none" />
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-[#8a93a6]" /> : null}
      </div>
      <ul className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-[#eef0f5]">
        {!loading && fans.length === 0 ? <li className="px-4 py-3 text-sm text-[#8a93a6]">{error ?? (query ? "Ningún fan con ese usuario en los chats de la creadora." : "Sin datos")}</li> : null}
        {fans.map((fan) => {
          const active = selected?.threadKey === fan.threadKey;
          return (
            <li key={fan.threadKey} className="border-b border-[#f2f4f8] last:border-0">
              <button type="button" onClick={() => onPick(fan)} className={`flex w-full items-center gap-3 px-3 py-2.5 text-left ${active ? "bg-[#eef3ff]" : "hover:bg-[#f8f9fc]"}`}>
                <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#e6ecff] to-[#cfdaff] text-sm font-bold text-[#2a4fd6]">
                  {initials(fan)}
                  {fan.online ? <span className="absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-white bg-[#22a35d]" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{fan.name ?? fan.handle ?? "Sin nombre"}</span>
                  <span className="block truncate text-xs text-[#6b7385]">@{fan.handle ?? "sin usuario"}</span>
                </span>
                {fan.spentCents != null ? <span className="text-xs font-semibold tabular-nums text-[#17804a]">{moneyLabel(fan.spentCents)}</span> : null}
                {active ? <Check className="h-4 w-4" style={{ color: BRAND }} /> : null}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DropZone({ onFiles, disabled }: { onFiles: (files: File[]) => void; disabled: boolean }) {
  const input = useRef<HTMLInputElement | null>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (disabled) return;
        onFiles([...event.dataTransfer.files]);
      }}
      className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-9 text-center transition ${over ? "border-[#3b6cff] bg-[#f3f6ff]" : "border-[#d6def2] bg-[#fbfcff]"}`}
    >
      <span className="grid h-12 w-12 place-items-center rounded-full bg-white shadow-sm" style={{ color: BRAND }}><UploadCloud className="h-6 w-6" /></span>
      <p className="mt-3 text-sm font-semibold">Arrastra y suelta aquí tus archivos</p>
      <p className="text-xs text-[#6b7385]">o</p>
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white disabled:opacity-40" style={{ background: BRAND }}>
        <Plus className="h-4 w-4" /> Añadir contenido
      </button>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.gif,.mov,.mkv,.heic"
        className="hidden"
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
      <p className="mt-2 text-[11px] text-[#8a93a6]">Hasta {UPLOAD_LIMITS.maxFiles} archivos por envío</p>
    </div>
  );
}

function KindIcon({ kind, className = "h-4 w-4" }: { kind: UploadKind | null; className?: string }) {
  if (kind === "video") return <Video className={className} />;
  if (kind === "audio") return <Music className={className} />;
  if (kind === "gif") return <span className="text-[10px] font-bold">GIF</span>;
  return <ImageIcon className={className} />;
}

function EntryThumb({ entry, creatorId, className }: { entry: Entry; creatorId: string; className: string }) {
  if (entry.source === "boveda") {
    if (entry.kind === "audio") return <span className={`grid place-items-center bg-[#eef3ff] text-[#3b6cff] ${className}`}><Music className="h-5 w-5" /></span>;
    return <SfwMedia className={`block ${className}`}><img src={vaultMediaSrc(creatorId, entry.id, "preview")} alt="" className="h-full w-full object-cover" /></SfwMedia>;
  }
  if (entry.previewUrl && entry.kind === "video") return <SfwMedia className={`block ${className}`}><video src={entry.previewUrl} muted className="h-full w-full object-cover" /></SfwMedia>;
  if (entry.previewUrl && (entry.kind === "foto" || entry.kind === "gif")) return <SfwMedia className={`block ${className}`}><img src={entry.previewUrl} alt="" className="h-full w-full object-cover" /></SfwMedia>;
  return <span className={`grid place-items-center bg-[#f1f3f8] text-[#7a8397] ${className}`}><KindIcon kind={entry.kind} className="h-5 w-5" /></span>;
}

function FileRow({ entry, creatorId, onRemove }: { entry: Entry; creatorId: string; onRemove: (() => void) | null }) {
  const meta = [
    entry.kind === "video" ? "Vídeo" : entry.kind === "audio" ? "Audio" : entry.kind === "gif" ? "GIF" : entry.kind === "foto" ? "Imagen" : null,
    entry.size != null ? formatBytes(entry.size) : null,
    entry.width && entry.height ? `${entry.width}×${entry.height} px` : null,
    durationLabel(entry.seconds),
  ].filter(Boolean).join(" · ");
  return (
    <li className={`flex items-center gap-3 rounded-xl border px-3 py-2 ${entry.state === "error" ? "border-[#f2c9d1] bg-[#fff6f8]" : "border-[#eef0f5] bg-white"}`}>
      <EntryThumb entry={entry} creatorId={creatorId} className="h-12 w-12 shrink-0 overflow-hidden rounded-lg" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{entry.name}</p>
        <p className="truncate text-xs text-[#6b7385]">{meta || "Comprobando…"}</p>
        {entry.state === "subiendo" ? (
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#eef0f5]"><div className="h-full rounded-full transition-all" style={{ width: `${entry.progress}%`, background: BRAND }} /></div>
        ) : null}
      </div>
      <span className="shrink-0 text-xs font-semibold">
        {entry.state === "midiendo" ? <span className="text-[#8a93a6]">Comprobando…</span> : null}
        {entry.state === "subiendo" ? <span style={{ color: BRAND }}>{entry.progress} %</span> : null}
        {entry.state === "valido" ? <span className="inline-flex items-center gap-1 text-[#17804a]"><Check className="h-3.5 w-3.5" />Válido</span> : null}
        {entry.state === "listo" ? <span className="inline-flex items-center gap-1 text-[#17804a]"><Check className="h-3.5 w-3.5" />{entry.source === "boveda" ? "En la bóveda" : "Subido"}</span> : null}
        {entry.state === "error" ? <span className="inline-flex items-center gap-1 text-[#c4314b]"><AlertTriangle className="h-3.5 w-3.5" />{entry.reason}</span> : null}
      </span>
      {onRemove ? <button type="button" aria-label={`Quitar ${entry.name}`} onClick={onRemove} className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[#8a93a6] hover:bg-[#f1f3f8] hover:text-[#c4314b]"><Trash2 className="h-4 w-4" /></button> : null}
    </li>
  );
}

const QUICK_PRICES = ["", "5", "10", "15", "20", "30", "50"];

function MessageEditor({
  index,
  message,
  entries,
  creatorId,
  status,
  check,
  canRemove,
  onChange,
  onRemove,
  onToggleFile,
}: {
  index: number;
  message: ComposedMessage;
  entries: Entry[];
  creatorId: string;
  status: SendState | null;
  check: ReturnType<typeof checkMessage> | null;
  canRemove: boolean;
  onChange: (next: ComposedMessage) => void;
  onRemove: () => void;
  onToggleFile: (id: string) => void;
}) {
  const price = parsePriceInput(message.priceRaw);
  const touched = message.text.length > 0 || message.priceRaw.length > 0;
  const locked = status?.state === "enviando" || status?.state === "enviado";
  const own = useMemo(() => new Set(message.fileIds), [message.fileIds]);
  return (
    <div className={`rounded-2xl border p-4 ${status?.state === "enviado" ? "border-[#bfe8cf] bg-[#f4fcf7]" : status?.state === "error" ? "border-[#f2c9d1]" : "border-[#e3e7ef]"}`}>
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-[#eef3ff] text-[11px] font-bold text-[#2a4fd6]">{index + 1}</span>
        <p className="text-sm font-semibold">Mensaje {index + 1}</p>
        <span className="text-xs text-[#8a93a6]">{message.fileIds.length} {message.fileIds.length === 1 ? "archivo" : "archivos"}</span>
        <span className="ml-auto text-xs font-semibold">
          {status?.state === "enviando" ? <span className="inline-flex items-center gap-1" style={{ color: BRAND }}><Loader2 className="h-3.5 w-3.5 animate-spin" />Enviando…</span> : null}
          {status?.state === "enviado" ? <span className="inline-flex items-center gap-1 text-[#17804a]"><Check className="h-3.5 w-3.5" />Enviado</span> : null}
          {status?.state === "error" ? <span className="text-[#c4314b]">{status.reason}</span> : null}
        </span>
        {canRemove && !locked ? <button type="button" aria-label="Quitar mensaje" onClick={onRemove} className="grid h-7 w-7 place-items-center rounded-full text-[#8a93a6] hover:bg-[#f1f3f8]"><X className="h-4 w-4" /></button> : null}
      </div>

      <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-[#8a93a6]">Edit media · contenido de este mensaje</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {entries.map((entry) => {
          const inside = own.has(entry.id);
          return (
            <button
              key={entry.id}
              type="button"
              disabled={locked}
              onClick={() => onToggleFile(entry.id)}
              title={entry.name}
              className={`relative h-16 w-16 overflow-hidden rounded-xl ring-2 transition ${inside ? "" : "opacity-35 ring-transparent grayscale hover:opacity-70"}`}
              style={inside ? { ["--tw-ring-color" as string]: BRAND } : undefined}
            >
              <EntryThumb entry={entry} creatorId={creatorId} className="h-full w-full" />
              {inside ? <span className="absolute right-1 top-1 grid h-4 w-4 place-items-center rounded-full text-white" style={{ background: BRAND }}><Check className="h-3 w-3" /></span> : null}
              {durationLabel(entry.seconds) ? <span className="absolute bottom-0.5 right-1 rounded bg-black/55 px-1 text-[9px] text-white">{durationLabel(entry.seconds)}</span> : null}
            </button>
          );
        })}
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-[1fr_220px]">
        <label className="block">
          <span className="text-[12px] font-semibold text-[#3a4256]">Texto del mensaje</span>
          <textarea
            value={message.text}
            disabled={locked}
            maxLength={1000}
            onChange={(event) => onChange({ ...message, text: event.target.value })}
            placeholder="Escribe lo que verá el fan…"
            rows={3}
            className="mt-1 w-full resize-none rounded-xl border border-[#d6def2] px-3 py-2 text-sm outline-none focus:border-[#3b6cff] focus:ring-4 focus:ring-[#3b6cff]/10"
          />
        </label>
        <div className="space-y-3">
          <label className="block">
            <span className="flex items-center gap-1 text-[12px] font-semibold text-[#3a4256]"><CircleDollarSign className="h-3.5 w-3.5" />Precio</span>
            <div className="mt-1 flex h-10 items-center rounded-xl border border-[#d6def2] px-3 focus-within:border-[#3b6cff]">
              <span className="text-sm text-[#8a93a6]">$</span>
              <input value={message.priceRaw} disabled={locked} inputMode="decimal" onChange={(event) => onChange({ ...message, priceRaw: event.target.value })} placeholder="Gratis" className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-sm outline-none" />
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {QUICK_PRICES.map((value) => (
                <button
                  key={value || "gratis"}
                  type="button"
                  disabled={locked}
                  onClick={() => onChange({ ...message, priceRaw: value })}
                  className={`h-6 rounded-full px-2 text-[11px] font-medium ${message.priceRaw === value ? "text-white" : "bg-[#f1f3f8] text-[#3a4256] hover:bg-[#e6eaf3]"}`}
                  style={message.priceRaw === value ? { background: BRAND } : undefined}
                >
                  {value ? `${value} $` : "Gratis"}
                </button>
              ))}
            </div>
            {!price.ok ? <span className="mt-1 block text-xs text-[#c4314b]">{price.reason}</span> : null}
          </label>
          <label className="block">
            <span className="flex items-center gap-1 text-[12px] font-semibold text-[#3a4256]"><Tag className="h-3.5 w-3.5" />Etiquetar persona</span>
            <div className="mt-1 flex h-10 items-center rounded-xl border border-[#d6def2] px-3 focus-within:border-[#3b6cff]">
              <span className="text-sm text-[#8a93a6]">@</span>
              <input value={message.tagHandle} disabled={locked} onChange={(event) => onChange({ ...message, tagHandle: event.target.value.replace(/\s/g, "") })} placeholder="usuario con release form" className="h-full min-w-0 flex-1 bg-transparent px-1 text-sm outline-none" />
            </div>
            <span className="mt-1 block text-[11px] text-[#8a93a6]">Debe tener el formulario de consentimiento en OnlyFans.</span>
          </label>
        </div>
      </div>
      {touched && check && !check.ok ? <p className="mt-2 text-xs text-[#c4314b]">{check.reason}</p> : null}
    </div>
  );
}
