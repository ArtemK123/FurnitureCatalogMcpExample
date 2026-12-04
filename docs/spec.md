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

`GET /health` returns `200` and JSON `{ "ok": true, "signInConfigured": <boolean> }`.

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

Category, max price, and availability are **not** sent inside the GraphQL `products(query:)` string. They are applied in this process to the products that search returned.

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
  ]
}
```

An empty `items` array is a successful search.

### SPEC-05 get_furniture

Input is `id` and/or `handle`. At least one is required. If both are sent, id is tried first.

Result:

- `id`, `handle`, `title`, `description`
- `priceUsd`, `currency` (the minimum variant price)
- `imageUrl`
- `availableForSale`
- `variants[]` with `id`, `title`, `availableForSale`, `priceUsd`, `currency`, and `options` (`name` and `value`, for example wood finish)

### SPEC-06 get_furniture errors

- Neither `id` nor `handle`: error text asking for one of them.
- Unknown id and handle: `I could not find that piece in the catalog.`
- Catalog network or GraphQL failure: a short error. The upstream body is not pasted through.

### SPEC-24 No cart

The GraphQL documents only read products. They do not call the mock cart or checkout.

## Project list

The list is in memory, keyed by the signed-in user id (the GitHub numeric id in the JWT `sub`). It is empty when the process starts (SPEC-14). Restarting the process drops every list.

One line per product (SPEC-27). Adding the same id again returns `alreadyThere: true` and does not duplicate the line. The snapshotted USD price is the minimum variant price at add time.

### SPEC-07 project_add

Input: `id` and/or `handle`. The piece must exist and be priced in USD.

Result: `{ "alreadyThere": false, "item": { "id", "handle", "title", "priceUsd", "imageUrl" } }`.

### SPEC-08 project_remove

Input: `id` or `handle`. Removes that line. Unknown pieces return `That piece is not on the project list.`

### SPEC-09 project_list

Result: `{ "items": [ ... ] }` for the current user only. Another user's list is not included (SPEC-13).

### SPEC-10 project_total

Result: `{ "currency": "USD", "amount": "12.50" }`. `amount` is the sum of the snapshotted USD prices. An empty list totals `0.00`.

### SPEC-11 Missing token

When GitHub login **is** configured, `project_add`, `project_remove`, `project_list`, and `project_total` without a bearer token do not run. `POST /mcp` returns **401** and:

```
WWW-Authenticate: Bearer realm="furniture-catalog", resource_metadata="<origin>/.well-known/oauth-protected-resource"
```

The body is `{ "error": "sign_in_required", "error_description": "..." }`.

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

`GET /.well-known/oauth-authorization-server` returns the issuer, `authorization_endpoint` (`/oauth/authorize`), `token_endpoint` (`/oauth/token`), `registration_endpoint` (`/oauth/register`), response type `code`, grants `authorization_code` and `refresh_token`, `code_challenge_methods_supported: ["S256"]`, and `token_endpoint_auth_methods_supported: ["none"]`.

### SPEC-18 Dynamic client registration (RFC 7591)

`POST /oauth/register` with JSON. I only register public apps (`token_endpoint_auth_method` omitted or `none`). `redirect_uris` is required, 1 to 10 URLs. Each URL must be `https`, loopback `http` (`localhost` or `127.0.0.1`), `cursor:`, or `vscode:`. No fragments and no userinfo.

Success is `201` with `client_id`, `redirect_uris`, `grant_types`, `response_types: ["code"]`, and `token_endpoint_auth_method: "none"`.

Registrations live in memory and disappear on restart.

### SPEC-19 PKCE S256

`/oauth/authorize` requires `response_type=code`, `code_challenge`, and `code_challenge_method=S256`. `plain` or a missing challenge redirects back with `error=invalid_request` when the redirect URL is one I already trust. Otherwise I return 400 and do not redirect.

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

The JWT `sub` is the GitHub numeric user id. `aud` is `<origin>/mcp`. The GitHub access token is not in the response and is not written to the log.

The response sets `Cache-Control: no-store`.

### SPEC-26 Refresh tokens

`grant_type=refresh_token` rotates the refresh token and returns a new JWT. Refresh tokens live in memory for up to seven days and die on restart. A used refresh token cannot be reused.

### SPEC-28 GitHub URLs are configuration

`GITHUB_AUTHORIZE_URL`, `GITHUB_TOKEN_URL`, and `GITHUB_USER_URL` default to GitHub. A test can point them at a local stub. The same `node dist/index.js` entrypoint is used either way.

### Authorize errors

| Case | What I do |
| --- | --- |
| Unknown `client_id`, or a redirect URL I will not use | 400 JSON, no redirect |
| PKCE, state, scope, or resource problem, and the redirect URL is allowed | Redirect with `error` and the caller's `state` |
| GitHub env vars unset | Redirect `server_error` with `Sign-in is not configured on this server.` |
| GitHub login declined | Redirect `access_denied` |
| Expired login attempt | 400 JSON |

`resource`, when sent, must be `<origin>/mcp`. The scope is `projects` or empty.

## What I do not do

No compare tool. No cart. No checkout. Project tools do not run anonymously when login is configured.
