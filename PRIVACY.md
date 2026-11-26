# Privacy Policy for ScopeGuard MCP

Last updated: November 27, 2026

ScopeGuard MCP is a native Atlassian Forge application maintained by zoomin (`lazy-idler`). It runs inside Atlassian Cloud (`nodejs22.x`) and helps engineering teams track specification drift between Confluence pages, Jira issues, and connected AI coding tools.

## Data Processing and Storage

1. **Zero External Servers:** ScopeGuard MCP operates exclusively on the Atlassian Forge platform. It does not transmit, copy, or mirror Jira issues, Confluence content, or user profile records to external third-party servers, databases, or third-party LLM providers.
2. **Atlassian-Hosted Storage (`@forge/kvs`):** Spec baselines, SHA-256 section hashes, short section excerpts, release blocker notes, sprint readiness audit snapshots, and implementation verification metadata (`commitSha`, `testsPassed`, `testsFailed`, `specVersion`) are stored inside your tenant's isolated Forge Key-Value Store (`storage:app`).
3. **User-Scoped Permissions:** All Jira REST API, Confluence REST API, and Rovo MCP requests run via `api.asUser()` under explicit OAuth 2.1 consent and least-privilege Forge scopes (`storage:app`, `read:jira-work`, `write:jira-work`, `read:page:confluence`, `read:confluence-content.all`). Users can only view or modify issues and pages they already have permission to access.
4. **Isolated Demo Preview Data:** Quick Demo Mode records are isolated under `demo:` keys inside Forge KVS and can be deleted anytime inside the Jira issue panel by clicking **Clear Demo Preview**.

## Data Retention and Deletion

All stored tenant records remain inside your Atlassian Cloud instance and are managed under Atlassian's Forge app lifecycle. Uninstalling ScopeGuard MCP from your Jira or Confluence site stops all app access, and Forge KVS data can be cleared or removed through standard Atlassian site administration controls.

## Support Contact

For privacy questions or deletion requests, please open an issue at `https://github.com/lazy-idler/scopeguard-mcp/issues`.
