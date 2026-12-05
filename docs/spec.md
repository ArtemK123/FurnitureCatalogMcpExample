# Furniture catalog MCP

This is the contract for the playground. Each behavior has an id. The unit tests and the end-to-end test cite those ids in their names.

Prices are the mock catalog's USD amounts.

## Transport

### SPEC-01 Streamable HTTP

`POST /mcp` speaks [MCP](https://modelcontextprotocol.io) over Streamable HTTP using `@modelcontextprotocol/sdk`.

A caller sends `Accept: application/json, text/event-stream` and `Content-Type: application/json`.

`initialize` returns server info `furniture-catalog`. `tools/list` returns only these tools, in any order:

- `find_furniture`
- `get_furniture`
- `project_add`
- `project_remove`
- `project_list`
- `project_total`

`GET /mcp` and `DELETE /mcp` return 405. This process does not keep an MCP session id. Each POST stands on its own.

### SPEC-22 Health

`GET /health` returns `200` and JSON `{ "ok": true, "signInConfigured": <boolean>, "revision": "<git sha or unknown>" }`.

`signInConfigured` is true only when both `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` are set. That is the login flag. `revision` is `GIT_SHA` when the process was started with it, otherwise `unknown`.

## Catalog tools

Search and detail do not require a bearer token (SPEC-15).

The catalog is Shopify's Haven & Hearth mock Storefront API, `POST https://furniture.mock.shop/api`. Nothing from that catalog is copied into this repo. The server fetches it at runtime.

### SPEC-02 find_furniture inputs

`find_furniture` accepts:

| Field | Type | Meaning |
| --- | --- | --- |
| `brief` | string | Plain language. Words become the keyword when `keyword` is omitted. `under 400` or `below $400` sets `maxPrice` when that field was omitted. `in stock` or `available only` turns on `availableOnly`. |
| `keyword` | string | Words that must show up on the piece. |
| `category` | string | Matched against product type, tags, and title. |
| `maxPrice` | number | Maximum price in USD. |
| `availableOnly` | boolean | Keep only `availableForSale` pieces. Default false. |
| `limit` | integer | 1 to 20. Default 8. |

Filler words such as "the" and "please" are dropped from the keyword. A price phrase is not searched as a word.

### SPEC-03 Filters applied here

Category, max price, and availability are **not** sent inside the GraphQL `products(query:)` string. Search reads Shopify pages of 50 (`products(first: 50)` with `after`) and applies those filters in this process to every page it reads. It stops at the end of the catalog or after 8 pages, whichever comes first.

`maxPrice` compares the catalog minimum variant price. A piece over the cap is dropped. A lower cap returns fewer pieces than the same keyword with no cap.

### SPEC-04 Keyword

When a keyword is present, it is sent as `products(query:)`. The same words must also appear in the title, handle, product type, tags, or description of each hit that I return. I do that because the mock query has been loose, and the short list should still match the words.

### SPEC-15 No login for search or detail

`find_furniture` and `get_furniture` succeed with no `Authorization` header.

### SPEC-23 USD amounts

Each hit includes `priceUsd` as a decimal string with two places (`"229.00"`) and a one-line `reason` that says `USD` when the catalog currency is USD. The figure is the catalog's own amount.

### find_furniture result

```json
{
  "items": [
    {
      "id": "gid://shopify/Product/1",
      "handle": "example-handle",
      "title": "Example",
      "priceUsd": "229.00",
      "currency": "USD",
      "available": true,
      "imageUrl": "https://example.test/image.jpg",
      "reason": "Matches \"chair\", 229.00 USD, available."
    }
  ],
  "total": 1,
  "truncated": false,
  "withheld": false
}
```

An empty `items` array is a successful search.

### SPEC-29 Search completeness

`items` is at most `limit` of the matches in the pages that were read. `total` is how many matches those pages contained. `truncated` is true when Shopify still had another page that was not read. `withheld` is true when `items` is shorter than `total`, or when `truncated` is true. A client can rely on `withheld` to know that more matches were not returned.

### SPEC-05 get_furniture

Input is `id` and/or `handle`. At least one is required. If both are sent, id is tried first.

Result:

- `id`, `handle`, `title`, `description`
- `priceUsd`, `currency` (the minimum variant price)
- `imageUrl`
- `availableForSale`
- `variants[]` with `id`, `title`, `availableForSale`, `priceUsd`, `currency`, and `options` (`name` and `value`, for example wood finish)

### SPEC-06 get_furniture errors

- Neither `id` nor `handle`: the tool schema rejects the call. The message asks for a product id or a handle. `project_remove` uses the same schema rule.
- Unknown id and handle: `I could not find that piece in the catalog.`
- Catalog network or GraphQL failure: a short error. The upstream body is not pasted through.

### SPEC-24 No cart

The GraphQL documents only read products. They do not call the mock cart or checkout.

## Project list

The list is keyed by the signed-in user id (the GitHub numeric id in the JWT `sub`). When `DATABASE_URL` is set, the rows live in Postgres (SPEC-14). A new store is empty. Restarting the process keeps the lines when that database is still there. Quantity and the snapshotted unit price are columns on the row. Adding or removing a line runs in one database transaction. Without `DATABASE_URL`, the same repository keeps the rows in memory for this process only. The tests use that.

One line per product id and variant id (SPEC-27). `quantity` is a whole number from 1 to 99 and defaults to 1. Adding the same product and variant again adds to the quantity, returns `alreadyThere: true`, and does not create a second line. The snapshotted USD unit price is the chosen variant's price at the first add. A later add does not replace that snapshot. When `variantId` is omitted and the product has USD variants, the lowest-priced variant is chosen, and ties break by variant id. The total is the sum of unit price times quantity.

### SPEC-07 project_add

Input: `id` and/or `handle`, optional `variantId`, optional `quantity`. The piece must exist and be priced in USD. `variantId`, when sent, must be one of that piece's variants.

Result: `{ "userId", "login", "alreadyThere": false, "item": { "id", "handle", "title", "variantId", "variantTitle", "options", "quantity", "priceUsd", "lineUsd", "imageUrl" } }`.

`userId` is the GitHub numeric id from the bearer token. `login` is the GitHub login from that token, or null when the token has none. `priceUsd` is the snapshotted unit price. `lineUsd` is that unit price times `quantity`.

### SPEC-08 project_remove

Input: `id` or `handle`, and `variantId` when more than one variant of that piece is on the list. Removes that line. Unknown pieces return `That piece is not on the project list.` Several matching lines without `variantId` ask for the variant id.

The result includes `userId`, `login`, and `removed` with the same item fields as `project_add`.

### SPEC-09 project_list

Result: `{ "userId", "login", "items": [ ... ] }` for the current user only. Another user's list is not included (SPEC-13).

### SPEC-10 project_total

Result: `{ "userId", "login", "currency": "USD", "amount": "12.50" }`. `amount` is the sum of the snapshotted USD unit prices times quantities. An empty list totals `0.00`.

### SPEC-11 Missing token

When GitHub login **is** configured, `project_add`, `project_remove`, `project_list`, and `project_total` without a bearer token do not run. `POST /mcp` returns **401** and:

```
WWW-Authenticate: Bearer realm="furniture-catalog", scope="projects", resource_metadata="<origin>/.well-known/oauth-protected-resource"
```

The body is `{ "error": "sign_in_required", "error_description": "..." }`.

`scope="projects"` is the step-up signal. One completed login is enough: the next project call that sends that bearer token runs, and the result includes the GitHub id the token proved. A second login is not required.

A bearer token that does not verify is `401` with `invalid_token`, including on search.

### SPEC-12 Sign-in not configured

If `GITHUB_CLIENT_ID` or `GITHUB_CLIENT_SECRET` is unset, project tools return an error whose text says sign-in is not configured and that search still works. The HTTP status stays 200 so a caller is not pushed into a login that cannot succeed. `find_furniture` and `get_furniture` still work.

## OAuth 2.1

This process is the authorization server. GitHub is only the login identity provider, with scope `read:user`. I do not store the GitHub access token and I do not log codes or tokens.

### SPEC-16 Protected resource metadata (RFC 9728)

`GET /.well-known/oauth-protected-resource` and `GET /.well-known/oauth-protected-resource/mcp` return:

- `resource`: `<origin>/mcp`
- `authorization_servers`: `[<origin>]`
- `bearer_methods_supported`: `["header"]`
- `scopes_supported`: `["projects"]`

### SPEC-17 Authorization server metadata (RFC 8414)

`GET /.well-known/oauth-authorization-server` returns the issuer, `authorization_endpoint` (`/oauth/authorize`), `token_endpoint` (`/oauth/token`), `registration_endpoint` (`/oauth/register`), response type `code`, grants `authorization_code` and `refresh_token`, `code_challenge_methods_supported: ["S256"]`, `token_endpoint_auth_methods_supported: ["none"]`, and `authorization_response_iss_parameter_supported: true`.

### SPEC-18 Dynamic client registration (RFC 7591)

`POST /oauth/register` with JSON. I only register public apps (`token_endpoint_auth_method` omitted or `none`). `redirect_uris` is required, 1 to 10 URLs. Each URL must be `https`, loopback `http` (`localhost` or `127.0.0.1`), `cursor:`, or `vscode:`. No fragments and no userinfo.

Success is `201` with `client_id`, `redirect_uris`, `grant_types`, `response_types: ["code"]`, and `token_endpoint_auth_method: "none"`.

Dynamic clients are stored with the project lines and refresh-token families. When `DATABASE_URL` is set, that store is Postgres, so a `pub_…` registration survives a process restart. A dynamic client expires after seven days, the same horizon as a refresh token, and an expired client is rejected. The configured `OAUTH_PUBLIC_CLIENT_ID` does not expire. Without `DATABASE_URL`, registrations stay in this process, which is what the tests use. `POST /oauth/register` allows 30 calls per IP per 10 minutes. `POST /mcp` allows 300 calls per IP per minute. The 429 body is `{ "error": "too_many_requests", "error_description": "Slow down and try again." }`. Counts reset when the process restarts. `X-Forwarded-For` is used only when `TRUST_CADDY_FORWARDED_FOR=1`.

### SPEC-19 PKCE S256

`/oauth/authorize` requires `response_type=code`, `code_challenge`, and `code_challenge_method=S256`. `plain` or a missing challenge redirects back with `error=invalid_request` when the redirect URL is one I already trust. Otherwise I return 400 and do not redirect.

When the request is valid, I do not send the browser to GitHub yet. I return a page that names the client, the redirect URL, the `projects` scope, and the GitHub scope `read:user`. That response sets `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, and it sets a `SameSite=Lax` cookie that binds this browser to the attempt. I do not create the state I will send to GitHub until the user approves. A POST to `/oauth/consent` with `decision=allow` has to present that cookie and a matching `Origin` (or same-site Fetch Metadata). Only then do I continue to GitHub. A missing cookie or a cross-site Origin is rejected and does not redirect to GitHub. Decline redirects back with `access_denied` when the same cookie and origin check pass. The GitHub callback checks the same cookie. PKCE and the caller's `state` are unchanged.

The token request must send `code_verifier`. I check `BASE64URL(SHA256(verifier))` against the challenge. A mismatch is `invalid_grant` and the code is burned.

`state` is required. I send my own state to GitHub and return the caller's state at the end.

### SPEC-21 Pre-registered public client id

If `OAUTH_PUBLIC_CLIENT_ID` is set, that id is accepted without registration. When `OAUTH_PUBLIC_CLIENT_REDIRECT_URIS` is empty, redirect URLs for that id follow the same https / loopback / app-scheme rule. When the list is set, the redirect URL must match one entry exactly.

### SPEC-25 GitHub callback

The callback path is `/oauth/github/callback`. It is the `redirect_uri` I send to GitHub. The GitHub OAuth app has to be created after this server has a public HTTPS URL, and that URL plus this path is the callback. I do not ship a GitHub client secret.

### SPEC-20 Our JWT

`POST /oauth/token` with `grant_type=authorization_code` returns:

- `access_token`: an HS256 JWT
- `token_type`: `Bearer`
- `expires_in`: about 15 minutes (`900` unless `JWT_TTL_SECONDS` is set)
- `refresh_token`
- `scope`: `projects`

The JWT `sub` is the GitHub numeric user id. The JWT also carries `login`, the GitHub login read while exchanging the code. `aud` is `<origin>/mcp`. The GitHub access token is not in the response and is not written to the log. Project tools echo `sub` as `userId` and `login` as `login`.

The response sets `Cache-Control: no-store`.

The authorization redirect, including errors, adds `iss` set to the issuer (RFC 9207).

`resource` is required on `/oauth/authorize` and on `/oauth/token`. It must be `<origin>/mcp`. A missing or different resource is `invalid_target`.

### SPEC-26 Refresh tokens

`grant_type=refresh_token` rotates the refresh token and returns a new JWT. Refresh tokens last up to seven days. When `DATABASE_URL` is set they live in Postgres and survive a process restart. The dynamic client is stored in that same database, so refreshing a `pub_…` client still works after a process restart. Access tokens stay JWTs signed by `JWT_SECRET`. Presenting a refresh token that was already rotated returns `invalid_grant` and revokes the rest of that family, including the successor.

### SPEC-28 GitHub URLs are configuration

`GITHUB_AUTHORIZE_URL`, `GITHUB_TOKEN_URL`, and `GITHUB_USER_URL` default to GitHub. A test can point them at a local stub. The same `node dist/index.js` entrypoint is used either way.

### Authorize errors

| Case | What I do |
| --- | --- |
| Unknown `client_id`, or a redirect URL I will not use | 400 JSON, no redirect |
| PKCE, state, scope, or resource problem, and the redirect URL is allowed | Redirect with `error`, the caller's `state`, and `iss` |
| GitHub env vars unset | Redirect `server_error` with `Sign-in is not configured on this server.` |
| GitHub login declined | Redirect `access_denied` |
| Expired login attempt | 400 JSON |

`resource` is required and must be `<origin>/mcp`. The scope is `projects` or empty.

Tool results for `find_furniture`, `get_furniture`, `project_add`, `project_remove`, `project_list`, and `project_total` publish an output schema. The call returns `structuredContent` and the same JSON as text.

## What I do not do

No compare tool. No cart. No checkout. Project tools do not run anonymously when login is configured.
