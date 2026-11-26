import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateReadinessScore,
  createBaselineFromPage,
  diffBaselineSections,
  evaluateSpecDrift,
  extractConfluencePageIdsFromText,
  extractLinkedConfluencePageIds,
  normalizeStorageText,
  parseConfluenceSections,
  trimExcerpt,
} from "../src/engine/driftEngine";
import type {
  ConfluencePageData,
  ImplementationEvidence,
  JiraIssueData,
  ReleaseBlockerRecord,
} from "../src/engine/types";

function makePage(overrides: Partial<ConfluencePageData> = {}): ConfluencePageData {
  return {
    pageId: "900101",
    title: "ADR-04: OAuth 2.1 PKCE Auth Flow",
    version: 3,
    webUrl: "https://example.atlassian.net/wiki/spaces/ENG/pages/900101/ADR-04",
    storageXml: [
      "<h1>Overview</h1>",
      "<p>ScopeGuard enforces PKCE &amp; token rotation.</p>",
      "<h2>Acceptance Contract</h2>",
      "<p>All IDE MCP calls require OAuth 2.1 user context.</p>",
      "<h3>Error Handling</h3>",
      "<p>Return HTTP 401 when refresh token is expired.</p>",
    ].join(""),
    ...overrides,
  };
}

test("normalizeStorageText strips XML tags, decodes entities, and normalizes whitespace", () => {
  const xml = "<p>Auth &amp; AuthZ&nbsp;require <strong>PKCE</strong>.<br/>Line&nbsp;2.</p>";
  assert.equal(normalizeStorageText(xml), "Auth & AuthZ require PKCE. Line 2.");
});

test("parseConfluenceSections extracts h1-h3 headings and hashes deterministically", () => {
  const page = makePage();
  const sectionsA = parseConfluenceSections(page.storageXml);
  const sectionsB = parseConfluenceSections(page.storageXml.replace("<p>", "<p>   "));

  assert.equal(sectionsA.length, 3);
  assert.deepEqual(
    sectionsA.map((s) => ({ level: s.level, heading: s.heading })),
    [
      { level: 1, heading: "Overview" },
      { level: 2, heading: "Acceptance Contract" },
      { level: 3, heading: "Error Handling" },
    ]
  );
  assert.equal(sectionsA[0]!.hash, sectionsB[0]!.hash);
  assert.equal(sectionsA[1]!.hash.length, 64);
});

test("createBaselineFromPage captures version, sectionHashes, and page metadata", () => {
  const page = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", page, "2026-12-01T10:00:00.000Z", "acct-1");

  assert.equal(baseline.issueKey, "SG-14");
  assert.equal(baseline.pageId, "900101");
  assert.equal(baseline.specVersion, 3);
  assert.equal(baseline.capturedBy, "acct-1");
  assert.equal(Object.keys(baseline.sectionHashes).length, 3);
  assert.ok(baseline.sectionHashes["Acceptance Contract"]);
});

test("evaluateSpecDrift returns ALIGNED and 100/100 when live version and hashes match baseline", () => {
  const page = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", page);

  const result = evaluateSpecDrift({
    issueKey: "SG-14",
    livePage: page,
    baseline,
    evidence: [],
    blockers: [],
  });

  assert.equal(result.status, "ALIGNED");
  assert.equal(result.readinessScore, 100);
  assert.equal(result.driftedSectionsCount, 0);
  assert.equal(result.verifiedForLiveVersion, true);
  assert.ok(result.sectionDiffs.every((d) => d.status === "UNCHANGED"));
});

test("evaluateSpecDrift detects MODIFIED and ADDED sections with expected score deductions", () => {
  const v3 = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", v3);

  const v4 = makePage({
    version: 4,
    storageXml: [
      "<h1>Overview</h1>",
      "<p>ScopeGuard enforces PKCE &amp; token rotation.</p>",
      "<h2>Acceptance Contract</h2>",
      "<p>All IDE MCP calls require OAuth 2.1 user context AND 15-minute access token TTL.</p>",
      "<h3>Error Handling</h3>",
      "<p>Return HTTP 401 when refresh token is expired.</p>",
      "<h2>Rate Limits</h2>",
      "<p>Cap action invocations at 60 requests per minute.</p>",
    ].join(""),
  });

  const result = evaluateSpecDrift({
    issueKey: "SG-14",
    livePage: v4,
    baseline,
    evidence: [],
    blockers: [],
  });

  assert.equal(result.status, "DRIFTED");
  assert.equal(result.baselineVersion, 3);
  assert.equal(result.liveVersion, 4);
  assert.equal(result.driftedSectionsCount, 2);
  assert.equal(result.verifiedForLiveVersion, false);
  // 100 - 10 (unacknowledged version drift) - 15 (1 modified) - 10 (1 added) = 65
  assert.equal(result.readinessScore, 65);

  const statusByHeading = Object.fromEntries(result.sectionDiffs.map((d) => [d.heading, d.status]));
  assert.equal(statusByHeading["Overview"], "UNCHANGED");
  assert.equal(statusByHeading["Acceptance Contract"], "MODIFIED");
  assert.equal(statusByHeading["Error Handling"], "UNCHANGED");
  assert.equal(statusByHeading["Rate Limits"], "ADDED");
});

test("diffBaselineSections and evaluateSpecDrift detect REMOVED sections and deduct 20 points", () => {
  const v3 = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", v3);

  const v4 = makePage({
    version: 4,
    storageXml: [
      "<h1>Overview</h1>",
      "<p>ScopeGuard enforces PKCE &amp; token rotation.</p>",
      "<h2>Acceptance Contract</h2>",
      "<p>All IDE MCP calls require OAuth 2.1 user context.</p>",
    ].join(""),
  });

  const diffs = diffBaselineSections(baseline, parseConfluenceSections(v4.storageXml));
  const removed = diffs.find((d) => d.heading === "Error Handling");
  assert.ok(removed);
  assert.equal(removed.status, "REMOVED");
  assert.match(removed.excerpt ?? "", /Previously: Return HTTP 401/);

  const result = evaluateSpecDrift({
    issueKey: "SG-14",
    livePage: v4,
    baseline,
    evidence: [],
    blockers: [],
  });
  // 100 - 10 (version drift) - 20 (1 removed) = 70
  assert.equal(result.readinessScore, 70);
});

test("logging implementation evidence for live version raises drifted score to 95/100", () => {
  const v3 = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", v3);
  const v4 = makePage({
    version: 4,
    storageXml: v3.storageXml.replace("token rotation.", "token rotation + PKCE S256."),
  });

  const evidence: ImplementationEvidence[] = [
    {
      id: "ev-1",
      issueKey: "SG-14",
      timestamp: "2026-12-02T14:00:00.000Z",
      client: "Cursor MCP",
      specVer: 4,
      note: "Updated PKCE S256 verifier and 14/14 auth tests passing",
    },
  ];

  const result = evaluateSpecDrift({
    issueKey: "SG-14",
    livePage: v4,
    baseline,
    evidence,
    blockers: [],
  });

  assert.equal(result.status, "DRIFTED");
  assert.equal(result.verifiedForLiveVersion, true);
  assert.equal(result.readinessScore, 95);
});

test("active release blockers deduct 25 points each while inactive blockers have no penalty", () => {
  const page = makePage({ version: 3 });
  const baseline = createBaselineFromPage("SG-14", page);

  const blockers: ReleaseBlockerRecord[] = [
    {
      id: "blk-1",
      issueKey: "SG-14",
      reason: "Missing integration test for 401 timeout",
      flaggedAt: "2026-12-02T10:00:00.000Z",
      active: true,
    },
    {
      id: "blk-old",
      issueKey: "SG-14",
      reason: "Resolved earlier",
      flaggedAt: "2026-12-01T10:00:00.000Z",
      active: false,
    },
  ];

  const result = evaluateSpecDrift({
    issueKey: "SG-14",
    livePage: page,
    baseline,
    evidence: [],
    blockers,
  });

  assert.equal(result.status, "ALIGNED");
  assert.equal(result.activeBlockers.length, 1);
  assert.equal(result.readinessScore, 75);
});

test("UNBASELINED and NO_LINKED_SPEC states produce deterministic baseline scores", () => {
  const page = makePage({ version: 2 });

  const unbaselined = evaluateSpecDrift({
    issueKey: "SG-15",
    livePage: page,
    baseline: null,
    evidence: [],
    blockers: [],
  });
  assert.equal(unbaselined.status, "UNBASELINED");
  assert.equal(unbaselined.readinessScore, 70);

  const noSpec = evaluateSpecDrift({
    issueKey: "SG-16",
    livePage: null,
    baseline: null,
    evidence: [],
    blockers: [],
  });
  assert.equal(noSpec.status, "NO_LINKED_SPEC");
  assert.equal(noSpec.readinessScore, 50);
});

test("extractConfluencePageIdsFromText and extractLinkedConfluencePageIds parse all Confluence URL shapes", () => {
  const text = [
    "See https://team.atlassian.net/wiki/spaces/ENG/pages/12345678/Auth+Spec",
    "and edit link https://team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/23456789",
    "plus legacy https://team.atlassian.net/wiki/pages/viewpage.action?pageId=34567890",
  ].join(" ");

  assert.deepEqual(extractConfluencePageIdsFromText(text), ["12345678", "23456789", "34567890"]);

  const issue: JiraIssueData = {
    key: "SG-20",
    id: "10020",
    summary: "Enforce rate limits",
    statusName: "In Progress",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText: "Spec: https://team.atlassian.net/wiki/spaces/ENG/pages/55566677/Rate+Limit",
    renderedDescriptionHtml:
      '<p><a href="https://team.atlassian.net/wiki/spaces/ENG/pages/12345678/Auth+Spec">Auth</a></p>',
    acceptanceCriteriaText: "Must throttle at 60 rpm",
    labels: [],
    remoteLinks: [
      {
        id: 1,
        globalId: "appId=xyz&pageId=99887766",
        url: "https://team.atlassian.net/wiki/pages/viewpage.action?pageId=99887766",
        title: "ADR-09",
      },
      {
        id: 2,
        globalId: "appId=xyz&pageId=99887766",
        url: "https://team.atlassian.net/wiki/spaces/ENG/pages/99887766/ADR-09",
        title: "ADR-09 Duplicate",
      },
    ],
  };

  assert.deepEqual(extractLinkedConfluencePageIds(issue), ["99887766", "55566677", "12345678"]);
});

test("trimExcerpt handles empty strings, short text, word-boundary truncation, and tiny limits", () => {
  assert.equal(trimExcerpt("   \n\t  "), "");
  assert.equal(trimExcerpt("Short   text  here.", 50), "Short text here.");
  assert.equal(trimExcerpt("abcdef", 3), "abc");

  const sentence =
    "ScopeGuard enforces OAuth 2.1 PKCE verification across every external MCP client and prevents stale acceptance criteria from merging.";
  const trimmed = trimExcerpt(sentence, 70);
  assert.ok(trimmed.endsWith("..."));
  assert.ok(trimmed.length <= 70);
  // Word-boundary check: should not cut mid-word before "..."
  assert.equal(trimmed, "ScopeGuard enforces OAuth 2.1 PKCE verification across every...");

  const noSpaces = "x".repeat(100);
  const hardCut = trimExcerpt(noSpaces, 40);
  assert.equal(hardCut.length, 40);
  assert.ok(hardCut.endsWith("..."));
});

test("diffBaselineSections populates baselineExcerpt and liveExcerpt accurately across all diff statuses", () => {
  const v1 = makePage({
    version: 1,
    storageXml: [
      "<h1>Overview</h1><p>Static overview text.</p>",
      "<h2>Acceptance Contract</h2><p>Original contract requiring 30m TTL.</p>",
      "<h3>Legacy Notes</h3><p>Deprecated migration instructions for v1.</p>",
    ].join(""),
  });
  const baseline = createBaselineFromPage("SG-14", v1);

  const v2 = makePage({
    version: 2,
    storageXml: [
      "<h1>Overview</h1><p>Static overview text.</p>",
      "<h2>Acceptance Contract</h2><p>Updated contract requiring 15m TTL and token family revocation.</p>",
      "<h2>Audit Telemetry</h2><p>Emit SIEM events on token reuse.</p>",
    ].join(""),
  });

  const diffs = diffBaselineSections(baseline, parseConfluenceSections(v2.storageXml));
  const byHeading = Object.fromEntries(diffs.map((d) => [d.heading, d]));

  assert.equal(byHeading["Overview"]?.status, "UNCHANGED");
  assert.equal(byHeading["Overview"]?.excerpt, "Static overview text.");
  assert.equal(byHeading["Overview"]?.baselineExcerpt, undefined);
  assert.equal(byHeading["Overview"]?.liveExcerpt, undefined);

  assert.equal(byHeading["Acceptance Contract"]?.status, "MODIFIED");
  assert.equal(byHeading["Acceptance Contract"]?.baselineExcerpt, "Original contract requiring 30m TTL.");
  assert.equal(
    byHeading["Acceptance Contract"]?.liveExcerpt,
    "Updated contract requiring 15m TTL and token family revocation."
  );

  assert.equal(byHeading["Audit Telemetry"]?.status, "ADDED");
  assert.equal(byHeading["Audit Telemetry"]?.baselineExcerpt, undefined);
  assert.equal(byHeading["Audit Telemetry"]?.liveExcerpt, "Emit SIEM events on token reuse.");

  assert.equal(byHeading["Legacy Notes"]?.status, "REMOVED");
  assert.equal(
    byHeading["Legacy Notes"]?.baselineExcerpt,
    "Deprecated migration instructions for v1."
  );
  assert.equal(byHeading["Legacy Notes"]?.liveExcerpt, undefined);
});

test("extractConfluencePageIdsFromText and extractLinkedConfluencePageIds deduplicate across renderedDescriptionHtml, remoteLinks, and /wiki/x/ short links", () => {
  const mixedText = [
    "Short link https://team.atlassian.net/wiki/x/AoB2CQ",
    "Direct https://team.atlassian.net/wiki/spaces/ENG/pages/44556677/Spec",
    "Duplicate https://team.atlassian.net/wiki/pages/viewpage.action?pageId=44556677",
    "Query https://team.atlassian.net/wiki/spaces/ENG/pages/edit-v2/88990011?focusedCommentId=12",
  ].join(" ");

  assert.deepEqual(extractConfluencePageIdsFromText(mixedText), ["44556677", "88990011"]);

  const issue: JiraIssueData = {
    key: "SG-22",
    id: "10022",
    summary: "Deduplicate Confluence URLs",
    statusName: "To Do",
    issueTypeName: "Story",
    projectKey: "SG",
    descriptionText:
      "Short link: https://team.atlassian.net/wiki/x/AoB2CQ and https://team.atlassian.net/wiki/spaces/ENG/pages/44556677/Spec",
    renderedDescriptionHtml:
      '<p><a href="https://team.atlassian.net/wiki/x/AoB2CQ">Short</a> <a href="https://team.atlassian.net/wiki/spaces/ENG/pages/44556677/Spec">Spec</a> <a href="https://team.atlassian.net/wiki/pages/viewpage.action?pageId=77665544">Legacy</a></p>',
    acceptanceCriteriaText: "Single canonical page list.",
    labels: [],
    remoteLinks: [
      {
        id: 1,
        globalId: "appId=conf&pageId=44556677",
        url: "https://team.atlassian.net/wiki/spaces/ENG/pages/44556677/Spec",
        title: "Spec",
      },
      {
        id: 2,
        url: "https://team.atlassian.net/wiki/x/AoB2CQ",
        title: "Short link",
      },
    ],
  };

  assert.deepEqual(extractLinkedConfluencePageIds(issue), ["44556677", "77665544"]);
});

test("readiness score clamps at 0 minimum when multiple drifted sections and blockers accumulate", () => {
  const v1 = makePage({
    version: 1,
    storageXml: [
      "<h1>S1</h1><p>One</p>",
      "<h2>S2</h2><p>Two</p>",
      "<h2>S3</h2><p>Three</p>",
      "<h2>S4</h2><p>Four</p>",
    ].join(""),
  });
  const baseline = createBaselineFromPage("SG-99", v1);
  const v2 = makePage({
    version: 2,
    storageXml: [
      "<h1>S1</h1><p>One changed</p>",
      "<h2>S2</h2><p>Two changed</p>",
      "<h2>S5</h2><p>Five added</p>",
    ].join(""),
  });

  const blockers: ReleaseBlockerRecord[] = [
    { id: "b1", issueKey: "SG-99", reason: "Blocker 1", flaggedAt: "2026-12-01T00:00:00Z", active: true },
    { id: "b2", issueKey: "SG-99", reason: "Blocker 2", flaggedAt: "2026-12-01T01:00:00Z", active: true },
    { id: "b3", issueKey: "SG-99", reason: "Blocker 3", flaggedAt: "2026-12-01T02:00:00Z", active: true },
  ];

  const result = evaluateSpecDrift({
    issueKey: "SG-99",
    livePage: v2,
    baseline,
    evidence: [],
    blockers,
  });

  assert.equal(result.readinessScore, 0);
  assert.equal(
    calculateReadinessScore({
      status: "DRIFTED",
      sectionDiffs: [],
      versionChanged: true,
      verifiedForLiveVersion: false,
      activeBlockerCount: 6,
    }),
    0
  );
});

test("evidence for older spec version does not verify live version while live version evidence yields 95", () => {
  const v2 = makePage({ version: 2 });
  const baseline = createBaselineFromPage("SG-30", v2);
  const v4 = makePage({
    version: 4,
    storageXml: v2.storageXml.replace("PKCE &amp; token rotation.", "PKCE S256 &amp; strict token rotation."),
  });

  const staleEvidence: ImplementationEvidence[] = [
    {
      id: "ev-old",
      issueKey: "SG-30",
      timestamp: "2026-12-01T10:00:00.000Z",
      client: "Cursor MCP",
      specVer: 3,
      note: "Verified older v3 only",
    },
  ];

  const unverified = evaluateSpecDrift({
    issueKey: "SG-30",
    livePage: v4,
    baseline,
    evidence: staleEvidence,
    blockers: [],
  });
  assert.equal(unverified.verifiedForLiveVersion, false);
  // 100 - 10 (version drift) - 15 (1 modified) = 75
  assert.equal(unverified.readinessScore, 75);

  const liveEvidence: ImplementationEvidence[] = [
    {
      id: "ev-live",
      issueKey: "SG-30",
      timestamp: "2026-12-02T10:00:00.000Z",
      client: "Cursor MCP",
      specVer: 4,
      note: "Verified v4",
    },
    ...staleEvidence,
  ];

  const verified = evaluateSpecDrift({
    issueKey: "SG-30",
    livePage: v4,
    baseline,
    evidence: liveEvidence,
    blockers: [],
  });
  assert.equal(verified.verifiedForLiveVersion, true);
  assert.equal(verified.readinessScore, 95);
});

test("parseConfluenceSections falls back to Document Body without headings and disambiguates duplicate headings", () => {
  const plain = parseConfluenceSections("<p>Single paragraph without headings.</p>");
  assert.equal(plain.length, 1);
  assert.equal(plain[0]?.heading, "Document Body");
  assert.equal(plain[0]?.id, "h1:document-body");

  const dupes = parseConfluenceSections(
    "<h2>Notes</h2><p>First</p><h2>Notes</h2><p>Second</p>"
  );
  assert.deepEqual(
    dupes.map((s) => ({ id: s.id, heading: s.heading })),
    [
      { id: "h2:notes", heading: "Notes" },
      { id: "h2:notes#2", heading: "Notes (2)" },
    ]
  );
});
