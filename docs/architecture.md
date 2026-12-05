# How this playground is put together

I wanted one Node process I could point a remote MCP host at, with a furniture catalog behind it and a small OAuth 2.1 authorization server in the same process.

```mermaid
flowchart LR
  person[Person using a remote MCP host] --> mcp["POST /mcp"]
  mcp --> catalog["Haven and Hearth GraphQL"]
  mcp --> projects[Postgres project list]
  person --> oauth[This process as OAuth 2.1]
  oauth --> github[GitHub login read:user]
```

## Catalog

Haven & Hearth is Shopify's public mock shop. I `POST` GraphQL to `https://furniture.mock.shop/api`. There are about thirty products, with USD prices, image URLs, `availableForSale`, and variants such as wood finish. There are no dimensions and no stock counts, so I don't pretend those fields exist.

Keyword search goes out as `products(query:)`, one page of 50 at a time, following `pageInfo.endCursor` (SPEC-03). Category, max price, and availability are applied in this process on each page. I stop after 8 pages or at the end of the catalog, and the result says when matches were withheld (SPEC-29). I also require the keyword words to appear on the hit (SPEC-04), because that query argument has been loose when I tried it. The queries never touch cart or checkout (SPEC-24). Product JSON and images stay on Shopify's side; this repo only has the query text.

## MCP

`@modelcontextprotocol/sdk` serves Streamable HTTP on `POST /mcp` (SPEC-01). I create a fresh transport per request and I don't issue a session id. The six tools are registered in `src/mcp/server.ts`. Search and detail ignore the absence of a token. Project tools look at `authInfo.extra.userId` and `authInfo.extra.login` from the bearer JWT. There is no user-id argument on the tools.

`GET /health` reports that the process is up, whether sign-in is configured, and the git SHA in `revision` (SPEC-22). `signInConfigured` is the login flag. Stdio (`npm run stdio`) is only a local smoke test for the same tool code. The path I care about is HTTP, and it is the command in the Docker image: `node dist/index.js`.

## OAuth

The same process is the resource server and a thin authorization server.

1. A caller reads RFC 9728 metadata, then RFC 8414 metadata.
2. It registers with RFC 7591, or it uses `OAUTH_PUBLIC_CLIENT_ID` if registration is awkward (SPEC-21).
3. It sends the browser to `/oauth/authorize` with PKCE S256 and `resource` set to this server's MCP URL.
4. I show a consent page that names the client, the redirect URL, the `projects` scope, and GitHub's `read:user` scope. The page sets a SameSite=Lax cookie and refuses to be framed. A confirm POST from that browser sends it to GitHub with `read:user` and `redirect_uri` set to `/oauth/github/callback` (SPEC-25). I create the GitHub state only after that approval.
5. GitHub comes back with a code. I exchange that code at the configured token URL, read the numeric user id and the login, and drop the GitHub access token before I return (SPEC-20). The token is a local in `exchangeGithubCode` and is not stored. The JWT carries `sub` and `login`. Project tools echo both.
6. I redirect back to the caller with my own code and `iss`.
7. `POST /oauth/token` checks the PKCE verifier and `resource`, then returns an HS256 JWT that lasts about 15 minutes, plus a refresh token. The refresh token's family is in Postgres when `DATABASE_URL` is set.

If the GitHub client id or secret is missing, `/oauth/authorize` tells the caller that sign-in is not configured, and the project tools do the same without a 401 (SPEC-12). Search keeps working. When login is configured, a project tool with no bearer token is HTTP 401 with `scope="projects"` (SPEC-11). One bearer from that login is enough for the next project call.

GitHub's authorize, token, and user URLs are environment variables (SPEC-28). Production leaves them at the defaults. The end-to-end test points them at a stub on localhost. The binary does not change.

I don't log authorization codes or tokens. Discovery responses and the token response use the public origin from `PUBLIC_BASE_URL`, so that value has to be the HTTPS origin once this is on a real host. The GitHub OAuth app is created after that URL exists. The callback is `https://<host>/oauth/github/callback`.

Dynamic client registrations and refresh-token families live in Postgres with the project lines when `DATABASE_URL` is set, one database on the instance, and they survive a process restart. Authorization codes live in memory. A dynamic registration expires after seven days. Reuse of a rotated refresh token revokes that family. `JWT_SECRET` is required. The process does not invent a signing key. Access tokens keep working until they expire. `POST /oauth/register` and `POST /mcp` are rate limited in this process.

## Projects

`src/projects/store.ts` keeps one line per product id and variant id, with a quantity and a snapshotted unit price in cents. Adding the same line again increases the quantity and leaves that snapshot alone (SPEC-27). The total is the sum of unit price times quantity (SPEC-10). The rows are keyed by the JWT `sub`. Two user ids do not see each other's lines (SPEC-13). Postgres is the store when `DATABASE_URL` is set. A write runs in one transaction (SPEC-14). A new process reads the same rows back. The unit tests use an in-memory repository and open a second store against it to check that.

## AWS shape

`infra/bootstrap` is the account setup. It creates the state bucket, the GitHub OIDC provider for `https://token.actions.githubusercontent.com`, and the role `furniture-catalog-mcp-gha`. The trust policy allows one subject, `repo:<owner>@<owner id>/<repo>@<repo id>:*`, because the token for this repo carries those ids and not the name-only form. Owner id and repository id are variables. Outputs are the role ARN and the state bucket name. The role can read and write that bucket and apply this project's EC2 resources. `TerminateInstances`, security-group changes, and the data volume are limited to resources tagged `Project=furniture-catalog-mcp`. `ec2:Describe*` stays on `*`, because those actions do not take a resource ARN. The role is not an administrator. An identity that can create IAM and S3 has to apply this once. On a new account, init with `-backend=false`, apply, put the bucket name in `backend.hcl`, then migrate the state into the bucket.

`infra/terraform` is one stack, selected by `environment` (`stage` or `prod`). Each value is its own `t4g.small`. State is split into `stage/terraform.tfstate` and `prod/terraform.tfstate`, so the two copies do not share a state file.

- Name tags: `furniture-catalog-mcp-stage` and `furniture-catalog-mcp-prod`.
- Region `us-east-1`, type `t4g.small`, Amazon Linux 2023 arm64.
- The default VPC and one of its default subnets, plus an Elastic IP. The sslip.io name is that address, so replacing the instance does not move the hostname.
- Security group: 80 and 443 from anywhere. Port 22 stays closed unless `allowed_ssh_cidr` is set.
- Root volume gp3, 20 GB, encrypted. A separate 1 GB encrypted volume holds the project file. IMDSv2 is required (`http_tokens = required`), and instance tags are visible to user-data.
- The instance role can read SSM parameters under `/furniture-catalog-mcp/<environment>/` and can register with Systems Manager. User-data installs Docker and Caddy, waits until the public address is the Elastic IP, clones the public repo, and runs `deploy-app.sh`. That script reads `github-client-id`, `github-client-secret`, and `jwt-secret` from SSM. A missing or placeholder value fails the deploy before the app container is replaced. It does not print the values. It also starts Postgres in a container on the instance, with a Docker volume, and points `DATABASE_URL` at it. `GET /health` then reports `signInConfigured` true. `ci-deploy.sh` requires that flag along with the revision.
- The container command is `node dist/index.js`. `PUBLIC_BASE_URL` is `https://<elastic-ip-with-dashes>.sslip.io`. `GIT_SHA` is the commit that was built, and `/health` returns it as `revision`.
- Caddy listens on 80 and 443. It redirects HTTP to HTTPS and gets a Let's Encrypt certificate for that sslip.io name. A public CA will not issue one for `*.compute-1.amazonaws.com`.
- `user_data_replace_on_change` is false. A push that only changes `src/` does not replace the instance. After tests pass, the deploy job runs `ci-deploy.sh`, which tells the instance to check out that commit and rebuild the container.

Stage apply runs after the test workflow succeeds on `main` (`.github/workflows/deploy-stage.yml`). Prod apply runs only from the manual workflow `.github/workflows/deploy-prod.yml`, and only after that workflow's tests pass. The public links are in the README.

The Node process listens on port 3000, bound to localhost on the host. Caddy is the public listener.

Outputs are `public_ip`, `public_dns`, `https_origin`, `mcp_url`, `instance_id`, `environment`, `name`, and `sign_in_parameter_prefix`.

## Tests

Unit tests mock the catalog and never open a socket to Shopify. They cover the filter, page walking, one-item fetch, variant and quantity on the project list, a file reload, two bearer tokens over HTTP, a missing token with `scope="projects"`, and the OAuth code I can exercise without GitHub.

The end-to-end test builds `dist/index.js` and spawns it, which is the Docker `CMD`. It calls real HTTP for `/health`, discovery, registration, the consent page, `/mcp`, and the OAuth redirects. Catalog calls hit Haven & Hearth. The GitHub token URL points at the stub. It does not need Postgres. `compose.yml` runs that same image next to Postgres when I want the container instead of a local Node process.
