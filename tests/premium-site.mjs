import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const stripe = 'https://buy.stripe.com/00wdR27qNc6IfXJ7419EI0f';

const publicPages = [
  'index.html',
  'white-label-podcast-clips/index.html',
  'content-graveyard/index.html',
  'short-form-readiness-review.html',
  'payment-confirmed.html',
  'thanks.html',
  'terms.html',
  'privacy.html',
  'refund.html',
];

for (const page of publicPages) {
  const html = read(page);
  assert.match(html, /<main\b/i, `${page}: main landmark missing`);
  assert.match(html, /<h1\b/i, `${page}: h1 missing`);
  assert.doesNotMatch(html, /Unbranded Drive/i, `${page}: obsolete delivery wording`);
  assert.doesNotMatch(html, /written intake acceptance|intake acceptance|accept(?:ed)? (?:your|the) intake in writing|after accepted intake/i, `${page}: outdated delivery trigger wording`);

  for (const match of html.matchAll(/(?:src|href|poster)="([^"]+)"/g)) {
    const url = match[1].split(/[?#]/)[0];
    if (!url || url.startsWith('#') || /^(?:https?:|mailto:|tel:|data:)/.test(url)) continue;
    const local = url.startsWith('/') ? url.slice(1) : path.join(path.dirname(page), url);
    const file = path.join(root, local);
    assert(fs.existsSync(file) || fs.existsSync(path.join(file, 'index.html')), `${page}: missing local asset or link ${url}`);
  }

  for (const [i, match] of [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)].entries()) {
    if (/type="application\/ld\+json"/.test(match[1]) || !match[2].trim()) continue;
    new vm.Script(match[2], { filename: `${page} inline script ${i}` });
  }
}

const acquisitionPages = [
  'white-label-podcast-clips/index.html',
  'content-graveyard/index.html',
  'short-form-readiness-review.html',
];

for (const page of acquisitionPages) {
  const html = read(page);
  assert.match(html, /class="[^"]*\beg-supporting-page\b/, `${page}: shared supporting-page layer missing`);
  assert.match(html, /assets\/css\/supporting-pages\.css\?v=20261205-alignment/, `${page}: shared supporting-page CSS missing`);
  assert.match(html, /Montserrat:wght@400;500;600;700;800;900/, `${page}: Montserrat weights missing`);
  assert.doesNotMatch(html, /brand-palette\.css|IBM\+Plex\+Mono/, `${page}: conflicting legacy styles remain`);
  assert.equal((html.match(/eg-tracking\.js\?v=20261204-ae002/g) || []).length, 1, `${page}: current tracking script must load once`);

  for (const [label, href] of [['Our work', '/#work'], ['How it works', '/#how-it-works']]) {
    assert.match(html, new RegExp(`<a\\b[^>]*href="${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>${label}<\\/a>`), `${page}: missing ${label} navigation`);
  }
  assert.match(html, /<a class="eg-wordmark" href="\/">EG<span>STUDIO<\/span><\/a>/, `${page}: wordmark root link missing`);
  assert.match(html, new RegExp(`<a\\b[^>]*href="${stripe}"[^>]*>Get 5 Clips for \\$199<\\/a>`), `${page}: desktop checkout CTA missing`);
  assert.match(html, new RegExp(`<a\\b[^>]*class="eg-mobile-checkout"[^>]*href="${stripe}"[^>]*>Get 5 Clips<\\/a>`), `${page}: mobile checkout CTA missing`);

  const footer = html.match(/<footer class="site-footer-current rd-footer">[\s\S]*?<\/footer>/)?.[0] || '';
  assert(footer, `${page}: homepage-aligned footer missing`);
  for (const [label, href] of [['Privacy', '/privacy.html'], ['Terms', '/terms.html'], ['Refunds', '/refund.html']]) {
    assert.match(footer, new RegExp(`<a href="${href}">${label}<\\/a>`), `${page}: missing ${label} footer link`);
  }
  for (const exact of [
    'White label short form post production for agencies.',
    'Los Angeles, California',
    'mailto:ops@egstudio.tech',
    '>ops@egstudio.tech</a>',
    '© 2026 EG Studio. All rights reserved.',
  ]) assert.equal(footer.split(exact).length - 1, 1, `${page}: footer must contain ${exact} exactly once`);
  assert.equal((footer.match(/class="eg-wordmark"/g) || []).length, 1, `${page}: footer must reuse the wordmark`);
}

const readinessPage = read('short-form-readiness-review.html');
for (const [id, name] of [
  ['review-form', 'review form'],
  ['work_email', 'work email field'],
  ['agency_website', 'agency website field'],
  ['recording_url', 'recording URL field'],
  ['website', 'honeypot field'],
  ['started_at', 'submission timestamp'],
  ['submit-button', 'submit button'],
  ['form-status', 'status message'],
]) assert.match(readinessPage, new RegExp(`id="${id}"`), `Readiness ${name} identifier missing`);
assert.match(readinessPage, /https:\/\/yrqpwpfpoplruqcaerdt\.supabase\.co\/functions\/v1\/readiness-review/, 'Readiness endpoint missing');
assert.match(readinessPage, /novalidate/, 'Readiness validation handling missing');
assert.match(readinessPage, /posthog\.capture\('readiness_review_submitted'/, 'Readiness PostHog event missing');
assert.match(readinessPage, /pintrk\('track','lead'/, 'Readiness lead event missing');

const home = read('index.html');
const schema = JSON.parse(home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] || '{}');
const faqSchema = schema['@graph']?.find(node => node['@type'] === 'FAQPage');
assert.equal(faqSchema?.mainEntity?.length, 5, 'Structured FAQ must match the five visible homepage questions');
assert.equal((home.match(/class="faq-item(?: [^"]*)?"/g) || []).length, 5, 'Homepage must contain five visible FAQ items');

for (const sectionId of ['work', 'how-it-works', 'pricing', 'agency-economics', 'testimonials', 'faq']) {
  assert(home.includes(`id="${sectionId}"`), `Missing homepage section: ${sectionId}`);
}
assert.doesNotMatch(home, /id="what-we-need"|id="delivery"|id="included"|id="why-eg"|id="benefits"/, 'Removed homepage sections remain');
assert.doesNotMatch(home, /premium-deliverable-showcase|premium-trust-strip|premium-process-timing/, 'Removed homepage modules remain');

const footer = home.match(/<footer class="site-footer-current rd-footer">[\s\S]*?<\/footer>/)?.[0] || '';
assert(footer, 'Homepage footer missing');
for (const exact of [
  'White label short form post production for agencies.',
  'Los Angeles, California',
  'mailto:ops@egstudio.tech',
  '>ops@egstudio.tech</a>',
  '© 2026 EG Studio. All rights reserved.',
]) assert.equal(footer.split(exact).length - 1, 1, `Homepage footer must contain ${exact} exactly once`);
assert.equal((footer.match(/class="eg-wordmark"/g) || []).length, 1, 'Homepage footer must use the shared wordmark');
assert.equal((home.match(/<a class="eg-wordmark" href="#top">EG<span>STUDIO<\/span><\/a>/g) || []).length, 2, 'Homepage header and footer need the shared wordmark');

assert.match(home, /<div class="rd-price">\$199 <span>one time<\/span><\/div>/, 'Homepage price missing');
assert.match(home, /data-sku="episode"/, 'Homepage checkout SKU missing');
assert(home.includes(stripe), 'Homepage Stripe payment link missing');
assert.match(home, /One client recording\. <span class="eg-emphasis">Five branded vertical clips\.<\/span>/, 'Homepage hero offer changed unexpectedly');
assert.match(home, /Have a client recording waiting to be edited\?/, 'Homepage final CTA missing');

for (const cssFile of [
  'assets/css/redesign.css',
  'assets/css/premium.css',
  'assets/css/premium-polish.css',
  'assets/css/premium-pages.css',
  'assets/css/supporting-pages.css',
]) {
  const css = read(cssFile);
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
  assert.equal((clean.match(/\{/g) || []).length, (clean.match(/\}/g) || []).length, `${cssFile}: unmatched CSS braces`);
}

console.log('PASS: public pages and acquisition-page static regressions; homepage and pricing/FAQ smoke checks; CSS brace balance.');
