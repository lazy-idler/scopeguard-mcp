import test from "node:test";
import assert from "node:assert/strict";
import { createActionRouter } from "../src/actions";
import { buildAtlassianApiError, type AtlassianClient } from "../src/engine/atlassianClient";
import { ScopeGuardService } from "../src/engine/service";
import { baselineKey, demoStateKey, ScopeGuardStorage, type KvStore } from "../src/engine/storage";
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
  SprintAuditEntry,
} from "../src/engine/types";

class MemoryKvStore implements KvStore {
  public readonly map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }
}

class MockAtlassianClient implements AtlassianClient {
  public issues = new Map<string, JiraIssueData>();
  public pages = new Map<string, ConfluencePageData>();
  public comments: Array<{ issueKey: string; title: string; lines: string[] }> = [];
  public subtasks: Array<{ parentIssueKey: string; key: string; summary: string }> = [];
  public labelsAdded: Array<{ issueKey: string; label: string }> = [];
  private subtaskSeq = 100;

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
    return Array.from(this.issues.values()).filter((i) => i.projectKey === projectKey);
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
    this.subtaskSeq += 1;
    const key = `${projectKey}-${this.subtaskSeq}`;
    this.subtasks.push({ parentIssueKey, key, summary });
    return { key, id: String(this.subtaskSeq) };
  }

  async addIssueLabel(issueKey: string, label: string): Promise<void> {
    this.labelsAdded.push({ issueKey, label });
  }
}

function seedFixture() {
  const kv = new MemoryKvStore();
  const client = new MockAtlassianClient();
  const storage = new ScopeGuardStorage(kv);
  const service = new ScopeGuardService(client, storage);
  const routeAction = createActionRouter(service);
  const invokeResolver = createResolverHandler(service);

  client.pages.set("7001", {
    pageId: "7001",
    title: "ADR-07: Session Token Rotation",
    version: 3,
    webUrl: "https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
    storageXml: [
      "<h1>Context</h1><p>Rotate refresh tokens on every refresh call.</p>",
      "<h2>Acceptance Criteria</h2><p>Reject reused refresh tokens with HTTP 401.</p>",
    ].join(""),
  });

  client.issues.set("SG-14", {
    key: "SG-14",
    id: "10014",
    summary: "Implement refresh token rotation",
    statusName: "In Progress",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText:
      "Acceptance Criteria: Reject reused refresh tokens with HTTP 401 and log rotation audit events.",
    acceptanceCriteriaText:
      "Reject reused refresh tokens with HTTP 401 and log rotation audit events.",
    labels: [],
    remoteLinks: [
      {
        id: 1,
        url: "https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
        title: "ADR-07",
      },
    ],
  });

  client.issues.set("SG-404", {
    key: "SG-404",
    id: "10404",
    summary: "Unlinked issue awaiting ADR",
    statusName: "To Do",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "No Confluence link attached yet.",
    acceptanceCriteriaText: "No Confluence link attached yet.",
    labels: [],
    remoteLinks: [],
  });

  return { kv, client, storage, service, routeAction, invokeResolver };
}

test("end-to-end ScopeGuard actions: baseline, drift detection, evidence logging, subtask sync, and blocker flag", async () => {
  const { client, service, routeAction } = seedFixture();

  // 1. Before baseline is locked -> UNBASELINED (70)
  const initial = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "check-spec-drift" }
  )) as DriftCheckResult;
  assert.equal(initial.status, "UNBASELINED");
  assert.equal(initial.readinessScore, 70);

  // 2. Lock baseline at v3 -> ALIGNED (100)
  const locked = await service.lockSpecBaseline("SG-14", "user-1");
  assert.equal(locked.drift.status, "ALIGNED");
  assert.equal(locked.drift.readinessScore, 100);

  // 3. Confluence spec edited to v4 -> DRIFTED
  client.pages.set("7001", {
    pageId: "7001",
    title: "ADR-07: Session Token Rotation",
    version: 4,
    webUrl: "https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
    storageXml: [
      "<h1>Context</h1><p>Rotate refresh tokens on every refresh call.</p>",
      "<h2>Acceptance Criteria</h2><p>Reject reused refresh tokens with HTTP 401 and revoke token family.</p>",
    ].join(""),
  });

  const gateBeforeEvidence = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(gateBeforeEvidence.drift.status, "DRIFTED");
  assert.equal(gateBeforeEvidence.gatePassed, false);
  // 100 - 10 (version bump) - 15 (1 modified) = 75
  assert.equal(gateBeforeEvidence.drift.readinessScore, 75);

  // 4. Sync delta to subtask
  const syncRes = (await routeAction(
    {
      issueKey: "SG-14",
      deltaSummary: "Revoke entire token family on reuse per ADR-07 v4",
    },
    { moduleKey: "sync-adr-to-subtasks" }
  )) as { subtaskKey: string | null; commentPosted: boolean };
  assert.equal(syncRes.subtaskKey, "SG-101");
  assert.equal(syncRes.commentPosted, true);
  assert.equal(client.subtasks.length, 1);

  // 5. Log implementation evidence for v4 -> score rises to 95, gate passes
  const evidenceRes = (await routeAction(
    {
      issueKey: "SG-14",
      evidenceNote: "Added token family revocation; 18/18 tests pass",
      specVersion: 4,
    },
    { moduleKey: "log-impl-evidence" }
  )) as { drift: DriftCheckResult; commentPosted: boolean };
  assert.equal(evidenceRes.commentPosted, true);
  assert.equal(evidenceRes.drift.verifiedForLiveVersion, true);
  assert.equal(evidenceRes.drift.readinessScore, 95);

  const gateAfterEvidence = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(gateAfterEvidence.gatePassed, true);

  // 6. Flag release blocker -> deducts 25 (95 - 25 = 70), gate fails, label + comment added
  const blockerRes = (await routeAction(
    {
      issueKey: "SG-14",
      reason: "Load test pending for token family revocation path",
    },
    { moduleKey: "flag-release-blocker" }
  )) as { drift: DriftCheckResult; labelAdded: boolean };
  assert.equal(blockerRes.labelAdded, true);
  assert.equal(blockerRes.drift.readinessScore, 70);
  assert.equal(blockerRes.drift.activeBlockers.length, 1);
  assert.equal(client.labelsAdded[0]?.label, "scopeguard-blocked");

  const gateBlocked = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;
  assert.equal(gateBlocked.gatePassed, false);
});

test("project scan and Confluence byline aggregation report accurate counts", async () => {
  const { service } = seedFixture();
  await service.lockSpecBaseline("SG-14", "user-1");

  const scan = await service.scanProjectReadiness("SG");
  const report: ProjectReadinessReport = scan.report;
  assert.equal(report.projectKey, "SG");
  assert.equal(report.totalIssues, 2);
  assert.equal(report.alignedCount, 1);
  assert.equal(report.unbaselinedCount, 1);
  assert.equal(report.averageScore, 75);
  assert.equal(scan.auditHistory.length, 1);

  const byline: ConfluenceLinkedJiraReport =
    await service.loadConfluenceLinkedJiraStatus("7001");
  assert.equal(byline.pageId, "7001");
  assert.equal(byline.liveVersion, 3);
  assert.equal(byline.linkedIssues.length, 1);
  assert.equal(byline.linkedIssues[0]?.issueKey, "SG-14");
  assert.equal(byline.linkedIssues[0]?.readinessScore, 100);
});

test("log-impl-evidence records commitSha, testsPassed, testsFailed, and specVersion into entry and Jira comment", async () => {
  const { client, service, routeAction } = seedFixture();
  await service.lockSpecBaseline("SG-14", "user-1");

  const res = (await routeAction(
    {
      issueKey: "sg-14",
      evidenceNote: "Implemented strict refresh token rotation tests",
      specVersion: "3" as unknown as number,
      commitSha: "  a94f2c1  ",
      testsPassed: 24,
      testsFailed: 0,
    },
    { moduleKey: "log-impl-evidence", accountId: "dev-acct-7" }
  )) as { entry: ImplementationEvidence; drift: DriftCheckResult; commentPosted: boolean };

  assert.equal(res.commentPosted, true);
  assert.equal(res.entry.commitSha, "a94f2c1");
  assert.equal(res.entry.testsPassed, 24);
  assert.equal(res.entry.testsFailed, 0);
  assert.equal(res.entry.specVer, 3);
  assert.equal(res.entry.actor, "dev-acct-7");

  const lastComment = client.comments[client.comments.length - 1];
  assert.ok(lastComment);
  assert.equal(lastComment.title, "ScopeGuard Implementation Evidence Logged");
  assert.ok(lastComment.lines.includes("Verified Spec Version: v3"));
  assert.ok(lastComment.lines.includes("Commit SHA: a94f2c1"));
  assert.ok(lastComment.lines.includes("Test Results: 24 passed, 0 failed"));
});

test("verify-contract-gate surfaces baselineExcerpt and liveExcerpt in linkedAdrExcerpts and accurate recommendations", async () => {
  const { client, service, routeAction } = seedFixture();
  await service.lockSpecBaseline("SG-14", "user-1");

  client.pages.set("7001", {
    pageId: "7001",
    title: "ADR-07: Session Token Rotation",
    version: 4,
    webUrl: "https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
    storageXml: [
      "<h1>Context</h1><p>Rotate refresh tokens on every refresh call.</p>",
      "<h2>Acceptance Criteria</h2><p>Reject reused refresh tokens with HTTP 401 and revoke token family.</p>",
      "<h2>Rate Limits</h2><p>Cap refresh calls at 120 rpm per tenant.</p>",
    ].join(""),
  });

  const gate = (await routeAction(
    { issueKey: "SG-14" },
    { moduleKey: "verify-contract-gate" }
  )) as ContractGateResult;

  assert.equal(gate.gatePassed, false);
  const modified = gate.linkedAdrExcerpts.find((e) => e.heading === "Acceptance Criteria");
  assert.ok(modified);
  assert.equal(modified.status, "MODIFIED");
  assert.equal(modified.baselineExcerpt, "Reject reused refresh tokens with HTTP 401.");
  assert.equal(
    modified.liveExcerpt,
    "Reject reused refresh tokens with HTTP 401 and revoke token family."
  );

  const added = gate.linkedAdrExcerpts.find((e) => e.heading === "Rate Limits");
  assert.ok(added);
  assert.equal(added.status, "ADDED");
  assert.equal(added.baselineExcerpt, undefined);
  assert.equal(added.liveExcerpt, "Cap refresh calls at 120 rpm per tenant.");

  assert.ok(
    gate.recommendations.some((r) => r.includes("2 changed Confluence section(s) in v4"))
  );
});

test("runDemoPreview isolates demo:state:SG-404 without writing baseline:* and clearDemoPreview resets cleanly", async () => {
  const { kv, service } = seedFixture();

  const driftPreview = await service.runDemoPreview("sg-404", "drift");
  assert.equal(driftPreview.isDemo, true);
  assert.equal(driftPreview.issueKey, "SG-404");
  assert.equal(driftPreview.drift.status, "DRIFTED");
  assert.ok(driftPreview.drift.readinessScore < 80);
  assert.ok(kv.map.has(demoStateKey("SG-404")));
  assert.equal(kv.map.has(baselineKey("SG-404", "demo-7001")), false);

  const loadedDemo = await service.loadIssuePanelState("SG-404");
  assert.equal(loadedDemo.isDemo, true);
  assert.equal(loadedDemo.drift.readinessScore, driftPreview.drift.readinessScore);

  const verifiedPreview = await service.runDemoPreview("SG-404", "verified");
  assert.equal(verifiedPreview.isDemo, true);
  assert.equal(verifiedPreview.drift.verifiedForLiveVersion, true);
  assert.equal(verifiedPreview.drift.readinessScore, 95);
  assert.equal(verifiedPreview.drift.activeBlockers.length, 0);

  const cleared = await service.clearDemoPreview("SG-404");
  assert.equal(cleared.isDemo, false);
  assert.equal(cleared.drift.status, "NO_LINKED_SPEC");
  assert.equal(cleared.drift.readinessScore, 50);
  assert.equal(kv.map.has(demoStateKey("SG-404")), false);
});

test("loadIssuePanelState prioritizes real linked Confluence page over stale demo state", async () => {
  const { client, service } = seedFixture();

  // Seed demo preview while SG-404 has no linked Confluence page
  const demo = await service.runDemoPreview("SG-404", "drift");
  assert.equal(demo.isDemo, true);

  // Now link a real Confluence page to SG-404
  client.issues.set("SG-404", {
    key: "SG-404",
    id: "10404",
    summary: "Now linked to ADR-07",
    statusName: "In Progress",
    issueTypeName: "Task",
    projectKey: "SG",
    descriptionText: "Linked spec https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
    acceptanceCriteriaText: "Reject reused refresh tokens with HTTP 401.",
    labels: [],
    remoteLinks: [],
  });

  const panelState = await service.loadIssuePanelState("SG-404");
  assert.equal(panelState.isDemo, false);
  assert.equal(panelState.drift.status, "UNBASELINED");
  assert.equal(panelState.drift.pageId, "7001");
});

test("buildAtlassianApiError produces actionable errors for 401, 403, 404, 429 (with Retry-After), and 500", async () => {
  const err401 = await buildAtlassianApiError(
    new Response("Unauthorized", { status: 401 }),
    {
      product: "Jira",
      operation: "fetching issue details",
      resourceLabel: "issue SG-14",
      requiredScopes: ["read:jira-work"],
    }
  );
  assert.match(err401.message, /Jira authentication failed/);
  assert.match(err401.message, /read:jira-work/);

  const err403 = await buildAtlassianApiError(
    new Response("Forbidden", { status: 403 }),
    {
      product: "Confluence",
      operation: "fetching specification page",
      resourceLabel: "page 7001",
      requiredScopes: ["read:page:confluence", "read:confluence-content.all"],
    }
  );
  assert.match(err403.message, /Confluence permission denied/);
  assert.match(err403.message, /read:page:confluence, read:confluence-content\.all/);

  const err404 = await buildAtlassianApiError(
    new Response("Not Found", { status: 404 }),
    {
      product: "Jira",
      operation: "fetching issue details",
      resourceLabel: "issue SG-999",
      requiredScopes: ["read:jira-work"],
    }
  );
  assert.match(err404.message, /issue SG-999 was not found/);

  const err429 = await buildAtlassianApiError(
    new Response("Too Many Requests", { status: 429, headers: { "retry-after": "18" } }),
    {
      product: "Jira",
      operation: "searching project issues",
      resourceLabel: "project SG",
      requiredScopes: ["read:jira-work"],
    }
  );
  assert.match(err429.message, /rate limit exceeded/);
  assert.match(err429.message, /Retry after 18 seconds\./);

  const err500 = await buildAtlassianApiError(
    new Response(JSON.stringify({ errorMessages: ["Downstream timeout"], errors: { summary: "bad" } }), {
      status: 500,
    }),
    {
      product: "Jira",
      operation: "posting audit comment",
      resourceLabel: "issue SG-14",
      requiredScopes: ["write:jira-work"],
    }
  );
  assert.match(err500.message, /status 500/);
  assert.match(err500.message, /Downstream timeout; summary: bad/);
});

test("createResolverHandler invokes all 7 UI resolvers using payload/context and rejects missing context keys", async () => {
  const { service, invokeResolver } = seedFixture();

  // 1. loadIssueDrift from context.extension.issue.key
  const initial = (await invokeResolver({
    call: { functionKey: "loadIssueDrift" },
    context: { extension: { issue: { key: "sg-14" } } },
  })) as IssuePanelState;
  assert.equal(initial.issueKey, "SG-14");
  assert.equal(initial.drift.status, "UNBASELINED");

  // 2. lockSpecBaseline with principal.accountId from backendRuntimePayload
  const locked = (await invokeResolver(
    {
      call: { functionKey: "lockSpecBaseline" },
      context: { extension: { issue: { key: "SG-14" } } },
    },
    { principal: { accountId: "acct-ui-1" } }
  )) as IssuePanelState;
  assert.equal(locked.drift.status, "ALIGNED");
  assert.equal(locked.baseline?.capturedBy, "acct-ui-1");

  // 3. Flag blocker then resolve via resolveIssueBlockers
  await service.flagReleaseBlocker({ issueKey: "SG-14", reason: "Pending security sign-off" });
  const resolved = (await invokeResolver({
    call: { functionKey: "resolveIssueBlockers", payload: { issueKey: "SG-14" } },
    context: {},
  })) as IssuePanelState;
  assert.equal(resolved.drift.activeBlockers.length, 0);
  assert.equal(resolved.drift.readinessScore, 100);

  // 4. runDemoPreview & clearDemoPreview on unlinked SG-404
  const demo = (await invokeResolver({
    call: { functionKey: "runDemoPreview", payload: { scenario: "verified" } },
    context: { extension: { issue: { key: "SG-404" } } },
  })) as IssuePanelState;
  assert.equal(demo.isDemo, true);
  assert.equal(demo.drift.readinessScore, 95);

  const cleared = (await invokeResolver({
    call: { functionKey: "clearDemoPreview" },
    context: { extension: { issue: { key: "SG-404" } } },
  })) as IssuePanelState;
  assert.equal(cleared.isDemo, false);
  assert.equal(cleared.drift.status, "NO_LINKED_SPEC");

  // 5. scanSprintReadiness from context.extension.project.key
  const scan = (await invokeResolver({
    call: { functionKey: "scanSprintReadiness" },
    context: { extension: { project: { key: "sg" } } },
  })) as { report: ProjectReadinessReport; auditHistory: SprintAuditEntry[] };
  assert.equal(scan.report.projectKey, "SG");
  assert.equal(scan.report.totalIssues, 2);
  assert.equal(scan.auditHistory.length, 1);

  // 6. loadConfluenceLinkedJira from context.extension.content.id
  const byline = (await invokeResolver({
    call: { functionKey: "loadConfluenceLinkedJira" },
    context: { extension: { content: { id: 7001 } } },
  })) as ConfluenceLinkedJiraReport;
  assert.equal(byline.pageId, "7001");
  assert.equal(byline.linkedIssues[0]?.issueKey, "SG-14");

  // 7. Missing context keys throw explicit errors
  await assert.rejects(
    () => invokeResolver({ call: { functionKey: "loadIssueDrift" }, context: {} }),
    /Unable to determine Jira issueKey from UI context/
  );
  await assert.rejects(
    () => invokeResolver({ call: { functionKey: "scanSprintReadiness" }, context: {} }),
    /Unable to determine Jira projectKey from UI context/
  );
  await assert.rejects(
    () => invokeResolver({ call: { functionKey: "loadConfluenceLinkedJira" }, context: {} }),
    /Unable to determine Confluence pageId from UI context/
  );
});

test("action router rejects missing required inputs, unknown actionKey, and normalizes negative test counts", async () => {
  const { routeAction } = seedFixture();

  await assert.rejects(
    () => routeAction({ issueKey: "   " }, { moduleKey: "check-spec-drift" }),
    /Missing required input: issueKey/
  );
  await assert.rejects(
    () => routeAction({ issueKey: "SG-14", deltaSummary: "  " }, { moduleKey: "sync-adr-to-subtasks" }),
    /Missing required input: deltaSummary/
  );
  await assert.rejects(
    () => routeAction({ issueKey: "SG-14", reason: "" }, { moduleKey: "flag-release-blocker" }),
    /Missing required input: reason/
  );
  await assert.rejects(
    () => routeAction({ issueKey: "SG-14", evidenceNote: "" }, { moduleKey: "log-impl-evidence" }),
    /Missing required input: evidenceNote/
  );
  await assert.rejects(
    () => routeAction({ issueKey: "SG-14" }, { moduleKey: "non-existent-action" }),
    /Unknown ScopeGuard action.*scan-sprint-readiness/
  );

  const normalized = (await routeAction(
    {
      issueKey: "SG-14",
      evidenceNote: "Negative test counts should not persist",
      testsPassed: -5,
      testsFailed: -1,
    },
    { moduleKey: "log-impl-evidence" }
  )) as { entry: ImplementationEvidence };

  assert.equal(normalized.entry.testsPassed, undefined);
  assert.equal(normalized.entry.testsFailed, undefined);
});

test("syncAdrToSubtasks and flagReleaseBlocker degrade gracefully when Jira subtask or label permissions fail", async () => {
  const { client, service } = seedFixture();

  client.createSubtask = async () => {
    throw new Error("Sub-task issue type disabled");
  };
  client.addIssueLabel = async () => {
    throw new Error("Labels field hidden on screen");
  };

  const syncFallback = await service.syncAdrToSubtasks(
    "SG-14",
    "Add 15-minute token TTL check",
    "acct-steward"
  );
  assert.equal(syncFallback.subtaskKey, null);
  assert.equal(syncFallback.commentPosted, true);
  assert.match(syncFallback.message, /Sub-task creation skipped/);

  const blockerFallback = await service.flagReleaseBlocker({
    issueKey: "SG-14",
    reason: "Missing staging load verification",
  });
  assert.equal(blockerFallback.labelAdded, false);
  assert.equal(blockerFallback.drift.activeBlockers.length, 1);
  // UNBASELINED (70) - 25 = 45
  assert.equal(blockerFallback.drift.readinessScore, 45);
  const lastComment = client.comments[client.comments.length - 1];
  assert.ok(lastComment?.lines.includes("Label update skipped by project field config."));
});

test("scanProjectReadiness caches Confluence page fetches across issues sharing the same ADR", async () => {
  const { client, service } = seedFixture();
  let pageFetchCount = 0;
  const origGetPage = client.getConfluencePage.bind(client);
  client.getConfluencePage = async (pageId: string) => {
    pageFetchCount += 1;
    return origGetPage(pageId);
  };

  client.issues.set("SG-15", {
    key: "SG-15",
    id: "10015",
    summary: "Second story sharing ADR-07",
    statusName: "To Do",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText: "See https://example.atlassian.net/wiki/spaces/SG/pages/7001/ADR-07",
    acceptanceCriteriaText: "Share ADR-07 token rules.",
    labels: [],
    remoteLinks: [],
  });

  const scan = await service.scanProjectReadiness("SG");
  assert.equal(scan.report.totalIssues, 3);
  assert.equal(pageFetchCount, 1);
});

test("createActionRouter handles scan-sprint-readiness with lowercase projectKey and rejects missing projectKey", async () => {
  const { service, routeAction } = seedFixture();
  await service.lockSpecBaseline("SG-14", "user-1");

  const result = (await routeAction(
    { projectKey: "  sg  " },
    { moduleKey: "scan-sprint-readiness" }
  )) as { report: ProjectReadinessReport; auditHistory: SprintAuditEntry[] };

  assert.equal(result.report.projectKey, "SG");
  assert.equal(result.report.totalIssues, 2);
  assert.equal(result.report.alignedCount, 1);
  assert.equal(result.report.unbaselinedCount, 1);
  assert.equal(result.auditHistory.length, 1);
  assert.equal(result.auditHistory[0]?.projectKey, "SG");

  await assert.rejects(
    () => routeAction({ projectKey: "   " }, { moduleKey: "scan-sprint-readiness" }),
    /Missing required input: projectKey \(e\.g\. SG\)\./
  );
});
