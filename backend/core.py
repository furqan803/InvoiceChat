import base64
import hashlib
import os
from contextlib import contextmanager
from functools import lru_cache
from ipaddress import ip_address

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from redis import Redis

MAX_SIZE = 20 * 1024 * 1024
MAX_PAGES = 100
ORIGIN = os.getenv('APP_ORIGIN', 'http://localhost:3000').rstrip('/')
SECURE = os.getenv('COOKIE_SECURE', 'true').lower() == 'true'
COOKIE = '__Host-invoicechat' if SECURE else 'invoicechat'
BUCKET = os.getenv('S3_BUCKET', 'invoicechat')

class Problem(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status

@lru_cache
def pool():
    return ConnectionPool(os.environ['DATABASE_URL'], min_size=0, max_size=10, kwargs={'row_factory': dict_row}, open=True)

@contextmanager
def db(user=None, *, lock=False, active=False):
    with pool().connection() as conn:
        if user:
            conn.execute("SELECT set_config('app.user_id', %s, true)", (str(user),))
            if lock:
                conn.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', (str(user),))
            if active and not conn.execute("SELECT 1 FROM users WHERE id=%s AND state='active'", (user,)).fetchone():
                raise Problem('Account is temporarily unavailable during deletion.', 409)
        yield conn

@lru_cache
def cache():
    return Redis.from_url(os.environ['REDIS_URL'], socket_timeout=3)

def client_ip(request):
    if os.getenv('TRUST_INGRESS_IP') == 'true':
        try:
            return str(ip_address(request.headers.get('x-invoicechat-client-ip','')))
        except ValueError:
            pass
    return request.client.host if request.client else 'unknown'

def throttle(bucket, limit, seconds):
    key = 'limit:' + hashlib.sha256(bucket.encode()).hexdigest()
    count = cache().eval("local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n", 1, key, seconds)
    if count > limit:
        raise Problem('Too many requests. Please try again later.', 429)

@lru_cache
def signing_secret():
    secret = os.environ['JWT_SECRET']
    if len(secret) < 32:
        raise RuntimeError('JWT_SECRET must be at least 32 characters')
    return secret

@lru_cache
def cipher():
    encoded = os.environ['KEY_ENCRYPTION_SECRET']
    key = base64.b64decode(encoded + '=' * (-len(encoded) % 4), altchars=b'-_', validate=True)
    if len(key) != 32:
        raise RuntimeError('KEY_ENCRYPTION_SECRET must encode exactly 32 bytes')
    return AESGCM(key)

def key_aad(user, provider):
    return f'invoicechat:v1:{user}:{provider}'.encode()

def encrypt(secret, user, provider):
    nonce = os.urandom(12)
    return nonce + cipher().encrypt(nonce, secret.encode(), key_aad(user, provider))

def decrypt(blob, user, provider):
    return cipher().decrypt(blob[:12], blob[12:], key_aad(user, provider)).decode()

@lru_cache
def storage(public=False):
    endpoint = os.getenv('S3_SIGNING_ENDPOINT') if public else None
    return boto3.client('s3', endpoint_url=endpoint or os.environ['S3_ENDPOINT'],
                        region_name=os.getenv('S3_REGION', 'us-east-1'),
                        aws_access_key_id=os.environ['S3_ACCESS_KEY'], aws_secret_access_key=os.environ['S3_SECRET_KEY'],
                        config=Config(signature_version='s3v4', s3={'addressing_style': 'path'}, connect_timeout=5, read_timeout=30))

def ensure_bucket():
    try:
        storage().head_bucket(Bucket=BUCKET)
    except ClientError as exc:
        if os.getenv('S3_AUTO_CREATE') != 'true' or str(exc.response['Error']['Code']) not in {'404','NoSuchBucket','NotFound'}:
            raise
        try:
            storage().create_bucket(Bucket=BUCKET)
        except ClientError as create_error:
            if create_error.response['Error']['Code'] != 'BucketAlreadyOwnedByYou':
                raise

def delete_object(key):
    storage().delete_object(Bucket=BUCKET, Key=key)
    try:
        storage().head_object(Bucket=BUCKET, Key=key)
    except ClientError as exc:
        if str(exc.response['Error']['Code']) in {'404','NoSuchKey','NotFound'}:
            return
        raise
    raise Problem('Storage still reports the file exists. Deletion will retry.')
