"""Runtime QA for payment-confirmed.html brief validation. Network is fully mocked; nothing leaves the browser.
Run: python -m http.server 4173 --bind 127.0.0.1 & python qa/payment_confirmed_brief_qa.py
"""
import json, sys
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:4173/payment-confirmed.html?session_id=cs_live_mock"
posted = []

def route(r):
    u = r.request.url
    if "/functions/v1/intake" in u:
        if r.request.method == "OPTIONS":
            return r.fulfill(status=200, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*"}, body="ok")
        if r.request.method == "GET":
            return r.fulfill(status=200, headers={"access-control-allow-origin": "*"}, content_type="application/json", body=json.dumps({
                "paid": True, "sku": "episode", "order_label": "Agency Clip Pack", "amount_value": 199,
                "project_url": "https://drive.google.com/drive/folders/ws1", "project_email": "agency@example.com",
                "order_reference": "EG-20261201-7KQ2MZ"}))
        posted.append(json.loads(r.request.post_data))
        return r.fulfill(status=200, headers={"access-control-allow-origin": "*"}, content_type="application/json", body='{"ok":true}')
    if u.startswith("http://127.0.0.1:4173/"):
        return r.continue_()
    return r.abort()

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 390, "height": 844})
    pg.route("**/*", route)
    pg.goto(BASE)
    pg.wait_for_selector("#intake-form:not([hidden])")
    assert pg.text_content("#order-reference").startswith("Order reference: EG-20261201-7KQ2MZ"), pg.text_content("#order-reference")
    steps = pg.text_content("#next-steps")
    assert "complete five clip order is delivered" in steps and "1 to 3 calendar days after we receive all required materials and any required NDA" in steps, steps
    assert "confirm everything is ready" not in steps
    def submit_expect(msg):
        pg.click("#submit-btn")
        pg.wait_for_timeout(150)
        got = pg.text_content("#form-message")
        assert msg in got, (msg, got)
        assert not posted, "must not POST an incomplete brief"
    pg.check("#agency_confirmed")
    submit_expect("agency name")
    pg.fill("#agency_name", "Acme Agency"); submit_expect("target audience")
    pg.fill("#target_audience", "B2B marketing leads"); submit_expect("style")
    pg.check("#style_preferred"); submit_expect("Describe your preferred style")
    pg.fill("#style_notes", "Bold captions"); submit_expect("branding")
    pg.check("#branding_apply"); submit_expect("branding instructions")
    pg.check("#branding_none")
    pg.fill("#platforms", "LinkedIn")
    pg.click("#submit-btn")
    pg.wait_for_selector("#done.show")
    assert len(posted) == 1
    body = posted[0]
    assert body["brief"] == {"agency_name": "Acme Agency", "target_audience": "B2B marketing leads", "style_choice": "preferred",
                             "style_notes": "Bold captions", "branding_choice": "none", "branding_instructions": "",
                             "caption_style": "", "platforms": "LinkedIn", "pronunciation": ""}, body["brief"]
    assert body["project_name"] == "Acme Agency" and body["rights_confirmed"] is True
    sw = pg.evaluate("document.documentElement.scrollWidth")
    assert sw <= 390, "no horizontal overflow at 390px: %s" % sw
    b.close()
print("PASS: payment-confirmed shows the order reference and approved turnaround, blocks the brief until agency name, target audience, style and branding are given, posts the structured brief once, and has no horizontal overflow at 390px. Network mocked.")

# Purchase tracking: test sessions are never purchases; a genuine live order is tracked once per order.
STUB = "window.__caps=[];window.__pins=[];Object.defineProperty(window,'posthog',{configurable:true,get(){return {capture:(e,p)=>window.__caps.push(e),register(){},setInternalOrTestUser(){window.__caps.push('$internal')}}},set(){}});Object.defineProperty(window,'pintrk',{configurable:true,get(){return (...a)=>{if(a[0]==='track')window.__pins.push(a[1])}},set(){}});"
def scene(session, payload):
    def r2(r):
        u = r.request.url
        if "/functions/v1/intake" in u:
            return r.fulfill(status=200, headers={"access-control-allow-origin": "*", "access-control-allow-headers": "*"}, content_type="application/json", body=json.dumps(payload))
        return r.continue_() if u.startswith("http://127.0.0.1:4173/") else r.abort()
    return r2
base = {"paid": True, "sku": "episode", "order_label": "Agency Clip Pack", "amount_value": 199, "project_url": None, "project_email": "a@example.com"}
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(); ctx.add_init_script(STUB)
    pg = ctx.new_page(); pg.route("**/*", scene("cs_test_x", {**base, "environment": "test", "genuine": False}))
    pg.goto("http://127.0.0.1:4173/payment-confirmed.html?session_id=cs_test_abc"); pg.wait_for_selector("#intake-form:not([hidden])")
    caps = pg.evaluate("window.__caps"); pins = pg.evaluate("window.__pins")
    assert "intake_payment_verified" not in caps and "intake_test_payment_verified" in caps and "$internal" in caps and not pins, (caps, pins)
    b.close()
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(); ctx.add_init_script(STUB); total = []
    for i in range(2):
        pg = ctx.new_page(); pg.route("**/*", scene("cs_live_x", {**base, "environment": "live", "genuine": True}))
        pg.goto("http://127.0.0.1:4173/payment-confirmed.html?session_id=cs_live_abc123"); pg.wait_for_selector("#intake-form:not([hidden])")
        total += pg.evaluate("window.__caps"); pins = pg.evaluate("window.__pins")
        assert pins == (["checkout"] if i == 0 else []), (i, pins)
    assert total.count("intake_payment_verified") == 1, total
    b.close()
print("PASS: purchase tracking fires only for a genuine live order, once per order (reload does not repeat); test sessions are tagged internal/test and never counted.")
