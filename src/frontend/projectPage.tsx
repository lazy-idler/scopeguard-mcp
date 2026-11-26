import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@forge/bridge";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  ButtonGroup,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  ProgressBar,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
  xcss,
} from "@forge/react";
import type {
  DriftStatus,
  ProjectReadinessReport,
  SprintAuditEntry,
} from "../engine/types";

interface SprintScanResponse {
  report: ProjectReadinessReport;
  auditHistory: SprintAuditEntry[];
}

type SprintFilter = "ALL" | "DRIFTED" | "BLOCKED" | "ALIGNED" | "UNBASELINED";

const kpiCardStyles = xcss({
  backgroundColor: "elevation.surface.raised",
  borderColor: "color.border",
  borderWidth: "border.width",
  borderStyle: "solid",
  borderRadius: "radius.medium",
  minWidth: "140px",
});

function statusAppearance(
  status: DriftStatus,
  verified: boolean
): "success" | "removed" | "inprogress" | "moved" | "default" {
  if (status === "ALIGNED") return "success";
  if (status === "DRIFTED") return verified ? "inprogress" : "removed";
  if (status === "UNBASELINED") return "moved";
  return "default";
}

const ProjectPageApp = () => {
  const context = useProductContext();
  const projectKey = (context?.extension?.project as { key?: string } | undefined)?.key;

  const [data, setData] = useState<SprintScanResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<SprintFilter>("ALL");

  const scanSprint = useCallback(async () => {
    if (!projectKey) return;
    setLoading(true);
    setError(null);
    try {
      const response = await invoke<SprintScanResponse>("scanSprintReadiness", { projectKey });
      setData(response as SprintScanResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to scan sprint readiness.");
    } finally {
      setLoading(false);
    }
  }, [projectKey]);

  useEffect(() => {
    void scanSprint();
  }, [scanSprint]);

  if (loading && !data) {
    return (
      <Box padding="space.300">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="large" />
          <Text>Scanning Jira project issues and Confluence spec baselines...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <Stack space="space.150">
        <SectionMessage appearance="error" title="Sprint Scan Failed">
          <Text>{error}</Text>
        </SectionMessage>
        <Button onClick={() => void scanSprint()}>Retry Scan</Button>
      </Stack>
    );
  }

  if (!data) {
    return (
      <EmptyState
        header="Project context unavailable"
        description="Open ScopeGuard Readiness from a Jira project sidebar."
      />
    );
  }

  const { report, auditHistory } = data;

  const filteredIssues = report.issues.filter((issue) => {
    switch (statusFilter) {
      case "DRIFTED":
        return issue.driftStatus === "DRIFTED";
      case "BLOCKED":
        return issue.blockerCount > 0;
      case "ALIGNED":
        return issue.driftStatus === "ALIGNED";
      case "UNBASELINED":
        return issue.driftStatus === "UNBASELINED" || issue.driftStatus === "NO_LINKED_SPEC";
      default:
        return true;
    }
  });

  const filterButtons: Array<{ key: SprintFilter; label: string; count: number }> = [
    { key: "ALL", label: "All", count: report.totalIssues },
    { key: "DRIFTED", label: "Drifted", count: report.driftedCount },
    { key: "BLOCKED", label: "Blocked", count: report.blockedCount },
    { key: "ALIGNED", label: "Aligned", count: report.alignedCount },
    { key: "UNBASELINED", label: "Unbaselined", count: report.unbaselinedCount },
  ];

  const kpiCards: Array<{
    label: string;
    value: string;
    tag: string;
    appearance: "default" | "success" | "removed" | "inprogress" | "new";
  }> = [
    { label: "Total Scanned", value: String(report.totalIssues), tag: "Issues", appearance: "default" },
    { label: "Aligned", value: String(report.alignedCount), tag: "Pass", appearance: "success" },
    { label: "Drifted", value: String(report.driftedCount), tag: "Needs Sync", appearance: "removed" },
    { label: "Active Blockers", value: String(report.blockedCount), tag: "Blocked", appearance: "inprogress" },
    { label: "Avg Readiness", value: `${report.averageScore}/100`, tag: "Gate Avg", appearance: "new" },
  ];

  const rows = filteredIssues.map((issue) => ({
    key: issue.issueKey,
    cells: [
      { key: "issueKey", content: <Text weight="medium">{issue.issueKey}</Text> },
      { key: "summary", content: <Text>{issue.summary}</Text> },
      { key: "spec", content: <Text>{issue.pageTitle ?? "No linked spec"}</Text> },
      {
        key: "versions",
        content: (
          <Text>
            {issue.baselineVersion !== undefined ? `v${issue.baselineVersion}` : "-"} /{" "}
            {issue.liveVersion !== undefined ? `v${issue.liveVersion}` : "-"}
          </Text>
        ),
      },
      {
        key: "drift",
        content: (
          <Lozenge
            appearance={statusAppearance(issue.driftStatus, issue.verifiedForLiveVersion)}
            isBold
          >
            {issue.driftStatus === "DRIFTED" && issue.verifiedForLiveVersion
              ? "DRIFT VERIFIED"
              : issue.driftStatus}
          </Lozenge>
        ),
      },
      {
        key: "score",
        content: (
          <Badge appearance={issue.readinessScore >= 80 ? "added" : "removed"}>
            {issue.readinessScore}
          </Badge>
        ),
      },
      { key: "blockers", content: <Text>{String(issue.blockerCount)}</Text> },
      { key: "evidence", content: <Text>{String(issue.evidenceCount)}</Text> },
    ],
  }));

  return (
    <Box padding="space.200">
      <Stack space="space.250">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Heading size="large">ScopeGuard Readiness: {report.projectKey}</Heading>
            <Text>
              Last scanned: {report.scannedAt.slice(0, 19).replace("T", " ")} UTC
            </Text>
          </Stack>
          <Button appearance="primary" isDisabled={loading} onClick={() => void scanSprint()}>
            {loading ? "Scanning..." : "Rescan Sprint"}
          </Button>
        </Inline>

        <Stack space="space.150">
          <Inline space="space.150" shouldWrap>
            {kpiCards.map((card) => (
              <Box key={card.label} padding="space.150" xcss={kpiCardStyles}>
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">
                    {card.label}
                  </Text>
                  <Inline space="space.100" alignBlock="center">
                    <Heading size="medium">{card.value}</Heading>
                    <Lozenge appearance={card.appearance}>{card.tag}</Lozenge>
                  </Inline>
                </Stack>
              </Box>
            ))}
          </Inline>

          <Inline space="space.150" alignBlock="center" shouldWrap>
            <Text>Average Readiness Score: {report.averageScore}/100</Text>
            <Lozenge appearance="moved">Unbaselined: {report.unbaselinedCount}</Lozenge>
          </Inline>
          <ProgressBar
            ariaLabel="Project average readiness score"
            value={report.averageScore / 100}
          />
        </Stack>

        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <ButtonGroup>
            {filterButtons.map((item) => (
              <Button
                key={item.key}
                appearance={statusFilter === item.key ? "primary" : "default"}
                isSelected={statusFilter === item.key}
                onClick={() => setStatusFilter(item.key)}
              >
                {`${item.label} (${item.count})`}
              </Button>
            ))}
          </ButtonGroup>
          <Text size="small" color="color.text.subtle">
            Showing {filteredIssues.length} of {report.issues.length} issues
          </Text>
        </Inline>

        <DynamicTable
          head={{
            cells: [
              { key: "issueKey", content: "Key", isSortable: true },
              { key: "summary", content: "Summary" },
              { key: "spec", content: "Confluence Spec" },
              { key: "versions", content: "Base / Live" },
              { key: "drift", content: "Contract Status" },
              { key: "score", content: "Score" },
              { key: "blockers", content: "Blockers" },
              { key: "evidence", content: "Evidence" },
            ],
          }}
          rows={rows}
          rowsPerPage={12}
          emptyView={
            <Text>
              {statusFilter === "ALL"
                ? `No non-subtask issues found in project ${report.projectKey}.`
                : `No issues match filter "${statusFilter}" in project ${report.projectKey}.`}
            </Text>
          }
        />

        <Stack space="space.075">
          <Heading size="small">Recent KVS Audit Snapshots</Heading>
          {auditHistory.length === 0 ? (
            <Text>No historical audit snapshots stored yet.</Text>
          ) : (
            <Stack space="space.050">
              {auditHistory.slice(0, 5).map((entry) => (
                <Text key={entry.isoDate}>
                  - {entry.isoDate}: {entry.totalChecked} issues checked, {entry.driftedCount}{" "}
                  drifted, {entry.blockedCount} blocked, avg gate score {entry.gateScore}/100
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectPageApp />
  </React.StrictMode>
);
