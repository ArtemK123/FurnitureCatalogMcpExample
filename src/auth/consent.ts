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
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Allow this catalog login</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      min-height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem 1rem;
      background: #f3f1ee;
      color: #1f1d1a;
      font-family: system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      font-size: 1rem;
      line-height: 1.45;
    }
    main {
      width: 100%;
      max-width: 24rem;
      background: #fff;
      border: 1px solid #e4e0da;
      border-radius: 0.75rem;
      padding: 1.75rem 1.5rem 1.5rem;
    }
    h1 {
      margin: 0 0 0.5rem;
      font-size: 1.25rem;
      font-weight: 600;
      line-height: 1.3;
    }
    p {
      margin: 0 0 1.25rem;
      color: #44403c;
    }
    dl { margin: 0 0 1.5rem; }
    .field {
      padding: 0.65rem 0;
      border-top: 1px solid #eeeae6;
    }
    .field:last-child { border-bottom: 1px solid #eeeae6; }
    dt {
      margin: 0;
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: #6b6560;
    }
    dd {
      margin: 0.15rem 0 0;
      overflow-wrap: anywhere;
    }
    form {
      display: flex;
      flex-wrap: wrap;
      gap: 0.75rem;
    }
    button {
      flex: 1 1 8.5rem;
      min-height: 2.75rem;
      padding: 0.65rem 1rem;
      border-radius: 0.5rem;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    button:focus {
      outline: 2px solid #1d4ed8;
      outline-offset: 2px;
    }
    button[value="allow"] {
      background: #1f1d1a;
      color: #fff;
      border: 1px solid #1f1d1a;
    }
    button[value="deny"] {
      background: #fff;
      color: #1f1d1a;
      border: 1px solid #cfc9c2;
    }
    @media (max-width: 28rem) {
      main { padding: 1.5rem 1.25rem 1.25rem; }
      form { flex-direction: column; }
      button { width: 100%; }
    }
  </style>
</head>
<body>
  <main>
    <h1>Allow this catalog login</h1>
    <p>This server will ask GitHub who you are, then give the client below a token for your project list.</p>
    <dl>
      <div class="field">
        <dt>Client</dt>
        <dd>${client}</dd>
      </div>
      <div class="field">
        <dt>Redirect</dt>
        <dd>${redirect}</dd>
      </div>
      <div class="field">
        <dt>Scope</dt>
        <dd>${scopes}</dd>
      </div>
      <div class="field">
        <dt>GitHub scope</dt>
        <dd>${githubScope}</dd>
      </div>
    </dl>
    <form method="post" action="/oauth/consent">
      <input type="hidden" name="state" value="${state}">
      <button type="submit" name="decision" value="allow">Continue to GitHub</button>
      <button type="submit" name="decision" value="deny">Decline</button>
    </form>
  </main>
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
