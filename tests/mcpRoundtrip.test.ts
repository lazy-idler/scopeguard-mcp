import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validate as validateManifest } from "@forge/manifest";
import { parse as parseYaml } from "yaml";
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

class InMemoryKvStore implements KvStore {
  private readonly store = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.store.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.store.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

class InMemoryAtlassianClient implements AtlassianClient {
  public issues = new Map<string, JiraIssueData>();
  public pages = new Map<string, ConfluencePageData>();
  public comments: Array<{ issueKey: string; title: string; lines: string[] }> = [];
  public subtasks: Array<{ parentIssueKey: string; key: string; summary: string; descriptionLines: string[] }> = [];
  public labelsAdded: Array<{ issueKey: string; label: string }> = [];
  private seq = 200;

  async getIssue(issueKey: string): Promise<JiraIssueData> {
    const issue = this.issues.get(issueKey.toUpperCase());
    if (!issue) throw new Error(`Jira issue ${issueKey} not found`);
    return issue;
  }

  async getConfluencePage(pageId: string): Promise<ConfluencePageData> {
    const page = this.pages.get(pageId);
    if (!page) throw new Error(`Confluence page ${pageId} not found`);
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
          (i.renderedDescriptionHtml?.includes(query) ?? false) ||
          i.remoteLinks.some((r) => r.url.includes(query) || (r.globalId?.includes(query) ?? false))
      )
      .map((i) => i.key);
  }

  async addIssueComment(issueKey: string, title: string, lines: string[]): Promise<void> {
    this.comments.push({ issueKey, title, lines });
  }

  async createSubtask(
    projectKey: string,
    parentIssueKey: string,
    summary: string,
    descriptionLines: string[]
  ): Promise<{ key: string; id: string }> {
    this.seq += 1;
    const key = `${projectKey}-${this.seq}`;
    this.subtasks.push({ parentIssueKey, key, summary, descriptionLines });
    return { key, id: String(this.seq) };
  }

  async addIssueLabel(issueKey: string, label: string): Promise<void> {
    this.labelsAdded.push({ issueKey, label });
    const issue = this.issues.get(issueKey.toUpperCase());
    if (issue && !issue.labels.includes(label)) {
      issue.labels.push(label);
    }
  }
}

function createMcpTestRig() {
  const client = new InMemoryAtlassianClient();
  const storage = new ScopeGuardStorage(new InMemoryKvStore());
  const service = new ScopeGuardService(client, storage);
  const routeAction = createActionRouter(service);
  const invokeResolver = createResolverHandler(service);

  client.pages.set("8801", {
    pageId: "8801",
    title: "ADR-12: Webhook HMAC Signature Verification",
    version: 2,
    webUrl: "https://acme.atlassian.net/wiki/spaces/SEC/pages/8801/ADR-12",
    storageXml: [
      "<h1>Overview</h1><p>All inbound webhooks must be authenticated before queuing.</p>",
      "<h2>Signature Verification</h2><p>Verify X-Hub-Signature-256 using HMAC-SHA256.</p>",
    ].join(""),
  });

  client.issues.set("SG-21", {
    key: "SG-21",
    id: "10021",
    summary: "Enforce webhook HMAC verification on ingestion endpoint",
    statusName: "In Progress",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText:
      "Acceptance Criteria: Verify X-Hub-Signature-256 on POST /webhooks/ingest.",
    renderedDescriptionHtml:
      '<p>Spec: <a href="https://acme.atlassian.net/wiki/spaces/SEC/pages/8801/ADR-12">ADR-12</a></p>',
    acceptanceCriteriaText: "Verify X-Hub-Signature-256 on POST /webhooks/ingest.",
    labels: [],
    remoteLinks: [
      {
        id: 11,
        globalId: "appId=conf&pageId=8801",
        url: "https://acme.atlassian.net/wiki/spaces/SEC/pages/8801/ADR-12",
        title: "ADR-12",
      },
    ],
  });

  client.issues.set("SG-22", {
    key: "SG-22",
    id: "10022",
    summary: "Document webhook retry headers",
    statusName: "Done",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "Spec: https://acme.atlassian.net/wiki/spaces/SEC/pages/8801/ADR-12",
    acceptanceCriteriaText: "Document X-Retry-After header.",
    labels: [],
    remoteLinks: [],
  });

  return { client, storage, service, routeAction, invokeResolver };
}

test("multi-turn Rovo Agent + IDE MCP OAuth roundtrip: lock -> drift -> gate fail -> subtask -> evidence -> gate pass -> blocker -> resolve -> byline", async () => {
  const { client, service, routeAction, invokeResolver } = createMcpTestRig();

  // Turn 1: Lock spec baseline at Confluence v2 from Jira Issue Panel
  const baselineState = (await invokeResolver(
    {
      call: { functionKey: "lockSpecBaseline" },
      context: { extension: { issue: { key: "SG-21" } } },
    },
    { principal: { accountId: "acct-tech-lead" } }
  )) as IssuePanelState;
  assert.equal(baselineState.drift.status, "ALIGNED");
  assert.equal(baselineState.drift.readinessScore, 100);
  assert.equal(baselineState.baseline?.specVersion, 2);

  // Turn 2: Security architect updates ADR-12 from v2 -> v3 in Confluence
  client.pages.set("8801", {
    pageId: "8801",
    title: "ADR-12: Webhook HMAC Signature Verification",
    version: 3,
    webUrl: "https://acme.atlassian.net/wiki/spaces/SEC/pages/8801/ADR-12",
    storageXml: [
      "<h1>Overview</h1><p>All inbound webhooks must be authenticated before queuing.</p>",
      "<h2>Signature Verification</h2><p>Verify X-Hub-Signature-256 using constant-time HMAC-SHA256 comparison.</p>",
      "<h2>Replay Window</h2><p>Reject timestamps older than 300 seconds with HTTP 401.</p>",
    ].join(""),
  });

  // Turn 3: Rovo Agent checks spec drift via extension moduleKey
  const driftReport = (await routeAction(
    { issueKey: "SG-21" },
    { extension: { moduleKey: "check-spec-drift" }, accountId: "acct-rovo-user" }
  )) as DriftCheckResult;
  assert.equal(driftReport.status, "DRIFTED");
  assert.equal(driftReport.baselineVersion, 2);
  assert.equal(driftReport.liveVersion, 3);
  assert.equal(driftReport.driftedSectionsCount, 2);
  // 100 - 10 (version drift) - 15 (1 modified) - 10 (1 added) = 65
  assert.equal(driftReport.readinessScore, 65);

  // Turn 4: External IDE MCP client runs verify-contract-gate (fails)
  const failedGate = (await routeAction({
    actionKey: "verify-contract-gate",
    issueKey: "SG-21",
    context: { accountId: "acct-ide-dev" },
  })) as ContractGateResult;
  assert.equal(failedGate.gatePassed, false);
  assert.equal(failedGate.drift.readinessScore, 65);
  assert.ok(
    failedGate.linkedAdrExcerpts.some(
      (e) =>
        e.heading === "Signature Verification" &&
        e.status === "MODIFIED" &&
        e.baselineExcerpt?.includes("HMAC-SHA256") &&
        e.liveExcerpt?.includes("constant-time HMAC-SHA256")
    )
  );
  assert.ok(
    failedGate.recommendations.some((r) => r.includes("log-impl-evidence with specVersion=3"))
  );

  // Turn 5: Rovo Agent creates Jira follow-up sub-task for ADR v3 delta
  const subtaskResult = (await routeAction(
    {
      issueKey: "SG-21",
      deltaSummary: "Enforce constant-time HMAC comparison and 300s replay window (ADR-12 v3)",
    },
    { moduleKey: "sync-adr-to-subtasks", accountId: "acct-rovo-user" }
  )) as { subtaskKey: string | null; commentPosted: boolean };
  assert.equal(subtaskResult.subtaskKey, "SG-201");
  assert.equal(subtaskResult.commentPosted, true);
  assert.equal(client.subtasks.length, 1);
  assert.match(client.subtasks[0]!.summary, /\[ScopeGuard\] Sync spec delta:/);

  // Turn 6: External IDE MCP client logs structured implementation evidence for v3
  const evidenceResult = (await routeAction(
    {
      issueKey: "SG-21",
      evidenceNote: "Implemented timingSafeEqual HMAC check and 300s timestamp guard",
      specVersion: 3,
      commitSha: "f3a91c0",
      testsPassed: 32,
      testsFailed: 0,
    },
    { moduleKey: "log-impl-evidence", accountId: "acct-ide-dev" }
  )) as { entry: ImplementationEvidence; drift: DriftCheckResult; commentPosted: boolean };
  assert.equal(evidenceResult.commentPosted, true);
  assert.equal(evidenceResult.entry.commitSha, "f3a91c0");
  assert.equal(evidenceResult.entry.testsPassed, 32);
  assert.equal(evidenceResult.entry.testsFailed, 0);
  assert.equal(evidenceResult.drift.verifiedForLiveVersion, true);
  assert.equal(evidenceResult.drift.readinessScore, 95);

  // Turn 7: IDE MCP re-runs verify-contract-gate -> passes at 95/100
  const passedGate = (await routeAction(
    { issueKey: "SG-21" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(passedGate.gatePassed, true);
  assert.equal(passedGate.drift.readinessScore, 95);

  // Turn 8: Rovo Agent flags temporary release blocker -> score drops 95 -> 70, gate fails
  const blockerRes = (await routeAction(
    {
      issueKey: "SG-21",
      reason: "Staging replay-window chaos test pending sign-off",
    },
    { moduleKey: "flag-release-blocker", accountId: "acct-release-mgr" }
  )) as { blocker: ReleaseBlockerRecord; drift: DriftCheckResult; labelAdded: boolean };
  assert.equal(blockerRes.labelAdded, true);
  assert.equal(blockerRes.drift.readinessScore, 70);
  assert.equal(blockerRes.drift.activeBlockers.length, 1);

  const blockedGate = (await routeAction(
    { issueKey: "SG-21" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(blockedGate.gatePassed, false);
  assert.ok(blockedGate.recommendations.some((r) => r.includes("1 active release blocker")));

  // Turn 9: Engineering resolves blocker via Jira panel -> score recovers to 95, gate passes
  const recoveredPanel = (await invokeResolver({
    call: { functionKey: "resolveIssueBlockers", payload: { issueKey: "SG-21" } },
    context: {},
  })) as IssuePanelState;
  assert.equal(recoveredPanel.drift.activeBlockers.length, 0);
  assert.equal(recoveredPanel.drift.readinessScore, 95);

  const finalGate = (await routeAction(
    { issueKey: "SG-21" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(finalGate.gatePassed, true);

  // Turn 10: Confluence byline cross-check & Sprint Readiness scan match live state
  const byline = (await invokeResolver({
    call: { functionKey: "loadConfluenceLinkedJira" },
    context: { extension: { content: { id: "8801" } } },
  })) as ConfluenceLinkedJiraReport;
  assert.equal(byline.pageId, "8801");
  assert.equal(byline.liveVersion, 3);
  assert.equal(byline.sectionCount, 3);
  const sg21Row = byline.linkedIssues.find((i) => i.issueKey === "SG-21");
  assert.ok(sg21Row);
  assert.equal(sg21Row.baselineVersion, 2);
  assert.equal(sg21Row.verifiedForLiveVersion, true);
  assert.equal(sg21Row.readinessScore, 95);
  assert.equal(sg21Row.blockerCount, 0);

  const sprintScan: { report: ProjectReadinessReport; auditHistory: SprintAuditEntry[] } =
    await service.scanProjectReadiness("SG");
  assert.equal(sprintScan.report.totalIssues, 2);
  assert.equal(sprintScan.report.driftedCount, 1);
  assert.equal(sprintScan.report.unbaselinedCount, 1);
  assert.equal(sprintScan.report.blockedCount, 0);
  assert.equal(sprintScan.auditHistory.length, 1);
});

test("MCP routeAction resolves actionKey from nested payload.context.extension.moduleKey and normalizes lowercase issueKey", async () => {
  const { routeAction } = createMcpTestRig();

  const drift = (await routeAction({
    issueKey: "  sg-21  ",
    context: {
      accountId: "acct-nested",
      extension: { moduleKey: "check-spec-drift" },
    },
  })) as DriftCheckResult;

  assert.equal(drift.issueKey, "SG-21");
  assert.equal(drift.status, "UNBASELINED");
  assert.equal(drift.pageId, "8801");
});

test("verify-contract-gate returns targeted recommendations for UNBASELINED and NO_LINKED_SPEC issues", async () => {
  const { client, routeAction } = createMcpTestRig();

  const unbaselinedGate = (await routeAction(
    { issueKey: "SG-21" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(unbaselinedGate.gatePassed, false);
  assert.equal(unbaselinedGate.drift.status, "UNBASELINED");
  assert.ok(unbaselinedGate.recommendations.some((r) => r.includes("Lock the ScopeGuard baseline")));

  client.issues.set("SG-404", {
    key: "SG-404",
    id: "10404",
    summary: "Unlinked backlog item",
    statusName: "To Do",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "No Confluence URL here.",
    acceptanceCriteriaText: "TBD",
    labels: [],
    remoteLinks: [],
  });

  const noSpecGate = (await routeAction(
    { issueKey: "SG-404" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(noSpecGate.gatePassed, false);
  assert.equal(noSpecGate.drift.status, "NO_LINKED_SPEC");
  assert.ok(noSpecGate.recommendations.some((r) => r.includes("Link a Confluence PRD or ADR")));
});

test("loadConfluenceLinkedJiraStatus filters out unrelated JQL text hits and inaccessible issues", async () => {
  const { client, service } = createMcpTestRig();

  client.issues.set("SG-NOISE", {
    key: "SG-NOISE",
    id: "10099",
    summary: "Mentions 8801 as plain ticket number only",
    statusName: "Done",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "Legacy ticket #8801 is unrelated to Confluence.",
    acceptanceCriteriaText: "None",
    labels: [],
    remoteLinks: [],
  });

  client.searchIssuesByText = async () => ["SG-21", "SG-NOISE", "SG-MISSING"];

  const report = await service.loadConfluenceLinkedJiraStatus("8801");
  assert.deepEqual(
    report.linkedIssues.map((i) => i.issueKey),
    ["SG-21"]
  );
});

test("Manifest Integrity & Parity: manifest.yml passes @forge/manifest validate and aligns rovo:agent, rovo:mcp, modules.action, and icon asset", async () => {
  const testDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = resolve(testDir, "..");
  const manifestPath = resolve(rootDir, "manifest.yml");
  const iconPath = resolve(rootDir, "assets", "scopeguard-icon.svg");

  assert.equal(existsSync(manifestPath), true, "manifest.yml must exist");
  assert.equal(existsSync(iconPath), true, "assets/scopeguard-icon.svg must exist on disk");

  const validation = await validateManifest(false, manifestPath);
  assert.equal(validation.success, true);
  assert.equal(validation.errors?.length ?? 0, 0);

  const parsed = parseYaml(readFileSync(manifestPath, "utf8")) as {
    modules?: {
      "rovo:agent"?: Array<{ actions?: string[] }>;
      "rovo:mcp"?: Array<{ tools?: string[] }>;
      action?: Array<{ key: string }>;
    };
  };

  const definedActions = (parsed.modules?.action ?? []).map((a) => a.key);
  const agentActions = parsed.modules?.["rovo:agent"]?.[0]?.actions ?? [];
  const mcpTools = parsed.modules?.["rovo:mcp"]?.[0]?.tools ?? [];

  assert.equal(definedActions.length, 6);
  assert.equal(agentActions.length, 5);
  assert.equal(mcpTools.length, 6);
  assert.ok(definedActions.includes("scan-sprint-readiness"));
  assert.ok(mcpTools.includes("scan-sprint-readiness"));

  for (const key of agentActions) {
    assert.ok(
      definedActions.includes(key),
      `rovo:agent action "${key}" must exist in modules.action`
    );
  }
  for (const key of mcpTools) {
    assert.ok(
      definedActions.includes(key),
      `rovo:mcp tool "${key}" must exist in modules.action`
    );
  }
});
