import { ForgeAtlassianClient } from "./engine/atlassianClient";
import { ScopeGuardService } from "./engine/service";
import { ScopeGuardStorage } from "./engine/storage";

export interface ActionRequestPayload {
  issueKey?: string;
  projectKey?: string;
  deltaSummary?: string;
  evidenceNote?: string;
  specVersion?: number;
  commitSha?: string;
  testsPassed?: number;
  testsFailed?: number;
  reason?: string;
  actionKey?: string;
  context?: {
    moduleKey?: string;
    accountId?: string;
    extension?: {
      moduleKey?: string;
    };
  };
  [key: string]: unknown;
}

export interface ActionRuntimeContext {
  moduleKey?: string;
  accountId?: string;
  extension?: {
    moduleKey?: string;
  };
  [key: string]: unknown;
}

function createDefaultService(): ScopeGuardService {
  return new ScopeGuardService(new ForgeAtlassianClient(), new ScopeGuardStorage());
}

function resolveActionKey(
  payload: ActionRequestPayload,
  context?: ActionRuntimeContext
): string {
  return (
    context?.moduleKey ??
    context?.extension?.moduleKey ??
    payload.context?.moduleKey ??
    payload.context?.extension?.moduleKey ??
    payload.actionKey ??
    ""
  );
}

function requireUpperKey(value: unknown, field: string, example: string): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) {
    throw new Error(`Missing required input: ${field} (e.g. ${example}).`);
  }
  return key.toUpperCase();
}

function requireIssueKey(payload: ActionRequestPayload): string {
  return requireUpperKey(payload.issueKey, "issueKey", "SG-14");
}

function requireProjectKey(payload: ActionRequestPayload): string {
  return requireUpperKey(payload.projectKey, "projectKey", "SG");
}

function parseOptionalInt(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return undefined;
}

export function createActionRouter(service: ScopeGuardService = createDefaultService()) {
  return async function routeAction(
    payload: ActionRequestPayload,
    context?: ActionRuntimeContext
  ): Promise<unknown> {
    const actionKey = resolveActionKey(payload, context);
    const actor = context?.accountId ?? payload.context?.accountId;

    switch (actionKey) {
      case "check-spec-drift": {
        const issueKey = requireIssueKey(payload);
        return service.checkSpecDrift(issueKey);
      }

      case "verify-contract-gate": {
        const issueKey = requireIssueKey(payload);
        return service.verifyContractGate(issueKey);
      }

      case "sync-adr-to-subtasks": {
        const issueKey = requireIssueKey(payload);
        const deltaSummary =
          typeof payload.deltaSummary === "string" ? payload.deltaSummary.trim() : "";
        if (!deltaSummary) {
          throw new Error("Missing required input: deltaSummary.");
        }
        return service.syncAdrToSubtasks(issueKey, deltaSummary, actor);
      }

      case "log-impl-evidence": {
        const issueKey = requireIssueKey(payload);
        const evidenceNote =
          typeof payload.evidenceNote === "string" ? payload.evidenceNote.trim() : "";
        if (!evidenceNote) {
          throw new Error("Missing required input: evidenceNote.");
        }
        const specVersion = parseOptionalInt(payload.specVersion);
        const commitSha =
          typeof payload.commitSha === "string" && payload.commitSha.trim()
            ? payload.commitSha.trim()
            : undefined;
        const testsPassed = parseOptionalInt(payload.testsPassed);
        const testsFailed = parseOptionalInt(payload.testsFailed);
        return service.logImplEvidence({
          issueKey,
          evidenceNote,
          specVersion,
          commitSha,
          testsPassed,
          testsFailed,
          actor,
        });
      }

      case "flag-release-blocker": {
        const issueKey = requireIssueKey(payload);
        const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
        if (!reason) {
          throw new Error("Missing required input: reason.");
        }
        return service.flagReleaseBlocker({
          issueKey,
          reason,
          actor,
        });
      }

      case "scan-sprint-readiness": {
        const projectKey = requireProjectKey(payload);
        return service.scanProjectReadiness(projectKey);
      }

      default:
        throw new Error(
          `Unknown ScopeGuard action "${actionKey}". Expected one of: check-spec-drift, verify-contract-gate, sync-adr-to-subtasks, log-impl-evidence, flag-release-blocker, scan-sprint-readiness.`
        );
    }
  };
}

export const routeAction = createActionRouter();
