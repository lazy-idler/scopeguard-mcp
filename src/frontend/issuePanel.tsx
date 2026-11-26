import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@forge/bridge";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  Code,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Link,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
  xcss,
} from "@forge/react";
import type { IssuePanelState } from "../engine/service";
import type { DriftStatus, SectionDiffStatus } from "../engine/types";

const evidenceCardStyles = xcss({
  backgroundColor: "elevation.surface.raised",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.small",
});

function driftAppearance(
  status: DriftStatus,
  verified: boolean
): "success" | "removed" | "inprogress" | "moved" | "default" {
  if (status === "ALIGNED") return "success";
  if (status === "DRIFTED") return verified ? "inprogress" : "removed";
  if (status === "UNBASELINED") return "moved";
  return "default";
}

function driftLabel(status: DriftStatus, verified: boolean): string {
  if (status === "ALIGNED") return "ALIGNED";
  if (status === "DRIFTED") return verified ? "DRIFT VERIFIED" : "SPEC DRIFT DETECTED";
  if (status === "UNBASELINED") return "BASELINE NOT LOCKED";
  return "NO LINKED SPEC";
}

function diffAppearance(
  status: SectionDiffStatus
): "success" | "removed" | "inprogress" | "new" | "default" {
  switch (status) {
    case "ADDED":
      return "new";
    case "MODIFIED":
      return "inprogress";
    case "REMOVED":
      return "removed";
    default:
      return "success";
  }
}

function truncateExcerpt(text?: string, maxLength = 120): string {
  if (!text) return "-";
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "-";
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 3)}...`;
}

const IssuePanelApp = () => {
  const context = useProductContext();
  const issueKey = (context?.extension?.issue as { key?: string } | undefined)?.key;

  const [state, setState] = useState<IssuePanelState | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [mutating, setMutating] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    if (!issueKey) return;
    setLoading(true);
    setError(null);
    try {
      const data = await invoke<IssuePanelState>("loadIssueDrift", { issueKey });
      setState(data as IssuePanelState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load ScopeGuard status.");
    } finally {
      setLoading(false);
    }
  }, [issueKey]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const handleLockBaseline = async () => {
    if (!issueKey || state?.isDemo) return;
    setMutating(true);
    setError(null);
    try {
      const updated = await invoke<IssuePanelState>("lockSpecBaseline", { issueKey });
      setState(updated as IssuePanelState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to lock baseline.");
    } finally {
      setMutating(false);
    }
  };

  const handleResolveBlockers = async () => {
    if (!issueKey || state?.isDemo) return;
    setMutating(true);
    setError(null);
    try {
      const updated = await invoke<IssuePanelState>("resolveIssueBlockers", { issueKey });
      setState(updated as IssuePanelState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to resolve blockers.");
    } finally {
      setMutating(false);
    }
  };

  const handleRunDemoPreview = async (scenario: "drift" | "verified") => {
    if (!issueKey) return;
    setMutating(true);
    setError(null);
    try {
      const updated = await invoke<IssuePanelState>("runDemoPreview", { issueKey, scenario });
      setState(updated as IssuePanelState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load isolated demo preview.");
    } finally {
      setMutating(false);
    }
  };

  const handleClearDemoPreview = async () => {
    if (!issueKey) return;
    setMutating(true);
    setError(null);
    try {
      const updated = await invoke<IssuePanelState>("clearDemoPreview", { issueKey });
      setState(updated as IssuePanelState);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to clear demo preview.");
    } finally {
      setMutating(false);
    }
  };

  if (loading && !state) {
    return (
      <Box padding="space.200">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text>Evaluating Confluence spec contract...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="error" title="ScopeGuard Error">
          <Text>{error}</Text>
        </SectionMessage>
        <Button onClick={() => void loadState()}>Retry</Button>
      </Stack>
    );
  }

  if (!state) {
    return (
      <EmptyState
        header="Issue context unavailable"
        description="Open this panel inside a Jira issue view to inspect Confluence contract drift."
      />
    );
  }

  const { drift, evidence } = state;
  const isDemoMode = Boolean(state.isDemo);

  if (drift.status === "NO_LINKED_SPEC") {
    return (
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center">
          <Lozenge appearance="default">NO LINKED SPEC</Lozenge>
          <Badge appearance="default">{drift.readinessScore}</Badge>
        </Inline>
        <EmptyState
          header="No linked Confluence specification"
          description="Link a Confluence PRD or ADR page to this Jira issue (via Web Link or issue description URL), or launch an isolated Quick Demo Preview to inspect Before/After section diffs and IDE verification."
          isLoading={mutating}
          primaryAction={
            <Button
              appearance="primary"
              isDisabled={mutating}
              onClick={() => void handleRunDemoPreview("drift")}
            >
              Run Quick Demo Preview
            </Button>
          }
          secondaryAction={
            <Button isDisabled={mutating || loading} onClick={() => void loadState()}>
              Refresh Check
            </Button>
          }
        />
      </Stack>
    );
  }

  const diffRows = drift.sectionDiffs.map((diff, idx) => {
    const beforeText =
      diff.status === "MODIFIED" || diff.status === "REMOVED"
        ? truncateExcerpt(diff.baselineExcerpt, 120)
        : "-";
    const afterText =
      diff.status === "ADDED" || diff.status === "MODIFIED" || diff.status === "UNCHANGED"
        ? truncateExcerpt(diff.liveExcerpt ?? diff.excerpt, 120)
        : "-";

    return {
      key: `diff-${idx}-${diff.heading}`,
      cells: [
        { key: "heading", content: <Text weight="medium">{diff.heading}</Text> },
        {
          key: "status",
          content: <Lozenge appearance={diffAppearance(diff.status)}>{diff.status}</Lozenge>,
        },
        {
          key: "before",
          content: <Text>{beforeText}</Text>,
        },
        {
          key: "after",
          content: <Text>{afterText}</Text>,
        },
      ],
    };
  });

  return (
    <Stack space="space.200">
      {isDemoMode && (
        <SectionMessage appearance="information" title="Isolated Demo Preview Active">
          <Stack space="space.100">
            <Text>
              This preview runs on isolated demo storage only. Zero real project baselines,
              blockers, or Jira comments were modified.
            </Text>
            <ButtonGroup>
              <Button
                appearance="primary"
                isDisabled={mutating || drift.verifiedForLiveVersion}
                onClick={() => void handleRunDemoPreview("verified")}
              >
                Simulate IDE Verified (95/100)
              </Button>
              <Button isDisabled={mutating} onClick={() => void handleClearDemoPreview()}>
                Clear Demo Preview
              </Button>
            </ButtonGroup>
          </Stack>
        </SectionMessage>
      )}

      <Inline spread="space-between" alignBlock="center" shouldWrap>
        <Inline space="space.100" alignBlock="center">
          <Lozenge appearance={driftAppearance(drift.status, drift.verifiedForLiveVersion)} isBold>
            {driftLabel(drift.status, drift.verifiedForLiveVersion)}
          </Lozenge>
          <Text>Gate Score: {drift.readinessScore}/100</Text>
        </Inline>
        <ButtonGroup>
          <Button
            appearance="primary"
            isDisabled={mutating || isDemoMode}
            onClick={() => void handleLockBaseline()}
          >
            {state.baseline ? "Re-Lock Baseline" : "Lock Spec Baseline"}
          </Button>
          <Button isDisabled={mutating} onClick={() => void loadState()}>
            Refresh
          </Button>
          {drift.activeBlockers.length > 0 && (
            <Button
              appearance="warning"
              isDisabled={mutating || isDemoMode}
              onClick={() => void handleResolveBlockers()}
            >
              Clear Blockers
            </Button>
          )}
        </ButtonGroup>
      </Inline>

      <ProgressBar
        ariaLabel="ScopeGuard readiness score"
        value={drift.readinessScore / 100}
      />

      <Box>
        <Stack space="space.050">
          <Text>{drift.summary}</Text>
          {drift.pageTitle && drift.pageUrl && (
            <Text>
              Linked Spec:{" "}
              <Link href={drift.pageUrl} openNewTab>
                {drift.pageTitle}
              </Link>{" "}
              (Live v{drift.liveVersion ?? "?"}
              {drift.baselineVersion !== undefined ? ` / Baseline v${drift.baselineVersion}` : ""})
            </Text>
          )}
        </Stack>
      </Box>

      {drift.activeBlockers.length > 0 && (
        <SectionMessage
          appearance="error"
          title={`${drift.activeBlockers.length} Active Release Blocker(s)`}
        >
          <Stack space="space.050">
            {drift.activeBlockers.map((b) => (
              <Text key={b.id}>
                - {b.reason} ({b.flaggedAt.slice(0, 10)})
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Heading size="small">Section Contract Diffs ({drift.sectionDiffs.length})</Heading>
        <DynamicTable
          head={{
            cells: [
              { key: "heading", content: "Section" },
              { key: "status", content: "Status" },
              { key: "before", content: "Before (Baseline)" },
              { key: "after", content: "After (Live)" },
            ],
          }}
          rows={diffRows}
          rowsPerPage={8}
          emptyView={<Text>No headings parsed from linked Confluence page.</Text>}
        />
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Implementation Evidence ({evidence.length})</Heading>
        {evidence.length === 0 ? (
          <Text>
            No IDE or MCP verification evidence logged yet. Connect an AI coding client to
            ScopeGuard MCP and invoke log-impl-evidence after tests pass.
          </Text>
        ) : (
          <Stack space="space.100">
            {evidence.slice(0, 5).map((item) => {
              const hasTestCounts =
                item.testsPassed !== undefined || item.testsFailed !== undefined;
              const utcTime = `${item.timestamp.slice(0, 16).replace("T", " ")} UTC`;

              return (
                <Box key={item.id} padding="space.100" xcss={evidenceCardStyles}>
                  <Stack space="space.050">
                    <Inline space="space.100" alignBlock="center" shouldWrap>
                      <Lozenge appearance="inprogress">{item.client}</Lozenge>
                      {item.specVer !== null && (
                        <Lozenge appearance="default">specVer: v{item.specVer}</Lozenge>
                      )}
                      {item.commitSha && <Code>{item.commitSha}</Code>}
                      {hasTestCounts && (
                        <Lozenge appearance={(item.testsFailed ?? 0) > 0 ? "removed" : "success"}>
                          {`${item.testsPassed ?? 0} passed, ${item.testsFailed ?? 0} failed`}
                        </Lozenge>
                      )}
                      <Text size="small" color="color.text.subtle">
                        {utcTime}
                      </Text>
                    </Inline>
                    <Text>{item.note}</Text>
                  </Stack>
                </Box>
              );
            })}
          </Stack>
        )}
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanelApp />
  </React.StrictMode>
);
