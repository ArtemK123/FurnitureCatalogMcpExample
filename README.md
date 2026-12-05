# Furniture catalog MCP

A small playground for a remote MCP server in front of a furniture catalog. I have been using it to try Streamable HTTP, OAuth 2.1, and a catalog API in one Node process.

The data is Shopify's Haven & Hearth mock catalog, fetched live, not a scrape of a retailer. Prices are the mock catalog's USD amounts.

Search does not need a login. The project list does, and it is wiped when the process restarts.

## Tools

| Tool | Login | What it does |
| --- | --- | --- |
| `find_furniture` | no | Brief and/or keyword, category, max USD price, available only. Short list with price, one image, and a one-line reason. |
| `get_furniture` | no | One piece by id or handle: description, USD price, image, availability, variant options. |
| `project_add` | yes | Snapshot one piece onto your list. |
| `project_remove` | yes | Take one piece off. |
| `project_list` | yes | Show the list. |
| `project_total` | yes | Sum the USD amounts. |

The contract, including error cases, is [docs/spec.md](docs/spec.md). The shape of the process is [docs/architecture.md](docs/architecture.md).

## Run it locally

Node 22 is what I use. The Docker image is Node 22 as well.

```bash
npm install
npm run dev
```

Then `GET http://127.0.0.1:3000/health` should say `ok: true`. MCP is `POST http://127.0.0.1:3000/mcp`.

```bash
npm run typecheck
npm test
npm run test:e2e
```

`npm test` mocks the catalog. `npm run test:e2e` builds `dist/index.js` and starts that file, which is the same command the image runs. The end-to-end test calls the real mock catalog and points the GitHub token URL at a local stub.

Stdio is optional, for a quick local smoke of search:

```bash
npm run stdio
```

### Docker

The image can build on arm64 (an AWS `t4g`) and on amd64.

```bash
docker build -t furniture-catalog-mcp .
docker run --rm -p 3000:3000 -e PUBLIC_BASE_URL=http://127.0.0.1:3000 furniture-catalog-mcp
```

Or:

```bash
docker compose up --build
```

`compose.yml` runs `node dist/index.js` inside the image. It does not bake in a GitHub secret.

## Environment

Copy `.env.example` and fill in what you need. Empty means the default.

| Variable | Default | Role |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `PUBLIC_BASE_URL` | `http://127.0.0.1:$PORT` | Public origin. Issuer, metadata, and the GitHub callback are built from this. Set it to the HTTPS origin before anyone logs in from another machine. |
| `CATALOG_URL` | Haven & Hearth GraphQL | Where I fetch products. |
| `GITHUB_CLIENT_ID` | empty | From the GitHub OAuth app. |
| `GITHUB_CLIENT_SECRET` | empty | From that same app. Leave both empty and search still works. |
| `GITHUB_AUTHORIZE_URL` | GitHub's authorize URL | Login redirect. |
| `GITHUB_TOKEN_URL` | GitHub's access-token URL | Code exchange. Tests point this at a stub. |
| `GITHUB_USER_URL` | `https://api.github.com/user` | Where I read the numeric user id. |
| `JWT_SECRET` | random, per process | HMAC key for our JWT. Unset means tokens die on restart, which matches the project list. |
| `JWT_TTL_SECONDS` | `900` | About 15 minutes. |
| `OAUTH_PUBLIC_CLIENT_ID` | empty | A public client id for a caller that cannot register. |
| `OAUTH_PUBLIC_CLIENT_REDIRECT_URIS` | empty | Comma-separated exact redirect URLs. Empty allows https, loopback http, and `cursor:` / `vscode:` for that one id. |
| `ALLOWED_HOSTS` | empty | Extra `Host` names, comma-separated. `localhost`, `127.0.0.1`, and the `PUBLIC_BASE_URL` host are always allowed. |

Do not commit a filled-in `.env`.

## Point Cursor at it

In MCP settings, add a remote server:

```json
{
  "mcpServers": {
    "furniture-catalog": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

The hosted stage and prod URLs are in the environments table below. Search and product detail work with no token. A project tool, when GitHub login is configured, answers `401` with `WWW-Authenticate` pointing at the protected-resource metadata. That is the signal a remote MCP host uses to start OAuth. If a host only looks for that `401` on the very first connection, it will stay anonymous and search will still work. The discovery URLs are on the same origin either way.

Send `Accept: application/json, text/event-stream` if you are calling `/mcp` yourself.

## Auth, in plain language

This process is both the MCP server and a small OAuth 2.1 authorization server. GitHub only tells me who you are.

1. The caller reads `/.well-known/oauth-protected-resource`, then `/.well-known/oauth-authorization-server`.
2. It registers at `POST /oauth/register`, or it reuses `OAUTH_PUBLIC_CLIENT_ID`.
3. It opens `/oauth/authorize` with a PKCE S256 challenge.
4. I send the browser to GitHub and ask for `read:user`.
5. GitHub returns to `/oauth/github/callback`.
6. I trade GitHub's code for a user id, forget GitHub's access token, and redirect back with a code of my own.
7. The caller posts that code and the PKCE verifier to `/oauth/token`.
8. I return a JWT that lasts about 15 minutes, and a refresh token that lives until this process exits.
9. Project tools want `Authorization: Bearer <jwt>`.

Create the GitHub OAuth app **after** the server has a public HTTPS URL. The authorization callback URL is:

```text
https://<that-host>/oauth/github/callback
```

I don't put a client secret in the repo. Put the id and secret in the environment. If they are missing, project tools explain that sign-in is not configured, and search still works.

Projects are keyed by that GitHub user id. They reset when the process restarts.

## Environments

Stage and prod are the two running environments. Stage deploys when changes land on `main`. Prod deploys only from the manual workflow. Each origin is the instance public IP on sslip.io, with a Let's Encrypt certificate. HTTP redirects to HTTPS.

| Environment | Origin | MCP |
| --- | --- | --- |
| stage | https://13-220-16-70.sslip.io | https://13-220-16-70.sslip.io/mcp |
| prod | https://34-204-176-2.sslip.io | https://34-204-176-2.sslip.io/mcp |

## Terraform

One stack under [infra/terraform](infra/terraform), selected by `environment` (`stage` or `prod`). Each one is a `t4g.small` in the default VPC. User-data installs Docker and Caddy, builds the public image, and serves HTTPS. Names and state do not collide: `furniture-catalog-mcp-stage` and `furniture-catalog-mcp-prod`, with state keys `stage/terraform.tfstate` and `prod/terraform.tfstate`.

`.github/workflows/deploy-stage.yml` applies stage on every push to `main`, and can also be started by hand. `.github/workflows/deploy-prod.yml` applies prod only from `workflow_dispatch`. Both assume `furniture-catalog-mcp-gha` through GitHub OIDC.

Use an IAM user, not the account root. With the `catalog-desk` profile:

```bash
AWS_PROFILE=catalog-desk terraform -chdir=infra/terraform init -backend-config=backend-stage.hcl
AWS_PROFILE=catalog-desk terraform -chdir=infra/terraform apply -var=environment=stage
```

Prod uses `backend-prod.hcl` and `-var=environment=prod`.

The state bucket, the GitHub OIDC provider, and `furniture-catalog-mcp-gha` are `infra/bootstrap`. Apply that first with an identity that can create IAM and S3. The trust subject is `repo:<owner>@<owner id>/<repo>@<repo id>:*`. Those ids are variables on that stack. The workflows assume the role ARN this stack outputs. They do not use long-lived access keys.

Port 22 stays closed unless you set `allowed_ssh_cidr`. `key_name` is optional. State files, `*.tfvars`, and `*.pem` are gitignored.

After apply, user-data builds this repo's image and starts `node dist/index.js`. Caddy terminates TLS for the sslip.io origin above and redirects HTTP to HTTPS. `PUBLIC_BASE_URL` is that HTTPS origin. GitHub client id and secret stay unset, so search works and project tools say sign-in is not configured. A user-data change replaces the instance and the sslip.io name changes with the new public IP.

More detail is in [docs/architecture.md](docs/architecture.md).
