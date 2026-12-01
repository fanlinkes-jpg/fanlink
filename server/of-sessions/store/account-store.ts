import { chmod, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { AccountRepository } from "./repository.ts";
import type { Account, AccountPatch, SessionStatus } from "../types.ts";
import {
  AccountNotFoundError,
  InvalidArgumentError,
  parseCreatorId,
} from "../types.ts";

interface AccountFile {
  version: 1;
  accounts: Account[];
}

export class AccountStore implements AccountRepository {
  private accounts: Account[] = [];
  private tail: Promise<void> = Promise.resolve();
  private readonly filePath: string;
  private readonly now: () => Date;

  constructor(filePath: string, now: () => Date = () => new Date()) {
    this.filePath = filePath;
    this.now = now;
  }

  async init(): Promise<void> {
    await this.enqueue(async () => {
      await this.readFromDisk();
    });
  }

  async list(): Promise<Account[]> {
    return this.accounts.map((account) => ({ ...account }));
  }

  async get(id: string): Promise<Account> {
    const account = this.accounts.find((item) => item.id === id);
    if (!account) throw new AccountNotFoundError(id);
    return { ...account };
  }

  async findByCreator(creatorId: string): Promise<Account | undefined> {
    const account = this.accounts.find((item) => item.creatorId === creatorId);
    return account ? { ...account } : undefined;
  }

  async create(
    label: string,
    creatorId: string | null = null,
  ): Promise<Account> {
    return this.enqueue(async () => {
      const linked = creatorId == null ? null : parseCreatorId(creatorId);
      if (linked && this.accounts.some((item) => item.creatorId === linked)) {
        throw new InvalidArgumentError(
          "Esa creadora ya tiene una sesión de OnlyFans",
        );
      }
      const timestamp = this.now().toISOString();
      const account: Account = {
        id: randomUUID(),
        creatorId: linked,
        label,
        status: "pending_login",
        loginInProgress: false,
        sessionRejected: false,
        hasStorageState: false,
        connection: "not_checked",
        identityState: "unavailable",
        identityLabel: null,
        identityHandle: null,
        identityName: null,
        identityUserId: null,
        identityCheckedAt: null,
        identityReason: null,
        createdAt: timestamp,
        updatedAt: timestamp,
        lastCheckedAt: null,
        lastError: null,
      };
      this.accounts.push(account);
      await this.persist();
      return { ...account };
    });
  }

  /**
   * Inserta una cuenta ya existente (por ejemplo al reconstruir el archivo
   * desde la tabla). No genera un id nuevo.
   */
  async adopt(account: Account): Promise<Account> {
    return this.enqueue(async () => {
      const current = this.accounts.find((item) => item.id === account.id);
      if (current) return { ...current };
      const next = normalizeAccount(account);
      if (
        next.creatorId &&
        this.accounts.some((item) => item.creatorId === next.creatorId)
      ) {
        throw new InvalidArgumentError(
          "Esa creadora ya tiene una sesión de OnlyFans",
        );
      }
      this.accounts.push(next);
      await this.persist();
      return { ...next };
    });
  }

  async update(id: string, patch: AccountPatch): Promise<Account> {
    return this.enqueue(async () => {
      const index = this.accounts.findIndex((item) => item.id === id);
      const current = index >= 0 ? this.accounts[index] : undefined;
      if (!current) throw new AccountNotFoundError(id);
      const next: Account = {
        ...current,
        ...patch,
        id: current.id,
        creatorId: current.creatorId,
        createdAt: current.createdAt,
        updatedAt: this.now().toISOString(),
      };
      this.accounts[index] = next;
      await this.persist();
      return { ...next };
    });
  }

  async delete(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const index = this.accounts.findIndex((item) => item.id === id);
      if (index < 0) return false;
      this.accounts.splice(index, 1);
      await this.persist();
      return true;
    });
  }

  private async enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async readFromDisk(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        this.accounts = [];
        return;
      }
      throw error;
    }
    const parsed = JSON.parse(raw) as Partial<AccountFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.accounts)) {
      throw new Error("accounts.json no es válido");
    }
    this.accounts = parsed.accounts.map((account) => normalizeAccount(account));
  }

  private async persist(): Promise<void> {
    const payload: AccountFile = { version: 1, accounts: this.accounts };
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(tmp, this.filePath);
    await chmod(this.filePath, 0o600);
  }
}

function normalizeAccount(account: Account): Account {
  const status: SessionStatus =
    account.status === "active" ||
    account.status === "expired" ||
    account.status === "pending_login"
      ? account.status
      : "pending_login";
  const creatorId =
    typeof account.creatorId === "string" && account.creatorId.length > 0
      ? account.creatorId
      : null;
  return {
    id: account.id,
    creatorId,
    label: account.label,
    status,
    loginInProgress: Boolean(account.loginInProgress),
    sessionRejected: Boolean(account.sessionRejected),
    hasStorageState: Boolean(account.hasStorageState),
    connection:
      account.connection === "live" ||
      account.connection === "rejected" ||
      account.connection === "inconclusive" ||
      account.connection === "login_required"
        ? account.connection
        : "not_checked",
    identityState:
      account.identityState === "verified" || account.identityState === "mismatch" ? account.identityState : "unavailable",
    identityLabel: typeof account.identityLabel === "string" && account.identityLabel.trim() ? account.identityLabel : null,
    identityHandle: typeof account.identityHandle === "string" && account.identityHandle.trim() ? account.identityHandle : null,
    identityName: typeof account.identityName === "string" && account.identityName.trim() ? account.identityName : null,
    identityUserId: typeof account.identityUserId === "string" && /^\d+$/.test(account.identityUserId) ? account.identityUserId : null,
    identityCheckedAt: account.identityCheckedAt ?? null,
    identityReason: cleanReason(account.identityReason),
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    lastCheckedAt: account.lastCheckedAt ?? null,
    lastError: account.lastError ?? null,
  };
}

function cleanReason(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || /cookie|set-cookie|authorization|password/i.test(text)) return null;
  return text.slice(0, 400);
}

function isNotFound(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT",
  );
}
