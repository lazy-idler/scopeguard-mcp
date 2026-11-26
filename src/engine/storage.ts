import { kvs } from "@forge/kvs";
import type {
  ImplementationEvidence,
  IssuePanelState,
  ReleaseBlockerRecord,
  SpecBaseline,
  SprintAuditEntry,
} from "./types";

export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
}

export const forgeKvsStore: KvStore = {
  async get<T>(key: string): Promise<T | undefined> {
    return kvs.get<T>(key);
  },
  async set<T>(key: string, value: T): Promise<void> {
    await kvs.set<T>(key, value);
  },
  async delete(key: string): Promise<void> {
    await kvs.delete(key);
  },
};

export function baselineKey(issueKey: string, pageId: string): string {
  return `baseline:${issueKey.toUpperCase()}:${pageId}`;
}

export function evidenceKey(issueKey: string): string {
  return `evidence:${issueKey.toUpperCase()}`;
}

export function blockersKey(issueKey: string): string {
  return `blockers:${issueKey.toUpperCase()}`;
}

export function auditKey(projectKey: string, isoDate: string): string {
  return `audit:${projectKey.toUpperCase()}:${isoDate}`;
}

export function pageIssuesKey(pageId: string): string {
  return `pageIssues:${pageId}`;
}

export function projectAuditsIndexKey(projectKey: string): string {
  return `auditIndex:${projectKey.toUpperCase()}`;
}

export function demoStateKey(issueKey: string): string {
  return `demo:state:${issueKey.toUpperCase()}`;
}

export class ScopeGuardStorage {
  constructor(private readonly store: KvStore = forgeKvsStore) {}

  async getBaseline(issueKey: string, pageId: string): Promise<SpecBaseline | null> {
    const data = await this.store.get<SpecBaseline>(baselineKey(issueKey, pageId));
    return data ?? null;
  }

  async saveBaseline(baseline: SpecBaseline): Promise<void> {
    await this.store.set(baselineKey(baseline.issueKey, baseline.pageId), baseline);
    await this.linkPageToIssue(baseline.pageId, baseline.issueKey);
  }

  async getEvidence(issueKey: string): Promise<ImplementationEvidence[]> {
    const items = await this.store.get<ImplementationEvidence[]>(evidenceKey(issueKey));
    return Array.isArray(items) ? items : [];
  }

  async appendEvidence(entry: ImplementationEvidence): Promise<ImplementationEvidence[]> {
    const existing = await this.getEvidence(entry.issueKey);
    const updated = [entry, ...existing].slice(0, 25);
    await this.store.set(evidenceKey(entry.issueKey), updated);
    return updated;
  }

  async getBlockers(issueKey: string): Promise<ReleaseBlockerRecord[]> {
    const items = await this.store.get<ReleaseBlockerRecord[]>(blockersKey(issueKey));
    return Array.isArray(items) ? items : [];
  }

  async appendBlocker(record: ReleaseBlockerRecord): Promise<ReleaseBlockerRecord[]> {
    const existing = await this.getBlockers(record.issueKey);
    const updated = [record, ...existing].slice(0, 25);
    await this.store.set(blockersKey(record.issueKey), updated);
    return updated;
  }

  async resolveAllBlockers(issueKey: string): Promise<ReleaseBlockerRecord[]> {
    const existing = await this.getBlockers(issueKey);
    const updated = existing.map((b) => ({ ...b, active: false }));
    await this.store.set(blockersKey(issueKey), updated);
    return updated;
  }

  async linkPageToIssue(pageId: string, issueKey: string): Promise<void> {
    const normalized = issueKey.toUpperCase();
    const existing = (await this.store.get<string[]>(pageIssuesKey(pageId))) ?? [];
    if (!existing.includes(normalized)) {
      await this.store.set(pageIssuesKey(pageId), [normalized, ...existing].slice(0, 50));
    }
  }

  async getLinkedIssuesForPage(pageId: string): Promise<string[]> {
    const items = await this.store.get<string[]>(pageIssuesKey(pageId));
    return Array.isArray(items) ? items : [];
  }

  async saveSprintAudit(entry: SprintAuditEntry): Promise<void> {
    await this.store.set(auditKey(entry.projectKey, entry.isoDate), entry);
    const idxKey = projectAuditsIndexKey(entry.projectKey);
    const dates = (await this.store.get<string[]>(idxKey)) ?? [];
    const nextDates = [entry.isoDate, ...dates.filter((d) => d !== entry.isoDate)].slice(0, 14);
    await this.store.set(idxKey, nextDates);
  }

  async getRecentSprintAudits(projectKey: string): Promise<SprintAuditEntry[]> {
    const dates = (await this.store.get<string[]>(projectAuditsIndexKey(projectKey))) ?? [];
    const entries: SprintAuditEntry[] = [];
    for (const d of dates) {
      const item = await this.store.get<SprintAuditEntry>(auditKey(projectKey, d));
      if (item) entries.push(item);
    }
    return entries;
  }

  async getDemoState(issueKey: string): Promise<IssuePanelState | null> {
    const state = await this.store.get<IssuePanelState>(demoStateKey(issueKey));
    return state ?? null;
  }

  async saveDemoState(issueKey: string, state: IssuePanelState): Promise<void> {
    await this.store.set(demoStateKey(issueKey), state);
  }

  async clearDemoState(issueKey: string): Promise<void> {
    await this.store.delete(demoStateKey(issueKey));
  }
}
