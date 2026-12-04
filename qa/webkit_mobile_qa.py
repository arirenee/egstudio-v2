"""iPhone-like WebKit verification for the unmerged EG Studio homepage.
Playwright WebKit on Linux approximates Safari layout behavior; it is not a real iPhone.
"""
import json
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
import re
from playwright.sync_api import sync_playwright

BASE="http://127.0.0.1:4173/"
CHECKOUT="https://buy.stripe.com/00wdR27qNc6IfXJ7419EI0f"
OUT=Path("qa-artifacts")
OUT.mkdir(exist_ok=True)
checks=[]

def record(ok,name,details=None):
    item={"passed":bool(ok),"check":name}
    if details is not None:item["details"]=details
    checks.append(item)

def route_analytics(r):
    url=r.request.url
    if url.startswith(BASE) or url.startswith("https://fonts.googleapis.com/") or url.startswith("https://fonts.gstatic.com/"):
        r.continue_()
    else:
        r.abort()

with sync_playwright() as p:
    browser=p.webkit.launch(headless=True)
    for width in (320,390):
        for scheme in ("light","dark"):
            ctx=browser.new_context(viewport={"width":width,"height":844},
                                    is_mobile=True,has_touch=True,color_scheme=scheme,
                                    device_scale_factor=1,reduced_motion="reduce")
            ctx.route("**/*",route_analytics)
            page=ctx.new_page()
            page.goto(BASE,wait_until="domcontentloaded",timeout=30000)
            page.wait_for_selector(".eg-visual-hero .eg-hero-sample",timeout=15000)
            page.evaluate("() => document.fonts.ready")
            page.wait_for_function("() => [...document.querySelectorAll('.rd-play img')].every(i => i.complete && i.naturalWidth > 0)",timeout=15000)
            page.screenshot(path=str(OUT/f"webkit-iphone-{width}-{scheme}.png"),full_page=True,animations="disabled")
            metrics=page.evaluate("""() => {
              const rect=s=>{const e=document.querySelector(s);if(!e)return null;const r=e.getBoundingClientRect();
                  return {left:r.left,right:r.right,width:r.width,height:r.height,display:getComputedStyle(e).display};};
              return {scrollWidth:document.documentElement.scrollWidth,viewport:window.innerWidth,
                  nav:rect(".eg-mobile-checkout"),h1:rect(".eg-visual-hero h1"),
                  cta:rect(".eg-hero-copy .rd-actions .rd-btn"),video:rect(".eg-hero-sample video"),
                  allLinks:[...document.querySelectorAll('a[href^="https://buy.stripe.com/"]')].map(e=>e.href)};
            }""")
            label=f"WebKit iPhone-like {width}px/{scheme}"
            record(metrics["scrollWidth"]<=width+2, f"No horizontal overflow: {label}",metrics["scrollWidth"])
            for selector in ("nav","h1","cta","video"):
                r=metrics[selector]
                record(bool(r and r["width"]>0 and r["height"]>0 and r["left"]>=-2 and r["right"]<=width+2),
                       f"Visible {selector}: {label}",r)
            record(metrics["nav"]["height"]>=44,f"Tappable header CTA: {label}",metrics["nav"])
            base=urlsplit(CHECKOUT)
            dest=[urlsplit(href) for href in metrics["allLinks"]]
            record(len(dest)>=4 and all((x.scheme,x.netloc,x.path)==(base.scheme,base.netloc,base.path) for x in dest),
                   f"Stripe product URL preserved: {label}",metrics["allLinks"])
            calculator = page.locator("#agency-economics")
            record(calculator.locator("input").count() == 2 and calculator.locator("#ae-expense, #ae-other").count() == 0,
                   f"Only two calculator inputs: {label}")
            record(calculator.locator("#ae-contribution, #ae-margin").count() == 0,
                   f"No contribution or margin results: {label}")
            bounds = calculator.bounding_box()
            record(bool(bounds and bounds["width"] > 0 and bounds["x"] >= -2 and
                        bounds["x"] + bounds["width"] <= width + 2),
                   f"Calculator fits mobile viewport: {label}", bounds)
            record(page.locator("#ae-checkout").bounding_box()["height"] >= 44,
                   f"Calculator checkout tappable: {label}")
            record(page.locator("#ae-revenue").inner_text() == "$2,495.00" and
                   page.locator("#ae-cost").inner_text() == "$995.00",
                   f"Calculator default revenue and production cost: {label}")
            page.locator("#ae-price").fill("100")
            page.locator("#ae-volume").fill("1")
            record(page.locator("#ae-revenue").inner_text() == "$100.00" and
                   page.locator("#ae-cost").inner_text() == "$199.00",
                   f"Calculator revenue and cost update with input: {label}")
            page.locator("#ae-price").fill("499")
            page.locator("#ae-volume").fill("5")
            ref = parse_qs(urlsplit(page.locator("#ae-checkout").get_attribute("href")).query).get("client_reference_id", [""])[0]
            record(bool(re.fullmatch(r"ae002__[0-9a-f]{32}__direct__none", ref)),
                   f"Calculator Stripe attribution reference: {label}")
            if width==390 and scheme=="light":
                # Buyer objection FAQ opens with client-protection answer.
                first = page.locator("#faq-q1")
                second = page.locator("#faq-q2")
                record(first.get_attribute("aria-expanded") == "true" and page.locator("#faq-a1").is_visible(),
                       "Client protection FAQ is open initially")
                second.click()
                record(second.get_attribute("aria-expanded") == "true" and page.locator("#faq-a2").is_visible()
                       and first.get_attribute("aria-expanded") == "false" and not page.locator("#faq-a1").is_visible(),
                       "FAQ accordion switches answers correctly")
                page.evaluate("""() => {
                    window.__played=[];
                    document.querySelectorAll("video.rd-player").forEach((v,i)=>
                        v.addEventListener("playing",()=>window.__played.push(i)));
                }""")
                for i in range(3):
                    video=page.locator("video.rd-player").nth(i)
                    button=video.locator("xpath=following-sibling::button[contains(@class,'rd-play')]")
                    try:
                        button.scroll_into_view_if_needed(timeout=8000)
                        button.click(timeout=8000)
                        page.wait_for_function("(i)=>window.__played.includes(i)",arg=i,timeout=12000)
                        played=True
                    except Exception as ex:
                        played=False
                        info={"error":str(ex)[:160],"videoState":video.evaluate("(v)=>({paused:v.paused,readyState:v.readyState,error:v.error?.message})")}
                    else:
                        info=video.evaluate("(v)=>({paused:v.paused,readyState:v.readyState,error:v.error?.message})")
                    record(played,f"WebKit video playback sample {i+1}",info)
            ctx.close()
    browser.close()
(OUT/"webkit-summary.json").write_text(json.dumps({"total":len(checks),"failed":sum(not c["passed"] for c in checks),"checks":checks},indent=2),encoding="utf-8")
print(json.dumps({"total":len(checks),"failed":sum(not c["passed"] for c in checks),"failedChecks":[c for c in checks if not c["passed"]]},indent=2))
assert all(c["passed"] for c in checks), "WebKit QA failed"
