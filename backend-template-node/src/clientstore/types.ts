export interface ClientRecord {
  id: string;
  name: string;
  secret: string;
}

/** Contract every secret source (fs, database, vault, ...) must implement. */
export interface ClientSecretProvider {
  /** `clientId` is the client's `name`. Returns undefined for unknown clients. */
  findByClientId(clientId: string): Promise<ClientRecord | undefined>;
}
