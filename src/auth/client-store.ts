export type StoredClient = {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  expiresAt: number;
};

export interface ClientRepository {
  save(client: StoredClient): Promise<void>;
  find(clientId: string): Promise<StoredClient | null>;
}
