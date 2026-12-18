"""Validate custom HTTPS endpoints and pin each connection to a public DNS result."""
import re
import socket
from hashlib import sha256
from ipaddress import ip_address
from urllib.parse import urlsplit

import httpx

from core import Problem

HOST = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?', re.ASCII)
PATH = re.compile(r'(?:/[A-Za-z0-9_~.-]+)*/?', re.ASCII)


def normalize_base_url(value):
    message = 'Enter a public HTTPS API base URL (for example, https://api.example.com/v1). Do not include credentials, a query, or a completion route.'
    if not value:
        raise Problem(message, 422)
    value = value.strip()
    if len(value) > 400 or any(ord(c) < 33 or ord(c) > 126 for c in value) or any(c in value for c in '\\?#%'):
        raise Problem(message, 422)
    try:
        url = urlsplit(value)
        host = url.hostname or ''
        if url.scheme != 'https' or not HOST.fullmatch(host) or len(host)>253 or not PATH.fullmatch(url.path):
            raise ValueError
        if url.netloc.lower() not in (host, host+':443') or any(part in ('.','..') for part in url.path.split('/')):
            raise ValueError
        path = url.path.rstrip('/')
        if path.endswith(('/chat/completions','/embeddings')):
            raise ValueError
    except ValueError:
        raise Problem(message,422) from None
    return 'https://'+host+path


def pinned_request(url, headers):
    original = httpx.URL(url)
    host = original.host
    try:
        records = socket.getaddrinfo(host + '.', 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
        addresses = {ip_address(record[4][0]) for record in records}
    except (OSError, ValueError):
        raise Problem('The custom API hostname could not be resolved.',422) from None
    if not addresses or any(not addr.is_global or addr.is_multicast or addr.is_reserved or addr.is_link_local or
                            getattr(addr,'ipv4_mapped',None) or getattr(addr,'scope_id',None) for addr in addresses):
        raise Problem('Custom API endpoints must resolve only to public addresses.',422)
    # Connect to the validated literal IP. Use the original name for TLS cert verification and HTTP routing.
    address = min(addresses,key=lambda ip:(ip.version,int(ip)))
    return original.copy_with(host=str(address)), {**headers,'Host':host}, {'sni_hostname':host}


def model_namespace(provider, model, base_url=None):
    if provider == 'custom':
        return f'custom:{sha256(base_url.encode()).hexdigest()}:{model}'
    return f'{provider}:{model}'
