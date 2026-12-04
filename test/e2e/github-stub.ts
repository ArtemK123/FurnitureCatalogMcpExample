import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const STUB_TOKEN = "gh-stub-do-not-store";
const STUB_CODE = "gh-code-do-not-log";

export function startGithubStub(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("stub did not bind"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () =>
          new Promise((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
          }),
      });
    });
  });
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method === "GET" && url.pathname === "/authorize") {
    const redirectUri = url.searchParams.get("redirect_uri");
    const state = url.searchParams.get("state");
    if (!redirectUri || !state) {
      res.writeHead(400).end("missing redirect");
      return;
    }
    const back = new URL(redirectUri);
    back.searchParams.set("code", STUB_CODE);
    back.searchParams.set("state", state);
    res.writeHead(302, { location: back.toString() }).end();
    return;
  }
  if (req.method === "POST" && url.pathname === "/access_token") {
    await drain(req);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ access_token: STUB_TOKEN, token_type: "bearer" }));
    return;
  }
  if (req.method === "GET" && url.pathname === "/user") {
    if (req.headers.authorization !== `Bearer ${STUB_TOKEN}`) {
      res.writeHead(401).end("nope");
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: 4242, login: "playground" }));
    return;
  }
  res.writeHead(404).end();
}

function drain(req: IncomingMessage): Promise<void> {
  return new Promise((resolve, reject) => {
    req.on("data", () => undefined);
    req.on("end", () => resolve());
    req.on("error", reject);
  });
}

export const githubStubMarkers = { token: STUB_TOKEN, code: STUB_CODE };
