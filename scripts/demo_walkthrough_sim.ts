import assert from "node:assert/strict";
import { createActionRouter } from "../src/actions";
import type { AtlassianClient } from "../src/engine/atlassianClient";
import { ScopeGuardService } from "../src/engine/service";
import { ScopeGuardStorage, type KvStore } from "../src/engine/storage";
import { createResolverHandler } from "../src/resolvers";
import type {
  ConfluenceLinkedJiraReport,
  ConfluencePageData,
  ContractGateResult,
  DriftCheckResult,
  ImplementationEvidence,
  IssuePanelState,
  JiraIssueData,
  ProjectReadinessReport,
  ReleaseBlockerRecord,
  SprintAuditEntry,
} from "../src/engine/types";

class SimKvStore implements KvStore {
  private readonly data = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.data.get(key) as T | undefined;
  }
  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

class SimAtlassianClient implements AtlassianClient {
  public issues = new Map<string, JiraIssueData>();
  public pages = new Map<string, ConfluencePageData>();
  public comments: Array<{ issueKey: string; title: string; lines: string[] }> = [];
  public subtasks: Array<{ parentIssueKey: string; key: string; summary: string }> = [];
  public labels: Array<{ issueKey: string; label: string }> = [];
  private seq = 100;

  async getIssue(issueKey: string): Promise<JiraIssueData> {
    const issue = this.issues.get(issueKey.toUpperCase());
    if (!issue) throw new Error(`Issue ${issueKey} not found`);
    return issue;
  }

  async getConfluencePage(pageId: string): Promise<ConfluencePageData> {
    const page = this.pages.get(pageId);
    if (!page) throw new Error(`Page ${pageId} not found`);
    return page;
  }

  async searchProjectIssues(projectKey: string): Promise<JiraIssueData[]> {
    return Array.from(this.issues.values()).filter((i) => i.projectKey === projectKey.toUpperCase());
  }

  async searchIssuesByText(query: string): Promise<string[]> {
    return Array.from(this.issues.values())
      .filter(
        (i) =>
          i.descriptionText.includes(query) ||
          i.remoteLinks.some((r) => r.url.includes(query))
      )
      .map((i) => i.key);
  }

  async addIssueComment(issueKey: string, title: string, lines: string[]): Promise<void> {
    this.comments.push({ issueKey, title, lines });
  }

  async createSubtask(
    projectKey: string,
    parentIssueKey: string,
    summary: string
  ): Promise<{ key: string; id: string }> {
    this.seq += 1;
    const key = `${projectKey}-${this.seq}`;
    this.subtasks.push({ parentIssueKey, key, summary });
    return { key, id: String(this.seq) };
  }

  async addIssueLabel(issueKey: string, label: string): Promise<void> {
    this.labels.push({ issueKey, label });
  }
}

async function runWalkthrough() {
  const client = new SimAtlassianClient();
  const storage = new ScopeGuardStorage(new SimKvStore());
  const service = new ScopeGuardService(client, storage);
  const routeAction = createActionRouter(service);
  const invokeResolver = createResolverHandler(service);

  client.pages.set("7001", {
    pageId: "7001",
    title: "ADR-07: Session Token Rotation & Replay Defense",
    version: 3,
    webUrl: "https://example.atlassian.net/wiki/spaces/ENG/pages/7001/ADR-07",
    storageXml: [
      "<h1>Overview</h1><p>Rotate OAuth 2.1 refresh tokens on every exchange.</p>",
      "<h2>Acceptance Criteria</h2><p>Reject reused refresh tokens with HTTP 401.</p>",
    ].join(""),
  });

  client.issues.set("SG-14", {
    key: "SG-14",
    id: "10014",
    summary: "Implement OAuth 2.1 refresh token rotation",
    statusName: "In Progress",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText:
      "Acceptance Criteria: Reject reused refresh tokens with HTTP 401 and log audit events.",
    acceptanceCriteriaText:
      "Reject reused refresh tokens with HTTP 401 and log audit events.",
    labels: [],
    remoteLinks: [
      {
        id: 1,
        url: "https://example.atlassian.net/wiki/spaces/ENG/pages/7001/ADR-07",
        title: "ADR-07",
      },
    ],
  });

  client.issues.set("SG-404", {
    key: "SG-404",
    id: "10404",
    summary: "Investigate SSO callback latency",
    statusName: "To Do",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "No Confluence spec linked yet.",
    acceptanceCriteriaText: "No Confluence spec linked yet.",
    labels: [],
    remoteLinks: [],
  });

  console.log("=== ScopeGuard MCP End-to-End Walkthrough Simulation ===");

  // Step 1: Quick Demo Preview & Clear on unlinked issue SG-404
  const demoDrift = (await invokeResolver({
    call: { functionKey: "runDemoPreview", payload: { scenario: "drift" } },
    context: { extension: { issue: { key: "SG-404" } } },
  })) as IssuePanelState;
  assert.equal(demoDrift.isDemo, true);
  assert.ok(demoDrift.drift.readinessScore < 80);

  const demoVerified = (await invokeResolver({
    call: { functionKey: "runDemoPreview", payload: { scenario: "verified" } },
    context: { extension: { issue: { key: "SG-404" } } },
  })) as IssuePanelState;
  assert.equal(demoVerified.drift.readinessScore, 95);

  const demoCleared = (await invokeResolver({
    call: { functionKey: "clearDemoPreview" },
    context: { extension: { issue: { key: "SG-404" } } },
  })) as IssuePanelState;
  assert.equal(demoCleared.isDemo, false);
  assert.equal(demoCleared.drift.status, "NO_LINKED_SPEC");
  console.log(
    `[Step 1] Quick Demo Preview & Clear (SG-404): drift=${demoDrift.drift.readinessScore}/100 -> verified=${demoVerified.drift.readinessScore}/100 -> cleared=${demoCleared.drift.status} (${demoCleared.drift.readinessScore}/100)`
  );

  // Step 2: Live baseline lock & drift detection with Before/After excerpts on SG-14
  const locked = (await invokeResolver(
    {
      call: { functionKey: "lockSpecBaseline" },
      context: { extension: { issue: { key: "SG-14" } } },
    },
    { principal: { accountId: "acct-architect" } }
  )) as IssuePanelState;
  assert.equal(locked.drift.status, "ALIGNED");
  assert.equal(locked.drift.readinessScore, 100);

  client.pages.set("7001", {
    pageId: "7001",
    title: "ADR-07: Session Token Rotation & Replay Defense",
    version: 4,
    webUrl: "https://example.atlassian.net/wiki/spaces/ENG/pages/7001/ADR-07",
    storageXml: [
      "<h1>Overview</h1><p>Rotate OAuth 2.1 refresh tokens on every exchange.</p>",
      "<h2>Acceptance Criteria</h2><p>Reject reused refresh tokens with HTTP 401, revoke the entire token family, and enforce 15-minute access token TTL.</p>",
      "<h2>Incident Telemetry</h2><p>Emit SIEM alert whenever refresh token reuse spans distinct IP ranges.</p>",
    ].join(""),
  });

  const driftCheck = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "check-spec-drift" }
  )) as DriftCheckResult;
  assert.equal(driftCheck.status, "DRIFTED");

  const failedGate = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(failedGate.gatePassed, false);
  const changedAc = failedGate.linkedAdrExcerpts.find((e) => e.heading === "Acceptance Criteria");
  assert.ok(changedAc?.baselineExcerpt);
  assert.ok(changedAc?.liveExcerpt);

  const subtaskSync = (await routeAction(
    {
      issueKey: "SG-14",
      deltaSummary: "Revoke entire token family, enforce 15m TTL, and emit SIEM telemetry (ADR-07 v4)",
    },
    { moduleKey: "sync-adr-to-subtasks", accountId: "acct-rovo-steward" }
  )) as { subtaskKey: string | null; commentPosted: boolean };
  assert.equal(subtaskSync.subtaskKey, "SG-101");
  assert.equal(subtaskSync.commentPosted, true);

  console.log(
    `[Step 2] Live Baseline & Drift (SG-14): v3->v4 status=${failedGate.drift.status}, score=${failedGate.drift.readinessScore}/100, gatePassed=${failedGate.gatePassed}, subtask=${subtaskSync.subtaskKey}`
  );
  console.log(`         Before: "${changedAc.baselineExcerpt}"`);
  console.log(`         After : "${changedAc.liveExcerpt}"`);

  // Step 3: Structured IDE evidence logging (commitSha, tests, specVersion) raising gate score to 95/100
  const evRes = (await routeAction(
    {
      issueKey: "SG-14",
      evidenceNote: "Implemented token-family revocation, 15m TTL, and SIEM telemetry",
      specVersion: 4,
      commitSha: "a94f2c1",
      testsPassed: 24,
      testsFailed: 0,
    },
    { moduleKey: "log-impl-evidence", accountId: "acct-ide-cursor" }
  )) as { entry: ImplementationEvidence; drift: DriftCheckResult; commentPosted: boolean };
  assert.equal(evRes.drift.readinessScore, 95);
  assert.equal(evRes.drift.verifiedForLiveVersion, true);

  const passedGate = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(passedGate.gatePassed, true);
  console.log(
    `[Step 3] IDE Evidence Logged (SG-14): commit=${evRes.entry.commitSha}, tests=${evRes.entry.testsPassed} passed/${evRes.entry.testsFailed} failed, specVer=v${evRes.entry.specVer}, score=${passedGate.drift.readinessScore}/100, gatePassed=${passedGate.gatePassed}`
  );

  // Step 4: Sprint Readiness scan + Confluence byline check + Rovo Agent blocker triage
  const blockerRes = (await routeAction(
    {
      issueKey: "SG-14",
      reason: "Load test pending for multi-region SIEM alert burst",
    },
    { moduleKey: "flag-release-blocker", accountId: "acct-rovo-steward" }
  )) as { blocker: ReleaseBlockerRecord; drift: DriftCheckResult; labelAdded: boolean };
  assert.equal(blockerRes.drift.readinessScore, 70);

  const scanWhileBlocked = (await routeAction(
    { projectKey: "SG" },
    { moduleKey: "scan-sprint-readiness" }
  )) as { report: ProjectReadinessReport; auditHistory: SprintAuditEntry[] };
  assert.equal(scanWhileBlocked.report.blockedCount, 1);
  assert.equal(scanWhileBlocked.auditHistory.length, 1);

  const resolvedState = (await invokeResolver({
    call: { functionKey: "resolveIssueBlockers" },
    context: { extension: { issue: { key: "SG-14" } } },
  })) as IssuePanelState;
  assert.equal(resolvedState.drift.readinessScore, 95);
  assert.equal(resolvedState.drift.activeBlockers.length, 0);

  const byline = (await invokeResolver({
    call: { functionKey: "loadConfluenceLinkedJira" },
    context: { extension: { content: { id: "7001" } } },
  })) as ConfluenceLinkedJiraReport;
  assert.equal(byline.linkedIssues[0]?.readinessScore, 95);
  assert.equal(byline.linkedIssues[0]?.blockerCount, 0);

  console.log(
    `[Step 4] Sprint Scan & Byline & Blocker Triage: blockedScore=${blockerRes.drift.readinessScore}/100 -> resolvedScore=${resolvedState.drift.readinessScore}/100, sprintIssues=${scanWhileBlocked.report.totalIssues}, bylineLinked=${byline.linkedIssues.length} (v${byline.liveVersion})`
  );
  console.log("=== Walkthrough Completed Successfully (exit 0) ===");
}

runWalkthrough().catch((err) => {
  console.error("Walkthrough failed:", err);
  process.exitCode = 1;
});
