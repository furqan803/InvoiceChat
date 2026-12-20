'use client';

import {
  Download,
  ExternalLink,
  FileSpreadsheet,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, Busy, day, message, Modal, Notice, source } from './shared';

const FIELDS = [
  'vendor',
  'invoice_number',
  'invoice_date',
  'due_date',
  'currency',
  'subtotal',
  'tax',
  'total',
] as const;

const LABELS: Record<(typeof FIELDS)[number], string> = {
  vendor: 'Vendor',
  invoice_number: 'Invoice number',
  invoice_date: 'Invoice date',
  due_date: 'Due date',
  currency: 'Currency',
  subtotal: 'Subtotal',
  tax: 'Tax',
  total: 'Total',
};

const ITEM_FIELDS = ['description', 'quantity', 'unit_price', 'amount'] as const;

const ITEM_LABELS: Record<(typeof ITEM_FIELDS)[number], string> = {
  description: 'Description',
  quantity: 'Quantity',
  unit_price: 'Unit price',
  amount: 'Amount',
};

type Line = Record<(typeof ITEM_FIELDS)[number], string | number | null>;
type Values = Record<(typeof FIELDS)[number], string | number | null>;
type Row = Values & {
  id: string;
  document_id: string;
  document_name: string;
  corrected: boolean;
  line_items?: Line[];
};

function money(value: string | number | null, currency: string | number | null) {
  if (value === null) return '—';
  try {
    return currency
      ? new Intl.NumberFormat('en', {
          style: 'currency',
          currency: String(currency),
        }).format(Number(value))
      : String(value);
  } catch {
    return `${value} ${currency || ''}`.trim();
  }
}

export function Invoices() {
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState('');
  const [currency, setCurrency] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState('');
  const [editing, setEditing] = useState<Row | null>(null);
  const [busy, setBusy] = useState(true);
  const [rev, setRev] = useState(0);

  const query = new URLSearchParams({
    q,
    currency: currency.length === 3 ? currency : '',
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  }).toString();

  const selected = checked.filter((id) => rows.some((row) => row.id === id));
  const allSelected =
    rows.length > 0 && rows.every((row) => selected.includes(row.id));

  const exportHref = selected.length
    ? '/api/invoices/export?' +
      new URLSearchParams({ ids: selected.join(',') }).toString()
    : '/api/invoices/export?' + query;

  useEffect(() => {
    const controller = new AbortController();
    const delay = setTimeout(async () => {
      setBusy(true);
      try {
        const result = await api<Row[]>('/invoices?' + query, 'GET', undefined, {
          signal: controller.signal,
        });
        setRows(result);
        setError('');
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(message(err));
        }
      } finally {
        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    }, 180);

    return () => {
      clearTimeout(delay);
      controller.abort();
    };
  }, [query, rev]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p>
            Review, edit, and export extracted invoice records with line items
            for Excel.
          </p>
        </div>
        <div className="actions">
          {selected.length > 0 && (
            <button
              type="button"
              className="button subtle"
              onClick={() => setChecked([])}
            >
              Clear ({selected.length})
            </button>
          )}
          <a
            className={
              selected.length > 0 ? 'button primary' : 'button secondary'
            }
            href={exportHref}
          >
            <Download size={15} />
            {selected.length > 0
              ? `Export CSV (${selected.length} selected)`
              : 'Export CSV'}
          </a>
        </div>
      </div>

      <Notice>{error}</Notice>
      <Notice good>{saving}</Notice>

      <section className="panel">
        <div className="section-head">
          <div>
            <h2>Invoice register</h2>
            <p>
              Select one or more rows to export specific invoices, or export all
              matching records.
            </p>
          </div>
        </div>

        <div className="filters">
          <label>
            Search
            <input
              placeholder="Vendor, invoice #, or file…"
              maxLength={200}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <label>
            Currency
            <input
              placeholder="All (e.g. USD)"
              value={currency}
              maxLength={3}
              onChange={(e) =>
                setCurrency(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))
              }
              onBlur={() => {
                if (currency.length !== 3) setCurrency('');
              }}
            />
          </label>
          <label>
            From
            <input
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setQ('');
              setCurrency('');
              setStart('');
              setEnd('');
              setChecked([]);
            }}
          >
            Reset
          </button>
        </div>

        {busy ? (
          <div className="empty">
            <Busy />
          </div>
        ) : rows.length > 0 ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Select visible invoices"
                      checked={allSelected}
                      onChange={(e) => {
                        const ids = rows.map((row) => row.id);
                        setChecked(
                          e.target.checked
                            ? [...new Set([...checked, ...ids])]
                            : checked.filter((id) => !ids.includes(id))
                        );
                      }}
                    />
                  </th>
                  <th>Vendor / Source</th>
                  <th>Invoice #</th>
                  <th>Invoice date</th>
                  <th>Due date</th>
                  <th className="num-col">Total</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const rowLabel = row.vendor || row.document_name;
                  return (
                    <tr key={row.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'Select ' + rowLabel}
                          checked={selected.includes(row.id)}
                          onChange={(e) =>
                            setChecked(
                              e.target.checked
                                ? [...checked, row.id]
                                : checked.filter((id) => id !== row.id)
                            )
                          }
                        />
                      </td>
                      <td>
                        <b>{row.vendor || 'Unknown vendor'}</b>
                        {row.corrected && (
                          <span className="tag-muted">Edited</span>
                        )}
                        <small>{row.document_name}</small>
                      </td>
                      <td className="mono">{row.invoice_number || '—'}</td>
                      <td className="tabular">
                        {day(row.invoice_date as string | null)}
                      </td>
                      <td className="tabular">
                        {day(row.due_date as string | null)}
                      </td>
                      <td className="total num-col">
                        {money(row.total, row.currency)}
                      </td>
                      <td>
                        <div className="actions nowrap">
                          <a
                            href={
                              '/api/invoices/export?' +
                              new URLSearchParams({ ids: row.id }).toString()
                            }
                            className="icon-btn"
                            title="Export this invoice as CSV"
                            aria-label={'Export CSV for ' + rowLabel}
                          >
                            <Download size={15} />
                          </a>
                          <a
                            href={source(row.document_id)}
                            target="_blank"
                            rel="noreferrer"
                            className="icon-btn"
                            title="Open source document"
                            aria-label="Open source"
                          >
                            <ExternalLink size={15} />
                          </a>
                          <button
                            type="button"
                            className="button subtle"
                            onClick={async () => {
                              try {
                                setEditing(
                                  await api<Row>(`/invoices/${row.id}`)
                                );
                              } catch (err) {
                                setError(message(err));
                              }
                            }}
                          >
                            <Pencil size={14} />
                            Edit
                          </button>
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
              <FileSpreadsheet size={20} strokeWidth={1.75} />
            </span>
            <b>No invoices found</b>
            <p>Clear your filters or upload an invoice in Documents.</p>
          </div>
        )}
      </section>

      {editing && (
        <Editor
          row={editing}
          close={() => setEditing(null)}
          finish={() => {
            setEditing(null);
            setSaving('Invoice corrections saved.');
            setRev((r) => r + 1);
          }}
        />
      )}
    </>
  );
}

function Editor({
  row,
  close,
  finish,
}: {
  row: Row;
  close: () => void;
  finish: () => void;
}) {
  const [vals, setVals] = useState<Values>(row);
  const [items, setItems] = useState<Line[]>(row.line_items || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const normalize = (v: string | number | null) => (v === '' ? null : v);

  return (
    <Modal
      title="Edit invoice"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api(`/invoices/${row.id}`, 'PUT', {
              ...Object.fromEntries(FIELDS.map((f) => [f, normalize(vals[f])])),
              line_items: items.map((item) =>
                Object.fromEntries(
                  ITEM_FIELDS.map((k) => [k, normalize(item[k])])
                )
              ),
            });
            finish();
          } catch (err) {
            setError(message(err));
            setBusy(false);
          }
        }}
      >
        <div className="fields-two">
          {FIELDS.map((field) => (
            <label key={field}>
              {LABELS[field]}
              <input
                type={
                  field.endsWith('_date')
                    ? 'date'
                    : ['subtotal', 'tax', 'total'].includes(field)
                      ? 'number'
                      : 'text'
                }
                step="0.0001"
                value={vals[field] ?? ''}
                maxLength={field === 'currency' ? 3 : 300}
                onChange={(e) =>
                  setVals((prev) => ({
                    ...prev,
                    [field]:
                      field === 'currency'
                        ? e.target.value.toUpperCase()
                        : e.target.value,
                  }))
                }
              />
            </label>
          ))}
        </div>

        <div className="section-head">
          <h3>Line items</h3>
          <button
            type="button"
            className="button subtle"
            disabled={items.length >= 300}
            onClick={() =>
              setItems((prev) => [
                ...prev,
                { description: '', quantity: '', unit_price: '', amount: '' },
              ])
            }
          >
            <Plus size={14} />
            Add item
          </button>
        </div>

        {items.map((item, index) => (
          <div className="line-item" key={index}>
            <div className="fields-two">
              {ITEM_FIELDS.map((k) => (
                <label key={k}>
                  {ITEM_LABELS[k]}
                  <input
                    type={k === 'description' ? 'text' : 'number'}
                    step="0.0001"
                    maxLength={1000}
                    value={item[k] ?? ''}
                    onChange={(e) =>
                      setItems(
                        items.map((entry, idx) =>
                          idx === index ? { ...entry, [k]: e.target.value } : entry
                        )
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <button
              type="button"
              className="icon-btn danger-text"
              aria-label={`Remove line item ${index + 1}`}
              onClick={() => setItems(items.filter((_, idx) => idx !== index))}
            >
              <Trash2 size={15} />
            </button>
          </div>
        ))}

        <Notice>{error}</Notice>

        <div className="actions modal-actions">
          <button
            type="button"
            className="button secondary"
            onClick={close}
            disabled={busy}
          >
            Cancel
          </button>
          <button className="button primary" disabled={busy}>
            {busy ? <Busy /> : 'Save corrections'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
