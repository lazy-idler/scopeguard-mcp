import { randomUUID } from "node:crypto";
import type { AtlassianClient } from "./atlassianClient";
import {
  createBaselineFromPage,
  evaluateSpecDrift,
  extractLinkedConfluencePageIds,
  parseConfluenceSections,
} from "./driftEngine";
import type { ScopeGuardStorage } from "./storage";
import type {
  ConfluenceLinkedJiraReport,
  ConfluencePageData,
  ContractGateResult,
  DriftCheckResult,
  ImplementationEvidence,
  IssuePanelState,
  JiraIssueData,
  ProjectIssueReadiness,
  ProjectReadinessReport,
  ReleaseBlockerRecord,
  SprintAuditEntry,
} from "./types";

export type { IssuePanelState } from "./types";

function normalizeNonNegativeInt(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.trunc(value);
}

export class ScopeGuardService {
  constructor(
    private readonly client: AtlassianClient,
    private readonly storage: ScopeGuardStorage
  ) {}

  private async resolvePrimarySpec(
    issue: JiraIssueData
  ): Promise<{ pageId: string | null; page: ConfluencePageData | null }> {
    const pageIds = extractLinkedConfluencePageIds(issue);
    const primaryId = pageIds[0] ?? null;
    if (!primaryId) {
      return { pageId: null, page: null };
    }
    await this.storage.linkPageToIssue(primaryId, issue.key);
    const page = await this.client.getConfluencePage(primaryId);
    return { pageId: primaryId, page };
  }

  async checkSpecDrift(issueKey: string): Promise<DriftCheckResult> {
    const cleanKey = issueKey.trim().toUpperCase();
    const issue = await this.client.getIssue(cleanKey);
    const { pageId, page } = await this.resolvePrimarySpec(issue);
    const baseline = pageId ? await this.storage.getBaseline(cleanKey, pageId) : null;
    const [evidence, blockers] = await Promise.all([
      this.storage.getEvidence(cleanKey),
      this.storage.getBlockers(cleanKey),
    ]);

    return evaluateSpecDrift({
      issueKey: cleanKey,
      livePage: page,
      baseline,
      evidence,
      blockers,
    });
  }

  async verifyContractGate(issueKey: string): Promise<ContractGateResult> {
    const cleanKey = issueKey.trim().toUpperCase();
    const issue = await this.client.getIssue(cleanKey);
    const { pageId, page } = await this.resolvePrimarySpec(issue);
    const baseline = pageId ? await this.storage.getBaseline(cleanKey, pageId) : null;
    const [evidence, blockers] = await Promise.all([
      this.storage.getEvidence(cleanKey),
      this.storage.getBlockers(cleanKey),
    ]);

    const drift = evaluateSpecDrift({
      issueKey: cleanKey,
      livePage: page,
      baseline,
      evidence,
      blockers,
    });

    const linkedAdrExcerpts = drift.sectionDiffs
      .filter((d) => d.status !== "UNCHANGED" || drift.sectionDiffs.length <= 5)
      .slice(0, 6)
      .map((d) => ({
        heading: d.heading,
        status: d.status,
        excerpt: d.excerpt ?? d.liveExcerpt ?? d.baselineExcerpt ?? "",
        ...(d.baselineExcerpt ? { baselineExcerpt: d.baselineExcerpt } : {}),
        ...(d.liveExcerpt ? { liveExcerpt: d.liveExcerpt } : {}),
      }));

    const recommendations: string[] = [];
    if (drift.status === "NO_LINKED_SPEC") {
      recommendations.push("Link a Confluence PRD or ADR page to this Jira issue before coding.");
    } else if (drift.status === "UNBASELINED") {
      recommendations.push(
        `Lock the ScopeGuard baseline for Confluence page v${drift.liveVersion ?? 1} from the Jira issue panel.`
      );
    } else if (drift.status === "DRIFTED" && !drift.verifiedForLiveVersion) {
      recommendations.push(
        `Review ${drift.driftedSectionsCount} changed Confluence section(s) in v${drift.liveVersion}, update implementation/tests, and call log-impl-evidence with specVersion=${drift.liveVersion}.`
      );
    }
    if (drift.activeBlockers.length > 0) {
      recommendations.push(
        `Resolve ${drift.activeBlockers.length} active release blocker(s) before merging or releasing.`
      );
    }
    if (recommendations.length === 0) {
      recommendations.push("Acceptance contract is verified and ready for release.");
    }

    const gatePassed =
      drift.readinessScore >= 80 &&
      drift.activeBlockers.length === 0 &&
      (drift.status === "ALIGNED" || drift.verifiedForLiveVersion);

    return {
      issueKey: cleanKey,
      issueSummary: issue.summary,
      issueStatus: issue.statusName,
      acceptanceCriteria: issue.acceptanceCriteriaText,
      drift,
      linkedAdrExcerpts,
      gatePassed,
      recommendations,
    };
  }

  async lockSpecBaseline(issueKey: string, actor?: string): Promise<IssuePanelState> {
    const cleanKey = issueKey.trim().toUpperCase();
    const issue = await this.client.getIssue(cleanKey);
    const { page } = await this.resolvePrimarySpec(issue);
    if (!page) {
      throw new Error(
        `No linked Confluence page found on ${cleanKey}. Add a Confluence remote link or URL in the issue description first.`
      );
    }

    const baseline = createBaselineFromPage(cleanKey, page, new Date().toISOString(), actor);
    await this.storage.saveBaseline(baseline);

    return this.loadIssuePanelState(cleanKey);
  }

  async syncAdrToSubtasks(
    issueKey: string,
    deltaSummary: string,
    actor?: string
  ): Promise<{
    issueKey: string;
    subtaskKey: string | null;
    commentPosted: boolean;
    deltaSummary: string;
    message: string;
  }> {
    const cleanKey = issueKey.trim().toUpperCase();
    const cleanSummary = deltaSummary.trim();
    if (!cleanSummary) {
      throw new Error("deltaSummary is required.");
    }

    const issue = await this.client.getIssue(cleanKey);
    let subtaskKey: string | null = null;
    let subtaskNote = "";

    try {
      const created = await this.client.createSubtask(
        issue.projectKey,
        cleanKey,
        `[ScopeGuard] Sync spec delta: ${cleanSummary}`,
        [
          `Parent Issue: ${cleanKey} (${issue.summary})`,
          `Spec Delta: ${cleanSummary}`,
          actor ? `Requested By: ${actor}` : "Requested By: ScopeGuard Steward / MCP",
        ]
      );
      subtaskKey = created.key;
      subtaskNote = `Created follow-up sub-task ${created.key}.`;
    } catch (err) {
      subtaskNote = `Sub-task creation skipped (${err instanceof Error ? err.message : "unavailable"}); delta recorded as audit comment.`;
    }

    await this.client.addIssueComment(cleanKey, "ScopeGuard Spec Delta Sync", [
      `Summary: ${cleanSummary}`,
      subtaskNote,
    ]);

    return {
      issueKey: cleanKey,
      subtaskKey,
      commentPosted: true,
      deltaSummary: cleanSummary,
      message: `${subtaskNote} Audit comment posted on ${cleanKey}.`,
    };
  }

  async logImplEvidence(params: {
    issueKey: string;
    evidenceNote: string;
    specVersion?: number;
    commitSha?: string;
    testsPassed?: number;
    testsFailed?: number;
    clientName?: string;
    actor?: string;
  }): Promise<{
    entry: ImplementationEvidence;
    drift: DriftCheckResult;
    commentPosted: boolean;
  }> {
    const cleanKey = params.issueKey.trim().toUpperCase();
    const note = params.evidenceNote.trim();
    if (!note) {
      throw new Error("evidenceNote is required.");
    }

    const issue = await this.client.getIssue(cleanKey);
    const { page } = await this.resolvePrimarySpec(issue);
    const resolvedSpecVer =
      typeof params.specVersion === "number"
        ? params.specVersion
        : page
          ? page.version
          : null;

    const cleanCommitSha =
      typeof params.commitSha === "string" && params.commitSha.trim()
        ? params.commitSha.trim()
        : undefined;
    const testsPassed = normalizeNonNegativeInt(params.testsPassed);
    const testsFailed = normalizeNonNegativeInt(params.testsFailed);

    const entry: ImplementationEvidence = {
      id: randomUUID(),
      issueKey: cleanKey,
      timestamp: new Date().toISOString(),
      client: params.clientName ?? "ScopeGuard MCP",
      specVer: resolvedSpecVer,
      note,
      actor: params.actor,
      ...(cleanCommitSha ? { commitSha: cleanCommitSha } : {}),
      ...(testsPassed !== undefined ? { testsPassed } : {}),
      ...(testsFailed !== undefined ? { testsFailed } : {}),
    };

    await this.storage.appendEvidence(entry);

    const commentLines = [
      `Client: ${entry.client}`,
      `Verified Spec Version: ${resolvedSpecVer !== null ? `v${resolvedSpecVer}` : "N/A"}`,
    ];
    if (cleanCommitSha) {
      commentLines.push(`Commit SHA: ${cleanCommitSha}`);
    }
    if (testsPassed !== undefined || testsFailed !== undefined) {
      const testParts: string[] = [];
      if (testsPassed !== undefined) testParts.push(`${testsPassed} passed`);
      if (testsFailed !== undefined) testParts.push(`${testsFailed} failed`);
      commentLines.push(`Test Results: ${testParts.join(", ")}`);
    }
    commentLines.push(`Evidence: ${note}`);
    commentLines.push(`Recorded At: ${entry.timestamp}`);

    await this.client.addIssueComment(
      cleanKey,
      "ScopeGuard Implementation Evidence Logged",
      commentLines
    );

    const drift = await this.checkSpecDrift(cleanKey);
    return {
      entry,
      drift,
      commentPosted: true,
    };
  }

  async flagReleaseBlocker(params: {
    issueKey: string;
    reason: string;
    actor?: string;
  }): Promise<{
    blocker: ReleaseBlockerRecord;
    drift: DriftCheckResult;
    labelAdded: boolean;
  }> {
    const cleanKey = params.issueKey.trim().toUpperCase();
    const reason = params.reason.trim();
    if (!reason) {
      throw new Error("reason is required.");
    }

    const blocker: ReleaseBlockerRecord = {
      id: randomUUID(),
      issueKey: cleanKey,
      reason,
      flaggedAt: new Date().toISOString(),
      active: true,
      actor: params.actor,
    };

    await this.storage.appendBlocker(blocker);

    let labelAdded = false;
    try {
      await this.client.addIssueLabel(cleanKey, "scopeguard-blocked");
      labelAdded = true;
    } catch {
      // Label field may be restricted on some Jira screens; comment + KVS blocker still apply.
    }

    await this.client.addIssueComment(cleanKey, "ScopeGuard Release Blocker Flagged", [
      `Reason: ${reason}`,
      `Flagged At: ${blocker.flaggedAt}`,
      labelAdded ? "Label added: scopeguard-blocked" : "Label update skipped by project field config.",
    ]);

    const drift = await this.checkSpecDrift(cleanKey);
    return {
      blocker,
      drift,
      labelAdded,
    };
  }

  async resolveBlockers(issueKey: string): Promise<IssuePanelState> {
    const cleanKey = issueKey.trim().toUpperCase();
    await this.storage.resolveAllBlockers(cleanKey);
    return this.loadIssuePanelState(cleanKey);
  }

  async loadIssuePanelState(issueKey: string): Promise<IssuePanelState> {
    const cleanKey = issueKey.trim().toUpperCase();
    const issue = await this.client.getIssue(cleanKey);
    const { pageId, page } = await this.resolvePrimarySpec(issue);
    const baseline = pageId ? await this.storage.getBaseline(cleanKey, pageId) : null;
    const [evidence, blockers] = await Promise.all([
      this.storage.getEvidence(cleanKey),
      this.storage.getBlockers(cleanKey),
    ]);

    const drift = evaluateSpecDrift({
      issueKey: cleanKey,
      livePage: page,
      baseline,
      evidence,
      blockers,
    });

    if (drift.status === "NO_LINKED_SPEC") {
      const demoState = await this.storage.getDemoState(cleanKey);
      if (demoState) {
        return { ...demoState, isDemo: true };
      }
    }

    return {
      issueKey: cleanKey,
      issueSummary: issue.summary,
      issueStatus: issue.statusName,
      acceptanceCriteria: issue.acceptanceCriteriaText,
      drift,
      baseline,
      evidence,
      blockers,
      isDemo: false,
    };
  }

  /**
   * Generates an isolated demo IssuePanelState stored strictly under `demo:state:{issueKey}`
   * so unlinked Jira issues can preview Before/After spec diffs, blocker/evidence timelines,
   * or a verified 95/100 transition without polluting real baseline/evidence/blocker keys.
   */
  async runDemoPreview(
    issueKey: string,
    scenario: "drift" | "verified" = "drift"
  ): Promise<IssuePanelState> {
    const cleanKey = issueKey.trim().toUpperCase();
    let issueSummary = `Demo: Implement OAuth 2.1 Refresh Token Rotation (${cleanKey})`;
    let issueStatus = "In Progress";
    let acceptanceCriteria =
      "Reject reused refresh tokens with HTTP 401, revoke token family, and enforce 15-minute access token TTL.";

    try {
      const liveIssue = await this.client.getIssue(cleanKey);
      if (liveIssue.summary) issueSummary = liveIssue.summary;
      if (liveIssue.statusName) issueStatus = liveIssue.statusName;
      if (
        liveIssue.acceptanceCriteriaText &&
        liveIssue.acceptanceCriteriaText !== "No acceptance criteria captured in issue description."
      ) {
        acceptanceCriteria = liveIssue.acceptanceCriteriaText;
      }
    } catch {
      // Safe fallback for isolated preview or unit tests without seeded Jira issues
    }

    const baselinePage: ConfluencePageData = {
      pageId: "demo-7001",
      title: "ADR-07: Session Token Rotation & Replay Defense (Demo)",
      version: 3,
      webUrl: "https://example.atlassian.net/wiki/spaces/ENG/pages/7001/ADR-07-Demo",
      storageXml: [
        "<h1>Overview</h1>",
        "<p>Rotate OAuth 2.1 refresh tokens on every exchange and bind active sessions to device fingerprints.</p>",
        "<h2>Acceptance Criteria</h2>",
        "<p>Reject reused refresh tokens with HTTP 401 and record a security audit event within 200ms.</p>",
        "<h2>Rate Limits</h2>",
        "<p>Allow up to 120 token refresh calls per minute per workspace tenant.</p>",
        "<h3>Legacy Fallback</h3>",
        "<p>Support static API key fallback for internal QA smoke tests until Q3 migration.</p>",
      ].join(""),
    };

    const livePage: ConfluencePageData = {
      ...baselinePage,
      version: 4,
      storageXml: [
        "<h1>Overview</h1>",
        "<p>Rotate OAuth 2.1 refresh tokens on every exchange and bind active sessions to device fingerprints.</p>",
        "<h2>Acceptance Criteria</h2>",
        "<p>Reject reused refresh tokens with HTTP 401, revoke the entire token family immediately, and enforce 15-minute access token TTL.</p>",
        "<h2>Rate Limits</h2>",
        "<p>Allow up to 120 token refresh calls per minute per workspace tenant.</p>",
        "<h2>Incident Telemetry</h2>",
        "<p>Emit structured SIEM security events whenever refresh token reuse spans distinct IP ranges.</p>",
      ].join(""),
    };

    const nowMs = Date.now();
    const baselineAt = new Date(nowMs - 48 * 3600 * 1000).toISOString();
    const v3EvidenceAt = new Date(nowMs - 24 * 3600 * 1000).toISOString();
    const blockerAt = new Date(nowMs - 6 * 3600 * 1000).toISOString();
    const v4EvidenceAt = new Date(nowMs - 15 * 60 * 1000).toISOString();

    const baseline = createBaselineFromPage(cleanKey, baselinePage, baselineAt, "demo-architect");

    const v3Evidence: ImplementationEvidence = {
      id: `demo-ev-v3-${cleanKey}`,
      issueKey: cleanKey,
      timestamp: v3EvidenceAt,
      client: "Cursor MCP (Demo)",
      specVer: 3,
      note: "Implemented initial token rotation handler matching ADR-07 v3.",
      commitSha: "4c19d80",
      testsPassed: 18,
      testsFailed: 0,
    };

    const v4Evidence: ImplementationEvidence = {
      id: `demo-ev-v4-${cleanKey}`,
      issueKey: cleanKey,
      timestamp: v4EvidenceAt,
      client: "Claude Code MCP (Demo)",
      specVer: 4,
      note: "Updated token-family revocation, 15-minute TTL, and SIEM telemetry for ADR-07 v4.",
      commitSha: "a94f2c1",
      testsPassed: 24,
      testsFailed: 0,
    };

    const isVerifiedScenario = scenario === "verified";

    const evidence: ImplementationEvidence[] = isVerifiedScenario
      ? [v4Evidence, v3Evidence]
      : [v3Evidence];

    const blockers: ReleaseBlockerRecord[] = [
      {
        id: `demo-blk-${cleanKey}`,
        issueKey: cleanKey,
        reason: "ADR-07 v4 requires full token-family revocation and 15m TTL before release.",
        flaggedAt: blockerAt,
        active: !isVerifiedScenario,
        actor: "ScopeGuard Steward (Demo)",
      },
    ];

    const drift = evaluateSpecDrift({
      issueKey: cleanKey,
      livePage,
      baseline,
      evidence,
      blockers,
      checkedAt: new Date(nowMs).toISOString(),
    });

    const demoState: IssuePanelState = {
      issueKey: cleanKey,
      issueSummary,
      issueStatus,
      acceptanceCriteria,
      drift,
      baseline,
      evidence,
      blockers,
      isDemo: true,
    };

    await this.storage.saveDemoState(cleanKey, demoState);
    return demoState;
  }

  async clearDemoPreview(issueKey: string): Promise<IssuePanelState> {
    const cleanKey = issueKey.trim().toUpperCase();
    await this.storage.clearDemoState(cleanKey);
    return this.loadIssuePanelState(cleanKey);
  }

  async scanProjectReadiness(projectKey: string): Promise<{
    report: ProjectReadinessReport;
    auditHistory: SprintAuditEntry[];
  }> {
    const cleanProject = projectKey.trim().toUpperCase();
    const issues = await this.client.searchProjectIssues(cleanProject, 25);

    const pageCache = new Map<string, ConfluencePageData>();
    const rows: ProjectIssueReadiness[] = [];

    for (const issue of issues) {
      const pageIds = extractLinkedConfluencePageIds(issue);
      const primaryId = pageIds[0];
      let livePage: ConfluencePageData | null = null;
      if (primaryId) {
        await this.storage.linkPageToIssue(primaryId, issue.key);
        const cached = pageCache.get(primaryId);
        if (cached) {
          livePage = cached;
        } else {
          try {
            livePage = await this.client.getConfluencePage(primaryId);
            pageCache.set(primaryId, livePage);
          } catch {
            livePage = null;
          }
        }
      }

      const baseline = primaryId ? await this.storage.getBaseline(issue.key, primaryId) : null;
      const [evidence, blockers] = await Promise.all([
        this.storage.getEvidence(issue.key),
        this.storage.getBlockers(issue.key),
      ]);

      const drift = evaluateSpecDrift({
        issueKey: issue.key,
        livePage,
        baseline,
        evidence,
        blockers,
      });

      rows.push({
        issueKey: issue.key,
        summary: issue.summary,
        statusName: issue.statusName,
        driftStatus: drift.status,
        verifiedForLiveVersion: drift.verifiedForLiveVersion,
        readinessScore: drift.readinessScore,
        pageId: drift.pageId,
        pageTitle: drift.pageTitle,
        baselineVersion: drift.baselineVersion,
        liveVersion: drift.liveVersion,
        blockerCount: drift.activeBlockers.length,
        evidenceCount: drift.evidenceCount,
      });
    }

    const totalIssues = rows.length;
    const alignedCount = rows.filter((r) => r.driftStatus === "ALIGNED").length;
    const driftedCount = rows.filter((r) => r.driftStatus === "DRIFTED").length;
    const blockedCount = rows.filter((r) => r.blockerCount > 0).length;
    const unbaselinedCount = rows.filter(
      (r) => r.driftStatus === "UNBASELINED" || r.driftStatus === "NO_LINKED_SPEC"
    ).length;
    const averageScore =
      totalIssues > 0
        ? Math.round(rows.reduce((sum, r) => sum + r.readinessScore, 0) / totalIssues)
        : 100;

    const now = new Date();
    const isoDate = now.toISOString().slice(0, 10);
    await this.storage.saveSprintAudit({
      projectKey: cleanProject,
      isoDate,
      totalChecked: totalIssues,
      driftedCount,
      blockedCount,
      gateScore: averageScore,
      updatedAt: now.toISOString(),
    });

    const auditHistory = await this.storage.getRecentSprintAudits(cleanProject);

    return {
      report: {
        projectKey: cleanProject,
        scannedAt: now.toISOString(),
        averageScore,
        totalIssues,
        alignedCount,
        driftedCount,
        blockedCount,
        unbaselinedCount,
        issues: rows,
      },
      auditHistory,
    };
  }

  async loadConfluenceLinkedJiraStatus(pageId: string): Promise<ConfluenceLinkedJiraReport> {
    const cleanId = pageId.trim();
    const page = await this.client.getConfluencePage(cleanId);
    const sections = parseConfluenceSections(page.storageXml);

    const kvsIssueKeys = await this.storage.getLinkedIssuesForPage(cleanId);
    let searchedKeys: string[] = [];
    try {
      searchedKeys = await this.client.searchIssuesByText(cleanId, 15);
    } catch {
      searchedKeys = [];
    }

    const allKeys = Array.from(new Set([...kvsIssueKeys, ...searchedKeys]));
    const linkedIssues: ConfluenceLinkedJiraReport["linkedIssues"] = [];

    for (const key of allKeys) {
      try {
        const issue = await this.client.getIssue(key);
        const linkedIds = extractLinkedConfluencePageIds(issue);
        const baseline = await this.storage.getBaseline(key, cleanId);
        if (!linkedIds.includes(cleanId) && !baseline) {
          continue;
        }

        const [evidence, blockers] = await Promise.all([
          this.storage.getEvidence(key),
          this.storage.getBlockers(key),
        ]);

        const drift = evaluateSpecDrift({
          issueKey: key,
          livePage: page,
          baseline,
          evidence,
          blockers,
        });

        linkedIssues.push({
          issueKey: issue.key,
          summary: issue.summary,
          statusName: issue.statusName,
          driftStatus: drift.status,
          verifiedForLiveVersion: drift.verifiedForLiveVersion,
          readinessScore: drift.readinessScore,
          baselineVersion: drift.baselineVersion,
          blockerCount: drift.activeBlockers.length,
          evidenceCount: drift.evidenceCount,
        });
      } catch {
        // Ignore issues the current user cannot access
      }
    }

    return {
      pageId: page.pageId,
      pageTitle: page.title,
      liveVersion: page.version,
      pageUrl: page.webUrl,
      sectionCount: sections.length,
      linkedIssues,
    };
  }
}
