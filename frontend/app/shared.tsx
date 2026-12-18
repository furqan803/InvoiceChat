'use client';

import { FileText, LoaderCircle, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export type Doc = {
  id: string;
  name: string;
  mime: string;
  size: number;
  status: string;
  error: string | null;
  pages: number | null;
  created_at: string;
};

export type User = {
  id: string;
  email: string;
  state: string;
};

export type Citation = {
  document_id: string;
  name: string;
  page: number;
  number?: number;
};

export type Removal = {
  id: string;
  kind: string;
  state: string;
  error: string | null;
  created_at: string;
};

export const source = (id: string, page = 1) =>
  `/api/documents/${id}/source?page=${page}`;

export const day = (d: string | null) =>
  d
    ? new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(
        new Date(d)
      )
    : '—';

export const size = (n: number) =>
  n >= 1048576
    ? `${(n / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

export const message = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong.';

export class ApiError extends Error {
  constructor(
    text: string,
    public status: number
  ) {
    super(text);
  }
}

export async function request(
  path: string,
  method = 'GET',
  data?: unknown,
  opt?: { headers?: Record<string, string>; signal?: AbortSignal }
) {
  const body =
    data instanceof FormData
      ? data
      : data === undefined
        ? undefined
        : JSON.stringify(data);

  const res = await fetch('/api' + path, {
    method,
    cache: 'no-store',
    body,
    signal: opt?.signal,
    headers: {
      'X-InvoiceChat': '1',
      ...(body && !(body instanceof FormData)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...opt?.headers,
    },
  });

  if (!res.ok) {
    let detail = 'Could not complete the request.';
    try {
      const parsed = await res.json();
      if (typeof parsed.detail === 'string') {
        detail = parsed.detail;
      }
    } catch {
      // Ignore non-JSON error payloads.
    }
    throw new ApiError(detail, res.status);
  }

  return res;
}

export async function api<T = unknown>(
  ...args: Parameters<typeof request>
): Promise<T> {
  return (await request(...args)).json();
}

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-icon" aria-hidden="true">
        <FileText size={15} strokeWidth={2} />
      </span>
      <span>InvoiceChat</span>
    </div>
  );
}

export function Notice({
  children,
  good = false,
}: {
  children: ReactNode;
  good?: boolean;
}) {
  if (!children) return null;
  return (
    <div
      className={good ? 'notice success' : 'notice'}
      role={good ? 'status' : 'alert'}
    >
      {children}
    </div>
  );
}

export function Busy() {
  return <LoaderCircle size={16} className="spin" aria-label="Working" />;
}

const BADGE_LABELS: Record<string, string> = {
  queued: 'Queued',
  running: 'In progress',
  succeeded: 'Complete',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function Badge({ state }: { state: string }) {
  return (
    <span className={'badge ' + state.toLowerCase()}>
      <i aria-hidden="true" />
      {BADGE_LABELS[state] || state}
    </span>
  );
}

export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (
          e.target === e.currentTarget &&
          !e.currentTarget
            .querySelector('.modal-content')
            ?.contains(document.elementFromPoint(e.clientX, e.clientY))
        ) {
          onClose();
        }
      }}
      aria-labelledby="modal-title"
    >
      <section className="modal-content">
        <div className="section-head">
          <h2 id="modal-title">{title}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  );
}
