export const GITHUB_CALLBACK_PATH = "/oauth/github/callback";

export function githubCallbackUrl(publicBaseUrl: string): string {
  return `${publicBaseUrl}${GITHUB_CALLBACK_PATH}`;
}

// The GitHub access token never leaves this function. I only keep the numeric user id.
export async function exchangeGithubCode(input: {
  tokenUrl: string;
  userUrl: string;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<{ userId: string }> {
  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(input.tokenUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "furniture-catalog-mcp",
      },
      body: JSON.stringify({
        client_id: input.clientId,
        client_secret: input.clientSecret,
        code: input.code,
        redirect_uri: input.redirectUri,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error("GitHub token exchange failed");
  }
  if (!tokenResponse.ok) throw new Error("GitHub token exchange failed");

  let accessToken: string;
  try {
    const body = (await tokenResponse.json()) as { access_token?: unknown };
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new Error("GitHub token exchange failed");
    }
    accessToken = body.access_token;
  } catch (error) {
    if (error instanceof Error && error.message === "GitHub token exchange failed") throw error;
    throw new Error("GitHub token exchange failed", { cause: error });
  }

  try {
    const userResponse = await fetch(input.userUrl, {
      redirect: "error",
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${accessToken}`,
        "user-agent": "furniture-catalog-mcp",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!userResponse.ok) throw new Error("GitHub user lookup failed");
    const user = (await userResponse.json()) as { id?: unknown };
    if (typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) {
      throw new Error("GitHub user lookup failed");
    }
    return { userId: String(user.id) };
  } catch (error) {
    if (error instanceof Error && error.message === "GitHub user lookup failed") throw error;
    throw new Error("GitHub user lookup failed", { cause: error });
  }
}
