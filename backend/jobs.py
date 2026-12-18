import os
from uuid import uuid4

from celery import Celery

from core import BUCKET, Problem, db, delete_object, storage
from extraction import extract_invoice, pages_of, pgvector, split_pages, write_invoice
from providers import selected

app = Celery('invoicechat',broker=os.environ.get('REDIS_URL','redis://localhost:6379/0'))
app.conf.update(task_ignore_result=True, task_acks_late=False, worker_hijack_root_logger=False,
                beat_schedule={'pump':{'task':'jobs.pump','schedule':3.0,'options':{'expires':8}}, 'cleanup':{'task':'jobs.cleanup','schedule':3600.0,'options':{'expires':300}}})

def claim_next():
    with db() as conn:
        return conn.execute('''WITH next AS (SELECT id FROM jobs WHERE state='queued' AND (lease_until IS NULL OR lease_until<now()) OR (state='running' AND lease_until<now())
            ORDER BY CASE WHEN kind IN ('delete','purge','account') THEN 0 ELSE 1 END,created_at FOR UPDATE SKIP LOCKED LIMIT 1)
            UPDATE jobs j SET state='running',attempts=attempts+1,claim=%s,lease_until=now()+interval '46 minutes' FROM next WHERE j.id=next.id RETURNING j.*''',(uuid4(),)).fetchone()

def current(conn,job):
    return conn.execute('SELECT 1 FROM jobs WHERE id=%s AND user_id=%s AND claim=%s AND state=\'running\'',(job['id'],job['user_id'],job['claim'])).fetchone()

def process(job):
    user,doc = job['user_id'],job['document_id']
    with db(user,lock=True,active=True) as conn:
        if not current(conn,job): return
        row = conn.execute("SELECT * FROM documents WHERE user_id=%s AND id=%s AND status<>'Deleting'",(user,doc)).fetchone()
        if not row: return
        conn.execute("UPDATE documents SET status='Processing',error=NULL WHERE user_id=%s AND id=%s",(user,doc))
    with db(user,active=True) as conn:
        embed = selected(conn,user,'embedding')
        vision = selected(conn,user,'vision',False)
        extract = vision or selected(conn,user,'chat',False)
        chunks = conn.execute('SELECT page,content FROM chunks WHERE user_id=%s AND document_id=%s',(user,doc)).fetchall() if job['kind']=='reembed' else []
    def still_needed():
        with db(user,active=True) as conn:
            if not current(conn,job): raise Problem('This document is no longer queued for processing.')
    invoice = None
    if chunks:
        text_chunks = [(r['page'],r['content']) for r in chunks]
        page_count = row['pages']
    else:
        if not extract: raise Problem('Configure a vision or chat model for invoice extraction, then retry.')
        stream = storage().get_object(Bucket=BUCKET,Key=row['storage_key'])['Body']
        try: data = stream.read()
        finally: stream.close()
        pages = pages_of(data,row['mime'],vision,still_needed)
        still_needed()
        if not any(t.strip() for _,t in pages): raise Problem('No readable text was found. Try a clearer image.')
        invoice = extract_invoice(extract,pages)
        text_chunks = list(split_pages(pages,invoice is not None))
        page_count = len(pages)
    vectors = []
    for page,text in text_chunks:
        still_needed()
        vector = embed.embed(text)
        if vectors and len(vector)!=vectors[0][-1]: raise Problem('Embedding dimensions changed during processing.')
        vectors.append((user,doc,page,text,pgvector(vector),embed.namespace,len(vector)))
    with db(user,lock=True,active=True) as conn:
        if not current(conn,job): return
        active_embed = selected(conn,user,'embedding')
        if active_embed.namespace != embed.namespace: raise Problem('The embedding model changed. Retry with the current model.')
        conn.execute('DELETE FROM chunks WHERE user_id=%s AND document_id=%s',(user,doc))
        with conn.cursor() as cursor:
            cursor.executemany('INSERT INTO chunks(user_id,document_id,page,content,embedding,embedding_model,dimension) VALUES (%s,%s,%s,%s,%s::vector,%s,%s)',vectors)
        if invoice and not conn.execute('SELECT 1 FROM invoices WHERE user_id=%s AND document_id=%s AND corrected',(user,doc)).fetchone():
            write_invoice(conn,user,doc,invoice)
        conn.execute("UPDATE documents SET status='Ready',pages=%s,embedding_model=%s,dimension=%s WHERE user_id=%s AND id=%s",(page_count,embed.namespace,vectors[0][-1],user,doc))
        conn.execute("UPDATE jobs SET state='succeeded',finished_at=now() WHERE id=%s AND user_id=%s",(job['id'],user))

def deletion(job):
    user,kind = job['user_id'],job['kind']
    with db(user,lock=True) as conn:
        if not current(conn,job): return
        docs = conn.execute('SELECT id,storage_key FROM documents WHERE user_id=%s AND (%s OR id=ANY(%s::uuid[]))',(user,kind!='delete',job['document_ids'] or [])).fetchall()
    for doc in docs: delete_object(doc['storage_key'])
    with db(user,lock=True) as conn:
        if not current(conn,job): return
        ids = [str(doc['id']) for doc in docs]
        if kind=='delete':
            conn.execute("""UPDATE chat_sessions SET title='New conversation' WHERE user_id=%s AND id IN (
                SELECT session_id FROM chat_messages WHERE user_id=%s AND EXISTS
                (SELECT 1 FROM jsonb_array_elements(citations) c WHERE c->>'document_id'=ANY(%s::text[])))""",(user,user,ids))
            conn.execute('''DELETE FROM chat_messages m WHERE m.user_id=%s AND EXISTS
                (SELECT 1 FROM jsonb_array_elements(m.citations) c WHERE c->>'document_id'=ANY(%s::text[]))''',(user,ids))
            # Remove job metadata for older completed/failed requests targeting the same files.
            conn.execute("UPDATE jobs SET document_ids=NULL WHERE user_id=%s AND state IN ('failed','succeeded','cancelled') AND document_ids && %s::uuid[]",(user,ids))
            conn.execute('DELETE FROM documents WHERE user_id=%s AND id=ANY(%s::uuid[])',(user,ids))
        else:
            conn.execute('DELETE FROM chat_sessions WHERE user_id=%s',(user,))
            conn.execute('DELETE FROM documents WHERE user_id=%s',(user,))
            conn.execute('DELETE FROM api_keys WHERE user_id=%s',(user,))
            conn.execute('DELETE FROM deletion_receipts WHERE token_hash IN (SELECT receipt_hash FROM jobs WHERE user_id=%s AND id<>%s)',(user,job['id']))
            conn.execute('DELETE FROM jobs WHERE user_id=%s AND id<>%s',(user,job['id']))
        conn.execute("UPDATE deletion_receipts SET state='succeeded',error=NULL,finished_at=now() WHERE token_hash=%s",(job['receipt_hash'],))
        if kind=='account':
            conn.execute('DELETE FROM users WHERE id=%s',(user,))
        else:
            conn.execute("UPDATE jobs SET state='succeeded',finished_at=now(),document_ids=NULL WHERE user_id=%s AND id=%s",(user,job['id']))
            if kind=='purge': conn.execute("UPDATE users SET state='active' WHERE id=%s",(user,))

def failed(job,error):
    user = job['user_id']
    with db(user,lock=True) as conn:
        if not current(conn,job): return
        is_delete = job['kind'] in ('delete','purge','account')
        retry = is_delete and job['attempts'] < 5
        msg = str(error) if isinstance(error,Problem) else ('Could not verify storage deletion. Retry this request.' if is_delete else 'Processing did not finish. Check your provider settings and retry.')
        conn.execute("UPDATE jobs SET state=%s,error=%s,lease_until=now()+interval '20 seconds',finished_at=CASE WHEN %s THEN NULL ELSE now() END WHERE id=%s AND user_id=%s",('queued' if retry else 'failed',msg,retry,job['id'],user))
        if is_delete:
            conn.execute('UPDATE deletion_receipts SET state=%s,error=%s WHERE token_hash=%s',('queued' if retry else 'failed','Temporary storage issue; retrying.' if retry else msg,job['receipt_hash']))
        else:
            conn.execute("UPDATE documents SET status='Failed',error=%s WHERE user_id=%s AND id=%s AND status<>'Deleting'",(msg,user,job['document_id']))

@app.task(name='jobs.pump',soft_time_limit=2640,time_limit=2700)
def pump():
    job = claim_next()
    if not job: return
    try:
        if job['kind'] in ('delete','purge','account'):
            with db(job['user_id']) as conn:
                if current(conn,job): conn.execute("UPDATE deletion_receipts SET state='running',error=NULL WHERE token_hash=%s",(job['receipt_hash'],))
            deletion(job)
        else:
            process(job)
    except Exception as exc:
        failed(job,exc)

@app.task(name='jobs.cleanup')
def cleanup():
    with db() as conn:
        conn.execute("DELETE FROM deletion_receipts WHERE finished_at<now()-interval '30 days'")
        conn.execute('DELETE FROM auth_sessions WHERE expires_at<now()')
