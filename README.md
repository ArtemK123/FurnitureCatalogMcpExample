# Furniture catalog MCP

A small playground for a remote MCP server in front of a furniture catalog. I have been using it to try Streamable HTTP, OAuth 2.1, and a catalog API in one Node process.

The data is Shopify's Haven & Hearth mock catalog, fetched live, not a scrape of a retailer. Prices are the mock catalog's USD amounts.

Search does not need a login. The project list does. Lines are stored in a file, so a process restart keeps them. `GET /health` returns `signInConfigured`, which is the login flag, and `revision`, the git SHA the process was started with.

## Tools

| Tool | Login | What it does |
| --- | --- | --- |
| `find_furniture` | no | Brief and/or keyword, category, max USD price, available only. Reads Shopify pages, then filters here. Says when more matches were withheld. |
| `get_furniture` | no | One piece by id or handle: description, USD price, image, availability, variant options. |
| `project_add` | yes | Add a piece, with an optional variant and quantity. The same line again increases the quantity. The unit price is snapshotted. |
| `project_remove` | yes | Take one line off. Pass the variant when more than one finish is listed. |
| `project_list` | yes | Show the lines and the GitHub account. |
| `project_total` | yes | Sum unit price times quantity. |

The contract, including error cases, is [docs/spec.md](docs/spec.md). The shape of the process is [docs/architecture.md](docs/architecture.md).

## Run it locally

Node 22 is what I use. The Docker image is Node 22 as well.

```bash
npm install
npm run dev
```

Then `GET http://127.0.0.1:3000/health` should say `ok: true`, plus `signInConfigured` and `revision`. MCP is `POST http://127.0.0.1:3000/mcp`.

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

`compose.yml` runs `node dist/index.js` inside the image, next to a Postgres container. It does not bake in a GitHub secret. The password in that file is only for local compose.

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
| `GITHUB_USER_URL` | `https://api.github.com/user` | Where I read the numeric user id and the login. |
| `JWT_SECRET` | required | HMAC key for our JWT. The process will not start without it, and it will not invent a random key. On the instance this comes from SSM. |
| `JWT_TTL_SECONDS` | `900` | About 15 minutes. |
| `OAUTH_PUBLIC_CLIENT_ID` | empty | A public client id for a caller that cannot register. It does not expire. |
| `OAUTH_PUBLIC_CLIENT_REDIRECT_URIS` | empty | Comma-separated exact redirect URLs. Empty allows https, loopback http, and `cursor:` / `vscode:` for that one id. |
| `ALLOWED_HOSTS` | empty | Extra `Host` names, comma-separated. `localhost`, `127.0.0.1`, and the `PUBLIC_BASE_URL` host are always allowed. |
| `GIT_SHA` | `unknown` | Reported as `revision` on `GET /health`. The image build and the deploy script set it to the commit they built. |
| `DATABASE_URL` | empty | Postgres URL for project lines and refresh-token families. Empty keeps both in this process only, which is what the tests do. `compose.yml` points at the Postgres container. |
| `TRUST_CADDY_FORWARDED_FOR` | empty | Set to `1` when Caddy is the proxy, so rate limits use the client address Caddy put in `X-Forwarded-For`. Otherwise the socket address is used. |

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

The hosted stage and prod URLs are in the environments table below. Search and product detail work with no token. A project tool, when GitHub login is configured, answers `401` with `WWW-Authenticate` pointing at the protected-resource metadata and `scope="projects"`. That scope is the step-up signal. One login is enough for the next project call that sends the bearer token, and the result includes the GitHub id. If a host only looks for a `401` on the very first connection, it will stay anonymous and search will still work. The discovery URLs are on the same origin either way.

Send `Accept: application/json, text/event-stream` if you are calling `/mcp` yourself.

## Auth, in plain language

This process is both the MCP server and a small OAuth 2.1 authorization server. GitHub only tells me who you are.

1. The caller reads `/.well-known/oauth-protected-resource`, then `/.well-known/oauth-authorization-server`.
2. It registers at `POST /oauth/register`, or it reuses `OAUTH_PUBLIC_CLIENT_ID`.
3. It opens `/oauth/authorize` with a PKCE S256 challenge and `resource` set to this server's `/mcp` URL.
4. I show a consent page that names the client, the redirect URL, the `projects` scope, and GitHub's `read:user` scope. The page cannot be framed. Continue posts that page from this site, with the cookie set when the page was rendered, and only then do I send the browser to GitHub for `read:user`.
5. GitHub returns to `/oauth/github/callback`.
6. I trade GitHub's code for a numeric user id and a login, forget GitHub's access token, and redirect back with a code of my own. That redirect includes `iss`.
7. The caller posts that code, the PKCE verifier, and the same `resource` to `/oauth/token`.
8. I return a JWT that lasts about 15 minutes, and a refresh token. The JWT is signed with `JWT_SECRET`. The refresh token is stored in Postgres when `DATABASE_URL` is set, for up to seven days, and it survives a process restart. Using an old refresh token after it has been rotated revokes the whole family.
9. Project tools want `Authorization: Bearer <jwt>`.

Create the GitHub OAuth app **after** the server has a public HTTPS URL. The authorization callback URL is:

```text
https://<that-host>/oauth/github/callback
```

I don't put a client secret in the repo. Put the id and secret in the environment. If they are missing, project tools explain that sign-in is not configured, and search still works.

Projects are keyed by that GitHub user id. With `DATABASE_URL` set, the lines live in Postgres: quantity and the first snapshotted unit price stay across a process restart. Adding the same variant again increases the quantity and keeps that first price. The same database holds refresh-token families and dynamic client registrations. Without `DATABASE_URL`, the lines, refresh tokens, and dynamic clients stay in this process, which is how the unit tests and the end-to-end test run.

`POST /oauth/register` allows 30 registrations per IP per 10 minutes. `POST /mcp` allows 300 posts per IP per minute. Past that I answer `429` with a short JSON body. The counts live in this process and reset on restart. A registered client expires after seven days and, with `DATABASE_URL` set, survives a process restart. The configured public client id does not expire.

Search results and project results include `structuredContent` plus the same JSON as text. `get_furniture` and `project_remove` need an id or a handle in the tool schema.

## Environments

Stage and prod are the two running environments. Stage apply runs after the test workflow succeeds on `main`. Prod runs the tests and then applies, and only from the manual workflow. Each environment has an Elastic IP. Caddy serves `https://<that-address-with-dashes>.sslip.io` and redirects HTTP to HTTPS. A later deploy keeps that address.

`GET /health` on that origin is the login flag for the host you are actually talking to. `signInConfigured` is true only when both GitHub client parameters are present. `revision` is the git SHA the container was built from. The repository does not contain the secret values. Put them in SSM, one set per environment:

- `/furniture-catalog-mcp/stage/github-client-id` and `/furniture-catalog-mcp/prod/github-client-id`
- `/furniture-catalog-mcp/<stage|prod>/github-client-secret`
- `/furniture-catalog-mcp/<stage|prod>/jwt-secret`

User-data and the deploy script read those parameters. A missing, empty, or placeholder value fails the deploy. The new container is not started with sign-in off or with a made-up JWT secret. `ci-deploy.sh` also requires `/health` to report `signInConfigured` true for the commit it just shipped. Locally, leaving the GitHub pair empty still turns sign-in off and search still works. The names in the table are the hosts in use today. The first apply that attaches the Elastic IP keeps that address from then on, and `terraform output https_origin` is the stable name.

| Environment | Origin | MCP |
| --- | --- | --- |
| stage | https://3-228-120-83.sslip.io | https://3-228-120-83.sslip.io/mcp |
| prod | https://3-217-54-96.sslip.io | https://3-217-54-96.sslip.io/mcp |

The GitHub OAuth app callbacks for those origins are `https://3-228-120-83.sslip.io/oauth/github/callback` and `https://3-217-54-96.sslip.io/oauth/github/callback`. The previous public addresses were assigned automatically, so they could not be kept when the Elastic IPs were attached.

## Terraform

One stack under [infra/terraform](infra/terraform), selected by `environment` (`stage` or `prod`). Each one is a `t4g.small` in the default VPC. User-data installs Docker and Caddy, builds the public image, and serves HTTPS. Names and state do not collide: `furniture-catalog-mcp-stage` and `furniture-catalog-mcp-prod`, with state keys `stage/terraform.tfstate` and `prod/terraform.tfstate`.

`.github/workflows/tests.yml` runs on pull requests and on pushes to `main`. `.github/workflows/deploy-stage.yml` applies stage after that test workflow succeeds on `main`, and can also be started by hand after its own tests. `.github/workflows/deploy-prod.yml` applies prod only from `workflow_dispatch`, and only after its tests pass. Both assume `furniture-catalog-mcp-gha` through GitHub OIDC. Apply updates the instance and the Elastic IP. It does not by itself rebuild the container. The same job then runs `infra/terraform/ci-deploy.sh`, which checks out the tested commit on the instance and rebuilds it. `/health` `revision` should match that commit.

Use an IAM user, not the account root. With the `catalog-desk` profile:

```bash
AWS_PROFILE=catalog-desk terraform -chdir=infra/terraform init -backend-config=backend-stage.hcl
AWS_PROFILE=catalog-desk terraform -chdir=infra/terraform apply -var=environment=stage
```

Prod uses `backend-prod.hcl` and `-var=environment=prod`.

The state bucket, the GitHub OIDC provider, and `furniture-catalog-mcp-gha` are `infra/bootstrap`. Apply that first with an identity that can create IAM and S3. The trust subject is `repo:<owner>@<owner id>/<repo>@<repo id>:*`. Those ids are variables on that stack. The workflows assume the role ARN this stack outputs. They do not use long-lived access keys.

Port 22 stays closed unless you set `allowed_ssh_cidr`. `key_name` is optional. State files, `*.tfvars`, and `*.pem` are gitignored.

On first boot, user-data waits until the public address is the Elastic IP, builds this repo's image, and starts `node dist/index.js`. Caddy terminates TLS for that sslip.io origin and redirects HTTP to HTTPS. `PUBLIC_BASE_URL` is that HTTPS origin. The deploy script starts Postgres 16 in a container on the same instance, with a Docker volume so the data outlives the app container, and passes `DATABASE_URL` into the app. That database holds project lines and refresh tokens. It is not RDS. The app container receives the GitHub client id, client secret, and `JWT_SECRET` from SSM. A change under `src/` is shipped by the deploy script, which rebuilds the app container on the existing instance and leaves Postgres running. The Elastic IP stays. `user_data_replace_on_change` is false, so editing user-data does not replace the instance by itself. Caddy sets `X-Forwarded-For` to the caller, and the app trusts that header only when the deploy turns that on.

More detail is in [docs/architecture.md](docs/architecture.md).
