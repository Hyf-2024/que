CREATE TABLE tables_live (
  id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL, payload TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX table_expiry ON tables_live(expires);
