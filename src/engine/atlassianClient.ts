import api, { route, type APIResponse } from "@forge/api";
import type { ConfluencePageData, JiraIssueData, JiraRemoteLink } from "./types";

export interface AtlassianClient {
  getIssue(issueKey: string): Promise<JiraIssueData>;
  getConfluencePage(pageId: string): Promise<ConfluencePageData>;
  searchProjectIssues(projectKey: string, maxResults?: number): Promise<JiraIssueData[]>;
  searchIssuesByText(query: string, maxResults?: number): Promise<string[]>;
  addIssueComment(issueKey: string, title: string, lines: string[]): Promise<void>;
  createSubtask(
    projectKey: string,
    parentIssueKey: string,
    summary: string,
    descriptionLines: string[]
  ): Promise<{ key: string; id: string }>;
  addIssueLabel(issueKey: string, label: string): Promise<void>;
}

function summarizeErrorDetail(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return "No additional error details returned.";
  try {
    const parsed = JSON.parse(trimmed) as {
      message?: unknown;
      title?: unknown;
      errorMessages?: unknown;
      errors?: unknown;
    };
    const parts: string[] = [];
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      parts.push(parsed.message.trim());
    } else if (typeof parsed.title === "string" && parsed.title.trim()) {
      parts.push(parsed.title.trim());
    }
    if (Array.isArray(parsed.errorMessages)) {
      for (const msg of parsed.errorMessages) {
        if (typeof msg === "string" && msg.trim()) parts.push(msg.trim());
      }
    }
    if (parsed.errors && typeof parsed.errors === "object") {
      for (const [field, msg] of Object.entries(parsed.errors as Record<string, unknown>)) {
        if (typeof msg === "string" && msg.trim()) {
          parts.push(`${field}: ${msg.trim()}`);
        }
      }
    }
    if (parts.length > 0) {
      return parts.join("; ").slice(0, 260);
    }
  } catch {
    // Fall back to sanitized plain text
  }
  return trimmed.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 260);
}

/**
 * Translates Jira v3 and Confluence v2 HTTP errors into actionable messages
 * citing exact resource identifiers and required OAuth scopes.
 */
export async function buildAtlassianApiError(
  res: Pick<APIResponse, "status" | "text" | "headers">,
  opts: {
    product: "Jira" | "Confluence";
    operation: string;
    resourceLabel: string;
    requiredScopes: string[];
  }
): Promise<Error> {
  let rawText = "";
  try {
    rawText = await res.text();
  } catch {
    rawText = "";
  }
  const detail = summarizeErrorDetail(rawText);
  const scopesText = opts.requiredScopes.join(", ");

  switch (res.status) {
    case 401:
      return new Error(
        `${opts.product} authentication failed while ${opts.operation} for ${opts.resourceLabel}. Re-authorize ScopeGuard or reconnect your Atlassian OAuth 2.1 session (required scopes: ${scopesText}).`
      );
    case 403:
      return new Error(
        `${opts.product} permission denied while ${opts.operation} for ${opts.resourceLabel}. Confirm your Atlassian account has access to ${opts.resourceLabel} and OAuth scope(s) [${scopesText}] are granted.`
      );
    case 404:
      return new Error(
        `${opts.product} ${opts.resourceLabel} was not found or is not accessible while ${opts.operation}. Verify the ID/key exists and you have permission to view it.`
      );
    case 429: {
      const retryAfter = res.headers?.get?.("retry-after");
      const retryNote = retryAfter ? ` Retry after ${retryAfter} seconds.` : "";
      return new Error(
        `${opts.product} API rate limit exceeded while ${opts.operation} for ${opts.resourceLabel}.${retryNote} Please wait briefly and try again.`
      );
    }
    default:
      return new Error(
        `${opts.product} request failed while ${opts.operation} for ${opts.resourceLabel} (status ${res.status}): ${detail}`
      );
  }
}

/**
 * Recursively extracts plain text and inlineCard URLs from Atlassian Document Format (ADF).
 */
export function extractTextFromAdf(node: unknown): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) {
    return node.map(extractTextFromAdf).filter(Boolean).join(" ");
  }
  if (typeof node === "object") {
    const obj = node as Record<string, unknown>;
    const parts: string[] = [];
    if (typeof obj.text === "string") {
      parts.push(obj.text);
    }
    if (obj.attrs && typeof obj.attrs === "object") {
      const attrs = obj.attrs as Record<string, unknown>;
      if (typeof attrs.url === "string") parts.push(attrs.url);
      if (typeof attrs.href === "string") parts.push(attrs.href);
    }
    if (Array.isArray(obj.marks)) {
      for (const mark of obj.marks) {
        if (mark && typeof mark === "object") {
          const m = mark as Record<string, unknown>;
          if (m.attrs && typeof m.attrs === "object") {
            const attrs = m.attrs as Record<string, unknown>;
            if (typeof attrs.href === "string") parts.push(attrs.href);
          }
        }
      }
    }
    if (obj.content) {
      parts.push(extractTextFromAdf(obj.content));
    }
    return parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  }
  return "";
}

export function extractAcceptanceCriteria(descriptionText: string): string {
  if (!descriptionText) return "No acceptance criteria captured in issue description.";
  const match = descriptionText.match(
    /(?:acceptance criteria|ac|definition of done)[:\s-]+([\s\S]{10,800})/i
  );
  if (match && match[1]) {
    return match[1].trim();
  }
  return descriptionText.slice(0, 600);
}

function buildAdfComment(title: string, lines: string[]) {
  return {
    body: {
      type: "doc",
      version: 1,
      content: [
        {
          type: "heading",
          attrs: { level: 3 },
          content: [{ type: "text", text: title }],
        },
        ...lines.map((line) => ({
          type: "paragraph",
          content: [{ type: "text", text: line }],
        })),
      ],
    },
  };
}

function mapRawIssue(raw: Record<string, any>, remoteLinks: JiraRemoteLink[] = []): JiraIssueData {
  const fields = (raw.fields ?? {}) as Record<string, any>;
  const renderedFields = (raw.renderedFields ?? {}) as Record<string, any>;
  const descriptionText = extractTextFromAdf(fields.description);

  return {
    key: String(raw.key ?? ""),
    id: String(raw.id ?? ""),
    summary: String(fields.summary ?? ""),
    statusName: String(fields.status?.name ?? "Unknown"),
    issueTypeName: String(fields.issuetype?.name ?? "Task"),
    projectKey: String(fields.project?.key ?? ""),
    descriptionText,
    renderedDescriptionHtml:
      typeof renderedFields.description === "string" ? renderedFields.description : undefined,
    acceptanceCriteriaText: extractAcceptanceCriteria(descriptionText),
    labels: Array.isArray(fields.labels) ? fields.labels.map(String) : [],
    remoteLinks,
  };
}

export class ForgeAtlassianClient implements AtlassianClient {
  async getIssue(issueKey: string): Promise<JiraIssueData> {
    const cleanKey = issueKey.trim().toUpperCase();
    const issueRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${cleanKey}?expand=renderedFields`, {
        headers: { Accept: "application/json" },
      });

    if (!issueRes.ok) {
      throw await buildAtlassianApiError(issueRes, {
        product: "Jira",
        operation: "fetching issue details",
        resourceLabel: `issue ${cleanKey}`,
        requiredScopes: ["read:jira-work"],
      });
    }

    const rawIssue = (await issueRes.json()) as Record<string, any>;

    let remoteLinks: JiraRemoteLink[] = [];
    const linkRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/issue/${cleanKey}/remotelink`, {
        headers: { Accept: "application/json" },
      });

    if (linkRes.ok) {
      const rawLinks = (await linkRes.json()) as Array<Record<string, any>>;
      if (Array.isArray(rawLinks)) {
        remoteLinks = rawLinks
          .map((item) => ({
            id: typeof item.id === "number" ? item.id : undefined,
            globalId: typeof item.globalId === "string" ? item.globalId : undefined,
            url: String(item.object?.url ?? ""),
            title: typeof item.object?.title === "string" ? item.object.title : undefined,
            applicationType:
              typeof item.application?.type === "string" ? item.application.type : undefined,
          }))
          .filter((l) => Boolean(l.url));
      }
    }

    return mapRawIssue(rawIssue, remoteLinks);
  }

  async getConfluencePage(pageId: string): Promise<ConfluencePageData> {
    const cleanId = pageId.trim();
    const res = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/pages/${cleanId}?body-format=storage`, {
        headers: { Accept: "application/json" },
      });

    if (!res.ok) {
      throw await buildAtlassianApiError(res, {
        product: "Confluence",
        operation: "fetching specification page",
        resourceLabel: `page ${cleanId}`,
        requiredScopes: ["read:page:confluence", "read:confluence-content.all"],
      });
    }

    const raw = (await res.json()) as Record<string, any>;
    const base = typeof raw._links?.base === "string" ? raw._links.base : "";
    const webui =
      typeof raw._links?.webui === "string"
        ? raw._links.webui
        : `/wiki/pages/viewpage.action?pageId=${cleanId}`;
    const webUrl = base && webui.startsWith("/") ? `${base}${webui}` : webui;

    return {
      pageId: String(raw.id ?? cleanId),
      title: String(raw.title ?? `Confluence Page ${cleanId}`),
      version: Number(raw.version?.number ?? 1),
      webUrl,
      storageXml: String(raw.body?.storage?.value ?? ""),
      lastUpdated: typeof raw.version?.createdAt === "string" ? raw.version.createdAt : undefined,
    };
  }

  async searchProjectIssues(projectKey: string, maxResults = 25): Promise<JiraIssueData[]> {
    const cleanProject = projectKey.trim().toUpperCase();
    const jql = `project = "${cleanProject}" AND issuetype not in subTaskIssueTypes() ORDER BY updated DESC`;
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jql,
        maxResults,
        fields: ["summary", "status", "issuetype", "project", "description", "labels"],
      }),
    });

    if (!res.ok) {
      throw await buildAtlassianApiError(res, {
        product: "Jira",
        operation: "searching project issues",
        resourceLabel: `project ${cleanProject}`,
        requiredScopes: ["read:jira-work"],
      });
    }

    const data = (await res.json()) as { issues?: Array<Record<string, any>> };
    const rawIssues = Array.isArray(data.issues) ? data.issues : [];

    const hydrated: JiraIssueData[] = [];
    for (const raw of rawIssues) {
      const key = String(raw.key ?? "");
      if (!key) continue;
      let remoteLinks: JiraRemoteLink[] = [];
      try {
        const linkRes = await api
          .asUser()
          .requestJira(route`/rest/api/3/issue/${key}/remotelink`, {
            headers: { Accept: "application/json" },
          });
        if (linkRes.ok) {
          const rawLinks = (await linkRes.json()) as Array<Record<string, any>>;
          if (Array.isArray(rawLinks)) {
            remoteLinks = rawLinks
              .map((item) => ({
                id: typeof item.id === "number" ? item.id : undefined,
                globalId: typeof item.globalId === "string" ? item.globalId : undefined,
                url: String(item.object?.url ?? ""),
                title: typeof item.object?.title === "string" ? item.object.title : undefined,
              }))
              .filter((l) => Boolean(l.url));
          }
        }
      } catch {
        // Non-fatal: continue scanning remaining issues
      }
      hydrated.push(mapRawIssue(raw, remoteLinks));
    }

    return hydrated;
  }

  async searchIssuesByText(query: string, maxResults = 15): Promise<string[]> {
    const sanitized = query.replace(/["\\]/g, "").trim();
    if (!sanitized) return [];
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jql: `text ~ "${sanitized}" ORDER BY updated DESC`,
        maxResults,
        fields: ["summary"],
      }),
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403 || res.status === 429) {
        throw await buildAtlassianApiError(res, {
          product: "Jira",
          operation: "searching linked issues by page reference",
          resourceLabel: `Confluence page ${sanitized}`,
          requiredScopes: ["read:jira-work"],
        });
      }
      return [];
    }
    const data = (await res.json()) as { issues?: Array<{ key?: string }> };
    return (data.issues ?? []).map((i) => String(i.key ?? "")).filter(Boolean);
  }

  async addIssueComment(issueKey: string, title: string, lines: string[]): Promise<void> {
    const cleanKey = issueKey.trim().toUpperCase();
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${cleanKey}/comment`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildAdfComment(title, lines)),
    });

    if (!res.ok) {
      throw await buildAtlassianApiError(res, {
        product: "Jira",
        operation: "posting audit comment",
        resourceLabel: `issue ${cleanKey}`,
        requiredScopes: ["write:jira-work"],
      });
    }
  }

  async createSubtask(
    projectKey: string,
    parentIssueKey: string,
    summary: string,
    descriptionLines: string[]
  ): Promise<{ key: string; id: string }> {
    const cleanProject = projectKey.trim().toUpperCase();
    const cleanParent = parentIssueKey.trim().toUpperCase();

    let subtaskIssueTypeId: string | undefined;
    const metaRes = await api
      .asUser()
      .requestJira(route`/rest/api/3/project/${cleanProject}`, {
        headers: { Accept: "application/json" },
      });

    if (metaRes.ok) {
      const proj = (await metaRes.json()) as {
        issueTypes?: Array<{ id?: string; name?: string; subtask?: boolean }>;
      };
      const subtaskType = proj.issueTypes?.find((t) => t.subtask === true);
      if (subtaskType?.id) {
        subtaskIssueTypeId = subtaskType.id;
      }
    }

    const issuetypeField = subtaskIssueTypeId
      ? { id: subtaskIssueTypeId }
      : { name: "Sub-task" };

    const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        fields: {
          project: { key: cleanProject },
          parent: { key: cleanParent },
          summary: summary.slice(0, 240),
          issuetype: issuetypeField,
          description: buildAdfComment("ScopeGuard Spec Delta", descriptionLines).body,
        },
      }),
    });

    if (!res.ok) {
      throw await buildAtlassianApiError(res, {
        product: "Jira",
        operation: "creating follow-up sub-task",
        resourceLabel: `parent issue ${cleanParent} (project ${cleanProject})`,
        requiredScopes: ["write:jira-work"],
      });
    }

    const created = (await res.json()) as { key?: string; id?: string };
    return {
      key: String(created.key ?? ""),
      id: String(created.id ?? ""),
    };
  }

  async addIssueLabel(issueKey: string, label: string): Promise<void> {
    const cleanKey = issueKey.trim().toUpperCase();
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${cleanKey}`, {
      method: "PUT",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        update: {
          labels: [{ add: label }],
        },
      }),
    });

    if (!res.ok) {
      throw await buildAtlassianApiError(res, {
        product: "Jira",
        operation: `adding label "${label}"`,
        resourceLabel: `issue ${cleanKey}`,
        requiredScopes: ["write:jira-work"],
      });
    }
  }
}
