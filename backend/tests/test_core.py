from io import BytesIO
from uuid import uuid4

import pymupdf
import pytest
from PIL import Image

from core import Problem, cipher, decrypt, encrypt
from extraction import Extraction, inspect_file, pages_of, split_pages, tokenizer
from invoices import AGG, csv_cell, pattern
from providers import Anthropic, Gemini, OpenAI


def test_key_encryption_scopes_ciphertext(monkeypatch):
    monkeypatch.setenv('KEY_ENCRYPTION_SECRET', 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8')
    cipher.cache_clear()
    tenant,secret = uuid4(),'synthetic-provider-token'
    blob = encrypt(secret,tenant,'openai')
    assert blob != encrypt(secret,tenant,'openai') and secret.encode() not in blob
    assert decrypt(blob,tenant,'openai') == secret
    from cryptography.exceptions import InvalidTag
    with pytest.raises(InvalidTag): decrypt(blob,uuid4(),'openai')
    with pytest.raises(InvalidTag): decrypt(blob,tenant,'gemini')
    assert secret not in repr(OpenAI(secret,'test'))
    cipher.cache_clear()


def test_pdf_page_and_image_extraction():
    with pymupdf.open() as document:
        for n in ('1001','1002'):
            document.new_page().insert_text((72,72),f'Invoice number {n} and total USD 17.50 payable by bank transfer')
        data = document.tobytes()
    assert inspect_file(data)=='application/pdf'
    pages=pages_of(data,'application/pdf',None)
    assert [n for n,_ in pages]==[1,2]
    assert len(list(split_pages(pages,True)))==2
    image=BytesIO();Image.new('RGB',(32,32)).save(image,'PNG')
    assert inspect_file(image.getvalue())=='image/png'
    with pytest.raises(Problem): inspect_file(b'<html>not a document')
    with pytest.raises(Problem): inspect_file(b'%PDF- fake')


def test_overlap_and_strict_invoice_json():
    enc=tokenizer()
    fragments=list(split_pages([(2,'invoice '*1550)],False))
    assert all(len(enc.encode_ordinary(v))<=700 and p==2 for p,v in fragments)
    assert len(fragments)==3
    assert Extraction.model_validate_json('{"invoice":{"vendor":"Acme","currency":"USD","total":42}}').invoice.total==42
    with pytest.raises(ValueError): Extraction.model_validate_json('{"invoice":{"currency":"usd","total":42}}')
    with pytest.raises(ValueError): Extraction.model_validate_json('{"invoice":{"total":42,"extra":"unexpected"}}')


def test_sql_routing_and_csv_guards():
    assert AGG.search('How much did I spend this month?')
    assert AGG.search('Which vendor has the highest spend?')
    assert not AGG.search('What is the invoice number?')
    assert pattern('25%_')==r'%25\%\_%'
    assert csv_cell('=SUM(1,2)').startswith("'")
    assert csv_cell(-100)==-100


def test_provider_vectors_and_capabilities():
    with pytest.raises(Problem): Anthropic('sample','test').embed('text')
    with pytest.raises(Problem): Gemini('sample','test').vector([float('nan')])
    assert OpenAI('sample','test').vector([0,1])==[0,1]


@pytest.mark.parametrize('url', [None, 'http://api.example.com', 'https://127.0.0.1/v1',
    'https://[::1]/v1', 'https://api.example.com:8000/v1', 'https://user@api.example.com/v1',
    'https://api.example.com/v1?key=secret', 'https://api.example.com/v1/chat/completions',
    'https://api.example.com/v1/../v2'])
def test_custom_endpoint_requires_public_https_shape(url):
    from provider_endpoints import normalize_base_url
    with pytest.raises(Problem): normalize_base_url(url)


def test_custom_endpoint_dns_is_pinned_and_private_results_blocked(monkeypatch):
    import socket
    from provider_endpoints import normalize_base_url, pinned_request
    assert normalize_base_url(' https://API.example.com:443/v1/ ')=='https://api.example.com/v1'
    def record(address): return (socket.AF_INET, socket.SOCK_STREAM, 6, '', (address,443))
    monkeypatch.setattr(socket,'getaddrinfo',lambda *_a,**_kw:[record('8.8.8.8')])
    url, headers, extensions = pinned_request('https://api.example.com/v1/embeddings',{'Authorization':'Bearer test-key'})
    assert url.host=='8.8.8.8' and headers['Host']=='api.example.com' and extensions['sni_hostname']=='api.example.com'
    monkeypatch.setattr(socket,'getaddrinfo',lambda *_a,**_kw:[record('8.8.8.8'),record('10.0.0.1')])
    with pytest.raises(Problem,match='public'): pinned_request('https://api.example.com/v1/embeddings',{})


def test_custom_provider_posts_openai_wire_format_without_following_redirects(monkeypatch):
    import json
    import socket
    import httpx
    import providers
    from providers import CustomOpenAI, DeepSeek
    adapter = CustomOpenAI('synthetic-key','vendor/model:stable','https://api.example.com/v1')
    assert adapter.namespace != CustomOpenAI('synthetic-key','vendor/model:stable','https://different.example.com/v1').namespace
    monkeypatch.setattr(socket,'getaddrinfo',lambda *_a,**_kw:[(socket.AF_INET,socket.SOCK_STREAM,6,'',('8.8.8.8',443))])
    real_client = httpx.Client
    def handler(req):
        assert req.url.host=='8.8.8.8' and req.headers['host']=='api.example.com'
        assert req.headers['authorization']=='Bearer synthetic-key'
        assert req.extensions['sni_hostname']=='api.example.com'
        payload = json.loads(req.content)
        assert payload['model']=='vendor/model:stable'
        if req.url.path=='/v1/embeddings': return httpx.Response(200,json={'data':[{'embedding':[1,2]}]})
        assert req.url.path=='/v1/chat/completions' and 'max_tokens' in payload
        if payload.get('stream'):
            return httpx.Response(200,text='data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: [DONE]\n\n')
        return httpx.Response(302,headers={'location':'http://localhost/private'})
    monkeypatch.setattr(providers.httpx,'Client',lambda **kw:real_client(**kw,transport=httpx.MockTransport(handler)))
    assert adapter.embed('text')==[1,2]
    assert list(adapter.stream('system','text'))==['hello']
    with pytest.raises(Problem): adapter.chat('system','text')
    with pytest.raises(Problem): DeepSeek('synthetic-key','deepseek-chat').test('vision')
