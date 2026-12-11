const test = require('node:test');
const assert = require('node:assert/strict');
const {
  coerceSocialReels,
  filterSocialReelsByProfileLinks,
  bindSocialReels,
  socialReelsStorageNeedsJson,
  isReelUrl,
  MAX_REELS_PER_PLATFORM,
} = require('../utils/socialReels');
const Provider = require('../models/Provider');

test('social reels keep up to 4 reel urls and drop posts', () => {
  const many = Array.from({ length: 6 }, (_, i) => `https://www.tiktok.com/@x/video/${i + 1}`);
  const out = coerceSocialReels({
    tiktok: many,
    instagram: ['instagram.com/reel/ABC/', 'https://www.instagram.com/p/Post/', 'not a url:::'],
    facebook: ['https://www.facebook.com/watch/?v=1', 'https://www.facebook.com/reel/55'],
    linkedin: ['https://www.linkedin.com/posts/studio_activity-1-abcd'],
    youtube: ['https://www.youtube.com/shorts/abcdEFGHijk'],
  });
  assert.equal(MAX_REELS_PER_PLATFORM, 4);
  assert.equal(out.tiktok.length, 4);
  assert.equal(out.instagram.length, 1);
  assert.match(out.instagram[0], /\/reel\/ABC/);
  assert.deepEqual(out.facebook, ['https://www.facebook.com/reel/55']);
  assert.equal(out.linkedin, undefined);
  assert.equal(out.youtube, undefined);
  assert.equal(isReelUrl('instagram', 'https://www.instagram.com/creaafde/'), false);
});

test('filterSocialReelsByProfileLinks keeps reels when the profile url is empty', () => {
  const filtered = filterSocialReelsByProfileLinks(
    {
      tiktok: ['https://www.tiktok.com/@x/video/1'],
      instagram: ['https://www.instagram.com/reel/ABC/'],
      facebook: ['https://www.facebook.com/share/r/ZZTop/'],
    },
    { tiktok_url: '', instagram_url: '', facebook_url: '' }
  );
  assert.equal(filtered.tiktok.length, 1);
  assert.equal(filtered.instagram.length, 1);
  assert.equal(filtered.facebook.length, 1);
});

test('Provider keeps four instagram reels and four facebook reels', () => {
  const instagram = Array.from({ length: 4 }, (_, i) =>
    `https://www.instagram.com/reel/Reel${i}Qz86x/?utm_source=ig_web_copy_link&evlk=NTc4MTIwNjQ2YQ==`
  );
  const facebook = Array.from({ length: 4 }, (_, i) => `https://www.facebook.com/reel/${1000 + i}`);
  const p = new Provider({
    instagram_url: 'https://www.instagram.com/creaafde/',
    facebook_url: '',
    linkedin_url: 'https://www.linkedin.com/company/creative-african-designers',
    tiktok_url: '',
    social_reels: {
      instagram: [...instagram, 'https://www.instagram.com/reel/FifthExtra/', 'https://www.instagram.com/p/CommentPost/'],
      facebook,
      linkedin: ['https://www.linkedin.com/posts/studio_activity-7000000003-abcd'],
    },
  });
  const parsed = JSON.parse(p.social_reels);
  assert.equal(parsed.instagram.length, 4);
  assert.equal(parsed.facebook.length, 4);
  assert.equal(parsed.linkedin, undefined);
  assert.equal(parsed.instagram.some((url) => url.includes('FifthExtra')), false);
  assert.equal(parsed.instagram.some((url) => url.includes('/p/')), false);
  assert.match(parsed.instagram[0], /Reel0Qz86x/);
  assert.match(parsed.instagram[3], /Reel3Qz86x/);
});

test('short social_reels columns must be widened so reel urls fit', () => {
  assert.equal(socialReelsStorageNeedsJson('varchar(255)'), true);
  assert.equal(socialReelsStorageNeedsJson('varchar(500)'), true);
  assert.equal(socialReelsStorageNeedsJson('tinytext'), true);
  assert.equal(socialReelsStorageNeedsJson('text'), true);
  assert.equal(socialReelsStorageNeedsJson('json'), false);
  assert.equal(socialReelsStorageNeedsJson('longtext'), false);
  assert.equal(socialReelsStorageNeedsJson(null), false);
});

test('Provider binds social_reels as JSON text', () => {
  const p = new Provider({
    tiktok_url: '',
    instagram_url: '',
    facebook_url: '',
    social_reels: {
      tiktok: ['https://www.tiktok.com/@demo/video/99'],
      instagram: ['https://www.instagram.com/reel/ZZZ/'],
    },
  });
  const parsed = JSON.parse(p.social_reels);
  assert.equal(parsed.tiktok.length, 1);
  assert.equal(parsed.instagram.length, 1);
  assert.ok(typeof bindSocialReels({ tiktok: ['https://tiktok.com/@a/video/1'] }) === 'string');
});
