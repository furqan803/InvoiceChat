import os
from pathlib import Path
import psycopg
from psycopg import sql

with psycopg.connect(os.environ['DATABASE_URL']) as conn:
    conn.execute('SELECT pg_advisory_xact_lock(735811)')
    conn.execute('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)')
    for path in sorted(Path(__file__).with_name('migrations').glob('*.sql')):
        if not conn.execute('SELECT 1 FROM schema_migrations WHERE name=%s', (path.name,)).fetchone():
            conn.execute(path.read_text())
            conn.execute('INSERT INTO schema_migrations VALUES (%s)', (path.name,))

    for role, env in [('invoice_api','DB_API_PASSWORD'),('invoice_worker','DB_WORKER_PASSWORD')]:
        password = os.environ[env]
        if len(password) < 20:
            raise RuntimeError(f'{env} must contain at least 20 characters')
        ident = sql.Identifier(role)
        if not conn.execute('SELECT 1 FROM pg_roles WHERE rolname=%s',(role,)).fetchone():
            conn.execute(sql.SQL('CREATE ROLE {} LOGIN').format(ident))
        conn.execute(sql.SQL('ALTER ROLE {} NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD {}').format(ident,sql.Literal(password)))
        conn.execute(sql.SQL('GRANT USAGE ON SCHEMA public TO {}').format(ident))
        conn.execute(sql.SQL('GRANT SELECT, INSERT, UPDATE, DELETE ON users,auth_sessions,api_keys,provider_settings,documents,chunks,invoices,invoice_items,chat_sessions,chat_messages,jobs,deletion_receipts TO {}').format(ident))
        conn.execute(sql.SQL('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO {}').format(ident))
