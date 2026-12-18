'use client';

import {
  ArrowUp,
  FileText,
  History,
  MessageSquare,
  Paperclip,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, Busy, message, Modal, Notice, request, source } from './shared';
import type { Citation, Doc } from './shared';

type Session = {
  id: string;
  title: string;
  created_at: string;
};

type Turn = {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
};

const SAMPLE_PROMPTS = [
  'What payment terms are in my invoices?',
  'How much did I spend this month?',
  'Which vendor has the highest spend?',
];

export function Chat({
  docs,
  refreshDocs,
}: {
  docs: Doc[];
  refreshDocs: () => Promise<void>;
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [selection, setSelection] = useState('');
  const [manualScope, setManualScope] = useState(false);
  const [pending, setPending] = useState<{
    question: string;
    answer: string;
  } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [uploadNotice, setUploadNotice] = useState('');
  const [error, setError] = useState('');
  const [remove, setRemove] = useState<Session | null>(null);
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);

  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const historyReq = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const latestDocIdRef = useRef<string>('');

  const orderedDocs = useMemo(
    () =>
      [...docs]
        .filter((doc) => doc.status !== 'Deleting')
        .sort(
          (a, b) =>
            Date.parse(b.created_at || '') - Date.parse(a.created_at || '')
        ),
    [docs]
  );

  const selectedDoc = useMemo(
    () => orderedDocs.find((doc) => doc.id === selection) || null,
    [orderedDocs, selection]
  );

  const load = () => api<Session[]>('/chat/sessions').then(setSessions);

  useEffect(() => {
    void load().catch((err) => setError(message(err)));
    return () => {
      abort.current?.abort();
      historyReq.current?.abort();
    };
  }, []);

  // Automatically default to the latest uploaded document and auto-switch
  // whenever a newer document is uploaded, while respecting manual selection.
  useEffect(() => {
    const newest = orderedDocs[0];
    if (!newest) {
      latestDocIdRef.current = '';
      if (selection) setSelection('');
      return;
    }

    const selectionMissing =
      selection !== '' && !orderedDocs.some((doc) => doc.id === selection);

    if (newest.id !== latestDocIdRef.current) {
      latestDocIdRef.current = newest.id;
      setSelection(newest.id);
      setManualScope(false);
      return;
    }

    if (selectionMissing || (!manualScope && selection === '')) {
      setSelection(newest.id);
    }
  }, [orderedDocs, selection, manualScope]);

  // Poll faster while the selected document is still being processed.
  useEffect(() => {
    if (
      !selectedDoc ||
      (selectedDoc.status !== 'Uploaded' && selectedDoc.status !== 'Processing')
    ) {
      return;
    }
    const timer = setInterval(() => {
      if (!document.hidden) void refreshDocs();
    }, 1500);
    return () => clearInterval(timer);
  }, [selectedDoc?.id, selectedDoc?.status, refreshDocs]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [turns, pending]);

  async function uploadFromChat(list: FileList | File[] | null) {
    if (!list?.length || uploading) return;
    setUploading(true);
    setError('');
    setUploadNotice('');

    const errors: string[] = [];
    let lastUploaded: { id: string; name: string; status: string } | null = null;

    for (const item of Array.from(list)) {
      try {
        if (item.size > 20 * 1024 * 1024 || !item.size) {
          throw new Error('File must be between 1 byte and 20 MB.');
        }
        const form = new FormData();
        form.append('file', item);
        const res = await api<{ id: string; status: string }>(
          '/documents',
          'POST',
          form
        );
        lastUploaded = { id: res.id, name: item.name, status: res.status };
      } catch (err) {
        errors.push(`${item.name}: ${message(err)}`);
      }
    }

    if (errors.length) {
      setError(errors.join(' · '));
    }

    if (lastUploaded) {
      latestDocIdRef.current = lastUploaded.id;
      setSelection(lastUploaded.id);
      setManualScope(false);
      setUploadNotice(
        lastUploaded.status === 'Ready'
          ? `Uploaded ${lastUploaded.name} and selected it for your next question.`
          : `Uploaded ${lastUploaded.name}. Processing will finish shortly.`
      );
      await refreshDocs();
    }

    setUploading(false);
  }

  async function open(id: string) {
    historyReq.current?.abort();
    setSession(id);
    setTurns([]);
    setQuestion('');
    setError('');
    if (!id) {
      setSessionLoading(false);
      return;
    }

    const controller = new AbortController();
    historyReq.current = controller;
    setSessionLoading(true);

    try {
      const items = await api<Turn[]>(
        `/chat/sessions/${id}`,
        'GET',
        undefined,
        { signal: controller.signal }
      );
      if (!controller.signal.aborted) {
        setTurns(items);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(message(err));
      }
    } finally {
      if (!controller.signal.aborted) {
        setSessionLoading(false);
      }
    }
  }

  async function send(rawQuestion: string) {
    const q = rawQuestion.trim();
    if (!q || abort.current) return;

    if (selectedDoc && selectedDoc.status !== 'Ready') {
      setError(
        selectedDoc.status === 'Failed'
          ? `${selectedDoc.name} failed processing. Retry it in Documents or select another file.`
          : `${selectedDoc.name} is still processing. Please wait a moment and try again.`
      );
      return;
    }

    const controller = new AbortController();
    abort.current = controller;
    setError('');
    setUploadNotice('');
    setQuestion('');
    setPending({ question: q, answer: '' });

    try {
      let id = session;
      if (!id) {
        const created = await api<Session>(
          '/chat/sessions',
          'POST',
          {},
          { signal: controller.signal }
        );
        id = created.id;
        setSession(id);
        setSessions((prev) => [created, ...prev]);
      }

      const result = await request(
        `/chat/sessions/${id}/ask`,
        'POST',
        {
          question: q,
          document_ids:
            selectedDoc && selectedDoc.status === 'Ready'
              ? [selectedDoc.id]
              : [],
        },
        { signal: controller.signal }
      );

      const reader = result.body?.getReader();
      if (!reader) {
        throw new Error('No response stream. Please retry.');
      }

      let buffer = '';
      let answer = '';
      let done = false;
      const decoder = new TextDecoder();

      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });

        let split: number;
        while ((split = buffer.indexOf('\n\n')) >= 0) {
          const event = buffer.slice(0, split);
          buffer = buffer.slice(split + 2);
          const kind = event.match(/^event: (.+)$/m)?.[1];
          const line = event.match(/^data: (.+)$/m)?.[1];
          if (!line) continue;

          const data = JSON.parse(line);
          if (kind === 'error') {
            throw new Error(data.message);
          }
          if (kind === 'token' || kind === 'replace') {
            answer = kind === 'replace' ? data.text : answer + data.text;
            setPending({ question: q, answer });
          }
          if (kind === 'done') {
            done = true;
            const now = Date.now();
            setTurns((old) => [
              ...old,
              { id: now, role: 'user', content: q, citations: [] },
              {
                id: now + 1,
                role: 'assistant',
                content: answer,
                citations: data.citations,
              },
            ]);
            setPending(null);
            void load().catch(() => {});
          }
        }
      }

      if (!done) {
        throw new Error('The response ended before completion. Please retry.');
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(message(err));
        setQuestion(q);
      }
    } finally {
      abort.current = null;
      setPending(null);
    }
  }

  function renderCitations(turn: Turn) {
    const used = new Set(
      [...turn.content.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]))
    );
    const cited = turn.citations.filter((c) => !c.number || used.has(c.number));
    if (!cited.length) return null;

    return (
      <div className="citations" aria-label="Sources">
        {cited.map((c, idx) => (
          <a
            key={idx}
            href={source(c.document_id, c.page)}
            target="_blank"
            rel="noreferrer"
          >
            <FileText size={12} />
            {c.number ? `${c.number}. ` : ''}
            {c.name} · p. {c.page}
          </a>
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Chat</h1>
          <p>
            Upload documents directly or query your latest invoice with source
            citations.
          </p>
        </div>
      </div>

      <div className="chat-layout">
        <aside className="panel chat-history">
          <div className="section-head">
            <h2>
              <History size={15} />
              History
            </h2>
            <button
              type="button"
              className="icon-btn"
              aria-label="New conversation"
              title="New conversation"
              disabled={!!pending}
              onClick={() => void open('')}
            >
              <Plus size={16} />
            </button>
          </div>

          {sessions.length > 0 ? (
            sessions.map((item) => (
              <div
                className={
                  session === item.id ? 'history-row current' : 'history-row'
                }
                key={item.id}
              >
                <button
                  type="button"
                  className="history-title"
                  disabled={!!pending}
                  onClick={() => void open(item.id)}
                  title={item.title}
                >
                  {item.title}
                </button>
                <div className="history-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={'Rename conversation ' + item.title}
                    title="Rename conversation"
                    disabled={!!pending}
                    onClick={() => {
                      setRenaming(item);
                      setRenameTitle(item.title);
                    }}
                  >
                    <Pencil size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger-text"
                    aria-label={'Delete conversation ' + item.title}
                    title="Delete conversation"
                    disabled={!!pending}
                    onClick={() => setRemove(item)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          ) : (
            <p>No conversations yet.</p>
          )}
        </aside>

        <section
          className={dragging ? 'panel chat-panel dragging' : 'panel chat-panel'}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDragging(false);
            }
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void uploadFromChat(e.dataTransfer.files);
          }}
        >
          <header className="chat-top">
            <div className="file-cell">
              <span className="file-icon" aria-hidden="true">
                <MessageSquare size={15} />
              </span>
              <div>
                <b>Document Q&amp;A</b>
                <small>
                  {selectedDoc
                    ? `Active: ${selectedDoc.name}${
                        selectedDoc.status !== 'Ready'
                          ? ` (${selectedDoc.status})`
                          : ''
                      }`
                    : 'Searching across all ready documents'}
                </small>
              </div>
            </div>

            <div className="chat-scope">
              <select
                disabled={!!pending}
                aria-label="Document scope"
                value={selection}
                onChange={(e) => {
                  setSelection(e.target.value);
                  setManualScope(true);
                  setError('');
                }}
              >
                {orderedDocs.map((doc, idx) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                    {idx === 0 ? ' (Latest)' : ''}
                    {doc.status !== 'Ready' ? ` · ${doc.status}` : ''}
                  </option>
                ))}
                <option value="">All documents</option>
              </select>
            </div>
          </header>

          <div className="chat-messages" aria-live="polite">
            {sessionLoading ? (
              <Busy />
            ) : !turns.length && !pending ? (
              <div className="chat-empty">
                <span aria-hidden="true">
                  <MessageSquare size={20} strokeWidth={1.75} />
                </span>
                <h2>Ask about your invoices</h2>
                <p>
                  Upload a PDF or image below, pick a sample query, or ask your
                  own question.
                </p>
                <div className="chat-prompts">
                  {SAMPLE_PROMPTS.map((prompt) => (
                    <button
                      type="button"
                      className="button secondary"
                      key={prompt}
                      onClick={() => void send(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <>
                {turns.map((turn) => (
                  <article className={'turn ' + turn.role} key={turn.id}>
                    <small>
                      {turn.role === 'assistant' ? 'Answer' : 'You'}
                    </small>
                    <p>{turn.content}</p>
                    {turn.role === 'assistant' && renderCitations(turn)}
                  </article>
                ))}

                {pending && (
                  <>
                    <article className="turn user">
                      <small>You</small>
                      <p>{pending.question}</p>
                    </article>
                    <article className="turn assistant">
                      <small>Answer</small>
                      {pending.answer ? <p>{pending.answer}</p> : <Busy />}
                    </article>
                  </>
                )}
              </>
            )}
            <div ref={bottom} />
          </div>

          <div className="chat-bottom">
            <Notice>{error}</Notice>
            <Notice good>{uploadNotice}</Notice>

            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send(question);
              }}
            >
              <button
                type="button"
                className="button secondary composer-upload"
                aria-label="Upload document"
                title="Upload PDF, JPG, or PNG"
                disabled={uploading || !!pending}
                onClick={() => fileInput.current?.click()}
              >
                {uploading ? <Busy /> : <Paperclip size={16} />}
              </button>
              <input
                ref={fileInput}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png"
                multiple
                hidden
                onChange={(e) => {
                  void uploadFromChat(e.currentTarget.files);
                  e.currentTarget.value = '';
                }}
              />

              <textarea
                rows={2}
                aria-label="Ask a question"
                placeholder={
                  selectedDoc
                    ? `Ask about ${selectedDoc.name}…`
                    : 'Ask a question about your invoices…'
                }
                maxLength={3500}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    if (!sessionLoading && !uploading) void send(question);
                  }
                }}
              />

              {pending ? (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => abort.current?.abort()}
                >
                  Stop
                </button>
              ) : (
                <button
                  className="button primary composer-send"
                  aria-label="Send question"
                  disabled={!question.trim() || sessionLoading || uploading}
                >
                  <ArrowUp size={17} />
                </button>
              )}
            </form>

            <small>
              Attach or drop PDF, JPG, or PNG files directly here. Verify figures
              against originals.{' '}
              <Link href="/settings/providers">Model settings</Link>
            </small>
          </div>
        </section>
      </div>

      {renaming && (
        <Modal
          title="Rename conversation"
          onClose={() => {
            if (!renameBusy) setRenaming(null);
          }}
        >
          <form
            className="stack"
            onSubmit={async (e) => {
              e.preventDefault();
              const nextTitle = renameTitle.trim();
              if (!nextTitle) return;
              setRenameBusy(true);
              try {
                const updated = await api<Session>(
                  `/chat/sessions/${renaming.id}`,
                  'PATCH',
                  { title: nextTitle }
                );
                setSessions((prev) =>
                  prev.map((s) => (s.id === updated.id ? updated : s))
                );
                setRenaming(null);
              } catch (err) {
                setError(message(err));
              } finally {
                setRenameBusy(false);
              }
            }}
          >
            <label>
              Conversation name
              <input
                autoFocus
                required
                maxLength={100}
                value={renameTitle}
                onChange={(e) => setRenameTitle(e.target.value)}
                placeholder="Enter conversation name"
              />
            </label>
            <div className="actions modal-actions">
              <button
                type="button"
                className="button secondary"
                disabled={renameBusy}
                onClick={() => setRenaming(null)}
              >
                Cancel
              </button>
              <button
                className="button primary"
                disabled={renameBusy || !renameTitle.trim()}
              >
                {renameBusy ? <Busy /> : 'Save'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {remove && (
        <Modal title="Delete conversation" onClose={() => setRemove(null)}>
          <p>
            Messages and citations in this conversation will be permanently
            removed.
          </p>
          <div className="actions modal-actions">
            <button
              type="button"
              className="button secondary"
              onClick={() => setRemove(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="button danger-solid"
              onClick={async () => {
                try {
                  await api(`/chat/sessions/${remove.id}`, 'DELETE');
                  if (session === remove.id) await open('');
                  await load();
                } catch (err) {
                  setError(message(err));
                } finally {
                  setRemove(null);
                }
              }}
            >
              Delete conversation
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
