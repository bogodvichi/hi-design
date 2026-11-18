# Issue tracker: GitLab

This fork tracks work in https://iris.hikvision.com.cn/yebo/hi-design.

Use an available GitLab connector, authenticated API, or browser. The `glab` CLI is optional. Derive the target host and project from `git remote -v` before tracker operations. Existing upstream GitHub links refer to the upstream project; use the tracker explicitly identified by the user when working on an upstream issue.

## Access

- Verify code access with read-only `git ls-remote origin HEAD`.
- Verify tracker access separately by reading the project and its issues through the selected authenticated transport. Read existing labels before reconciling the configured label mapping.
- For API access, the project endpoint is `https://iris.hikvision.com.cn/api/v4/projects/yebo%2Fhi-design`; issues and labels are subresources of this endpoint.
- Keep TLS verification enabled. Use the organization's trusted CA through the client's CA configuration when its default trust store cannot validate the server certificate.
- Git SSH access does not establish API authentication or Issue write permissions. An unauthenticated 404 does not establish that this private project is absent.
- If tracker access is unavailable, retain local configuration and report remote operations as pending. Obtain credentials through the user's normal authentication mechanism; keep them out of these documents and command output.

## Operations

When a skill says to publish to the tracker, create a GitLab issue. When it says to fetch a ticket, read the issue description and comments. GitLab calls pull requests merge requests. Issue and MR numbers are separate; identify the surface before acting.

Use the selected transport for issue, note, label, and MR operations. Creating configuration does not itself publish issues or comments. Report which remote operations actually succeeded.

**MRs as a request surface: no.**
