// ---------------------------------------------------------------------------
// Auth types
// ---------------------------------------------------------------------------

export type Project = {
  id: string;
  name: string;
  apiKeyHash: string;
  createdAt: string;
  /** Local purpose/persona data: which host identities this credential may access.
   * Default [] = no persona scope, including generic SDK projects. */
  purposeScopeIds?: string[];
};

export type ApiKeyInfo = {
  projectId: string;
  prefix: string;
};
