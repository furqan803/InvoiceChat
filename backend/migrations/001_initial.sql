CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL, password_hash text NOT NULL,
 state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','purging','deleting'))
);
CREATE TABLE auth_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, expires_at timestamptz NOT NULL
);
CREATE TABLE api_keys (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('openai','anthropic','gemini')), label text NOT NULL, ciphertext bytea NOT NULL, mask text NOT NULL, UNIQUE(user_id,id)
);
CREATE TABLE provider_settings (
 user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, purpose text NOT NULL CHECK(purpose IN ('chat','vision','embedding')),
 key_id uuid NOT NULL, model text NOT NULL, dimension integer, PRIMARY KEY(user_id,purpose), FOREIGN KEY(user_id,key_id) REFERENCES api_keys(user_id,id) ON DELETE CASCADE
);
CREATE TABLE documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 name text NOT NULL, storage_key text UNIQUE NOT NULL, mime text NOT NULL, size integer NOT NULL,
 status text NOT NULL DEFAULT 'Uploaded' CHECK(status IN ('Uploaded','Processing','Ready','Failed','Deleting')),
 error text, pages integer, embedding_model text, dimension integer, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,id)
);
CREATE TABLE chunks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, document_id uuid NOT NULL, page integer NOT NULL, content text NOT NULL,
 embedding vector NOT NULL, embedding_model text NOT NULL, dimension integer NOT NULL CHECK(dimension = vector_dims(embedding)),
 FOREIGN KEY(user_id,document_id) REFERENCES documents(user_id,id) ON DELETE CASCADE
);
CREATE INDEX chunks_lookup ON chunks(user_id,embedding_model,dimension);
CREATE INDEX documents_owner ON documents(user_id,created_at DESC);
CREATE TABLE invoices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, document_id uuid NOT NULL UNIQUE,
 vendor text, invoice_number text, invoice_date date, due_date date, currency text,
 subtotal numeric(20,4), tax numeric(20,4), total numeric(20,4), corrected boolean NOT NULL DEFAULT false,
 UNIQUE(user_id,id), FOREIGN KEY(user_id,document_id) REFERENCES documents(user_id,id) ON DELETE CASCADE
);
CREATE INDEX invoices_owner ON invoices(user_id,invoice_date DESC);
CREATE TABLE invoice_items (
 user_id uuid NOT NULL, invoice_id uuid NOT NULL, position integer NOT NULL, description text, quantity numeric(20,4), unit_price numeric(20,4), amount numeric(20,4),
 PRIMARY KEY(invoice_id,position), FOREIGN KEY(user_id,invoice_id) REFERENCES invoices(user_id,id) ON DELETE CASCADE
);
CREATE TABLE chat_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, title text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(user_id,id)
);
CREATE TABLE chat_messages (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id uuid NOT NULL, session_id uuid NOT NULL,
 role text NOT NULL CHECK(role IN ('user','assistant')), content text NOT NULL, citations jsonb NOT NULL DEFAULT '[]',
 created_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(user_id,session_id) REFERENCES chat_sessions(user_id,id) ON DELETE CASCADE
);
CREATE INDEX chat_history ON chat_messages(user_id,session_id,id);
CREATE TABLE jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('process','reembed','delete','purge','account')),
 document_id uuid, document_ids uuid[], receipt_hash text,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed','cancelled')),
 attempts integer NOT NULL DEFAULT 0, claim uuid, lease_until timestamptz, error text,
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
 FOREIGN KEY(user_id,document_id) REFERENCES documents(user_id,id) ON DELETE CASCADE
);
CREATE INDEX job_queue ON jobs(state,created_at);
CREATE UNIQUE INDEX one_document_job ON jobs(document_id) WHERE state IN ('queued','running') AND document_id IS NOT NULL;
CREATE TABLE deletion_receipts (
 token_hash text PRIMARY KEY, state text NOT NULL, error text, created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
-- Missing tenant context is denied for the API role, never treated as a wildcard.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['api_keys','provider_settings','documents','chunks','invoices','invoice_items','chat_sessions','chat_messages','jobs'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format($policy$CREATE POLICY tenant ON %I USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid OR (current_user = 'invoice_worker' AND nullif(current_setting('app.user_id', true), '') IS NULL))$policy$, t);
 END LOOP;
END $$;
