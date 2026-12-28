import assert from 'node:assert/strict';
import test from 'node:test';

import { cleanTrackingUrl, isTrackingParameter } from '../../tools/js/utilities-core.js';

test('recognizes campaign and click identifiers without removing useful parameters', () => {
  assert.equal(isTrackingParameter('UTM_Source'), true);
  assert.equal(isTrackingParameter('fbclid'), true);
  assert.equal(isTrackingParameter('page'), false);
});

test('cleans tracking parameters while preserving URL structure and duplicates', () => {
  const result = cleanTrackingUrl('https://example.com/a?utm_source=news&page=2&tag=a&tag=b#read');
  assert.equal(result.cleaned, 'https://example.com/a?page=2&tag=a&tag=b#read');
  assert.deepEqual(result.removed, [{ name: 'utm_source', value: 'news' }]);
  assert.equal(result.parts.host, 'example.com');
});

test('optionally removes fragments and rejects non-web schemes', () => {
  assert.equal(cleanTrackingUrl('https://example.com/#private', { removeFragment: true }).cleaned, 'https://example.com/');
  assert.throws(() => cleanTrackingUrl('javascript:alert(1)'), /Only http/);
  assert.throws(() => cleanTrackingUrl('not a url'), /complete, valid URL/);
});

// Golden cases per site: input -> expected cleaned URL (real-world link shapes).
const GOLDEN = {
  amazonSearchResult: [
    'https://www.amazon.de/Anker-USB-C-Hub-Adapter/dp/B0CHX1W1XY/ref=sr_1_3?__mk_de_DE=%C3%85M%C3%85%C5%BD%C3%95%C3%91&crid=2M7Q&dib=eyJ2IjoiMSJ9.abc&dib_tag=se&keywords=usb+c+hub&qid=1760000000&sprefix=usb+c+hub%2Caps%2C95&sr=8-3&th=1&psc=1&pd_rd_w=Zk3&pd_rd_r=7f1&pf_rd_p=abc&content-id=amzn1.sym.1',
    'https://www.amazon.de/dp/B0CHX1W1XY',
  ],
  amazonShare: [
    'https://www.amazon.de/dp/B0CHX1W1XY?ref_=cm_sw_r_cp_ud_dp_8AQ&social_share=cm_sw_r_cp_ud_dp_8AQ&starsLeft=1&skipTwisterOG=1',
    'https://www.amazon.de/dp/B0CHX1W1XY',
  ],
  amazonGpProduct: [
    'https://www.amazon.co.uk/gp/product/b08n5wrwnw/ref=ppx_yo_dt_b_asin_title_o00_s00?ie=UTF8&psc=1',
    'https://www.amazon.co.uk/dp/B08N5WRWNW?ie=UTF8',
  ],
  amazonSearchKeepsQuery: [
    'https://www.amazon.com/s?k=usb+hub&crid=ABC&sprefix=usb%2Caps%2C1&ref=nb_sb_noss_1',
    'https://www.amazon.com/s?k=usb+hub',
  ],
  googleRedirect: [
    'https://www.google.com/url?sa=t&rct=j&q=&esrc=s&source=web&cd=&ved=2ahUKEwi&url=https%3A%2F%2Fwww.example.com%2Fartikel%3Futm_source%3Dgoogle&usg=AOvVaw3',
    'https://www.example.com/artikel',
  ],
  googleSearch: [
    'https://www.google.com/search?q=fernwork&sca_esv=abc&sxsrf=AE3&ei=xyz&ved=0ahUK&uact=5&oq=fernwork&gs_lp=Egxnd3Mt&sclient=gws-wiz-serp',
    'https://www.google.com/search?q=fernwork',
  ],
  googleAdsOnMerchant: [
    'https://www.example-shop.de/p/123?srsltid=AfmBOoq123&gad_source=1&gclid=Cj0K&gbraid=0AAAA&wbraid=CjkK&size=42',
    'https://www.example-shop.de/p/123?size=42',
  ],
  facebookRedirect: [
    'https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.spiegel.de%2Fartikel%3Ffbclid%3DIwAR3x&h=AT0abc&__tn__=H-R&c[0]=AT1',
    'https://www.spiegel.de/artikel',
  ],
  facebookShare: [
    'https://www.facebook.com/share/p/1AbC/?mibextid=WC7FNe&rdid=xyz',
    'https://www.facebook.com/share/p/1AbC/',
  ],
  youtubeShort: ['https://youtu.be/dQw4w9WgXcQ?si=Ab12Cd34Ef&t=42', 'https://youtu.be/dQw4w9WgXcQ?t=42'],
  youtubeWatch: [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&pp=ygUJcmljayByb2xs&si=xyz&feature=shared',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  ],
  spotify: [
    'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=3f2a1b&context=spotify%3Aplaylist',
    'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?context=spotify%3Aplaylist',
  ],
  instagram: ['https://www.instagram.com/p/C1abc/?igsh=MTZ2b2xh&img_index=1', 'https://www.instagram.com/p/C1abc/?img_index=1'],
  tiktok: [
    'https://www.tiktok.com/@user/video/7300?_t=8hXX&_r=1&is_from_webapp=1&sender_device=pc',
    'https://www.tiktok.com/@user/video/7300',
  ],
  x: ['https://x.com/user/status/1700?s=46&t=AbCdEf', 'https://x.com/user/status/1700'],
  twitter: ['https://twitter.com/user/status/1700?ref_src=twsrc%5Etfw&s=20', 'https://twitter.com/user/status/1700'],
  linkedin: [
    'https://www.linkedin.com/posts/abc?utm_source=share&utm_medium=member_desktop&rcm=ACoAA&trk=public_post',
    'https://www.linkedin.com/posts/abc',
  ],
  hubspot: [
    'https://example.com/blog?_hsenc=p2ANqtz-abc&_hsmi=123&__hstc=1&__hssc=2&__hsfp=3&hsCtaTracking=x&id=7',
    'https://example.com/blog?id=7',
  ],
  analyticsAndEmail: [
    'https://example.com/?mc_cid=a1&mc_eid=b2&_ga=2.123&_gl=1*abc&mkt_tok=NDc0&ttclid=E.C.P&li_fat_id=x&msclkid=y',
    'https://example.com/',
  ],
  redditOut: ['https://out.reddit.com/t3_abc?url=https%3A%2F%2Fexample.org%2F%3Futm_campaign%3Dx&token=1', 'https://example.org/'],
};

for (const [site, [input, expected]] of Object.entries(GOLDEN)) {
  test(`removes known trackers: ${site}`, () => {
    const result = cleanTrackingUrl(input);
    assert.equal(result.cleaned, expected);
    assert.ok(result.removed.length > 0, 'reports what it removed');
  });
}

test('keeps parameters that are only tracking on other sites', () => {
  // "si", "s", "t" and "ref" are trackers on YouTube/X/Amazon but ordinary parameters elsewhere.
  const url = 'https://example.com/search?si=1&s=term&t=42&ref=docs&tag=a';
  assert.equal(cleanTrackingUrl(url).cleaned, url);
  assert.deepEqual(cleanTrackingUrl(url).removed, []);
  assert.equal(isTrackingParameter('si'), false);
  assert.equal(isTrackingParameter('si', 'youtu.be'), true);
});

test('cleans every link in a text and never drops the second link', () => {
  const result = cleanTrackingUrl('https://a.com/?utm_source=x https://b.com/?fbclid=y');
  assert.equal(result.cleaned, 'https://a.com/ https://b.com/');
  assert.deepEqual(result.removed.map((item) => item.name), ['utm_source', 'fbclid']);

  const prose = cleanTrackingUrl('Look at https://shop.example/item?utm_medium=mail&id=3, and (https://youtu.be/abc?si=zz).');
  assert.equal(prose.cleaned, 'Look at https://shop.example/item?id=3, and (https://youtu.be/abc).');
  assert.throws(() => cleanTrackingUrl('no links here at all'), /complete, valid URL/);
});

test('reports nothing removed for a URL without known trackers', () => {
  const result = cleanTrackingUrl('https://example.com/page#:~:text=hello%20world');
  assert.equal(result.cleaned, 'https://example.com/page#:~:text=hello%20world');
  assert.deepEqual(result.removed, []);
});

test('kept parameters keep their exact encoding (w13 url cleaner %20)', () => {
  const result = cleanTrackingUrl('https://example.com/search?q=hello%20world&utm_source=x&path=a~b%2Fc&empty=&flag');
  assert.equal(result.cleaned, 'https://example.com/search?q=hello%20world&path=a~b%2Fc&empty=&flag');
  assert.deepEqual(result.removed, [{ name: 'utm_source', value: 'x' }]);
});
