# Terms of Service for ScopeGuard MCP

Last updated: November 27, 2026

These Terms of Service govern your installation and use of **ScopeGuard MCP**, an Atlassian Forge application maintained by zoomin (`lazy-idler`).

## License and Acceptable Use

ScopeGuard MCP is provided as open-source software under the MIT License (see `LICENSE` in `https://github.com/lazy-idler/scopeguard-mcp`). By installing ScopeGuard MCP on your Atlassian Cloud site, you agree to use the app strictly in compliance with Atlassian Cloud Terms of Service and your organization's internal security policies.

## User Permissions and MCP Access

1. Actions executed by ScopeGuard MCP inside Jira, Confluence, Rovo Chat, or external OAuth 2.1 MCP clients (`check-spec-drift`, `verify-contract-gate`, `scan-sprint-readiness`, `sync-adr-to-subtasks`, `log-impl-evidence`, and `flag-release-blocker`) act strictly under the authenticated user's Atlassian permissions (`api.asUser()`).
2. Site administrators control whether external AI coding clients can invoke `rovo:mcp` tools and can revoke access or uninstall the app at any time via Atlassian Administration.

## No Warranty and Limitation of Liability

ScopeGuard MCP is provided "as is", without warranty of any kind, express or implied. In no event shall the maintainers or copyright holders be liable for any claim, damages, or other liability arising from your use of the software, including missed sprint deadlines, release decisions, or configuration changes made on your Atlassian Cloud site.

## Support

For bug reports, documentation updates, or questions, please visit `https://github.com/lazy-idler/scopeguard-mcp/issues`.
