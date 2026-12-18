"""Optional browser smoke check against a disposable running local stack.
Install Playwright and Chromium, then run: python backend/tests/browser_smoke.py
"""
import os
from uuid import uuid4

import httpx
import pymupdf
from playwright.sync_api import expect, sync_playwright

base = os.getenv('BROWSER_TEST_ORIGIN', 'http://localhost:3000')
with pymupdf.open() as pdf:
    pdf.new_page().insert_text((72, 72), 'Synthetic invoice for browser test, amount USD 22.10, payment terms net 30')
    sample = pdf.tobytes()

with sync_playwright() as playwright:
    browser = playwright.chromium.launch()
    for width, height in [(390, 844), (1440, 900)]:
        context = browser.new_context(viewport={'width': width, 'height': height})
        page = context.new_page()
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(base + '/signup')
        expect(page.get_by_role('heading', name='Create your account')).to_be_visible()
        page.get_by_label('Email address').fill(f'{uuid4().hex}@example.com')
        page.get_by_label('Password', exact=True).fill('synthetic-test-only-password')
        page.get_by_role('button', name='Create account').click()
        expect(page.get_by_role('heading', name='Documents', exact=True)).to_be_visible(timeout=8000)
        if width < 800:
            expect(page.get_by_role('button', name='Take photo')).to_be_visible()
            assert page.locator('input[capture=environment]').count() == 1
        page.locator('input[type=file][multiple]').set_input_files({'name':'browser-check.pdf','mimeType':'application/pdf','buffer':sample})
        expect(page.get_by_text('browser-check.pdf', exact=True)).to_be_visible(timeout=8000)
        path = page.get_by_role('link', name='Open', exact=True).get_attribute('href')
        signed = context.request.get(base + path, max_redirects=0)
        assert signed.status == 307, signed.text()
        original = httpx.get(signed.headers['location'], trust_env=False)
        assert original.status_code == 200 and original.content == sample, original.text
        page.get_by_role('button', name='Delete browser-check.pdf').click()
        page.get_by_label('Type DELETE to confirm').fill('DELETE')
        page.get_by_role('button', name='Permanently delete').click()
        expect(page.get_by_text('No documents yet')).to_be_visible(timeout=15000)
        assert httpx.get(signed.headers['location'], trust_env=False).status_code == 404
        if width < 800:
            page.get_by_role('button', name='Open menu').click()
        page.get_by_role('link', name='AI Providers').click()
        expect(page.get_by_role('heading', name='AI Providers')).to_be_visible()
        page.get_by_role('button', name='Add API key').click()
        expect(page.get_by_role('button', name='Test connection')).to_be_visible()
        page.get_by_role('button', name='Close dialog').click()
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        if width < 800:
            page.get_by_role('button', name='Open menu').click()
        page.get_by_role('link', name='Privacy & Data').click()
        page.get_by_role('button', name='Delete account').click()
        page.get_by_label('Type DELETE to confirm').fill('DELETE')
        page.get_by_role('button', name='Permanently delete').click()
        expect(page.get_by_text('Account deletion verified.')).to_be_visible(timeout=16000)
        assert not errors, errors
        print(f'{width}px: signup, upload, signed download, verified file/account deletion and model settings passed')
        context.close()
