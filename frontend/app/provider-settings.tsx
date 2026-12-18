'use client';

import {
  Boxes,
  Eye,
  KeyRound,
  MessageSquare,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { api, Busy, message, Modal, Notice } from './shared';

type Provider = 'openai' | 'anthropic' | 'gemini' | 'deepseek' | 'custom';
type Purpose = 'chat' | 'vision' | 'embedding';

type KeyRecord = {
  id: string;
  provider: Provider;
  label: string;
  mask: string;
  base_url: string | null;
  default_model: string | null;
  default_purpose: Purpose | null;
};

type ModelRecord = {
  key_id: string;
  provider: Provider;
  purpose: Purpose;
  model: string;
  base_url: string | null;
};

type ProviderData = {
  keys: KeyRecord[];
  models: ModelRecord[];
  incompatible: number;
};

const PROVIDERS: Record<Provider, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  gemini: 'Google Gemini',
  deepseek: 'DeepSeek',
  custom: 'Custom (OpenAI-compatible)',
};

const EXAMPLES: Record<Provider, Record<Purpose, string[]>> = {
  openai: {
    chat: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    vision: ['gpt-4o-mini', 'gpt-4o'],
    embedding: ['text-embedding-3-small', 'text-embedding-3-large'],
  },
  anthropic: {
    chat: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
    vision: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
    embedding: [],
  },
  gemini: {
    chat: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    vision: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    embedding: ['gemini-embedding-001'],
  },
  deepseek: {
    chat: ['deepseek-chat', 'deepseek-reasoner'],
    vision: [],
    embedding: [],
  },
  custom: {
    chat: [],
    vision: [],
    embedding: [],
  },
};

const supports = (provider: Provider, purpose: Purpose) =>
  provider === 'deepseek'
    ? purpose === 'chat'
    : provider !== 'anthropic' || purpose !== 'embedding';

const suggested = (key: KeyRecord | undefined, purpose: Purpose) =>
  key?.default_purpose === purpose
    ? key.default_model || ''
    : key
      ? EXAMPLES[key.provider][purpose][0] || ''
      : '';

const DESCRIPTORS = [
  {
    key: 'chat',
    label: 'Chat & answers',
    description: 'Answers questions using retrieved source excerpts.',
    Icon: MessageSquare,
  },
  {
    key: 'vision',
    label: 'Vision & extraction',
    description: 'Reads scanned pages and extracts structured invoice fields.',
    Icon: Eye,
  },
  {
    key: 'embedding',
    label: 'Embeddings',
    description: 'Indexes document text for semantic retrieval.',
    Icon: Boxes,
  },
] as const;

export function ProviderSettings() {
  const [data, setData] = useState<ProviderData | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [modal, setModal] = useState<{
    mode: 'add' | 'rotate' | 'rename' | 'delete';
    key?: KeyRecord;
  } | null>(null);
  const [reindex, setReindex] = useState(false);

  async function load() {
    setData(await api<ProviderData>('/settings/providers'));
  }

  useEffect(() => {
    void load().catch((err) => setError(message(err)));
  }, []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>AI Providers</h1>
          <p>Connect your own provider API keys and assign models per task.</p>
        </div>
        <button
          type="button"
          className="button primary"
          onClick={() => setModal({ mode: 'add' })}
        >
          <Plus size={15} />
          Add API key
        </button>
      </div>

      <div className="info-banner">
        <ShieldCheck size={18} />
        <div>
          <b>Keys are encrypted at rest</b>
          <p>
            Full keys are never returned after saving. Selected providers receive
            only the content required for their assigned tasks.
          </p>
        </div>
      </div>

      <Notice>{error}</Notice>
      <Notice good>{success}</Notice>

      <section className="panel padded">
        <div className="section-head">
          <h2>API keys</h2>
        </div>

        {!data ? (
          <Busy />
        ) : data.keys.length > 0 ? (
          <div>
            {data.keys.map((item) => (
              <div className="split-row" key={item.id}>
                <div className="file-cell">
                  <span className="file-icon" aria-hidden="true">
                    <KeyRound size={15} />
                  </span>
                  <div>
                    <b>{item.label}</b>
                    <small className="mono">
                      {PROVIDERS[item.provider]} · {item.mask}
                      {item.default_model ? ` · ${item.default_model}` : ''}
                    </small>
                    {item.base_url && <small className="mono">{item.base_url}</small>}
                  </div>
                </div>

                <div className="actions">
                  <button
                    type="button"
                    className="button subtle"
                    onClick={() => setModal({ mode: 'rename', key: item })}
                  >
                    Rename
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => setModal({ mode: 'rotate', key: item })}
                  >
                    <RefreshCw size={14} />
                    Rotate
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger-text"
                    aria-label={'Delete ' + item.label}
                    onClick={() => setModal({ mode: 'delete', key: item })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty compact">
            <span aria-hidden="true">
              <KeyRound size={20} strokeWidth={1.75} />
            </span>
            <b>No provider keys yet</b>
            <p>Add an API key to enable document extraction and chat.</p>
          </div>
        )}
      </section>

      <section className="panel padded">
        <div className="section-head">
          <div>
            <h2>Model assignments</h2>
            <p>Choose a suggested model or type an exact model ID.</p>
          </div>
        </div>

        {data &&
          DESCRIPTORS.map(({ key, label, description, Icon }) => (
            <ModelForm
              key={key}
              purpose={key}
              label={label}
              description={description}
              icon={<Icon size={16} />}
              saved={data.models.find((m) => m.purpose === key)}
              keys={data.keys}
              onSave={load}
            />
          ))}

        {data && data.incompatible > 0 && (
          <div className="info-banner warning">
            <Boxes size={18} />
            <div>
              <b>
                {data.incompatible} ready document(s) use a previous embedding model
              </b>
              <p>Rebuild vectors so those documents are included in search.</p>
            </div>
            <button
              type="button"
              className="button secondary"
              disabled={reindex || !data.models.some((m) => m.purpose === 'embedding')}
              onClick={async () => {
                setReindex(true);
                setError('');
                try {
                  const res = await api<{ queued: number }>(
                    '/settings/reembed',
                    'POST'
                  );
                  setSuccess(
                    `Re-embedding queued for ${res.queued} document(s). Track progress in Documents.`
                  );
                  void load();
                } catch (err) {
                  setError(message(err));
                } finally {
                  setReindex(false);
                }
              }}
            >
              Re-embed
            </button>
          </div>
        )}
      </section>

      {modal && (
        <KeyDialog
          mode={modal.mode}
          item={modal.key}
          assigned={data?.models || []}
          close={() => setModal(null)}
          done={async (text) => {
            setModal(null);
            setSuccess(text);
            try {
              await load();
            } catch (err) {
              setError(message(err));
            }
          }}
        />
      )}
    </>
  );
}

function ModelForm({
  purpose,
  label,
  description,
  icon,
  saved,
  keys,
  onSave,
}: {
  purpose: Purpose;
  label: string;
  description: string;
  icon: ReactNode;
  saved?: ModelRecord;
  keys: KeyRecord[];
  onSave: () => Promise<void>;
}) {
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [reembed, setReembed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    setKey(saved?.key_id || '');
    setModel(saved?.model || '');
    setReembed(false);
  }, [saved?.key_id, saved?.model]);

  const applicable = keys.filter((k) => supports(k.provider, purpose));
  const selectedKey = applicable.find((k) => k.id === key);
  const provider = selectedKey?.provider;
  const changed =
    purpose === 'embedding' &&
    !!provider &&
    (provider !== saved?.provider ||
      model !== saved?.model ||
      (selectedKey?.base_url ?? null) !== (saved?.base_url ?? null));

  return (
    <form
      className="model-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        setSuccess('');
        try {
          await api(`/settings/models/${purpose}`, 'PUT', {
            key_id: key,
            model,
            purpose,
            reembed,
          });
          await onSave();
          setSuccess('Model verified and saved.');
        } catch (err) {
          setError(message(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="file-cell">
        <span className="file-icon" aria-hidden="true">
          {icon}
        </span>
        <div>
          <b>{label}</b>
          <small>{description}</small>
        </div>
      </div>

      <div className="model-grid">
        <label>
          API key
          <select
            value={key}
            required
            onChange={(e) => {
              const found = applicable.find((x) => x.id === e.target.value);
              setKey(e.target.value);
              setModel(suggested(found, purpose));
              setSuccess('');
            }}
          >
            <option value="">
              {applicable.length ? 'Choose a key' : 'No compatible keys'}
            </option>
            {applicable.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} · {PROVIDERS[item.provider]}
              </option>
            ))}
          </select>
        </label>

        <label>
          Model
          <input
            list={`models-${purpose}`}
            required
            value={model}
            maxLength={150}
            onChange={(e) => {
              setModel(e.target.value);
              setSuccess('');
            }}
            placeholder="Select or type model ID"
          />
          <datalist id={`models-${purpose}`}>
            {provider &&
              EXAMPLES[provider][purpose].map((m) => (
                <option value={m} key={m} />
              ))}
          </datalist>
        </label>

        <button
          className="button secondary"
          disabled={busy || !key || !model}
        >
          {busy ? <Busy /> : 'Verify & save'}
        </button>
      </div>

      {changed && (
        <div className="model-warning">
          <p>
            Changing the embedding model excludes previously indexed files until
            re-embedded.
          </p>
          <label className="check-label">
            <input
              type="checkbox"
              checked={reembed}
              onChange={(e) => setReembed(e.target.checked)}
            />
            Re-embed existing documents in the background
          </label>
        </div>
      )}

      <Notice>{error}</Notice>
      <Notice good>{success}</Notice>
    </form>
  );
}

const DIALOG_TITLES = {
  add: 'Add API key',
  rotate: 'Rotate API key',
  rename: 'Rename API key',
  delete: 'Delete API key',
};

function KeyDialog({
  mode,
  item: key,
  assigned,
  close,
  done,
}: {
  mode: 'add' | 'rotate' | 'rename' | 'delete';
  item?: KeyRecord;
  assigned: ModelRecord[];
  close: () => void;
  done: (text: string) => Promise<void>;
}) {
  const saved = assigned.find((m) => m.key_id === key?.id);
  const [provider, setProvider] = useState<Provider>(key?.provider || 'openai');
  const [purpose, setPurpose] = useState<Purpose>(
    saved?.purpose || key?.default_purpose || 'chat'
  );
  const [model, setModel] = useState(
    saved?.model ||
      key?.default_model ||
      EXAMPLES[key?.provider || 'openai'].chat[0] ||
      ''
  );
  const [label, setLabel] = useState(key?.label || '');
  const [secret, setSecret] = useState('');
  const [baseUrl, setBaseUrl] = useState(key?.base_url || '');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const hasSecret = mode === 'add' || mode === 'rotate';
  const payload = {
    provider,
    purpose,
    model: model.trim(),
    secret,
    ...(provider === 'custom' ? { base_url: baseUrl.trim() } : {}),
  };

  const reset = () => {
    setError('');
    setSuccess('');
  };

  return (
    <Modal
      title={DIALOG_TITLES[mode]}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          reset();
          try {
            if (mode === 'add') {
              await api('/settings/providers', 'POST', { ...payload, label });
            } else if (mode === 'rotate') {
              await api(`/settings/providers/${key?.id}/rotate`, 'POST', payload);
            } else if (mode === 'rename') {
              await api(`/settings/providers/${key?.id}`, 'PATCH', { label });
            } else {
              await api(`/settings/providers/${key?.id}`, 'DELETE');
            }
            setSecret('');
            await done(
              mode === 'delete'
                ? 'Key and dependent model assignments removed.'
                : 'API key saved.'
            );
          } catch (err) {
            setError(message(err));
            setBusy(false);
          }
        }}
      >
        {mode === 'delete' ? (
          <p>
            Delete <b>{key?.label}</b>? Model assignments using this key will be
            cleared.
          </p>
        ) : (
          <>
            {(mode === 'add' || mode === 'rename') && (
              <label>
                Label
                <input
                  required
                  maxLength={60}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="e.g. Finance OpenAI key"
                />
              </label>
            )}

            {hasSecret && (
              <>
                <label>
                  Provider
                  <select
                    value={provider}
                    disabled={mode === 'rotate'}
                    onChange={(e) => {
                      const next = e.target.value as Provider;
                      setProvider(next);
                      setPurpose('chat');
                      setModel(EXAMPLES[next].chat[0] || '');
                      reset();
                    }}
                  >
                    {Object.entries(PROVIDERS).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>

                {provider === 'custom' && (
                  <label>
                    Base URL
                    <input
                      type="url"
                      required
                      maxLength={400}
                      readOnly={mode === 'rotate'}
                      value={baseUrl}
                      onChange={(e) => {
                        setBaseUrl(e.target.value);
                        reset();
                      }}
                      placeholder="https://api.example.com/v1"
                    />
                    <small>
                      Public HTTPS base URL only (exclude /chat/completions or
                      /embeddings).
                    </small>
                  </label>
                )}

                <label>
                  API key
                  <input
                    value={secret}
                    onChange={(e) => {
                      setSecret(e.target.value);
                      reset();
                    }}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    required
                    minLength={8}
                    maxLength={512}
                    placeholder="Paste provider API key"
                  />
                </label>

                <div className="fields-two">
                  <label>
                    Test purpose
                    <select
                      value={purpose}
                      onChange={(e) => {
                        const next = e.target.value as Purpose;
                        setPurpose(next);
                        setModel(
                          suggested(key, next) || EXAMPLES[provider][next][0] || ''
                        );
                        reset();
                      }}
                    >
                      {DESCRIPTORS.filter((d) => supports(provider, d.key)).map(
                        (d) => (
                          <option key={d.key} value={d.key}>
                            {d.label}
                          </option>
                        )
                      )}
                    </select>
                  </label>

                  <label>
                    Model name
                    <input
                      list="test-models"
                      required
                      maxLength={150}
                      placeholder="Exact model ID"
                      value={model}
                      onChange={(e) => {
                        setModel(e.target.value);
                        reset();
                      }}
                    />
                    <datalist id="test-models">
                      {EXAMPLES[provider][purpose].map((m) => (
                        <option key={m} value={m} />
                      ))}
                    </datalist>
                  </label>
                </div>
              </>
            )}
          </>
        )}

        <Notice>{error}</Notice>
        <Notice good>{success}</Notice>

        <div className="actions modal-actions">
          {hasSecret && (
            <button
              type="button"
              className="button secondary"
              disabled={
                busy ||
                secret.length < 8 ||
                !model.trim() ||
                (provider === 'custom' && !baseUrl.trim())
              }
              onClick={async () => {
                setBusy(true);
                reset();
                try {
                  await api('/settings/providers/test', 'POST', payload);
                  setSuccess('Connection verified.');
                } catch (err) {
                  setError(message(err));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Test connection
            </button>
          )}

          <button
            className={
              mode === 'delete' ? 'button danger-solid' : 'button primary'
            }
            disabled={busy}
          >
            {busy ? <Busy /> : mode === 'delete' ? 'Delete key' : 'Save key'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
