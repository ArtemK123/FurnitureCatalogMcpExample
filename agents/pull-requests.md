---
description: Open pull requests for review and do not merge them
alwaysApply: true
---

# Pull requests

The reviewer approves merges. Do not merge, squash-merge, or rebase-merge a pull request. Do not run `gh pr merge`. When checks are green, stop and leave the pull request open.

Deliver repo changes as a pull request against `main`:

- Branch names are `feature/...` or `bugfix/...`.
- The pull request title uses a conventional commit subject, such as `feat: add catalog search` or `fix: redirect http to https`.
- Push the branch and open the pull request. Link the URL in the reply.
- Apply on the stage or prod AWS account only when the user asks for that apply. Merging is not implied by a request to open a pull request.

```text
User: land this on main
Agent: opens https://github.com/ArtemK123/FurnitureCatalogMcpExample/pull/N and waits
```
