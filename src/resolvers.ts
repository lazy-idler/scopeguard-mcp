import Resolver from "@forge/resolver";
import { ForgeAtlassianClient } from "./engine/atlassianClient";
import { ScopeGuardService } from "./engine/service";
import { ScopeGuardStorage } from "./engine/storage";

function extractIssueKey(payload: Record<string, any> | undefined, context: Record<string, any>): string {
  const fromPayload = typeof payload?.issueKey === "string" ? payload.issueKey.trim() : "";
  const fromContext =
    typeof context?.extension?.issue?.key === "string"
      ? context.extension.issue.key.trim()
      : "";
  const resolved = (fromPayload || fromContext).toUpperCase();
  if (!resolved) {
    throw new Error("Unable to determine Jira issueKey from UI context.");
  }
  return resolved;
}

function extractProjectKey(payload: Record<string, any> | undefined, context: Record<string, any>): string {
  const fromPayload = typeof payload?.projectKey === "string" ? payload.projectKey.trim() : "";
  const fromContext =
    typeof context?.extension?.project?.key === "string"
      ? context.extension.project.key.trim()
      : "";
  const resolved = (fromPayload || fromContext).toUpperCase();
  if (!resolved) {
    throw new Error("Unable to determine Jira projectKey from UI context.");
  }
  return resolved;
}

function extractConfluencePageId(
  payload: Record<string, any> | undefined,
  context: Record<string, any>
): string {
  const fromPayload = typeof payload?.pageId === "string" ? payload.pageId.trim() : "";
  const fromContext =
    context?.extension?.content?.id !== undefined
      ? String(context.extension.content.id).trim()
      : "";
  const resolved = fromPayload || fromContext;
  if (!resolved) {
    throw new Error("Unable to determine Confluence pageId from UI context.");
  }
  return resolved;
}

export function createResolverHandler(
  service: ScopeGuardService = new ScopeGuardService(
    new ForgeAtlassianClient(),
    new ScopeGuardStorage()
  )
) {
  const resolver = new Resolver();

  resolver.define("loadIssueDrift", async ({ payload, context }) => {
    const issueKey = extractIssueKey(payload as Record<string, any>, context);
    return service.loadIssuePanelState(issueKey);
  });

  resolver.define("lockSpecBaseline", async ({ payload, context }) => {
    const issueKey = extractIssueKey(payload as Record<string, any>, context);
    const actor = typeof context?.accountId === "string" ? context.accountId : undefined;
    return service.lockSpecBaseline(issueKey, actor);
  });

  resolver.define("resolveIssueBlockers", async ({ payload, context }) => {
    const issueKey = extractIssueKey(payload as Record<string, any>, context);
    return service.resolveBlockers(issueKey);
  });

  resolver.define("runDemoPreview", async ({ payload, context }) => {
    const issueKey = extractIssueKey(payload as Record<string, any>, context);
    const rawScenario = (payload as Record<string, any> | undefined)?.scenario;
    const scenario = rawScenario === "verified" ? "verified" : "drift";
    return service.runDemoPreview(issueKey, scenario);
  });

  resolver.define("clearDemoPreview", async ({ payload, context }) => {
    const issueKey = extractIssueKey(payload as Record<string, any>, context);
    return service.clearDemoPreview(issueKey);
  });

  resolver.define("scanSprintReadiness", async ({ payload, context }) => {
    const projectKey = extractProjectKey(payload as Record<string, any>, context);
    return service.scanProjectReadiness(projectKey);
  });

  resolver.define("loadConfluenceLinkedJira", async ({ payload, context }) => {
    const pageId = extractConfluencePageId(payload as Record<string, any>, context);
    return service.loadConfluenceLinkedJiraStatus(pageId);
  });

  return resolver.getDefinitions();
}

export const handler = createResolverHandler();
