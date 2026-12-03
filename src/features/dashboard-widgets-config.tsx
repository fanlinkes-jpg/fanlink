import { Button, Panel } from "@/components/ui";
import {
  moveWidget,
  normalizeDashboardConfig,
  SCREEN_IDS,
  screenLabel,
  setWidgetRoles,
  setWidgetVisible,
  widgetDef,
} from "@/lib/dashboard-config";

/** Qué widgets se ven en Informes, en qué orden y para qué rol. Es configuración: vive en Configuración, no en Informes. */
export function DashboardWidgetsConfig({
  config,
  onChange,
}: {
  config: ReturnType<typeof normalizeDashboardConfig>;
  onChange: (config: ReturnType<typeof normalizeDashboardConfig>) => void;
}) {
  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-display text-lg font-semibold">Widgets de Informes</h2>
        <p className="text-sm text-muted">Qué widgets se ven, en qué orden y para qué rol. Se guarda en la base compartida.</p>
      </div>
      {SCREEN_IDS.filter((screen) => screen !== "mensajes").map((screen) => {
        const widgets = config.widgets.filter((widget) => widgetDef(widget.id)?.screen === screen);
        return (
          <Panel key={screen} title={screenLabel(screen)}>
            <ul className="space-y-3">
              {widgets.map((widget, index) => {
                const def = widgetDef(widget.id);
                return (
                  <li key={widget.id} className="flex flex-wrap items-center gap-3 border-b border-line pb-3 last:border-0 last:pb-0">
                    <label className="flex min-w-40 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-primary"
                        checked={widget.visible}
                        aria-label={`Ver ${def?.label ?? widget.id}`}
                        onChange={(event) => onChange(setWidgetVisible(config, widget.id, event.target.checked))}
                      />
                      {def?.label ?? widget.id}
                    </label>
                    {def?.revenue ? (
                      <span className="text-xs text-muted">Solo la dueña</span>
                    ) : (
                      <span className="flex gap-3 text-xs">
                        {(["owner", "chatter"] as const).map((role) => (
                          <label key={role} className="flex items-center gap-1">
                            <input
                              type="checkbox"
                              className="h-4 w-4 accent-primary"
                              checked={widget.roles.includes(role)}
                              aria-label={`${def?.label ?? widget.id} ${role === "owner" ? "Dueña" : "Chatter"}`}
                              onChange={(event) => {
                                const roles = event.target.checked
                                  ? [...widget.roles, role]
                                  : widget.roles.filter((item) => item !== role);
                                onChange(setWidgetRoles(config, widget.id, roles));
                              }}
                            />
                            {role === "owner" ? "Dueña" : "Chatter"}
                          </label>
                        ))}
                      </span>
                    )}
                    <span className="ml-auto flex gap-1">
                      <Button type="button" variant="ghost" disabled={index === 0} onClick={() => onChange(moveWidget(config, widget.id, -1))}>
                        Subir
                      </Button>
                      <Button type="button" variant="ghost" disabled={index === widgets.length - 1} onClick={() => onChange(moveWidget(config, widget.id, 1))}>
                        Bajar
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </Panel>
        );
      })}
    </div>
  );
}

