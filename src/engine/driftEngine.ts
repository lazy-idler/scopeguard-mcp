import { createHash } from "node:crypto";
import type {
  ConfluencePageData,
  DriftCheckResult,
  DriftStatus,
  ImplementationEvidence,
  JiraIssueData,
  ReleaseBlockerRecord,
  SectionDiff,
  SpecBaseline,
  SpecSection,
} from "./types";

const HTML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&ndash;": "-",
  "&mdash;": "-",
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(amp|lt|gt|quot|apos|nbsp|ndash|mdash|#39);/gi, (match) => {
      return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

export function normalizeStorageText(rawHtmlOrXml: string): string {
  const withBlockSpacing = rawHtmlOrXml
    .replace(/<\/(p|div|li|tr|td|th|h[1-6]|ac:rich-text-body|blockquote|pre)>/gi, " ")
    .replace(/<(br|hr)\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "");
  return decodeHtmlEntities(withBlockSpacing).replace(/\s+/g, " ").trim();
}

/**
 * Cleanly trims section text to ~220 characters on word boundaries when possible.
 */
export function trimExcerpt(text: string, maxLength = 220): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= maxLength) return normalized;
  if (maxLength <= 3) return normalized.slice(0, maxLength);
  const sliced = normalized.slice(0, maxLength - 3).trimEnd();
  const lastSpace = sliced.lastIndexOf(" ");
  const base = lastSpace > maxLength * 0.6 ? sliced.slice(0, lastSpace) : sliced;
  return `${base}...`;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makeSectionId(level: number, heading: string, duplicateIndex: number): string {
  const slug =
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "section";
  return duplicateIndex > 1 ? `h${level}:${slug}#${duplicateIndex}` : `h${level}:${slug}`;
}

/**
 * Parses Confluence storage XHTML into deterministic heading sections (h1-h3).
 * Falls back to a single Document Body section when no h1-h3 tags exist.
 */
export function parseConfluenceSections(storageXml: string): SpecSection[] {
  if (!storageXml || !storageXml.trim()) {
    return [];
  }

  const headingRegex = /<h([1-3])(?:\s+[^>]*)?>([\s\S]*?)<\/h\1>/gi;
  const matches: Array<{ level: 1 | 2 | 3; rawHeading: string; start: number; end: number }> = [];

  let m: RegExpExecArray | null;
  while ((m = headingRegex.exec(storageXml)) !== null) {
    const level = Number.parseInt(m[1] ?? "1", 10) as 1 | 2 | 3;
    matches.push({
      level,
      rawHeading: m[2] ?? "",
      start: m.index,
      end: headingRegex.lastIndex,
    });
  }

  if (matches.length === 0) {
    const bodyText = normalizeStorageText(storageXml);
    if (!bodyText) {
      return [];
    }
    return [
      {
        id: "h1:document-body",
        level: 1,
        heading: "Document Body",
        content: bodyText,
        hash: sha256Hex(`1:Document Body\n${bodyText}`),
        excerpt: trimExcerpt(bodyText, 220),
      },
    ];
  }

  const sections: SpecSection[] = [];
  const seenKeys = new Map<string, number>();

  const preamble = normalizeStorageText(storageXml.slice(0, matches[0]!.start));
  if (preamble) {
    const heading = "Overview";
    seenKeys.set(`1:${heading.toLowerCase()}`, 1);
    sections.push({
      id: "h1:overview",
      level: 1,
      heading,
      content: preamble,
      hash: sha256Hex(`1:${heading}\n${preamble}`),
      excerpt: trimExcerpt(preamble, 220),
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i]!;
    const nextStart = i + 1 < matches.length ? matches[i + 1]!.start : storageXml.length;
    const headingText = normalizeStorageText(current.rawHeading) || `Section ${i + 1}`;
    const bodyText = normalizeStorageText(storageXml.slice(current.end, nextStart));

    const dedupeKey = `${current.level}:${headingText.toLowerCase()}`;
    const count = (seenKeys.get(dedupeKey) ?? 0) + 1;
    seenKeys.set(dedupeKey, count);

    const displayHeading = count > 1 ? `${headingText} (${count})` : headingText;
    const id = makeSectionId(current.level, headingText, count);

    sections.push({
      id,
      level: current.level,
      heading: displayHeading,
      content: bodyText,
      hash: sha256Hex(`${current.level}:${displayHeading}\n${bodyText}`),
      excerpt: trimExcerpt(bodyText, 220),
    });
  }

  return sections;
}

export function buildSectionHashMap(sections: SpecSection[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const section of sections) {
    map[section.heading] = section.hash;
  }
  return map;
}

export function createBaselineFromPage(
  issueKey: string,
  page: ConfluencePageData,
  capturedAt = new Date().toISOString(),
  capturedBy?: string
): SpecBaseline {
  const sections = parseConfluenceSections(page.storageXml).map((section) => ({
    ...section,
    excerpt: section.excerpt ?? trimExcerpt(section.content, 220),
  }));
  return {
    issueKey,
    pageId: page.pageId,
    pageTitle: page.title,
    pageUrl: page.webUrl,
    specVersion: page.version,
    sectionHashes: buildSectionHashMap(sections),
    sections,
    capturedAt,
    capturedBy,
  };
}

export function diffBaselineSections(
  baseline: SpecBaseline,
  liveSections: SpecSection[]
): SectionDiff[] {
  const diffs: SectionDiff[] = [];
  const baselineMeta = new Map<string, SpecSection>();
  for (const sec of baseline.sections ?? []) {
    baselineMeta.set(sec.heading, sec);
  }

  const liveByHeading = new Map<string, SpecSection>();
  for (const live of liveSections) {
    liveByHeading.set(live.heading, live);
    const baseHash = baseline.sectionHashes[live.heading];
    const liveExcerpt = trimExcerpt(live.excerpt ?? live.content, 220);

    if (!baseHash) {
      diffs.push({
        heading: live.heading,
        level: live.level,
        status: "ADDED",
        liveHash: live.hash,
        excerpt: liveExcerpt,
        liveExcerpt,
      });
    } else if (baseHash === live.hash) {
      diffs.push({
        heading: live.heading,
        level: live.level,
        status: "UNCHANGED",
        baselineHash: baseHash,
        liveHash: live.hash,
        excerpt: trimExcerpt(live.content, 160),
      });
    } else {
      const prev = baselineMeta.get(live.heading);
      const baselineExcerpt = trimExcerpt(prev?.excerpt ?? prev?.content ?? "", 220);
      diffs.push({
        heading: live.heading,
        level: live.level,
        status: "MODIFIED",
        baselineHash: baseHash,
        liveHash: live.hash,
        excerpt: liveExcerpt,
        baselineExcerpt: baselineExcerpt || undefined,
        liveExcerpt,
      });
    }
  }

  for (const [heading, baseHash] of Object.entries(baseline.sectionHashes)) {
    if (!liveByHeading.has(heading)) {
      const prev = baselineMeta.get(heading);
      const prevRaw = prev?.excerpt ?? prev?.content ?? "";
      const baselineExcerpt = trimExcerpt(prevRaw, 220);
      diffs.push({
        heading,
        level: prev?.level ?? 2,
        status: "REMOVED",
        baselineHash: baseHash,
        excerpt: baselineExcerpt
          ? `Previously: ${trimExcerpt(prevRaw, 180)}`
          : "Section removed from spec.",
        baselineExcerpt: baselineExcerpt || undefined,
      });
    }
  }

  return diffs;
}

export function calculateReadinessScore(params: {
  status: DriftStatus;
  sectionDiffs: SectionDiff[];
  versionChanged: boolean;
  verifiedForLiveVersion: boolean;
  activeBlockerCount: number;
}): number {
  const { status, sectionDiffs, versionChanged, verifiedForLiveVersion, activeBlockerCount } = params;

  let score = 100;

  if (status === "NO_LINKED_SPEC") {
    score = 50;
  } else if (status === "UNBASELINED") {
    score = 70;
  } else if (status === "DRIFTED") {
    if (verifiedForLiveVersion) {
      score = 95;
    } else {
      let modified = 0;
      let removed = 0;
      let added = 0;
      for (const d of sectionDiffs) {
        if (d.status === "MODIFIED") modified++;
        else if (d.status === "REMOVED") removed++;
        else if (d.status === "ADDED") added++;
      }

      if (modified + removed + added > 0) {
        score -= 10; // unacknowledged version drift
        score -= modified * 15;
        score -= removed * 20;
        score -= added * 10;
      } else if (versionChanged) {
        score -= 5;
      }
    }
  }

  if (activeBlockerCount > 0) {
    score -= activeBlockerCount * 25;
  }

  return Math.max(0, Math.min(100, score));
}

export function evaluateSpecDrift(params: {
  issueKey: string;
  livePage: ConfluencePageData | null;
  baseline: SpecBaseline | null;
  evidence: ImplementationEvidence[];
  blockers: ReleaseBlockerRecord[];
  checkedAt?: string;
}): DriftCheckResult {
  const { issueKey, livePage, baseline, evidence, blockers } = params;
  const checkedAt = params.checkedAt ?? new Date().toISOString();
  const activeBlockers = blockers.filter((b) => b.active);
  const latestEvidence = evidence[0];

  if (!livePage) {
    const score = calculateReadinessScore({
      status: "NO_LINKED_SPEC",
      sectionDiffs: [],
      versionChanged: false,
      verifiedForLiveVersion: false,
      activeBlockerCount: activeBlockers.length,
    });
    return {
      issueKey,
      status: "NO_LINKED_SPEC",
      verifiedForLiveVersion: false,
      readinessScore: score,
      sectionDiffs: [],
      driftedSectionsCount: 0,
      activeBlockers,
      evidenceCount: evidence.length,
      latestEvidence,
      checkedAt,
      summary: "No linked Confluence specification page found on this Jira issue.",
    };
  }

  const liveSections = parseConfluenceSections(livePage.storageXml);

  if (!baseline || baseline.pageId !== livePage.pageId) {
    const score = calculateReadinessScore({
      status: "UNBASELINED",
      sectionDiffs: [],
      versionChanged: false,
      verifiedForLiveVersion: false,
      activeBlockerCount: activeBlockers.length,
    });
    return {
      issueKey,
      status: "UNBASELINED",
      verifiedForLiveVersion: false,
      readinessScore: score,
      pageId: livePage.pageId,
      pageTitle: livePage.title,
      pageUrl: livePage.webUrl,
      liveVersion: livePage.version,
      sectionDiffs: liveSections.map((s) => {
        const liveExcerpt = trimExcerpt(s.excerpt ?? s.content, 220);
        return {
          heading: s.heading,
          level: s.level,
          status: "ADDED",
          liveHash: s.hash,
          excerpt: trimExcerpt(s.content, 180),
          liveExcerpt,
        };
      }),
      driftedSectionsCount: 0,
      activeBlockers,
      evidenceCount: evidence.length,
      latestEvidence,
      checkedAt,
      summary: `Linked Confluence page "${livePage.title}" (v${livePage.version}) has no locked ScopeGuard baseline yet.`,
    };
  }

  const sectionDiffs = diffBaselineSections(baseline, liveSections);
  const driftedSectionsCount = sectionDiffs.filter((d) => d.status !== "UNCHANGED").length;
  const versionChanged = livePage.version !== baseline.specVersion;
  const status: DriftStatus =
    !versionChanged && driftedSectionsCount === 0 ? "ALIGNED" : "DRIFTED";

  const verifiedForLiveVersion =
    status === "ALIGNED" ||
    evidence.some((e) => e.specVer !== null && e.specVer === livePage.version);

  const readinessScore = calculateReadinessScore({
    status,
    sectionDiffs,
    versionChanged,
    verifiedForLiveVersion,
    activeBlockerCount: activeBlockers.length,
  });

  let summary: string;
  if (status === "ALIGNED") {
    summary = `Spec "${livePage.title}" is aligned at v${livePage.version} (${readinessScore}/100).`;
  } else if (verifiedForLiveVersion) {
    summary = `Spec "${livePage.title}" moved from v${baseline.specVersion} to v${livePage.version}; implementation evidence is logged (${readinessScore}/100). Lock baseline to reset to 100/100.`;
  } else {
    summary = `Spec drift detected on "${livePage.title}": baseline v${baseline.specVersion} vs live v${livePage.version} (${driftedSectionsCount} changed sections).`;
  }

  if (activeBlockers.length > 0) {
    summary += ` ${activeBlockers.length} active release blocker(s).`;
  }

  return {
    issueKey,
    status,
    verifiedForLiveVersion,
    readinessScore,
    pageId: livePage.pageId,
    pageTitle: livePage.title,
    pageUrl: livePage.webUrl,
    baselineVersion: baseline.specVersion,
    liveVersion: livePage.version,
    sectionDiffs,
    driftedSectionsCount,
    activeBlockers,
    evidenceCount: evidence.length,
    latestEvidence,
    checkedAt,
    summary,
  };
}

/**
 * Extracts Confluence page IDs from URLs and remote link globalIds.
 */
export function extractConfluencePageIdsFromText(text: string): string[] {
  if (!text) return [];
  const ids: string[] = [];
  const seen = new Set<string>();

  const add = (id: string | undefined) => {
    if (id && /^\d+$/.test(id) && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  const patterns = [
    /\/wiki\/spaces\/[^/\s"'<>]+\/pages\/(?:edit-v2\/)?(\d+)/gi,
    /\/wiki\/pages\/viewpage\.action\?[^#\s"'<>]*pageId=(\d+)/gi,
    /[?&]pageId=(\d+)/gi,
    /\/pages\/(\d+)(?:[/?#"'<\s]|$)/gi,
  ];

  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      add(match[1]);
    }
  }

  return ids;
}

export function extractLinkedConfluencePageIds(issue: JiraIssueData): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();

  const addAll = (candidates: string[]) => {
    for (const id of candidates) {
      if (!seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  };

  for (const link of issue.remoteLinks) {
    addAll(extractConfluencePageIdsFromText(link.url));
    if (link.globalId) {
      addAll(extractConfluencePageIdsFromText(link.globalId));
    }
  }

  addAll(extractConfluencePageIdsFromText(issue.descriptionText));
  if (issue.renderedDescriptionHtml) {
    addAll(extractConfluencePageIdsFromText(issue.renderedDescriptionHtml));
  }

  return ids;
}
