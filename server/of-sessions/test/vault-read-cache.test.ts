import assert from "node:assert/strict";
import { test } from "node:test";
import { cachedVaultPage, readChatVaultView } from "../sync/vault-read.ts";
import type { VaultFile } from "../sync/vault-model.ts";

test("cachedVaultPage sirve la página guardada y no llama a OnlyFans", async () => {
  const items: VaultFile[] = Array.from({ length: 3 }, (_, i) => ({
    id: String(i + 1),
    title: `m${i + 1}`,
    kind: "foto",
    seconds: null,
    preview: null,
    folder: null,
    tags: [],
    listId: null,
    listName: null,
    description: null,
    uploadedAt: null,
    priceCents: null,
    salesCount: null,
    sentCount: null,
  }));
  const sql = {
    async query(text: string) {
      if (text.includes("of_vault_list") && !text.includes("of_vault_item")) return [];
      if (text.includes("of_vault_item")) {
        return items.map((item) => ({
          item_key: item.id,
          title: item.title,
          kind: item.kind,
          seconds: null,
          preview: null,
          folder: null,
          tags: [],
          list_key: null,
          list_name: null,
          description: null,
          uploaded_at: null,
          price_cents: null,
          sales_count: null,
          sent_count: null,
        }));
      }
      if (text.includes("of_vault_sync")) return [];
      if (text.includes("information_schema") || text.includes("pragma")) return [];
      return [];
    },
  };
  const page = await cachedVaultPage(sql as never, "c1", "all", 0);
  assert.ok(page);
  assert.equal(page.cached, true);
  assert.deepEqual(page.items.map((item) => item.id), ["1", "2", "3"]);
});

