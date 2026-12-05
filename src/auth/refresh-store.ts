export type RefreshSession = {
  familyId: string;
  clientId: string;
  userId: string;
  login: string;
  resource: string;
  expiresAt: number;
};

export type RotateResult =
  | { status: "ok"; session: RefreshSession }
  | { status: "reuse" }
  | { status: "invalid" };

export interface RefreshRepository {
  save(tokenHash: string, session: RefreshSession): Promise<void>;
  rotate(
    oldHash: string,
    newHash: string,
    clientId: string,
    now: number,
    expiresAt: number,
  ): Promise<RotateResult>;
}
