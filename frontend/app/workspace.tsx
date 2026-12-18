'use client';

import {
  Camera,
  ChevronRight,
  CircleCheck,
  Clock,
  CloudUpload,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  KeyRound,
  LogOut,
  Menu,
  MessageSquare,
  ReceiptText,
  Shield,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api,
  ApiError,
  Badge,
  Brand,
  Busy,
  day,
  message,
  Modal,
  Notice,
  size,
  source,
} from './shared';
import type { Doc, Removal, User } from './shared';
import { ProviderSettings } from './provider-settings';
import { Chat } from './chat-view';
import { Invoices } from './invoice-view';

type DeleteKind = 'delete' | 'purge' | 'account';

const NAV_ITEMS = [
  { path: '/', label: 'Documents', icon: FolderOpen },
  { path: '/invoices', label: 'Invoices', icon: ReceiptText },
  { path: '/chat', label: 'Chat', icon: MessageSquare },
  { path: '/settings/providers', label: 'AI Providers', icon: KeyRound },
  { path: '/settings/privacy', label: 'Privacy & Data', icon: Shield },
];

const REMOVAL_LABELS: Record<string, string> = {
  delete: 'Document deletion',
  purge: 'Delete all workspace data',
  account: 'Delete account',
};

function Auth({
  signup,
  onLogin,
  failure,
}: {
  signup: boolean;
  onLogin: (user: User) => void;
  failure: string;
}) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);

  return (
    <main className="auth-shell">
      <div className="auth-wrap">
        <div className="auth-brand">
          <Brand />
        </div>

        <section className="auth-card">
          <div className="auth-header">
            <h1>{signup ? 'Create your account' : 'Sign in'}</h1>
            <p>
              {signup
                ? 'Set up a private workspace for your invoices and documents.'
                : 'Sign in to your InvoiceChat workspace.'}
            </p>
          </div>

          <Notice>{err || failure}</Notice>

          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              setErr('');
              setBusy(true);
              try {
                const user = await api<User>(
                  `/auth/${signup ? 'signup' : 'login'}`,
                  'POST',
                  Object.fromEntries(form)
                );
                onLogin(user);
              } catch (error) {
                setErr(message(error));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label>
              Email address
              <input
                name="email"
                type="email"
                placeholder="name@company.com"
                required
                maxLength={254}
                autoComplete="email"
              />
            </label>

            <label>
              Password
              <span className="password-wrap">
                <input
                  name="password"
                  type={visible ? 'text' : 'password'}
                  placeholder={signup ? 'At least 12 characters' : 'Enter password'}
                  minLength={12}
                  maxLength={128}
                  required
                  autoComplete={signup ? 'new-password' : 'current-password'}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={visible ? 'Hide password' : 'Show password'}
                  onClick={() => setVisible((v) => !v)}
                >
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </span>
            </label>

            <button className="button primary auth-submit" disabled={busy}>
              {busy ? <Busy /> : signup ? 'Create account' : 'Sign in'}
            </button>
          </form>

          <div className="auth-switch">
            {signup ? 'Already have an account?' : 'Need an account?'}{' '}
            <Link href={signup ? '/login' : '/signup'} onClick={() => setErr('')}>
              {signup ? 'Sign in' : 'Create an account'}
            </Link>
          </div>
        </section>

        <p className="auth-foot">
          Private document workspace · Bring your own provider API keys
        </p>
      </div>
    </main>
  );
}

export function Workspace({ screen }: { screen: string }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [loadErr, setLoadErr] = useState('');
  const [notice, setNotice] = useState('');
  const [menu, setMenu] = useState(false);
  const [deleteIntent, setDeleteIntent] = useState<{
    kind: DeleteKind;
    ids: string[];
  } | null>(null);
  const [accountReceipt, setAccountReceipt] = useState('');

  const refreshUser = useCallback(async () => {
    try {
      const current = await api<User>('/auth/me');
      setUser(current);
    } catch (error) {
      setUser(null);
      if (!(error instanceof ApiError && error.status === 401)) {
        setLoadErr(message(error));
      }
    }
  }, []);

  useEffect(() => {
    setAccountReceipt(
      sessionStorage.getItem('invoicechat-deletion-receipt') || ''
    );
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    setMenu(false);
  }, [screen]);

  const loadDocs = useCallback(async () => {
    try {
      const rows = await api<Doc[]>('/documents');
      setDocs(rows);
      setLoadErr('');
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 409)) {
        void refreshUser();
      } else {
        setLoadErr(message(error));
      }
    }
  }, [refreshUser]);

  useEffect(() => {
    if (!user || user.state !== 'active') {
      setDocs([]);
      return;
    }
    void loadDocs();
    const timer = setInterval(() => {
      if (!document.hidden) void loadDocs();
    }, 4000);
    return () => clearInterval(timer);
  }, [user?.id, user?.state, loadDocs]);

  useEffect(() => {
    if (!user || user.state === 'active') return;
    const id = setInterval(() => void refreshUser(), 4500);
    return () => clearInterval(id);
  }, [user?.state, refreshUser]);

  const declareDelete = (kind: DeleteKind, ids: string[] = []) => {
    setNotice('');
    setDeleteIntent({ kind, ids });
  };

  if (user === undefined) {
    return (
      <main className="splash">
        <Brand />
        <Busy />
      </main>
    );
  }

  if (!user && !(screen === 'settings/privacy' && accountReceipt)) {
    return (
      <Auth
        signup={screen === 'signup'}
        failure={loadErr}
        onLogin={(loggedIn) => {
          setUser(loggedIn);
          setLoadErr('');
          sessionStorage.removeItem('invoicechat-deletion-receipt');
          setAccountReceipt('');
          router.replace(loggedIn.state === 'active' ? '/' : '/settings/privacy');
        }}
      />
    );
  }

  const active = user?.state === 'active';
  const view = active
    ? screen === 'login' || screen === 'signup'
      ? ''
      : screen
    : 'settings/privacy';
  const title = NAV_ITEMS.find((item) => item.path === '/' + view)?.label || 'Documents';

  return (
    <div className="workspace">
      <button
        type="button"
        className={menu ? 'scrim show' : 'scrim'}
        aria-label="Close menu"
        onClick={() => setMenu(false)}
      />

      <aside className={menu ? 'sidebar open' : 'sidebar'}>
        <Link href="/" className="brand-link">
          <Brand />
        </Link>

        <nav aria-label="Workspace">
          <span className="nav-label">Workspace</span>
          {NAV_ITEMS.slice(0, 3).map(({ path, label, icon: Icon }) => (
            <Link
              key={path}
              href={path}
              aria-current={'/' + view === path ? 'page' : undefined}
            >
              <Icon size={16} strokeWidth={1.8} />
              {label}
            </Link>
          ))}

          <span className="nav-label">Settings</span>
          {NAV_ITEMS.slice(3).map(({ path, label, icon: Icon }) => (
            <Link
              key={path}
              href={path}
              aria-current={'/' + view === path ? 'page' : undefined}
            >
              <Icon size={16} strokeWidth={1.8} />
              {label}
            </Link>
          ))}
        </nav>

        <div className="sidebar-bottom">
          {user ? (
            <div className="account">
              <span className="avatar" aria-hidden="true">
                {user.email[0]?.toUpperCase()}
              </span>
              <span className="account-email" title={user.email}>
                {user.email}
              </span>
              <button
                type="button"
                className="icon-btn"
                title="Sign out"
                aria-label="Sign out"
                onClick={async () => {
                  try {
                    await api('/auth/logout', 'POST');
                    setUser(null);
                    setDocs([]);
                    setNotice('');
                    router.push('/login');
                  } catch (error) {
                    setLoadErr(message(error));
                  }
                }}
              >
                <LogOut size={15} />
              </button>
            </div>
          ) : (
            <Link className="button secondary" href="/login">
              Return to sign in
            </Link>
          )}
        </div>
      </aside>

      <div className="workspace-main">
        <header className="topbar">
          <button
            type="button"
            className="icon-btn menu-toggle"
            aria-label="Open menu"
            onClick={() => setMenu(true)}
          >
            <Menu size={19} />
          </button>
          <span className="breadcrumb">
            Workspace <ChevronRight size={14} /> <b>{title}</b>
          </span>
        </header>

        <main className="content">
          <Notice>{loadErr}</Notice>
          <Notice good>{notice}</Notice>

          {view === '' ? (
            <Dashboard
              docs={docs}
              refresh={loadDocs}
              onDelete={(ids) => declareDelete('delete', ids)}
            />
          ) : view === 'chat' ? (
            <Chat docs={docs} refreshDocs={loadDocs} />
          ) : view === 'invoices' ? (
            <Invoices />
          ) : view === 'settings/providers' ? (
            <ProviderSettings />
          ) : (
            <Privacy
              user={user || null}
              receipt={accountReceipt}
              onDelete={declareDelete}
            />
          )}
        </main>
      </div>

      {deleteIntent && (
        <DeleteDialog
          {...deleteIntent}
          close={() => setDeleteIntent(null)}
          finish={(receiptToken) => {
            if (deleteIntent.kind === 'account') {
              sessionStorage.setItem('invoicechat-deletion-receipt', receiptToken);
              setAccountReceipt(receiptToken);
            }
            setDeleteIntent(null);
            setNotice('Deletion queued. Track verification in Privacy & Data.');
            if (deleteIntent.kind === 'delete') {
              void loadDocs();
            } else {
              void refreshUser();
              router.push('/settings/privacy');
            }
          }}
        />
      )}
    </div>
  );
}

function Dashboard({
  docs,
  refresh,
  onDelete,
}: {
  docs: Doc[];
  refresh: () => Promise<void>;
  onDelete: (ids: string[]) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [good, setGood] = useState('');
  const [filter, setFilter] = useState('');
  const [checked, setChecked] = useState<string[]>([]);

  const visible = docs.filter((doc) =>
    doc.name.toLowerCase().includes(filter.toLowerCase())
  );
  const selected = checked.filter((id) =>
    docs.some((doc) => doc.id === id && doc.status !== 'Deleting')
  );

  async function upload(list: FileList | File[] | null) {
    if (!list?.length || busy) return;
    setBusy(true);
    setErr('');
    setGood('');

    const errors: string[] = [];
    let uploaded = 0;

    for (const item of Array.from(list)) {
      try {
        if (item.size > 20 * 1024 * 1024 || !item.size) {
          throw new Error('File must be between 1 byte and 20 MB.');
        }
        const form = new FormData();
        form.append('file', item);
        await api('/documents', 'POST', form);
        uploaded++;
      } catch (error) {
        errors.push(`${item.name}: ${message(error)}`);
      }
    }

    setErr(errors.join(' · '));
    if (uploaded) {
      setGood(
        `${uploaded} file${uploaded === 1 ? '' : 's'} uploaded. Processing will start shortly.`
      );
    }
    setBusy(false);
    void refresh();
  }

  const readyCount = docs.filter((doc) => doc.status === 'Ready').length;
  const activeCount = docs.filter((doc) =>
    ['Uploaded', 'Processing', 'Deleting'].includes(doc.status)
  ).length;

  const selectableVisible = visible.filter((doc) => doc.status !== 'Deleting');
  const allVisibleSelected =
    selectableVisible.length > 0 &&
    selectableVisible.every((doc) => selected.includes(doc.id));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p>Upload invoices and supporting files for extraction and cited search.</p>
        </div>
      </div>

      <div className="stats">
        <article className="stat">
          <div className="stat-top">
            <small>Total documents</small>
            <FolderOpen size={15} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <strong>{docs.length}</strong>
        </article>
        <article className="stat">
          <div className="stat-top">
            <small>Ready to search</small>
            <CircleCheck size={15} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <strong>{readyCount}</strong>
        </article>
        <article className="stat">
          <div className="stat-top">
            <small>In progress</small>
            <Clock size={15} strokeWidth={1.75} aria-hidden="true" />
          </div>
          <strong>{activeCount}</strong>
        </article>
      </div>

      <section className="panel upload-panel">
        <div className="section-head">
          <h2>Upload files</h2>
        </div>

        <div
          className={drag ? 'dropzone dragging' : 'dropzone'}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDrag(false);
            void upload(e.dataTransfer.files);
          }}
        >
          <span className="drop-icon" aria-hidden="true">
            <CloudUpload size={18} strokeWidth={1.75} />
          </span>
          <strong>Drop files here or browse from your device</strong>
          <small>PDF, JPG, or PNG · Up to 20 MB per file</small>

          <div className="actions">
            <button
              type="button"
              className="button primary"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
            >
              {busy ? <Busy /> : <CloudUpload size={15} />}
              {busy ? 'Uploading…' : 'Choose files'}
            </button>
            <button
              type="button"
              className="button secondary camera"
              disabled={busy}
              onClick={() => cameraInput.current?.click()}
            >
              <Camera size={15} />
              Take photo
            </button>
          </div>

          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.jpg,.jpeg,.png"
            multiple
            hidden
            onChange={(e) => {
              void upload(e.currentTarget.files);
              e.currentTarget.value = '';
            }}
          />
          <input
            ref={cameraInput}
            type="file"
            accept="image/jpeg,image/png"
            capture="environment"
            hidden
            onChange={(e) => {
              void upload(e.currentTarget.files);
              e.currentTarget.value = '';
            }}
          />
        </div>

        <Notice>{err}</Notice>
        <Notice good>{good}</Notice>
      </section>

      <section className="panel">
        <div className="section-head">
          <h2>Document library</h2>
          <div className="actions">
            <input
              className="search"
              aria-label="Search documents"
              placeholder="Filter by filename…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {selected.length > 0 && (
              <button
                type="button"
                className="button danger"
                onClick={() => onDelete(selected)}
              >
                <Trash2 size={15} />
                Delete ({selected.length})
              </button>
            )}
          </div>
        </div>

        {visible.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select visible documents"
                      checked={allVisibleSelected}
                      onChange={(e) => {
                        const ids = selectableVisible.map((doc) => doc.id);
                        setChecked(
                          e.target.checked
                            ? [...new Set([...checked, ...ids])]
                            : checked.filter((id) => !ids.includes(id))
                        );
                      }}
                    />
                  </th>
                  <th>Document</th>
                  <th>Status</th>
                  <th>Uploaded</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((doc) => {
                  const canRetry =
                    doc.status === 'Failed' ||
                    (doc.status === 'Uploaded' &&
                      Date.now() - Date.parse(doc.created_at) > 120000);

                  return (
                    <tr key={doc.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'Select ' + doc.name}
                          checked={selected.includes(doc.id)}
                          disabled={doc.status === 'Deleting'}
                          onChange={(e) =>
                            setChecked(
                              e.target.checked
                                ? [...checked, doc.id]
                                : checked.filter((id) => id !== doc.id)
                            )
                          }
                        />
                      </td>
                      <td>
                        <div className="file-cell">
                          <span className="file-icon" aria-hidden="true">
                            <FileText size={15} />
                          </span>
                          <div>
                            <b>{doc.name}</b>
                            <small className="tabular">
                              {size(doc.size)}
                              {doc.pages
                                ? ` · ${doc.pages} page${doc.pages === 1 ? '' : 's'}`
                                : ''}
                            </small>
                            {doc.error && (
                              <small className="error-text">{doc.error}</small>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <Badge state={doc.status} />
                      </td>
                      <td className="tabular">{day(doc.created_at)}</td>
                      <td>
                        <div className="actions nowrap">
                          {doc.status !== 'Deleting' && (
                            <>
                              <a
                                className="button subtle"
                                href={source(doc.id)}
                                target="_blank"
                                rel="noreferrer"
                              >
                                Open
                              </a>
                              {canRetry && (
                                <button
                                  type="button"
                                  className="button subtle"
                                  onClick={async () => {
                                    try {
                                      await api(`/documents/${doc.id}/retry`, 'POST');
                                      void refresh();
                                    } catch (error) {
                                      setErr(message(error));
                                    }
                                  }}
                                >
                                  Retry
                                </button>
                              )}
                              <button
                                type="button"
                                className="icon-btn danger-text"
                                aria-label={'Delete ' + doc.name}
                                onClick={() => onDelete([doc.id])}
                              >
                                <Trash2 size={15} />
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            <span aria-hidden="true">
              <FolderOpen size={20} strokeWidth={1.75} />
            </span>
            <b>{filter ? 'No matching documents' : 'No documents yet'}</b>
            <p>
              {filter
                ? 'Try a different filename.'
                : 'Upload your first invoice or PDF to get started.'}
            </p>
          </div>
        )}
      </section>
    </>
  );
}

function DeleteDialog({
  kind,
  ids,
  close,
  finish,
}: {
  kind: DeleteKind;
  ids: string[];
  close: () => void;
  finish: (receipt: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const title =
    kind === 'account'
      ? 'Delete your account'
      : kind === 'purge'
        ? 'Delete all workspace data'
        : `Delete ${ids.length} document${ids.length !== 1 ? 's' : ''}`;

  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (typed !== 'DELETE') return;
          setBusy(true);
          try {
            const response = await api<{ receipt: string }>('/deletions', 'POST', {
              kind,
              document_ids: ids,
              confirmation: typed,
            });
            finish(response.receipt);
          } catch (error) {
            setErr(message(error));
            setBusy(false);
          }
        }}
      >
        <p>
          {kind === 'delete'
            ? 'The original files, extracted invoice records, searchable chunks, and related chat messages will be permanently removed.'
            : `Original files, invoice records, chat history, and saved API keys will be permanently removed. ${
                kind === 'account'
                  ? 'Your account and all sign-in sessions will also be removed.'
                  : 'Your login account will remain active.'
              }`}
        </p>

        <Notice>{err}</Notice>

        <label>
          Type DELETE to confirm
          <input
            autoComplete="off"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="DELETE"
          />
        </label>

        <div className="actions modal-actions">
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          <button
            className="button danger-solid"
            disabled={typed !== 'DELETE' || busy}
          >
            {busy ? <Busy /> : <Trash2 size={15} />}
            Permanently delete
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Privacy({
  user,
  receipt,
  onDelete,
}: {
  user: User | null;
  receipt: string;
  onDelete: (kind: DeleteKind) => void;
}) {
  const [jobs, setJobs] = useState<Removal[]>([]);
  const [status, setStatus] = useState<{
    state: string;
    error: string | null;
  } | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      if (user) {
        setJobs(await api<Removal[]>('/deletions'));
      }
      if (receipt) {
        setStatus(
          await api('/deletion-receipt', 'GET', undefined, {
            headers: { 'X-Deletion-Receipt': receipt },
          })
        );
      }
      setError('');
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 401)) {
        setError(message(err));
      }
    }
  }, [user?.id, receipt]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 4000);
    return () => clearInterval(timer);
  }, [load]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Privacy & Data</h1>
          <p>Review deletion verification status and manage retained workspace data.</p>
        </div>
      </div>

      <Notice>{error}</Notice>

      {status && (
        <section className="panel padded stack">
          <h2>Account deletion receipt</h2>
          <div className="actions">
            <Badge state={status.state} />
            <p>
              {status.state === 'succeeded'
                ? 'Account deletion verified.'
                : status.error || 'This tab can track verification after sign-out.'}
            </p>
          </div>
        </section>
      )}

      {user && (
        <>
          <section className="panel padded">
            <div className="section-head">
              <div>
                <h2>Deletion activity</h2>
                <p>Object removal is verified in storage before completion.</p>
              </div>
            </div>

            {jobs.length > 0 ? (
              <div>
                {jobs.map((job) => (
                  <div className="split-row" key={job.id}>
                    <div>
                      <b>{REMOVAL_LABELS[job.kind] || job.kind}</b>
                      <small className="tabular">
                        {day(job.created_at)}
                        {job.error ? ' · ' + job.error : ''}
                      </small>
                    </div>
                    <div className="actions">
                      <Badge state={job.state} />
                      {job.state === 'failed' && (
                        <button
                          type="button"
                          className="button secondary"
                          onClick={async () => {
                            try {
                              await api(`/deletions/${job.id}/retry`, 'POST');
                              void load();
                            } catch (err) {
                              setError(message(err));
                            }
                          }}
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p>No deletion requests recorded.</p>
            )}
          </section>

          <section className="panel padded danger-zone">
            <div className="section-head">
              <div>
                <h2>Danger zone</h2>
                <p>Permanent actions cannot be undone.</p>
              </div>
            </div>

            <div className="split-row">
              <div>
                <b>Delete all my data</b>
                <small>
                  Remove files, invoices, chat history, and API keys while keeping your login.
                </small>
              </div>
              <button
                type="button"
                className="button danger"
                disabled={user.state !== 'active'}
                onClick={() => onDelete('purge')}
              >
                Delete all data
              </button>
            </div>

            <div className="split-row">
              <div>
                <b>Delete account</b>
                <small>
                  Remove all workspace data, your account, and active sessions.
                </small>
              </div>
              <button
                type="button"
                className="button danger-solid"
                disabled={user.state !== 'active'}
                onClick={() => onDelete('account')}
              >
                Delete account
              </button>
            </div>
          </section>
        </>
      )}
    </>
  );
}
