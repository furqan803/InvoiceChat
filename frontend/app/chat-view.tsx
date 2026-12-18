'use client';

import {
  ArrowUp,
  FileText,
  History,
  MessageSquare,
  Plus,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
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

export function Chat({ docs }: { docs: Doc[] }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [session, setSession] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState('');
  const [selection, setSelection] = useState('');
  const [pending, setPending] = useState<{
    question: string;
    answer: string;
  } | null>(null);
  const [error, setError] = useState('');
  const [remove, setRemove] = useState<Session | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);

  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const historyReq = useRef<AbortController | null>(null);

  const available = docs.filter((doc) => doc.status === 'Ready');
  const load = () => api<Session[]>('/chat/sessions').then(setSessions);

  useEffect(() => {
    void load().catch((err) => setError(message(err)));
    return () => {
      abort.current?.abort();
      historyReq.current?.abort();
    };
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'nearest' });
  }, [turns, pending]);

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
      const items = await api<Turn[]>(`/chat/sessions/${id}`, 'GET', undefined, {
        signal: controller.signal,
      });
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

    const controller = new AbortController();
    abort.current = controller;
    setError('');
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
            selection && available.some((doc) => doc.id === selection)
              ? [selection]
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
          <p>Query uploaded documents with source citations or run invoice totals.</p>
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
                <button
                  type="button"
                  className="icon-btn danger-text"
                  aria-label={'Delete conversation ' + item.title}
                  disabled={!!pending}
                  onClick={() => setRemove(item)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))
          ) : (
            <p>No conversations yet.</p>
          )}
        </aside>

        <section className="panel">
          <header className="chat-top">
            <div className="file-cell">
              <span className="file-icon" aria-hidden="true">
                <MessageSquare size={15} />
              </span>
              <div>
                <b>Document Q&amp;A</b>
                <small>Grounded in your workspace documents</small>
              </div>
            </div>

            <select
              disabled={!!pending}
              aria-label="Document scope"
              value={selection}
              onChange={(e) => setSelection(e.target.value)}
            >
              <option value="">All documents</option>
              {available.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.name}
                </option>
              ))}
            </select>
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
                <p>Select a sample query below or enter your own question.</p>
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
                    <small>{turn.role === 'assistant' ? 'Answer' : 'You'}</small>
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

            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                void send(question);
              }}
            >
              <textarea
                rows={2}
                aria-label="Ask a question"
                placeholder="Ask a question about your invoices…"
                maxLength={3500}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!sessionLoading) void send(question);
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
                  className="button primary"
                  aria-label="Send question"
                  disabled={!question.trim() || sessionLoading}
                >
                  <ArrowUp size={17} />
                </button>
              )}
            </form>

            <small>
              Verify important figures against source documents.{' '}
              <Link href="/settings/providers">Model settings</Link>
            </small>
          </div>
        </section>
      </div>

      {remove && (
        <Modal title="Delete conversation" onClose={() => setRemove(null)}>
          <p>
            Messages and citations in this conversation will be permanently removed.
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
