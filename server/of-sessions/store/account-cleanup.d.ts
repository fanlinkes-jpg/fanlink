export type CreatorColumn = { table: string; column: string; type?: string };

export function rowsOf(result: unknown): Record<string, unknown>[];
export function asQuery(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
): (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export function creatorColumns(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
): Promise<CreatorColumn[]>;

export function scrubWorkspace<T>(state: T, creatorIds: readonly string[]): T;

export function deleteAccounts(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
  input: {
    accounts: Array<{ id: string }>;
    creatorIds: readonly string[];
    columns: readonly CreatorColumn[];
  },
): Promise<void>;

export function removeFromAccountsFile(
  filePath: string,
  accountIds: readonly string[],
): { removed: number; kept: number };

export function accountFileRels(accountId: string): string[];
export function removeAccountFiles(dataDir: string, accountIds: readonly string[]): string[];

export function pausedCreatorIdsFromState(state: unknown): Set<string>;
export function readWorkspaceState(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
): Promise<{ state: unknown; version: number }>;
export function readPausedCreatorIds(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
): Promise<Set<string>>;

export const BILLING_TABLES: readonly string[];
export function isBillingTable(table: string): boolean;

export function recordDeletedCreators(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
  rows: ReadonlyArray<{ creatorId: string; name?: string | null }>,
  opts?: { now?: Date; userId?: string | null },
): Promise<void>;

export function listDeletedCreators(
  pgOrQuery:
    | { query: (text: string, params?: unknown[]) => Promise<unknown> }
    | ((text: string, params?: unknown[]) => Promise<unknown>),
): Promise<Array<{ creatorId: string; name: string; deletedAt: string }>>;
