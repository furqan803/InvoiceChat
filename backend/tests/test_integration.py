"""Requires a migrated disposable Postgres database and Redis. No live model keys."""
import os
from uuid import uuid4

import pymupdf
import pytest
from fastapi.testclient import TestClient
from moto import mock_aws

pytestmark = pytest.mark.skipif(not os.getenv('TEST_API_DSN'),reason='Set TEST_API_DSN and TEST_WORKER_DSN to run integration tests')


def test_workspace_lifecycle(monkeypatch):
    import core
    import jobs
    import providers
    from api import app

    api_dsn=os.environ['TEST_API_DSN']; worker_dsn=os.environ['TEST_WORKER_DSN']
    monkeypatch.setenv('S3_AUTO_CREATE','true'); monkeypatch.setenv('S3_ACCESS_KEY','mock-access');monkeypatch.setenv('S3_SECRET_KEY','mock-secret')
    monkeypatch.setenv('S3_ENDPOINT','https://s3.amazonaws.com');monkeypatch.delenv('S3_SIGNING_ENDPOINT',raising=False)
    monkeypatch.setenv('JWT_SECRET','synthetic-secret-do-not-use-on-a-live-system'); monkeypatch.setenv('KEY_ENCRYPTION_SECRET','AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')
    monkeypatch.setenv('REDIS_URL',os.getenv('TEST_REDIS_URL','redis://localhost:6379/13'))
    core.signing_secret.cache_clear();core.cipher.cache_clear();core.cache.cache_clear()

    class Stub:
        def __init__(self,secret,model):
            self.model=model;self.namespace='openai:'+model
        def test(self,purpose): return len(self.embed('check')) if purpose=='embedding' else None
        def chat(self,*args,**kwargs): return '{"invoice":{"vendor":"Sample Vendor","invoice_number":"INV-100","invoice_date":"2026-12-05","currency":"USD","total":"42.50","line_items":[{"description":"Services","amount":"42.50"}]}}'
        def embed(self,text): return [1,2,3,4] if self.model=='embedding-b' else [1,2,3]
        def stream(self,system,text):
            assert 'untrusted' in system and 'Sample' in text
            yield 'Payment by bank transfer. [1]'
    class CustomStub(Stub):
        def __init__(self,secret,model,base_url):
            super().__init__(secret,model)
            assert base_url=='https://api.example.com/v1'
            self.namespace=providers.model_namespace('custom',model,base_url)
    monkeypatch.setitem(providers.ADAPTERS,'openai',Stub)
    monkeypatch.setitem(providers.ADAPTERS,'custom',CustomStub)
    def switch(dsn):
        if core.pool.cache_info().currsize: core.pool().close()
        core.pool.cache_clear(); monkeypatch.setenv('DATABASE_URL',dsn)
    def work():
        switch(worker_dsn)
        try: jobs.pump.run()
        finally: switch(api_dsn)
    def expect(response,status=200):
        assert response.status_code==status,response.text
        return response.json()

    switch(api_dsn)
    headers={'Origin':core.ORIGIN,'X-InvoiceChat':'1'}
    with mock_aws(), TestClient(app,base_url='https://testserver',headers=headers) as a, TestClient(app,base_url='https://testserver',headers=headers) as b:
        expect(a.get('/auth/me'),401)
        expect(a.post('/auth/signup',headers={'Origin':'https://other.example'},json={}),403)
        credentials=lambda: {'email':f'{uuid4().hex}@example.com','password':'a-distinct-synthetic-password'}
        ca,cb=credentials(),credentials()
        uid=expect(a.post('/auth/signup',json=ca),201)['id']; expect(b.post('/auth/signup',json=cb),201)
        secret='synthetic-openai-test-key'
        key=expect(a.post('/settings/providers',json={'provider':'openai','label':'First key','purpose':'chat','model':'chat-test','secret':secret}),201)['id']
        assert secret not in a.get('/settings/providers').text
        for purpose,model in [('chat','chat-test'),('embedding','embedding-a')]:
            expect(a.put(f'/settings/models/{purpose}',json={'purpose':purpose,'model':model,'key_id':key}))
        expect(a.post(f'/settings/providers/{key}/rotate',json={'purpose':'chat','model':'chat-test','provider':'openai','secret':'synthetic-rotated-key'}))
        expect(b.delete(f'/settings/providers/{key}'),404)
        custom_data = {'provider':'custom','label':'Custom endpoint','purpose':'embedding','model':'vendor/embedding-a',
                       'secret':'custom-synthetic-only-key','base_url':'https://api.example.com/v1/'}
        custom = expect(a.post('/settings/providers',json=custom_data),201)
        assert custom['base_url']=='https://api.example.com/v1' and custom['default_model']=='vendor/embedding-a'
        assert custom_data['secret'] not in a.get('/settings/providers').text
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((72,72),'Sample Vendor invoice INV-100 total USD 42.50. Payment by bank transfer.')
            file=pdf.tobytes()
        expect(a.post('/documents',files={'file':('not-a-pdf.pdf',b'plain bytes','application/pdf')}),415)
        doc=expect(a.post('/documents',files={'file':('sample.pdf',file,'application/pdf')}),202)['id']
        assert expect(b.get('/documents'))==[]
        expect(b.get(f'/documents/{doc}/source'),404)
        signed=a.get(f'/documents/{doc}/source',follow_redirects=False)
        assert signed.status_code==307 and 'X-Amz-Signature=' in signed.headers['location']
        work()
        rows=expect(a.get('/documents'));assert rows[0]['status']=='Ready',rows
        assert rows[0]['dimension']==3
        invoice=expect(a.get('/invoices?q=INV-100'))[0]
        invoice_id=invoice['id']
        expect(b.get(f'/invoices/{invoice_id}'),404)
        detail=expect(a.get(f'/invoices/{invoice_id}'));assert detail['line_items'][0]['description']=='Services'
        expect(a.put(f'/invoices/{invoice_id}',json={'vendor':'Sample Vendor','number_alias':None}),422)
        expect(a.put(f'/invoices/{invoice_id}',json={'vendor':'Sample Vendor','invoice_number':'INV-100','currency':'USD','total':'49.50','line_items':detail['line_items']}))
        assert '49.50' in a.get('/invoices/export').text
        selected_csv = a.get(f'/invoices/export?ids={invoice_id}').text
        assert 'Services' in selected_csv and '49.50' in selected_csv
        session=expect(a.post('/chat/sessions',json={}),201)['id']
        expect(b.get(f'/chat/sessions/{session}'),404)
        expect(b.patch(f'/chat/sessions/{session}',json={'title':'Other'}),404)
        assert expect(a.patch(f'/chat/sessions/{session}',json={'title':'Payment review'}))['title']=='Payment review'
        expect(b.post(f'/chat/sessions/{session}/ask',json={'question':'total spend'}),404)
        answer=a.post(f'/chat/sessions/{session}/ask',json={'question':'What are the payment terms?'})
        assert answer.status_code==200 and 'bank transfer' in answer.text and 'event: done' in answer.text,answer.text
        sql=a.post(f'/chat/sessions/{session}/ask',json={'question':'total spend'});assert 'USD 49.5' in sql.text,sql.text
        expect(a.put('/settings/models/embedding',json={'purpose':'embedding','model':'embedding-b','key_id':key,'reembed':True}))
        assert expect(a.get('/settings/providers'))['incompatible']==1
        work()
        assert expect(a.get('/documents'))[0]['dimension']==4
        assert expect(a.get('/settings/providers'))['incompatible']==0
        expect(a.put('/settings/models/embedding',json={'purpose':'embedding','model':'vendor/embedding-a','key_id':custom['id'],'reembed':True}))
        work()
        assert expect(a.get('/documents'))[0]['embedding_model'].startswith('custom:')
        assert expect(a.get('/settings/providers'))['incompatible']==0
        with core.db() as conn:
            assert conn.execute('SELECT count(*) AS n FROM documents').fetchone()['n']==0  # API role is fail-closed without tenant
        expect(a.post('/deletions',json={'kind':'delete','document_ids':[doc],'confirmation':'delete'}),400)
        expect(b.post('/deletions',json={'kind':'delete','document_ids':[doc],'confirmation':'DELETE'}),409)
        removal=expect(a.post('/deletions',json={'kind':'delete','document_ids':[doc],'confirmation':'DELETE'}),202)
        work()
        assert expect(a.get('/deletion-receipt',headers={'X-Deletion-Receipt':removal['receipt']}))['state']=='succeeded'
        assert expect(a.get('/documents'))==[] and expect(a.get('/invoices'))==[]
        assert expect(a.get(f'/chat/sessions/{session}'))==[]
        assert core.storage().list_objects_v2(Bucket=core.BUCKET)['KeyCount']==0
        with core.db(uid) as conn:
            assert conn.execute('SELECT count(*) AS n FROM chunks').fetchone()['n']==0
        purged=expect(a.post('/deletions',json={'kind':'purge','confirmation':'DELETE'}),202)
        work()
        assert expect(a.get('/settings/providers'))['keys']==[]
        assert expect(a.get('/deletion-receipt',headers={'X-Deletion-Receipt':purged['receipt']}))['state']=='succeeded'
        account=expect(a.post('/deletions',json={'kind':'account','confirmation':'DELETE'}),202)
        work()
        expect(a.get('/auth/me'),401)
        assert expect(a.get('/deletion-receipt',headers={'X-Deletion-Receipt':account['receipt']}))['state']=='succeeded'
        expect(b.post('/auth/logout'));expect(b.get('/auth/me'),401)
        expect(b.post('/auth/login',json=cb));expect(b.post('/deletions',json={'kind':'account','confirmation':'DELETE'}),202);work()
    core.storage.cache_clear()
