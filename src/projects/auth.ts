export class ProjectAuthError extends Error {
  readonly code: "sign_in_required" | "sign_in_not_configured";

  constructor(code: "sign_in_required" | "sign_in_not_configured", message: string) {
    super(message);
    this.name = "ProjectAuthError";
    this.code = code;
  }
}

export function requireProjectUser(userId: string | null, signInConfigured: boolean): string {
  if (!signInConfigured) {
    throw new ProjectAuthError(
      "sign_in_not_configured",
      "Sign-in is not configured on this server. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET. Search still works without a login.",
    );
  }
  if (!userId) {
    throw new ProjectAuthError(
      "sign_in_required",
      "Sign in to use the project list. Send the bearer token this server issued.",
    );
  }
  return userId;
}
