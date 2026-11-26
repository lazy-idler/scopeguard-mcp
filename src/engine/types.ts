export type DriftStatus = "ALIGNED" | "DRIFTED" | "UNBASELINED" | "NO_LINKED_SPEC";

export type SectionDiffStatus = "ADDED" | "MODIFIED" | "REMOVED" | "UNCHANGED";

export interface SpecSection {
  id: string;
  level: 1 | 2 | 3;
  heading: string;
  content: string;
  hash: string;
  excerpt?: string;
}

export interface SectionDiff {
  heading: string;
  level: number;
  status: SectionDiffStatus;
  baselineHash?: string;
  liveHash?: string;
  excerpt?: string;
  baselineExcerpt?: string;
  liveExcerpt?: string;
}

export interface SpecBaseline {
  issueKey: string;
  pageId: string;
  pageTitle: string;
  pageUrl: string;
  specVersion: number;
  sectionHashes: Record<string, string>;
  sections: SpecSection[];
  capturedAt: string;
  capturedBy?: string;
}

export interface ImplementationEvidence {
  id: string;
  issueKey: string;
  timestamp: string;
  client: string;
  specVer: number | null;
  note: string;
  actor?: string;
  commitSha?: string;
  testsPassed?: number;
  testsFailed?: number;
}

export interface ReleaseBlockerRecord {
  id: string;
  issueKey: string;
  reason: string;
  flaggedAt: string;
  active: boolean;
  actor?: string;
}

export interface SprintAuditEntry {
  projectKey: string;
  isoDate: string;
  totalChecked: number;
  driftedCount: number;
  blockedCount: number;
  gateScore: number;
  updatedAt: string;
}

export interface ConfluencePageData {
  pageId: string;
  title: string;
  version: number;
  webUrl: string;
  storageXml: string;
  lastUpdated?: string;
}

export interface JiraRemoteLink {
  id?: number;
  globalId?: string;
  url: string;
  title?: string;
  applicationType?: string;
}

export interface JiraIssueData {
  key: string;
  id: string;
  summary: string;
  statusName: string;
  issueTypeName: string;
  projectKey: string;
  descriptionText: string;
  renderedDescriptionHtml?: string;
  acceptanceCriteriaText: string;
  labels: string[];
  remoteLinks: JiraRemoteLink[];
}

export interface DriftCheckResult {
  issueKey: string;
  status: DriftStatus;
  verifiedForLiveVersion: boolean;
  readinessScore: number;
  pageId?: string;
  pageTitle?: string;
  pageUrl?: string;
  baselineVersion?: number;
  liveVersion?: number;
  sectionDiffs: SectionDiff[];
  driftedSectionsCount: number;
  activeBlockers: ReleaseBlockerRecord[];
  evidenceCount: number;
  latestEvidence?: ImplementationEvidence;
  checkedAt: string;
  summary: string;
}

export interface IssuePanelState {
  issueKey: string;
  issueSummary: string;
  issueStatus: string;
  acceptanceCriteria: string;
  drift: DriftCheckResult;
  baseline: SpecBaseline | null;
  evidence: ImplementationEvidence[];
  blockers: ReleaseBlockerRecord[];
  isDemo?: boolean;
}

export interface ContractGateResult {
  issueKey: string;
  issueSummary: string;
  issueStatus: string;
  acceptanceCriteria: string;
  drift: DriftCheckResult;
  linkedAdrExcerpts: Array<{
    heading: string;
    status: SectionDiffStatus;
    excerpt: string;
    baselineExcerpt?: string;
    liveExcerpt?: string;
  }>;
  gatePassed: boolean;
  recommendations: string[];
}

export interface ProjectIssueReadiness {
  issueKey: string;
  summary: string;
  statusName: string;
  driftStatus: DriftStatus;
  verifiedForLiveVersion: boolean;
  readinessScore: number;
  pageId?: string;
  pageTitle?: string;
  baselineVersion?: number;
  liveVersion?: number;
  blockerCount: number;
  evidenceCount: number;
}

export interface ProjectReadinessReport {
  projectKey: string;
  scannedAt: string;
  averageScore: number;
  totalIssues: number;
  alignedCount: number;
  driftedCount: number;
  blockedCount: number;
  unbaselinedCount: number;
  issues: ProjectIssueReadiness[];
}

export interface ConfluenceLinkedJiraReport {
  pageId: string;
  pageTitle: string;
  liveVersion: number;
  pageUrl: string;
  sectionCount: number;
  linkedIssues: Array<{
    issueKey: string;
    summary: string;
    statusName: string;
    driftStatus: DriftStatus;
    verifiedForLiveVersion: boolean;
    readinessScore: number;
    baselineVersion?: number;
    blockerCount: number;
    evidenceCount: number;
  }>;
}
