"""Browser QA for the approved EG Studio draft-PR homepage.
No deployment, checkout submission, or live analytics events.
"""
import json
import os
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, TimeoutError as PlaywrightTimeoutError

BASE = "http://127.0.0.1:4173/"
CHECKOUT = "https://buy.stripe.com/00wdR27qNc6IfXJ7419EI0f"
OUT = Path("qa-artifacts")
OUT.mkdir(exist_ok=True)
results = []
failures = []
video_results = []

def check(condition, description, info=None):
    record = {"check": description, "passed": bool(condition)}
    if info is not None:
        record["info"] = info
    results.append(record)
    if not condition:
        failures.append(record)

def block_external(route):
    url = route.request.url
    if url.startswith(BASE) or url.startswith("http://127.0.0.1:4173/"):
        route.continue_()
    elif url.startswith("https://fonts.googleapis.com/") or url.startswith("https://fonts.gstatic.com/"):
        route.continue_()
    else:
        route.abort()

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
    for mode in ("light", "dark"):
        for width in (320, 390, 768, 1440):
            context = browser.new_context(
                viewport={"width": width, "height": 900},
                device_scale_factor=1,
                color_scheme=mode,
                reduced_motion="reduce",
                is_mobile=width < 768,
                has_touch=width < 768,
            )
            context.route("**/*", block_external)
            page = context.new_page()
            page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
            page.wait_for_selector("article.eg-hero-sample .rd-player", timeout=12000)
            try:
                page.evaluate("() => document.fonts.ready")
            except Exception:
                pass
            page.wait_for_function("() => [...document.querySelectorAll('.rd-play img')].every(i => i.complete && i.naturalWidth > 0)", timeout=15000)
            page.screenshot(path=str(OUT / f"homepage-{width}-{mode}.png"), full_page=True, animations="disabled")
            page.locator(".eg-visual-hero").screenshot(path=str(OUT / f"hero-{width}-{mode}.png"), animations="disabled")

            geometry = page.evaluate("""() => {
                const box = sel => { const e=document.querySelector(sel);if (!e) return null;
                    const r=e.getBoundingClientRect(), s=getComputedStyle(e);
                    return {x:r.x,y:r.y,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height,display:s.display,visibility:s.visibility};
                };
                return {
                    viewport: window.innerWidth, documentWidth:document.documentElement.scrollWidth,
                    bodyWidth:document.body.scrollWidth,
                    header:box(".rd-header"), headline:box(".eg-visual-hero h1"),
                    heroCta:box(".eg-hero-copy .rd-actions a.btn-primary"),
                    mobileCta:box(".eg-mobile-checkout"), desktopCta:box(".rd-nav-cta"),
                    video:box(".eg-hero-sample .rd-player"),
                    heroMedia:box(".eg-hero-media")
                };
            }""")
            key = f"{width}px/{mode}"
            check(geometry["documentWidth"] <= width + 2, f"No horizontal page overflow — {key}", geometry["documentWidth"])
            for target in ("headline", "heroCta", "video"):
                b = geometry[target]
                valid = b is not None and b["width"] > 0 and b["height"] > 0 and b["left"] >= -2 and b["right"] <= width + 2
                check(valid, f"{target} is visible and inside viewport — {key}", b)
            if width < 768:
                m=geometry["mobileCta"]
                check(m and m["display"] != "none" and m["height"]>=44 and m["right"]<=width+2,
                      f"Mobile header purchase action is tappable — {key}",m)
                check(geometry["desktopCta"]["display"]=="none",f"Desktop purchase action hidden on phone — {key}")
            else:
                d=geometry["desktopCta"]
                check(d and d["display"]!="none" and d["height"]>=40,
                      f"Desktop header purchase action is visible — {key}",d)
                check(geometry["mobileCta"]["display"]=="none",
                      f"Mobile purchase action hidden on desktop — {key}")

            # Direct CTA path: safe click interception prevents external checkout navigation.
            all_checkout=page.locator('a[href^="https://buy.stripe.com/"]')
            hrefs=all_checkout.evaluate_all("(els)=>els.map(el=>el.href)")
            # Production tracking adds client_reference_id (and may add UTMs).
            # Verify the exact Stripe product destination, not the dynamic query string.
            expected=urlsplit(CHECKOUT)
            destinations=[urlsplit(x) for x in hrefs]
            same_product=lambda x: (x.scheme,x.netloc,x.path)==(expected.scheme,expected.netloc,expected.path)
            check(len(hrefs)>=4 and all(same_product(x) for x in destinations),
                  f"Every checkout link targets the approved Stripe product — {key}",hrefs)
            if mode=="light":
                selector=".eg-mobile-checkout" if width<768 else ".rd-nav-cta"
                page.evaluate("""(selector) => {
                   window.__ctaClicked=false;
                   document.querySelector(selector).addEventListener("click", e => {
                       window.__ctaClicked=true; e.preventDefault(); e.stopImmediatePropagation();
                   }, {capture:true,once:true});
                }""",selector)
                page.locator(selector).click()
                check(page.evaluate("window.__ctaClicked===true"),f"Header CTA responds to click without checkout navigation — {key}")
                check(page.url==BASE,f"QA click never navigates to checkout — {key}")
            if width>=768:
                a,b=geometry["headline"],geometry["heroMedia"]
                # On tablet and desktop, the hero is a split composition.
                overlap = a and b and a["right"]>b["left"]+2 and a["left"]<b["right"]-2 and a["bottom"]>b["top"]+2 and a["top"]<b["bottom"]-2
                check(not overlap,f"Hero text and media do not overlap — {key}",{"headline":a,"heroMedia":b})

            # Acquisition 002: calculator geometry and numerical behavior in every viewport.
            calculator = page.locator("#agency-economics")
            check(calculator.count() == 1, f"One agency calculator — {key}")
            if calculator.count() == 1:
                bounds = calculator.bounding_box()
                check(bool(bounds and bounds["width"] > 0 and bounds["x"] >= -2 and
                           bounds["x"] + bounds["width"] <= width + 2),
                      f"Calculator fits viewport — {key}", bounds)
                check(page.locator("#ae-checkout").bounding_box()["height"] >= 44,
                      f"Calculator checkout is tappable — {key}")
                check(page.locator("#ae-contribution").inner_text() == "$1,250.00",
                      f"Calculator default contribution — {key}")
                check(page.locator("#ae-margin").inner_text() == "Contribution margin: 50.1%",
                      f"Calculator default margin — {key}")
                page.locator("#ae-price").fill("199")
                page.locator("#ae-volume").fill("1")
                page.locator("#ae-expense").fill("0")
                check(page.locator("#ae-contribution").inner_text() == "$0.00",
                      f"Calculator break even — {key}")
                page.locator("#ae-price").fill("100")
                check(page.locator("#ae-contribution").inner_text() == "-$99.00",
                      f"Calculator negative contribution — {key}")
                page.locator("#ae-price").fill("")
                check(page.locator("#ae-margin").inner_text() == "Contribution margin: N/A",
                      f"Calculator zero revenue margin — {key}")
                page.locator("#ae-price").fill("199.01")
                check(page.locator("#ae-contribution").inner_text() == "$0.01",
                      f"Calculator cent precision — {key}")
                page.locator("#ae-price").fill("499")
                page.locator("#ae-volume").fill("5")
                page.locator("#ae-expense").fill("50")

            # Run real media player tests once in each main form-factor.
            if mode=="light" and width in (390,1440):
                page.evaluate("""() => {
                    window.__videoQALog=[];
                    document.querySelectorAll("video.rd-player").forEach((v,i)=>{
                        v.addEventListener("playing",()=>window.__videoQALog.push(i));
                    });
                }""")
                videos=page.locator("video.rd-player")
                check(videos.count()==3,f"Exactly 3 sample video players — {key}",videos.count())
                for i in range(min(videos.count(),3)):
                    player=videos.nth(i)
                    button=player.locator("xpath=following-sibling::button[contains(@class,'rd-play')]")
                    label=player.get_attribute("aria-label")
                    status={"viewport":width,"video":label,"index":i}
                    try:
                        button.scroll_into_view_if_needed(timeout=8000)
                        button.click(timeout=8000)
                        page.wait_for_function("(i)=>window.__videoQALog.includes(i)",arg=i,timeout=14000)
                        status["played"]=True
                    except Exception as exc:
                        status["played"]=False
                        status["error"]=str(exc)[:280]
                    status["playbackState"]=player.evaluate("""(v)=>({readyState:v.readyState,currentTime:v.currentTime,
                        duration:v.duration,paused:v.paused,error:v.error&&v.error.message})""")
                    video_results.append(status)
                    check(status["played"],f"Actual video playback: {label} — {key}",status)
            context.close()
    # Tagged local checkout, with mock capture and no live analytics or Stripe navigation.
    from urllib.parse import parse_qs
    import re
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    ctx.route("**/*", block_external)
    page = ctx.new_page()
    tagged = BASE + "?utm_source=linkedin&utm_medium=organic_social&utm_campaign=agency_upsell&utm_content=002"
    page.goto(tagged, wait_until="domcontentloaded", timeout=30000)
    page.evaluate("""() => {
        window.__aeEvents = [];
        window.posthog = { capture: (event, props) => window.__aeEvents.push({event, props}) };
        window.EG_TRACKING.prod = true;
        window.EG_TRACKING.internal = true;
        document.addEventListener('click', e => {
            if (e.target.closest('#ae-checkout')) e.preventDefault();
        });
    }""")
    page.locator("#ae-price").fill("498")
    check(page.evaluate("window.__aeEvents.length === 0"), "Calculator respects internal tracking opt out")
    page.evaluate("window.EG_TRACKING.internal = false")
    page.locator("#ae-price").fill("499")
    page.locator("#ae-expense").fill("51")
    initial_ref = parse_qs(urlsplit(page.locator("#ae-checkout").get_attribute("href")).query)["client_reference_id"][0]
    page.locator("#ae-checkout").click()
    check(page.url == tagged, "Calculator checkout QA never navigates to Stripe")
    checkout_url = urlsplit(page.locator("#ae-checkout").get_attribute("href"))
    query = parse_qs(checkout_url.query)
    check((checkout_url.scheme, checkout_url.netloc, checkout_url.path) ==
          (expected.scheme, expected.netloc, expected.path), "Calculator uses existing Stripe destination")
    check(query.get("utm_source") == ["linkedin"] and query.get("utm_medium") == ["organic_social"] and
          query.get("utm_campaign") == ["agency_upsell"] and query.get("utm_content") == ["002"] and
          bool(re.fullmatch(r"ae002__[0-9a-f]{32}__linkedin__agency_upsell", query.get("client_reference_id", [""])[0])),
          "Calculator preserves campaign and carries a Stripe placement reference", query)
    ref = query["client_reference_id"][0]
    check(ref == initial_ref, "Calculator reference is stable across checkout refresh")
    other_ref = parse_qs(urlsplit(page.locator(".rd-nav-cta").get_attribute("href")).query)["client_reference_id"][0]
    check(other_ref == "linkedin__agency_upsell", "Existing checkout reference format is unchanged")
    events = page.evaluate("window.__aeEvents")
    used = [e for e in events if e["event"] == "agency_calculator_used"]
    clicks = [e for e in events if e["event"] == "checkout_cta_clicked"]
    check(len(used) == 1 and used[0]["props"].get("asset_id") == "002",
          "Calculator interaction captured once", used)
    check(len(clicks) == 1 and clicks[0]["props"].get("placement") == "agency_calculator" and
          clicks[0]["props"].get("sku") == "episode" and
          clicks[0]["props"].get("utm_campaign") == "agency_upsell" and
          clicks[0]["props"].get("utm_content") == "002" and
          clicks[0]["props"].get("asset_id") == "002" and
          clicks[0]["props"].get("client_reference_id") == ref,
          "Existing checkout event carries identical Stripe reference exactly once", clicks)
    page.goto(BASE, wait_until="domcontentloaded")
    direct_ref = parse_qs(urlsplit(page.locator("#ae-checkout").get_attribute("href")).query)["client_reference_id"][0]
    check(bool(re.fullmatch(r"ae002__[0-9a-f]{32}__direct__none", direct_ref)) and direct_ref != ref,
          "Direct calculator traffic has a unique attribution reference", direct_ref)
    page.goto(BASE + "?utm_source=" + "a"*200 + "&utm_campaign=" + "b"*200, wait_until="domcontentloaded")
    long_ref = parse_qs(urlsplit(page.locator("#ae-checkout").get_attribute("href")).query)["client_reference_id"][0]
    check(len(long_ref) <= 200 and bool(re.fullmatch(r"ae002__[0-9a-f]{32}__a{70}__b{70}", long_ref)),
          "Long campaign tags preserve a valid Stripe reference", long_ref)
    ctx.close()
    # One-off production smoke test; no payment, no outbound analytics.
    import time
    import re
    from urllib.parse import parse_qs
    live = "https://egstudio.tech/"
    smoke_url = live + "?internal=1&utm_source=qa&utm_medium=smoke&utm_campaign=ae002_release&utm_content=002&smoke=cc3c654"
    live_ctx = browser.new_context(viewport={"width":390,"height":844},is_mobile=True,has_touch=True)
    def route_live(r):
        u=urlsplit(r.request.url)
        if u.hostname in ("egstudio.tech","www.egstudio.tech"):
            r.continue_()
        else:
            r.abort()
    live_ctx.route("**/*",route_live)
    live_page=live_ctx.new_page()
    last_error=None
    for attempt in range(4):
        try:
            response=live_page.goto(smoke_url+"&attempt="+str(attempt),wait_until="domcontentloaded",timeout=30000)
            live_page.wait_for_selector("#agency-economics",timeout=10000)
            break
        except Exception as exc:
            last_error=str(exc)[:300]
            if attempt==3:
                raise RuntimeError("Deployed calculator not found: "+str(last_error))
            time.sleep(4)
    check(response is not None and response.status==200,"Production homepage HTTP 200")
    check(live_page.locator("#agency-economics").count()==1,"Production calculator present")
    check(live_page.locator("#ae-contribution").inner_text()=="$1,250.00","Production default contribution")
    check(live_page.evaluate("window.EG_TRACKING.prod && window.EG_TRACKING.internal"),"Production internal test opt-out enabled")
    check(live_page.evaluate("document.documentElement.scrollWidth <= innerWidth+2"),"Production mobile no horizontal overflow")
    live_page.locator("#ae-price").fill("199")
    live_page.locator("#ae-volume").fill("1")
    live_page.locator("#ae-expense").fill("0")
    check(live_page.locator("#ae-contribution").inner_text()=="$0.00","Production break even")
    live_page.locator("#ae-price").fill("100")
    check(live_page.locator("#ae-contribution").inner_text()=="-$99.00","Production negative contribution")
    checkout=live_page.locator("#ae-checkout")
    check(checkout.bounding_box()["height"]>=44,"Production calculator CTA tappable")
    # Capture the actual deployed event handler locally in the browser; do not send telemetry.
    live_page.evaluate("""() => {
        window.__smokeEvents=[];
        window.posthog={capture:(event,props)=>window.__smokeEvents.push({event,props})};
        document.addEventListener('click', e => {
            if(e.target.closest('#ae-checkout')) e.preventDefault();
        });
    }""")
    checkout.click()
    href=checkout.get_attribute("href")
    parsed=urlsplit(href)
    query=parse_qs(parsed.query)
    ref=query.get("client_reference_id",[""])[0]
    expected=urlsplit(CHECKOUT)
    check((parsed.scheme,parsed.netloc,parsed.path)==(expected.scheme,expected.netloc,expected.path),"Production CTA correct Stripe destination")
    check(query.get("utm_source")==["qa"] and query.get("utm_campaign")==["ae002_release"] and query.get("utm_content")==["002"],"Production UTM forwarding")
    check(bool(re.fullmatch(r"ae002__[0-9a-f]{32}__qa__ae002_release",ref)),"Production Stripe reference format",ref)
    events=live_page.evaluate("window.__smokeEvents")
    matching=[e for e in events if e["event"]=="checkout_cta_clicked"]
    check(len(matching)==1 and matching[0]["props"].get("client_reference_id")==ref and matching[0]["props"].get("placement")=="agency_calculator","Production checkout event and reference match (mock capture)")
    check(live_page.url.startswith(live),"Production QA click did not navigate or submit payment")
    live_page.screenshot(path=str(OUT/"production-calculator-mobile.png"),full_page=True,animations="disabled")
    live_ctx.close()
    browser.close()

summary={"result":"PASS" if not failures else "FAIL","totalChecks":len(results),"failedChecks":len(failures),
        "failures":failures,"videoPlayback":video_results,"checks":results}
(OUT/"qa-summary.json").write_text(json.dumps(summary,indent=2),encoding="utf8")
print(json.dumps({"result":summary["result"],"total":len(results),"failed":len(failures),
                  "failures":failures,"videoPlayback":video_results},indent=2))
sys.exit(1 if failures else 0)
