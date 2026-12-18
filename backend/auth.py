from datetime import datetime, timedelta, timezone
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from fastapi import APIRouter, Request, Response
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, EmailStr, Field

from core import COOKIE, SECURE, Problem, client_ip, db, signing_secret, throttle

router = APIRouter(prefix='/auth')
passwords = PasswordHasher(time_cost=3, memory_cost=32768, parallelism=2)
DUMMY_HASH = passwords.hash('not a real account password')

class Credentials(BaseModel):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=12, max_length=128)

def identity(request, active=True):
    try:
        data = jwt.decode(request.cookies.get(COOKIE, ''), signing_secret(), algorithms=['HS256'], audience='invoicechat', options={'require':['exp','sub','sid']})
        user, session = UUID(data['sub']), UUID(data['sid'])
    except (jwt.InvalidTokenError, ValueError, TypeError):
        raise Problem('Please sign in.', 401) from None
    with db() as conn:
        row = conn.execute('SELECT u.id,u.email,u.state FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=%s AND s.user_id=%s AND s.expires_at>now()', (session,user)).fetchone()
    if not row:
        raise Problem('Please sign in.', 401)
    if active and row['state'] != 'active':
        raise Problem('A deletion request is in progress. Visit Privacy & data for status.', 409)
    return {**row, 'session': session}

def current_user(request: Request):
    return identity(request)['id']

def issue(conn, user, response):
    expires = datetime.now(timezone.utc) + timedelta(days=7)
    sid = conn.execute('INSERT INTO auth_sessions(user_id,expires_at) VALUES (%s,%s) RETURNING id', (user['id'],expires)).fetchone()['id']
    token = jwt.encode({'sub':str(user['id']), 'sid':str(sid), 'aud':'invoicechat', 'exp':expires}, signing_secret(), algorithm='HS256')
    response.set_cookie(COOKIE, token, max_age=604800, secure=SECURE, httponly=True, samesite='lax', path='/')
    return {k:user[k] for k in ('id','email','state')}

@router.post('/signup', status_code=201)
def signup(body: Credentials, request: Request, response: Response):
    throttle(f'signup:{client_ip(request)}', 15, 900)
    try:
        with db() as conn:
            row = conn.execute('INSERT INTO users(email,password_hash) VALUES (%s,%s) RETURNING id,email,state', (body.email.lower(),passwords.hash(body.password))).fetchone()
            return issue(conn,row,response)
    except UniqueViolation:
        raise Problem('This email already has an account.', 409) from None

@router.post('/login')
def login(body: Credentials, request: Request, response: Response):
    throttle(f'login:{client_ip(request)}', 40, 900)
    throttle(f'login-email:{body.email.lower()}', 12, 900)
    with db() as conn:
        row = conn.execute('SELECT * FROM users WHERE email=%s', (body.email.lower(),)).fetchone()
        try:
            passwords.verify(row['password_hash'] if row else DUMMY_HASH, body.password)
        except VerificationError:
            raise Problem('Incorrect email or password.', 401) from None
        if not row:
            raise Problem('Incorrect email or password.', 401)
        return issue(conn,row,response)

@router.get('/me')
def me(request: Request):
    user = identity(request, active=False)
    return {k:user[k] for k in ('id','email','state')}

@router.post('/logout')
def logout(request: Request, response: Response):
    try:
        user = identity(request, active=False)
        with db() as conn:
            conn.execute('DELETE FROM auth_sessions WHERE id=%s AND user_id=%s', (user['session'],user['id']))
    except Problem as exc:
        if exc.status != 401:
            raise
    response.delete_cookie(COOKIE, path='/', secure=SECURE, httponly=True, samesite='lax')
    return {'ok':True}
