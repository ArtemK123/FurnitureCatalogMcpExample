# How this playground is put together

I wanted one Node process I could point a remote MCP host at, with a furniture catalog behind it and a small OAuth 2.1 authorization server in the same process.

```mermaid
flowchart LR
  person[Person using a remote MCP host] --> mcp["POST /mcp"]
  mcp --> catalog["Haven and Hearth GraphQL"]
  mcp --> projects[In-memory project list]
  person --> oauth[This process as OAuth 2.1]
  oauth --> github[GitHub login read:user]
```

## Catalog

Haven & Hearth is Shopify's public mock shop. I `POST` GraphQL to `https://furniture.mock.shop/api`. There are about thirty products, with USD prices, image URLs, `availableForSale`, and variants such as wood finish. There are no dimensions and no stock counts, so I don't pretend those fields exist.

Keyword search goes out as `products(query:)`. Category, max price, and availability are applied in this process on whatever comes back (SPEC-03). I also require the keyword words to appear on the hit (SPEC-04), because that query argument has been loose when I tried it. The queries never touch cart or checkout (SPEC-24). Product JSON and images stay on Shopify's side; this repo only has the query text.

## MCP

`@modelcontextprotocol/sdk` serves Streamable HTTP on `POST /mcp` (SPEC-01). I create a fresh transport per request and I don't issue a session id. The six tools are registered in `src/mcp/server.ts`. Search and detail ignore the absence of a token. Project tools look at `authInfo.extra.userId` from the bearer JWT.

`GET /health` is there so I can tell the process is up (SPEC-22). Stdio (`npm run stdio`) is only a local smoke test for the same tool code. The path I care about is HTTP, and it is the command in the Docker image: `node dist/index.js`.

## OAuth

The same process is the resource server and a thin authorization server.

1. A caller reads RFC 9728 metadata, then RFC 8414 metadata.
2. It registers with RFC 7591, or it uses `OAUTH_PUBLIC_CLIENT_ID` if registration is awkward (SPEC-21).
3. It sends the browser to `/oauth/authorize` with PKCE S256.
4. I send the browser to GitHub with `read:user` and `redirect_uri` set to `/oauth/github/callback` (SPEC-25).
5. GitHub comes back with a code. I exchange that code at the configured token URL, read the numeric user id, and drop the GitHub access token before I return (SPEC-20). The token is a local in `exchangeGithubCode` and is not stored.
6. I redirect back to the caller with my own code.
7. `POST /oauth/token` checks the PKCE verifier and returns an HS256 JWT that lasts about 15 minutes, plus an in-memory refresh token.

If the GitHub client id or secret is missing, `/oauth/authorize` tells the caller that sign-in is not configured, and the project tools do the same without a 401 (SPEC-12). Search keeps working.

GitHub's authorize, token, and user URLs are environment variables (SPEC-28). Production leaves them at the defaults. The end-to-end test points them at a stub on localhost. The binary does not change.

I don't log authorization codes or tokens. Discovery responses and the token response use the public origin from `PUBLIC_BASE_URL`, so that value has to be the HTTPS origin once this is on a real host. The GitHub OAuth app is created after that URL exists. The callback is `https://<host>/oauth/github/callback`.

Registrations, authorization codes, refresh tokens, and the JWT signing key (when `JWT_SECRET` is unset) all live in memory. A restart signs everyone out.

## Projects

`src/projects/store.ts` is a `Map` from user id to product lines. Adding a piece copies the title, handle, image URL, and USD cents from the catalog at that moment. The total is the sum of those cents (SPEC-10). Two user ids do not see each other's lines (SPEC-13). The map is gone when the process exits (SPEC-14).

## AWS shape

`infra/bootstrap` is the account setup. It creates the state bucket, the GitHub OIDC provider for `https://token.actions.githubusercontent.com`, and the role `furniture-catalog-mcp-gha`. The trust policy allows one subject, `repo:<owner>@<owner id>/<repo>@<repo id>:*`, because the token for this repo carries those ids and not the name-only form. Owner id and repository id are variables. Outputs are the role ARN and the state bucket name. The role can read and write that bucket and apply the EC2 stack. It is not an administrator. An identity that can create IAM and S3 has to apply this once. On a new account, init with `-backend=false`, apply, put the bucket name in `backend.hcl`, then migrate the state into the bucket.

`infra/terraform` is one stack, selected by `environment` (`stage` or `prod`). Each value is its own `t4g.small`. State is split into `stage/terraform.tfstate` and `prod/terraform.tfstate`, so the two copies do not share a state file.

- Name tags: `furniture-catalog-mcp-stage` and `furniture-catalog-mcp-prod`.
- Region `us-east-1`, type `t4g.small`, Amazon Linux 2023 arm64.
- The default VPC and one of its default subnets, with a public IP.
- Security group: 80 and 443 from anywhere. Port 22 stays closed unless `allowed_ssh_cidr` is set.
- Root volume gp3, 20 GB. IMDSv2 required (`http_tokens = required`).
- User-data installs Docker and Caddy. It clones the public repo, builds the Dockerfile for arm64, and runs that image. The process is `node dist/index.js`. `PUBLIC_BASE_URL` is `https://<public-ip-with-dashes>.sslip.io`. GitHub client id and secret are not set.
- Caddy listens on 80 and 443. It redirects HTTP to HTTPS and gets a Let's Encrypt certificate for that sslip.io name. A public CA will not issue one for `*.compute-1.amazonaws.com`.
- A user-data change replaces the instance. The public IP changes, so the sslip.io name changes with it. The README links have to move with that name.

Stage deploys when changes land on `main` (`.github/workflows/deploy-stage.yml`). Prod deploys only from the manual workflow `.github/workflows/deploy-prod.yml`. The public links are in the README.

The Node process listens on port 3000, bound to localhost on the host. Caddy is the public listener.

Outputs are `public_ip`, `public_dns`, `https_origin`, `mcp_url`, `instance_id`, `environment`, and `name`.

## Tests

Unit tests mock the catalog and never open a socket to Shopify. They cover the filter, one-item fetch, the project list, a missing token, and the OAuth code I can exercise without GitHub.

The end-to-end test builds `dist/index.js` and spawns it, which is the Docker `CMD`. It calls real HTTP for `/health`, discovery, registration, `/mcp`, and the OAuth redirects. Catalog calls hit Haven & Hearth. The GitHub token URL points at the stub. `compose.yml` runs that same image when I want the container instead of a local Node process.
