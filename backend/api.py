from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from psycopg import Error as DatabaseError
from redis.exceptions import RedisError

import auth
import chat
import documents
import invoices
import settings
from core import MAX_SIZE, ORIGIN, Problem, cache, cipher, db, signing_secret

@asynccontextmanager
async def startup(_: FastAPI):
    signing_secret()
    cipher()
    yield

app = FastAPI(title='InvoiceChat API',docs_url=None,redoc_url=None,openapi_url=None,lifespan=startup)
app.add_middleware(CORSMiddleware,allow_origins=[ORIGIN],allow_credentials=True,
                   allow_methods=['GET','POST','PUT','PATCH','DELETE'],allow_headers=['Content-Type','X-InvoiceChat','X-Deletion-Receipt'])

@app.middleware('http')
async def security(request: Request, call_next):
    if request.method in {'POST','PUT','PATCH','DELETE'} and (request.headers.get('origin') != ORIGIN or request.headers.get('x-invoicechat') != '1'):
        return JSONResponse({'detail':'Request origin is not allowed.'},status_code=403)
    if request.method in {'POST','PUT','PATCH'}:
        length = request.headers.get('content-length', '0')
        limit = MAX_SIZE+65536 if request.url.path=='/documents' else 512*1024
        if not length.isdigit() or int(length)>limit:
            return JSONResponse({'detail':'Request exceeds the size limit.'},status_code=413)
    response = await call_next(request)
    response.headers['Cache-Control']='no-store'
    response.headers['X-Content-Type-Options']='nosniff'
    return response

@app.exception_handler(Problem)
async def expected(_request, exc): return JSONResponse({'detail':str(exc)},status_code=exc.status)

@app.exception_handler(RequestValidationError)
async def invalid(_request, exc):
    fields = ', '.join(sorted({str(e['loc'][-1]) for e in exc.errors() if e.get('loc')}))
    return JSONResponse({'detail':f'Please check the supplied fields{": "+fields if fields else ""}.'},status_code=422)

@app.exception_handler(DatabaseError)
@app.exception_handler(RedisError)
async def unavailable(_request, _exc): return JSONResponse({'detail':'The workspace is temporarily unavailable. Please retry.'},status_code=503)

@app.exception_handler(Exception)
async def unexpected(_request, _exc): return JSONResponse({'detail':'Could not complete this request.'},status_code=500)

@app.get('/health')
def health():
    with db() as conn: conn.execute('SELECT 1')
    cache().ping()
    return {'ok':True}

for module in (auth,settings,documents,invoices,chat): app.include_router(module.router)
