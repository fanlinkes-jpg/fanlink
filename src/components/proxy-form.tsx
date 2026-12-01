import { useState } from "react";
import { toast } from "sonner";
import { useCrm } from "@/lib/crm";
import { setCreatorProxy } from "@/lib/of-sessions";
import { sessionErrorText } from "@/lib/use-creator-sessions";

export function ProxyForm({ creatorId, label, onSaved }: { creatorId: string; label: string | null; onSaved: () => void }) {
  const canSave = useCrm((state) => state.teamAccess?.role === "owner");
  const [server, setServer] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  if (!canSave) {
    return <span className="mt-1 block text-[#6d7585]">{label ? `Proxy ${label}` : "Sin proxy"}</span>;
  }
  return (
    <form
      className="mt-1 grid gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        void setCreatorProxy({ data: { creatorId, proxy: server.trim() ? { server, username, password } : null } })
          .then(() => {
            setPassword("");
            onSaved();
          })
          .catch((error) => {
            toast.error(sessionErrorText(error));
          })
          .finally(() => setSaving(false));
      }}
    >
      <span className="text-[#6d7585]">{label ? `Proxy ${label}` : "Sin proxy"}</span>
      <input value={server} onChange={(event) => setServer(event.target.value)} placeholder="http://host:puerto" className="h-7 rounded border border-[#e6e8ee] px-1" />
      <input value={username} onChange={(event) => setUsername(event.target.value)} placeholder="usuario" className="h-7 rounded border border-[#e6e8ee] px-1" autoComplete="off" />
      <input value={password} onChange={(event) => setPassword(event.target.value)} placeholder="contraseña" type="password" className="h-7 rounded border border-[#e6e8ee] px-1" autoComplete="new-password" />
      <button type="submit" disabled={saving} className="rounded border border-[#e6e8ee] px-1 py-1 text-left">{saving ? "Guardando…" : "Guardar proxy"}</button>
    </form>
  );
}
