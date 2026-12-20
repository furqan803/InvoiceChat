import csv
import re
from datetime import date, datetime, timezone
from io import StringIO
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from fastapi.responses import Response

from auth import current_user
from core import Problem, db
from extraction import Invoice, write_invoice

router = APIRouter(prefix='/invoices')
COLUMNS = 'vendor invoice_number invoice_date due_date currency subtotal tax total'.split()
BASE = '''FROM invoices i JOIN documents d ON d.id=i.document_id AND d.user_id=i.user_id
    WHERE i.user_id=%s AND d.status<>'Deleting' '''

def pattern(value):
    return '%'+value.replace('\\','\\\\').replace('%','\\%').replace('_','\\_')+'%'

def list_rows(conn,user,q,currency,start,end):
    term = pattern(q)
    return conn.execute('SELECT i.*,d.name AS document_name '+BASE+''' AND (%s='' OR i.vendor ILIKE %s OR i.invoice_number ILIKE %s OR d.name ILIKE %s)
        AND (%s='' OR i.currency=%s) AND (%s::date IS NULL OR i.invoice_date >= %s::date) AND (%s::date IS NULL OR i.invoice_date <= %s::date)
        ORDER BY i.invoice_date DESC NULLS LAST,i.id LIMIT 500''',(user,q,term,term,term,currency,currency,start,start,end,end)).fetchall()

@router.get('')
def invoices(q:str=Query('',max_length=200),currency:str=Query('',pattern=r'^(|[A-Z]{3})$'),start:date|None=None,end:date|None=None,user=Depends(current_user)):
    with db(user) as conn: return list_rows(conn,user,q,currency,start,end)

def csv_cell(value):
    if value is None: return ''
    if isinstance(value,str) and (value.lstrip().startswith(('=','+','-','@')) or value.startswith(('\t','\r','\n'))): return "'"+value
    return value

CSV_HEADERS = [
    'Vendor', 'Invoice Number', 'Invoice Date', 'Due Date', 'Currency',
    'Item Description', 'Quantity', 'Unit Price', 'Line Amount',
    'Subtotal', 'Tax', 'Invoice Total', 'Source File',
]

def fmt_money(value):
    if value is None: return ''
    try: return f'{float(value):.2f}'
    except (TypeError, ValueError): return str(value)

def fmt_qty(value):
    if value is None: return ''
    try:
        num = float(value)
        return str(int(num)) if num.is_integer() else f'{num:g}'
    except (TypeError, ValueError):
        return str(value)

def parse_ids(raw):
    if not raw: return []
    items = [part.strip() for part in raw.split(',') if part.strip()]
    if len(items) > 500: raise Problem('Too many invoices selected for export.', 400)
    try: return [UUID(part) for part in items]
    except ValueError: raise Problem('Invalid invoice selection.', 422) from None

@router.get('/export')
def export(q:str=Query('',max_length=200),currency:str=Query('',pattern=r'^(|[A-Z]{3})$'),start:date|None=None,end:date|None=None,ids:str=Query('',max_length=20000),user=Depends(current_user)):
    selected = parse_ids(ids)
    with db(user) as conn:
        if selected:
            rows = conn.execute('SELECT i.*,d.name AS document_name '+BASE+' AND i.id=ANY(%s::uuid[]) ORDER BY i.invoice_date DESC NULLS LAST,i.id',(user,selected)).fetchall()
        else:
            rows = list_rows(conn,user,q,currency,start,end)
        invoice_ids = [r['id'] for r in rows]
        by_invoice = {}
        if invoice_ids:
            for item in conn.execute('SELECT invoice_id,description,quantity,unit_price,amount FROM invoice_items WHERE user_id=%s AND invoice_id=ANY(%s::uuid[]) ORDER BY invoice_id,position',(user,invoice_ids)).fetchall():
                by_invoice.setdefault(item['invoice_id'],[]).append(item)
    buffer = StringIO()
    buffer.write('\ufeff')
    writer = csv.writer(buffer,lineterminator='\r\n')
    writer.writerow(CSV_HEADERS)
    for row in rows:
        items = by_invoice.get(row['id']) or [None]
        for idx, item in enumerate(items):
            first = idx == 0
            writer.writerow([csv_cell(v) for v in [
                row['vendor'] or 'Unknown vendor',
                row['invoice_number'] or '',
                str(row['invoice_date']) if row['invoice_date'] else '',
                str(row['due_date']) if row['due_date'] else '',
                row['currency'] or '',
                item['description'] if item else '',
                fmt_qty(item['quantity']) if item else '',
                fmt_money(item['unit_price']) if item else '',
                fmt_money(item['amount']) if item else '',
                fmt_money(row['subtotal']) if first else '',
                fmt_money(row['tax']) if first else '',
                fmt_money(row['total']) if first else '',
                row['document_name'] or '',
            ]])
    filename = 'invoices.csv'
    if len(rows) == 1:
        stem = re.sub(r'[^A-Za-z0-9._-]+','-',(rows[0]['invoice_number'] or rows[0]['vendor'] or 'invoice').strip()).strip('-')[:60] or 'invoice'
        filename = f'invoice-{stem}.csv'
    elif selected:
        filename = 'invoices-selected.csv'
    return Response(buffer.getvalue().encode('utf-8'),media_type='text/csv; charset=utf-8',headers={'Content-Disposition':f'attachment; filename="{filename}"'})

def get_row(conn,user,invoice):
    row = conn.execute('SELECT i.*,d.name AS document_name '+BASE+' AND i.id=%s',(user,invoice)).fetchone()
    if not row: raise Problem('Invoice not found.',404)
    return row

@router.get('/{invoice}')
def detail(invoice:UUID,user=Depends(current_user)):
    with db(user) as conn:
        row = get_row(conn,user,invoice)
        return {**row,'line_items':conn.execute('SELECT description,quantity,unit_price,amount FROM invoice_items WHERE user_id=%s AND invoice_id=%s ORDER BY position',(user,invoice)).fetchall()}

@router.put('/{invoice}')
def edit(invoice:UUID,body:Invoice,user=Depends(current_user)):
    with db(user,lock=True,active=True) as conn:
        row = get_row(conn,user,invoice)
        write_invoice(conn,user,row['document_id'],body,True)
    return {'ok':True}

AGG = re.compile(r'\b(total spend|total spending|total.*across|total.*all invoices|sum|how much (?:did (?:i|we) spend|(?:have|has) (?:i|we) spent)|highest|top vendor|how many invoices|count invoices|overall spend|spend(?:ing)? (?:this|last|by|on|for)|(?:this|last) month[’\']s spend)\b',re.I)

def aggregate(conn,user,question,docs):
    if not AGG.search(question): return None
    q = question.lower()
    start = end = None
    today = datetime.now(timezone.utc).date()
    if 'this month' in q or 'last month' in q:
        start = date(today.year,today.month,1)
        end = date(today.year+(today.month==12),today.month%12+1,1)
        if 'last month' in q: start,end = date(today.year-(today.month==1),(today.month-2)%12+1,1),start
    elif 'this year' in q or 'last year' in q:
        year = today.year-('last year' in q)
        start,end = date(year,1,1),date(year+1,1,1)
    elif re.search(r'\b(20\d\d|january|february|march|april|may|june|july|august|september|october|november|december|quarter|weeks?|days?|yesterday|today)\b',q):
        return 'That date filter is not supported for totals. Try “this month”, “last month”, “this year”, or “last year”.',[]
    count = 'how many' in q or 'count invoices' in q
    highest = 'highest' in q or 'top vendor' in q
    by_vendor = highest or 'by vendor' in q
    if re.search(r'\b(paid|unpaid|overdue|outstanding|excluding|except|average|median|refund|subtotal)\b',q):
        return 'That filter or calculation is not available in invoice totals.',[]
    vendor_match = re.search(r'["“]([^"”]{1,150})["”]',question)
    vendor = vendor_match[1] if vendor_match else None
    if not vendor and re.search(r'\b(from|with|at|on|to|for)\s+(?!the\b|all\b|this\b|last\b|my\b|our\b|each\b|every\b|usd\b|eur\b|gbp\b|cad\b|aud\b|jpy\b|invoices\b|vendors\b)\w+',q):
        return 'To filter by a vendor, put the vendor name in quotes, for example: Total spend for "Acme" this month.',[]
    currencies = set(re.findall(r'\b(?:USD|EUR|GBP|CAD|AUD|JPY|CHF|INR|CNY|NZD|SEK|NOK|DKK|BRL|MXN|ZAR|SGD|HKD|KRW|AED|SAR)\b',question.upper()))
    currency = next(iter(currencies)) if len(currencies)==1 else None
    if len(currencies)>1: return 'Ask for one currency at a time, or omit the currency to see separate totals.',[]
    metric = 'tax' if re.search(r'\btax\b',q) else 'total'
    rows = conn.execute(f'''WITH scope AS (SELECT i.vendor,i.currency,i.{metric} AS amount,d.id AS document_id,d.name AS name '''+BASE+'''
      AND (%s::date IS NULL OR i.invoice_date >= %s::date) AND (%s::date IS NULL OR i.invoice_date < %s::date)
      AND (%s::text IS NULL OR lower(i.vendor)=lower(%s)) AND (%s::text IS NULL OR i.currency=%s)
      AND (%s OR d.id=ANY(%s::uuid[])))
      SELECT *, sum(amount) OVER (PARTITION BY currency,CASE WHEN %s THEN coalesce(vendor,'Unknown vendor') ELSE '' END) AS group_total,
         count(*) OVER () AS invoice_count, count(*) FILTER (WHERE amount IS NULL OR currency IS NULL) OVER () AS missing
      FROM scope ORDER BY document_id''',(user,start,start,end,end,vendor,vendor,currency,currency,not docs,docs,by_vendor)).fetchall()
    if not rows: return 'Not found in the matching invoices.',[]
    citations = [{'document_id':str(r['document_id']),'name':r['name'],'page':1} for r in rows]
    scope = (f' for {vendor}' if vendor else '')+(f' ({start} through {date.fromordinal(end.toordinal()-1)})' if start else '')
    if count: return f"{rows[0]['invoice_count']} matching invoice(s){scope}.",citations
    groups = {}
    for row in rows:
        if row['amount'] is None or row['currency'] is None: continue
        key = (row['currency'],(row['vendor'] or 'Unknown vendor') if by_vendor else '')
        groups[key] = row['group_total']
    if not groups: return 'Not found: matching invoices have no recorded amount and currency.',citations
    ranked = sorted(groups.items(),key=lambda pair:(pair[0][0],-pair[1],pair[0][1]))
    if highest:
        winners = {}
        for (cur,v),amt in ranked:
            if cur not in winners or winners[cur][0][1]==amt: winners.setdefault(cur,[]).append((v,amt))
        ranked = [((cur,v),amt) for cur, entries in winners.items() for v,amt in entries]
    lines = [f'{v+": " if v else ""}{cur} {amt:,.4f}'.rstrip('0').rstrip('.') for (cur,v),amt in ranked]
    omitted = rows[0]['missing']
    header = ('Highest-spend vendor by currency' if highest else f'Invoice {metric} by currency')+scope+':'
    return header+'\n'+'\n'.join(lines)+(f'\n{omitted} skipped: missing amount or currency.' if omitted else ''),citations
