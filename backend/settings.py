from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, SecretStr, field_validator

from auth import current_user
from core import Problem, db, decrypt, encrypt, throttle
from provider_endpoints import model_namespace, normalize_base_url
from providers import adapter_for

router = APIRouter(prefix='/settings')
Purpose = Literal['chat','vision','embedding']
Provider = Literal['openai','anthropic','gemini','deepseek','custom']

class ModelTest(BaseModel):
    purpose: Purpose
    model: str = Field(min_length=1,max_length=150,pattern=r'^[A-Za-z0-9][A-Za-z0-9._:/@-]*$')

class KeyInput(ModelTest):
    provider: Provider
    base_url: str | None = Field(default=None,max_length=400)
    secret: SecretStr = Field(min_length=8,max_length=512)

    @field_validator('secret')
    @classmethod
    def printable(cls, value):
        if any(not 33 <= ord(c) <= 126 for c in value.get_secret_value()):
            raise ValueError('Enter a key without spaces or line breaks')
        return value

class CreateKey(KeyInput):
    label: str = Field(min_length=1,max_length=60)

class RenameKey(BaseModel):
    label: str = Field(min_length=1,max_length=60)

class Selection(ModelTest):
    key_id: UUID
    reembed: bool = False

def endpoint(provider, supplied):
    if provider == 'custom':
        return normalize_base_url(supplied)
    if supplied:
        raise Problem('Use Custom (OpenAI-compatible) to provide a base URL.',422)
    return None


def check(user, provider, secret, body, base_url=None):
    throttle(f'provider:{user}', 30, 300)
    adapter = adapter_for(provider,secret,body.model,base_url)
    return adapter.test(body.purpose)

def key_row(conn, user, key):
    row = conn.execute('SELECT * FROM api_keys WHERE user_id=%s AND id=%s',(user,key)).fetchone()
    if not row: raise Problem('API key not found.',404)
    return row

@router.get('/providers')
def get_providers(user=Depends(current_user)):
    with db(user) as conn:
        keys = conn.execute('SELECT id,provider,label,mask,base_url,default_model,default_purpose FROM api_keys WHERE user_id=%s ORDER BY label',(user,)).fetchall()
        models = conn.execute('SELECT s.purpose,s.key_id,s.model,s.dimension,k.provider,k.base_url FROM provider_settings s JOIN api_keys k ON k.id=s.key_id AND k.user_id=s.user_id WHERE s.user_id=%s',(user,)).fetchall()
        emb = next((model_namespace(r['provider'],r['model'],r['base_url']) for r in models if r['purpose']=='embedding'),None)
        dim = next((r['dimension'] for r in models if r['purpose']=='embedding'),None)
        incompatible = conn.execute("SELECT count(*) AS n FROM documents WHERE user_id=%s AND status='Ready' AND (embedding_model IS DISTINCT FROM %s OR dimension IS DISTINCT FROM %s)",(user,emb,dim)).fetchone()['n']
    return {'keys':keys,'models':models,'incompatible':incompatible}

@router.post('/providers/test')
def test(body: KeyInput,user=Depends(current_user)):
    check(user,body.provider,body.secret.get_secret_value(),body,endpoint(body.provider,body.base_url))
    return {'ok':True}

@router.post('/providers',status_code=201)
def create(body: CreateKey,user=Depends(current_user)):
    secret = body.secret.get_secret_value()
    base_url = endpoint(body.provider,body.base_url)
    check(user,body.provider,secret,body,base_url)
    with db(user,lock=True,active=True) as conn:
        return conn.execute('INSERT INTO api_keys(user_id,provider,label,ciphertext,mask,base_url,default_model,default_purpose) VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id,provider,label,mask,base_url,default_model,default_purpose',(user,body.provider,body.label,encrypt(secret,user,body.provider),'••••'+secret[-4:],base_url,body.model,body.purpose)).fetchone()

@router.patch('/providers/{key}')
def rename(key:UUID,body:RenameKey,user=Depends(current_user)):
    with db(user,lock=True,active=True) as conn:
        key_row(conn,user,key)
        conn.execute('UPDATE api_keys SET label=%s WHERE user_id=%s AND id=%s',(body.label,user,key))
    return {'ok':True}

@router.post('/providers/{key}/rotate')
def rotate(key:UUID,body:KeyInput,user=Depends(current_user)):
    with db(user) as conn:
        row = key_row(conn,user,key)
        if row['provider'] != body.provider:
            raise Problem('Rotation must keep the same provider.')
        base_url = row['base_url']
        if body.base_url and endpoint(body.provider,body.base_url) != base_url:
            raise Problem('Add a new key to use a different base URL.',422)
        roles = conn.execute('SELECT purpose,model FROM provider_settings WHERE user_id=%s AND key_id=%s ORDER BY purpose',(user,key)).fetchall()
    secret = body.secret.get_secret_value()
    check(user,body.provider,secret,body,base_url)
    for role in roles:
        if (role['purpose'],role['model']) != (body.purpose,body.model):
            check(user,body.provider,secret,ModelTest(**role),base_url)
    with db(user,lock=True,active=True) as conn:
        current = key_row(conn,user,key)
        if current['ciphertext'] != row['ciphertext'] or conn.execute('SELECT purpose,model FROM provider_settings WHERE user_id=%s AND key_id=%s ORDER BY purpose',(user,key)).fetchall() != roles:
            raise Problem('This key or its model assignments changed. Please retry.',409)
        conn.execute('UPDATE api_keys SET ciphertext=%s,mask=%s,default_model=%s,default_purpose=%s WHERE user_id=%s AND id=%s',(encrypt(secret,user,body.provider),'••••'+secret[-4:],body.model,body.purpose,user,key))
    return {'ok':True}

@router.delete('/providers/{key}')
def remove(key:UUID,user=Depends(current_user)):
    with db(user,lock=True,active=True) as conn:
        key_row(conn,user,key)
        conn.execute('DELETE FROM api_keys WHERE user_id=%s AND id=%s',(user,key))
    return {'ok':True}

@router.put('/models/{purpose}')
def set_model(purpose:Purpose,body:Selection,user=Depends(current_user)):
    if purpose != body.purpose: raise Problem('Model purpose does not match.')
    with db(user) as conn:
        row = key_row(conn,user,body.key_id)
    dimension = check(user,row['provider'],decrypt(row['ciphertext'],user,row['provider']),body,row['base_url'])
    with db(user,lock=True,active=True) as conn:
        if key_row(conn,user,body.key_id)['ciphertext'] != row['ciphertext']:
            raise Problem('This key changed. Please retry.',409)
        conn.execute('INSERT INTO provider_settings(user_id,purpose,key_id,model,dimension) VALUES (%s,%s,%s,%s,%s) ON CONFLICT(user_id,purpose) DO UPDATE SET key_id=excluded.key_id,model=excluded.model,dimension=excluded.dimension',(user,purpose,body.key_id,body.model,dimension))
        if purpose=='embedding' and body.reembed:
            queue_reembed(conn,user)
    return {'ok':True}

def queue_reembed(conn,user):
    return conn.execute("INSERT INTO jobs(user_id,kind,document_id) SELECT user_id,'reembed',id FROM documents WHERE user_id=%s AND status='Ready' ON CONFLICT DO NOTHING",(user,)).rowcount

@router.post('/reembed',status_code=202)
def reembed(user=Depends(current_user)):
    throttle(f'reembed:{user}',4,300)
    with db(user,lock=True,active=True) as conn:
        if not conn.execute("SELECT 1 FROM provider_settings WHERE user_id=%s AND purpose='embedding'",(user,)).fetchone():
            raise Problem('Choose an embedding model first.',409)
        return {'queued':queue_reembed(conn,user)}
