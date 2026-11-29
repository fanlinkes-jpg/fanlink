import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { FanlinkLogo } from "@/components/brand/FanlinkLogo";
import { GROK_PROVIDERS, authEnabled, signIn } from "@/lib/auth/client";

export const Route = createFileRoute("/login")({
  component: LoginPage,
});

function EmployeeLogin() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/staff-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || !body.ok) {
        setError(body.error ?? "No se ha podido entrar.");
        return;
      }
      window.location.assign("/");
    } catch {
      setError("El servidor no responde. Inténtalo otra vez.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="mt-5 space-y-2 border-t border-line pt-4" aria-label="Acceso de empleados invitados">
      <p className="text-sm font-medium">Empleados invitados</p>
      <input
        type="email"
        autoComplete="username"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        required
        placeholder="Correo"
        aria-label="Correo"
        className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
      />
      <input
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        required
        placeholder="Contraseña"
        aria-label="Contraseña"
        className="w-full rounded-md border border-line-strong bg-surface px-3 py-2 text-sm text-fg"
      />
      {error && <p role="alert" className="text-sm text-[#c0392b]">{error}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-md bg-primary-d px-4 py-2.5 font-display text-sm font-semibold text-white shadow-[0_8px_24px_-8px_rgba(59,108,255,0.6)] hover:bg-primary-hover disabled:opacity-60">
        {busy ? "Entrando…" : "Entrar"}
      </button>
      <p className="text-xs text-muted">Solo para quien ha recibido una invitación por correo.</p>
    </form>
  );
}

function LoginPage() {
  return (
    <main className="grid min-h-dvh place-items-center bg-bg px-5 text-fg">
      <div className="w-full max-w-sm rounded-lg border border-line bg-surface p-8 shadow-[0_20px_40px_-28px_rgba(15,23,42,0.25)]">
        <FanlinkLogo wordmark className="text-2xl" markClassName="h-10 w-10" />
        <p className="mt-4 font-display text-2xl font-semibold">Entrar en Fanlink</p>
        <p className="mt-2 text-sm text-muted">
          Cada persona entra con su cuenta. La bandeja, los precios y el equipo son los mismos en todas las sesiones.
        </p>
        <div className="mt-5 space-y-2">
          {authEnabled ? (
            GROK_PROVIDERS.map((provider) => (
              <button
                key={provider.providerId}
                type="button"
                onClick={() => signIn(provider.providerId, { callbackURL: "/" })}
                className="w-full rounded-md border border-line-strong bg-white px-4 py-2.5 font-display text-sm font-semibold text-fg hover:border-primary"
              >
                Continuar con {provider.label}
              </button>
            ))
          ) : (
            <p className="text-sm text-muted">El acceso todavía no está activo.</p>
          )}
        </div>
        <EmployeeLogin />
        <p className="mt-4 text-xs text-muted">Esto no entra en OnlyFans. Solo abre la consola compartida.</p>
        <Link to="/" className="mt-4 inline-block text-sm text-primary-d">Volver</Link>
      </div>
    </main>
  );
}
