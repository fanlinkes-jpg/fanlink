import assert from "node:assert/strict";
import { test } from "node:test";
import { fillDefaultNicknames, listFanProfiles, saveFanProfile } from "../sync/fan-profile.ts";
import { migratedDb } from "./pg-all.ts";

test("al sincronizar se copia el nombre de OnlyFans como apodo y no se pisa lo editado", async () => {
  const { db, sql } = await migratedDb();
  try {
    const fans = [
      { fanKey: "f1", displayName: "Juan Pérez 🔥" },
      { fanKey: "f2", displayName: "Marta" },
      { fanKey: "f3", displayName: null },
      { fanKey: "f4", displayName: "  " },
    ];
    assert.equal(await fillDefaultNicknames(sql, "c-1", fans), 2);
    const first = await listFanProfiles(sql, ["c-1"]);
    assert.deepEqual(first.map((p) => [p.fanKey, p.nickname]).sort(), [["f1", "Juan Pérez 🔥"], ["f2", "Marta"]]);

    // El equipo edita f1 y borra el apodo de f2: ninguno de los dos vuelve a copiarse.
    await saveFanProfile(sql, { ...first[0]!, fanKey: "f1", nickname: "Juanito", updatedBy: "u-1" });
    await saveFanProfile(sql, { ...first[0]!, fanKey: "f2", nickname: null, updatedBy: "u-1" });
    assert.equal(await fillDefaultNicknames(sql, "c-1", fans), 0);
    const after = await listFanProfiles(sql, ["c-1"]);
    assert.equal(after.find((p) => p.fanKey === "f1")?.nickname, "Juanito");
    assert.equal(after.find((p) => p.fanKey === "f2")?.nickname, null);

    // Otra creadora con el mismo fan no se mezcla.
    assert.equal(await fillDefaultNicknames(sql, "c-2", [{ fanKey: "f1", displayName: "Otro" }]), 1);
    assert.equal((await listFanProfiles(sql, ["c-1"])).find((p) => p.fanKey === "f1")?.nickname, "Juanito");
  } finally {
    await db.close();
  }
});

test("la migración 0071 crea las plantillas de copy de los cuatro servicios", async () => {
  const { db, sql } = await migratedDb();
  try {
    const rows = await sql.query<{ service: string }>("select distinct service from mass_copy_template order by 1");
    assert.deepEqual(rows.map((r) => r.service), ["bundle", "personalizado", "sexting", "videollamada"]);
  } finally {
    await db.close();
  }
});
