import hashlib
import re
import secrets
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Query, Request, UploadFile
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from auth import current_user, identity
from core import BUCKET, MAX_SIZE, Problem, client_ip, db, ensure_bucket, storage, throttle
from extraction import inspect_file

router = APIRouter()

@router.get('/documents')
def documents(user=Depends(current_user)):
    with db(user) as conn:
        return conn.execute('SELECT id,name,mime,size,status,error,pages,embedding_model,dimension,created_at FROM documents WHERE user_id=%s ORDER BY created_at DESC LIMIT 501',(user,)).fetchall()

@router.post('/documents',status_code=202)
def upload(file:UploadFile,user=Depends(current_user)):
    throttle(f'upload:{user}',40,300)
    data = file.file.read(MAX_SIZE+1)
    if not data or len(data)>MAX_SIZE: raise Problem('Choose a non-empty file under 20 MB.',413)
    mime = inspect_file(data)
    name = re.sub(r'[\x00-\x1f\x7f]', '', (file.filename or 'Document').replace('\\','/').split('/')[-1]).strip()[:200] or 'Document'
    doc = uuid4()
    key = f'documents/{user}/{doc}'
    with db(user,lock=True,active=True) as conn:
        if conn.execute('SELECT count(*) AS n FROM documents WHERE user_id=%s',(user,)).fetchone()['n'] >= 500:
            raise Problem('The workspace limit is 500 files. Delete some files before uploading more.',409)
        conn.execute('INSERT INTO documents(id,user_id,name,storage_key,mime,size) VALUES (%s,%s,%s,%s,%s,%s)',(doc,user,name,key,mime,len(data)))
    try:
        with db(user,lock=True,active=True) as conn:
            if not conn.execute("SELECT 1 FROM documents WHERE user_id=%s AND id=%s AND status='Uploaded'",(user,doc)).fetchone():
                raise Problem('Upload was cancelled.',409)
            ensure_bucket()
            storage().put_object(Bucket=BUCKET,Key=key,Body=data,ContentType=mime,CacheControl='private, no-store')
            conn.execute("INSERT INTO jobs(user_id,kind,document_id) VALUES (%s,'process',%s)",(user,doc))
    except Exception:
        with db(user,lock=True) as conn:
            conn.execute("UPDATE documents SET status='Failed',error='Upload did not complete. Delete this entry and upload the file again.' WHERE user_id=%s AND id=%s AND status='Uploaded'",(user,doc))
        raise Problem('Upload did not complete. Delete the failed entry and upload again.',503) from None
    return {'id':doc,'status':'Uploaded'}

@router.post('/documents/{doc}/retry',status_code=202)
def retry_document(doc:UUID,user=Depends(current_user)):
    throttle(f'upload:{user}',40,300)
    with db(user,lock=True,active=True) as conn:
        row = conn.execute("SELECT id FROM documents WHERE user_id=%s AND id=%s AND (status='Failed' OR (status='Uploaded' AND created_at<now()-interval '2 minutes'))",(user,doc)).fetchone()
        if not row: raise Problem('File is not available for retry.',404)
        has_chunks = conn.execute('SELECT 1 FROM chunks WHERE user_id=%s AND document_id=%s LIMIT 1',(user,doc)).fetchone()
        conn.execute("UPDATE documents SET status='Uploaded',error=NULL WHERE user_id=%s AND id=%s",(user,doc))
        conn.execute('INSERT INTO jobs(user_id,kind,document_id) VALUES (%s,%s,%s) ON CONFLICT DO NOTHING',(user,'reembed' if has_chunks else 'process',doc))
    return {'ok':True}

@router.get('/documents/{doc}/source')
def source(doc:UUID,page:Annotated[int,Query(ge=1,le=100)]=1,user=Depends(current_user)):
    with db(user) as conn:
        row = conn.execute("SELECT storage_key,name,mime FROM documents WHERE user_id=%s AND id=%s AND status<>'Deleting'",(user,doc)).fetchone()
    if not row: raise Problem('This source is no longer available.',404)
    url = storage(True).generate_presigned_url('get_object',Params={'Bucket':BUCKET,'Key':row['storage_key'],
        'ResponseContentDisposition':"inline; filename*=UTF-8''"+quote(row['name'],safe=''), 'ResponseContentType':row['mime'], 'ResponseCacheControl':'private, no-store'},ExpiresIn=60)
    return RedirectResponse(url+(f'#page={page}' if row['mime']=='application/pdf' else ''),headers={'Referrer-Policy':'no-referrer','Cache-Control':'no-store'})

class DeleteInput(BaseModel):
    kind: Literal['delete','purge','account']
    document_ids: list[UUID] = Field(default_factory=list,max_length=500)
    confirmation: str = Field(max_length=20)

@router.post('/deletions',status_code=202)
def delete(body:DeleteInput,request:Request):
    user = identity(request,active=False)['id']
    throttle(f'delete:{user}',20,300)
    if body.confirmation != 'DELETE': raise Problem('Type DELETE to confirm.')
    ids = list(set(body.document_ids))
    if (body.kind=='delete') != bool(ids): raise Problem('Select at least one document, or choose whole-workspace deletion.')
    with db(user,lock=True) as conn:
        state = conn.execute('SELECT state FROM users WHERE id=%s',(user,)).fetchone()
        if not state: raise Problem('Account not found.',404)
        if state['state']!='active': raise Problem('Deletion is already in progress. View or retry the existing request.',409)
        if ids:
            found = conn.execute("SELECT id FROM documents WHERE user_id=%s AND id=ANY(%s::uuid[]) AND status<>'Deleting'",(user,ids)).fetchall()
            if len(found)!=len(ids): raise Problem('A selected file does not exist or is already being deleted.',409)
        else:
            conn.execute('UPDATE users SET state=%s WHERE id=%s',('deleting' if body.kind=='account' else 'purging',user))
            # Supersede earlier per-file requests; the new request covers all their storage keys.
            conn.execute("UPDATE deletion_receipts SET state='cancelled',error='Superseded by a whole-workspace deletion.' WHERE token_hash IN (SELECT receipt_hash FROM jobs WHERE user_id=%s AND kind='delete' AND state IN ('queued','running','failed'))",(user,))
            conn.execute("UPDATE jobs SET state='cancelled',finished_at=now() WHERE user_id=%s AND kind='delete' AND state IN ('queued','running','failed')",(user,))
        conn.execute("UPDATE jobs SET state='cancelled',finished_at=now() WHERE user_id=%s AND kind IN ('process','reembed') AND state IN ('queued','running') AND (%s OR document_id=ANY(%s::uuid[]))",(user,not ids,ids))
        conn.execute("UPDATE documents SET status='Deleting',error=NULL WHERE user_id=%s AND (%s OR id=ANY(%s::uuid[]))",(user,not ids,ids))
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        conn.execute("INSERT INTO deletion_receipts(token_hash,state) VALUES (%s,'queued')",(token_hash,))
        row = conn.execute('INSERT INTO jobs(user_id,kind,document_ids,receipt_hash) VALUES (%s,%s,%s,%s) RETURNING id',(user,body.kind,ids or None,token_hash)).fetchone()
    return {'id':row['id'],'receipt':token,'state':'queued'}

@router.get('/deletions')
def deletion_list(request:Request):
    user = identity(request,active=False)['id']
    with db(user) as conn:
        return conn.execute("SELECT id,kind,state,error,created_at,finished_at FROM jobs WHERE user_id=%s AND kind IN ('delete','purge','account') ORDER BY created_at DESC LIMIT 30",(user,)).fetchall()

@router.post('/deletions/{job}/retry',status_code=202)
def retry_delete(job:UUID,request:Request):
    user = identity(request,active=False)['id']
    throttle(f'delete:{user}',20,300)
    with db(user,lock=True) as conn:
        row = conn.execute("UPDATE jobs SET state='queued',attempts=0,lease_until=NULL,error=NULL,finished_at=NULL WHERE user_id=%s AND id=%s AND kind IN ('delete','purge','account') AND state='failed' RETURNING receipt_hash",(user,job)).fetchone()
        if not row: raise Problem('No failed deletion request found.',404)
        conn.execute("UPDATE deletion_receipts SET state='queued',error=NULL,finished_at=NULL WHERE token_hash=%s",(row['receipt_hash'],))
    return {'ok':True}

@router.get('/deletion-receipt')
def receipt(request:Request,x_deletion_receipt:Annotated[str,Header(min_length=43,max_length=43)]):
    throttle(f'receipt:{client_ip(request)}',180,60)
    with db() as conn:
        row = conn.execute('SELECT state,error,finished_at FROM deletion_receipts WHERE token_hash=%s AND created_at>now()-interval \'30 days\'',(hashlib.sha256(x_deletion_receipt.encode()).hexdigest(),)).fetchone()
    if not row: raise Problem('Receipt not found or expired.',404)
    return row
