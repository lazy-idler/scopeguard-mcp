import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@forge/bridge";
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from "@forge/react";
import type { ConfluenceLinkedJiraReport, DriftStatus } from "../engine/types";

function statusAppearance(
  status: DriftStatus,
  verified: boolean
): "success" | "removed" | "inprogress" | "moved" | "default" {
  if (status === "ALIGNED") return "success";
  if (status === "DRIFTED") return verified ? "inprogress" : "removed";
  if (status === "UNBASELINED") return "moved";
  return "default";
}

const BylineApp = () => {
  const context = useProductContext();
  const contentId = (context?.extension?.content as { id?: string | number } | undefined)?.id;
  const pageId = contentId !== undefined ? String(contentId) : undefined;

  const [report, setReport] = useState<ConfluenceLinkedJiraReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadByline = useCallback(async () => {
    if (!pageId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await invoke<ConfluenceLinkedJiraReport>("loadConfluenceLinkedJira", { pageId });
      setReport(res as ConfluenceLinkedJiraReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load linked Jira status.");
    } finally {
      setLoading(false);
    }
  }, [pageId]);

  useEffect(() => {
    void loadByline();
  }, [loadByline]);

  if (loading && !report) {
    return (
      <Box padding="space.150">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" />
          <Text>Checking linked Jira contracts...</Text>
        </Inline>
      </Box>
    );
  }

  if (error) {
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error" title="ScopeGuard Byline Error">
          <Text>{error}</Text>
        </SectionMessage>
        <Button onClick={() => void loadByline()}>Retry</Button>
      </Stack>
    );
  }

  if (!report) {
    return (
      <EmptyState
        header="Confluence page context unavailable"
        description="Open this byline item on a Confluence page."
      />
    );
  }

  const driftedCount = report.linkedIssues.filter((item) => item.driftStatus === "DRIFTED").length;
  const blockedCount = report.linkedIssues.filter((item) => item.blockerCount > 0).length;

  const rows = report.linkedIssues.map((item) => ({
    key: item.issueKey,
    cells: [
      { key: "key", content: <Text weight="medium">{item.issueKey}</Text> },
      { key: "summary", content: <Text>{item.summary}</Text> },
      {
        key: "status",
        content: (
          <Lozenge
            appearance={statusAppearance(item.driftStatus, item.verifiedForLiveVersion)}
            isBold
          >
            {item.driftStatus === "DRIFTED" && item.verifiedForLiveVersion
              ? "DRIFT VERIFIED"
              : item.driftStatus}
          </Lozenge>
        ),
      },
      {
        key: "version",
        content: (
          <Text>
            {item.baselineVersion !== undefined ? `v${item.baselineVersion}` : "Unbaselined"}
          </Text>
        ),
      },
      {
        key: "score",
        content: (
          <Badge appearance={item.readinessScore >= 80 ? "added" : "removed"}>
            {item.readinessScore}
          </Badge>
        ),
      },
      { key: "blockers", content: <Text>{String(item.blockerCount)}</Text> },
      { key: "evidence", content: <Text>{String(item.evidenceCount)}</Text> },
    ],
  }));

  return (
    <Box padding="space.150">
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center" shouldWrap>
          <Stack space="space.050">
            <Heading size="small">{report.pageTitle}</Heading>
            <Text>
              Live Version: v{report.liveVersion} | Tracked Sections: {report.sectionCount}
            </Text>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance="default">Linked: {report.linkedIssues.length}</Lozenge>
              <Lozenge appearance={driftedCount > 0 ? "removed" : "success"}>
                Drifted: {driftedCount}
              </Lozenge>
              <Lozenge appearance={blockedCount > 0 ? "inprogress" : "default"}>
                Blocked: {blockedCount}
              </Lozenge>
            </Inline>
          </Stack>
          <Button isDisabled={loading} onClick={() => void loadByline()}>
            Refresh
          </Button>
        </Inline>

        {report.linkedIssues.length === 0 ? (
          <SectionMessage appearance="information" title="No Jira issues linked yet">
            <Text>
              Reference this Confluence page URL in a Jira issue description or Web Link, then lock
              a ScopeGuard baseline from the Jira issue panel.
            </Text>
          </SectionMessage>
        ) : (
          <DynamicTable
            head={{
              cells: [
                { key: "key", content: "Jira Key" },
                { key: "summary", content: "Summary" },
                { key: "status", content: "Drift Status" },
                { key: "version", content: "Baseline" },
                { key: "score", content: "Score" },
                { key: "blockers", content: "Blockers" },
                { key: "evidence", content: "Evidence" },
              ],
            }}
            rows={rows}
            rowsPerPage={6}
          />
        )}
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <BylineApp />
  </React.StrictMode>
);
