import { useEffect, useMemo, useRef, useState } from "react";
import { addMonths, MONTHS_ES, monthGrid, pickDay, rangeShortcuts, shortcutFor, shortDayLabel, WEEKDAYS_ES } from "@/lib/date-range";
import { cn } from "@/lib/cn";

/**
 * Selector de rango como el de Infloww: botón «Desde → Hasta» que abre un panel con atajos a la
 * izquierda (con check en el elegido) y dos meses seguidos a la derecha (lunes primero, « ‹ › ).
 */
export type RangeTimes = { from: string; to: string };

export function DateRangePicker({
  from,
  to,
  max,
  onChange,
  times,
  onTimes,
}: {
  from: string;
  to: string;
  max: string;
  onChange: (range: { from: string; to: string }) => void;
  /** Con horas («HH:mm»): el calendario deja elegir también hora de inicio y de fin. */
  times?: RangeTimes;
  onTimes?: (times: RangeTimes) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [custom, setCustom] = useState(false);
  const start = addMonths(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, -1);
  const [view, setView] = useState(start);
  const box = useRef<HTMLDivElement>(null);
  const shortcuts = useMemo(() => rangeShortcuts(max), [max]);
  const selected = custom ? "custom" : shortcutFor(from, to, max);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const openPanel = () => {
    setView(addMonths(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, -1));
    setPending(null);
    setCustom(false);
    setOpen((value) => !value);
  };
  const lo = pending ? (hover && hover < pending ? hover : pending) : from;
  const hi = pending ? (hover && hover > pending ? hover : pending) : to;
  const months = [view, addMonths(view.year, view.month, 1)];

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="range-button"
        onClick={openPanel}
        className="inline-flex h-9 items-center gap-2 rounded-md border border-line-strong bg-surface px-3 text-sm tabular-nums hover:border-primary"
      >
        <span aria-hidden>📅</span>
        <span>{shortDayLabel(from)}{times ? ` ${times.from}` : ""}</span>
        <span className="text-muted">→</span>
        <span>{shortDayLabel(to)}{times ? ` ${times.to}` : ""}</span>
      </button>
      {open ? (
        <div role="dialog" aria-label="Elegir rango de fechas" data-testid="range-panel" className="absolute left-0 z-40 mt-1 flex max-w-[95vw] overflow-hidden rounded-xl border border-line bg-surface shadow-[0_20px_40px_-28px_rgba(15,23,42,0.25)]">
          <ul className="max-h-80 w-44 shrink-0 overflow-y-auto border-r border-line py-1 text-sm" data-testid="range-shortcuts">
            <ShortcutItem label="Personalizado" active={selected === "custom"} onClick={() => setCustom(true)} />
            {shortcuts.map((item) => (
              <ShortcutItem
                key={item.id}
                label={item.label}
                active={selected === item.id}
                onClick={() => {
                  onChange({ from: item.from, to: item.to });
                  onTimes?.({ from: "00:00", to: "23:59" });
                  setOpen(false);
                }}
              />
            ))}
          </ul>
          <div className="p-3">
            <div className="mb-2 flex items-center justify-between text-sm">
              <div className="flex gap-1">
                <NavButton label="Año anterior" text="«" onClick={() => setView(addMonths(view.year, view.month, -12))} />
                <NavButton label="Mes anterior" text="‹" onClick={() => setView(addMonths(view.year, view.month, -1))} />
              </div>
              <div className="flex gap-1">
                <NavButton label="Mes siguiente" text="›" onClick={() => setView(addMonths(view.year, view.month, 1))} />
                <NavButton label="Año siguiente" text="»" onClick={() => setView(addMonths(view.year, view.month, 12))} />
              </div>
            </div>
            <div className="flex flex-col gap-4 sm:flex-row">
              {months.map((month) => (
                <div key={`${month.year}-${month.month}`} className="w-60" data-testid="range-month">
                  <p className="mb-1 text-center font-display text-sm font-semibold">{MONTHS_ES[month.month]} {month.year}</p>
                  <table className="w-full table-fixed text-center text-xs">
                    <thead className="text-muted">
                      <tr>{WEEKDAYS_ES.map((day) => <th key={day} className="py-1 font-normal">{day}</th>)}</tr>
                    </thead>
                    <tbody>
                      {monthGrid(month.year, month.month).map((week, index) => (
                        <tr key={index}>
                          {week.map((day, cell) => {
                            if (!day) return <td key={cell} />;
                            const disabled = day > max;
                            const inRange = day >= lo && day <= hi;
                            const edge = day === lo || day === hi;
                            return (
                              <td key={cell} className={cn("p-0", inRange && !edge ? "bg-primary/10" : null, day === lo ? "rounded-l-md bg-primary/10" : null, day === hi ? "rounded-r-md bg-primary/10" : null)}>
                                <button
                                  type="button"
                                  disabled={disabled}
                                  data-day={day}
                                  aria-pressed={edge}
                                  onMouseEnter={() => setHover(day)}
                                  onClick={() => {
                                    const next = pickDay(pending, day);
                                    setPending(next.pending);
                                    setCustom(true);
                                    if (next.range) {
                                      onChange(next.range);
                                      if (!times) setOpen(false);
                                    }
                                  }}
                                  className={cn(
                                    "h-8 w-full rounded-md tabular-nums",
                                    disabled ? "cursor-not-allowed text-muted/40" : "hover:bg-primary/20",
                                    day === lo ? "bg-primary font-semibold text-primary-fg hover:bg-primary" : null,
                                    day === hi && day !== lo ? "border border-primary font-semibold text-primary" : null,
                                  )}
                                >
                                  {Number(day.slice(8, 10))}
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
            {times && onTimes ? (
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-xs" data-testid="range-times">
                <label className="flex items-center gap-1">Hora de inicio
                  <input type="time" aria-label="Hora de inicio" value={times.from} onChange={(event) => event.target.value && onTimes({ ...times, from: event.target.value })} className="rounded-md border border-line bg-surface px-2 py-1" />
                </label>
                <label className="flex items-center gap-1">Hora de fin
                  <input type="time" aria-label="Hora de fin" value={times.to} onChange={(event) => event.target.value && onTimes({ ...times, to: event.target.value })} className="rounded-md border border-line bg-surface px-2 py-1" />
                </label>
                <button type="button" onClick={() => setOpen(false)} className="ml-auto rounded-md bg-primary px-3 py-1 text-primary-fg" data-testid="range-accept">Aceptar</button>
              </div>
            ) : null}
            <p className="mt-2 text-[11px] text-muted">{pending ? `Desde ${shortDayLabel(pending)}: elige el último día.` : "Haz clic en el primer día y luego en el último."}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ShortcutItem({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} aria-current={active} className={cn("flex w-full items-center justify-between px-3 py-1.5 text-left hover:bg-primary/10", active ? "font-medium text-primary" : null)}>
        <span>{label}</span>
        {active ? <span aria-hidden>✓</span> : null}
      </button>
    </li>
  );
}

function NavButton({ label, text, onClick }: { label: string; text: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="h-7 w-7 rounded-md text-muted hover:bg-primary/10 hover:text-fg">{text}</button>
  );
}
