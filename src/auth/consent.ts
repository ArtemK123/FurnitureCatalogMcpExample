export function consentPage(input: {
  clientLabel: string;
  redirectUri: string;
  scopes: string;
  githubScope: string;
  state: string;
}): string {
  const client = escapeHtml(input.clientLabel);
  const redirect = escapeHtml(input.redirectUri);
  const scopes = escapeHtml(input.scopes);
  const githubScope = escapeHtml(input.githubScope);
  const state = escapeHtml(input.state);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Allow this catalog login</title>
</head>
<body>
  <h1>Allow this catalog login</h1>
  <p>This server will ask GitHub who you are, then give the client below a token for your project list.</p>
  <dl>
    <dt>Client</dt>
    <dd>${client}</dd>
    <dt>Redirect</dt>
    <dd>${redirect}</dd>
    <dt>Scope</dt>
    <dd>${scopes}</dd>
    <dt>GitHub scope</dt>
    <dd>${githubScope}</dd>
  </dl>
  <form method="post" action="/oauth/consent">
    <input type="hidden" name="state" value="${state}">
    <button type="submit" name="decision" value="allow">Continue to GitHub</button>
    <button type="submit" name="decision" value="deny">Decline</button>
  </form>
</body>
</html>
`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
