'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const ytUrl = require(path.join(root, 'shared/yt/url.js'));
const ytParser = require(path.join(root, 'shared/yt/parser.js'));
const ytSubtitles = require(path.join(root, 'shared/yt/subtitles.js'));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('  OK:', name);
}

console.log('Running MyUT shared layer tests...');

// 1. URL parsing
test('ytUrl parses standard watch, youtu.be, shorts, live, bare ID, channel handle & UC ID', () => {
  assert.deepStrictEqual(ytUrl.parseInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s'), { kind: 'video', videoId: 'dQw4w9WgXcQ', list: '' });
  assert.deepStrictEqual(ytUrl.parseInput('https://youtu.be/dQw4w9WgXcQ?list=PL1234567890'), { kind: 'video', videoId: 'dQw4w9WgXcQ', list: 'PL1234567890' });
  assert.deepStrictEqual(ytUrl.parseInput('https://m.youtube.com/shorts/dQw4w9WgXcQ'), { kind: 'video', videoId: 'dQw4w9WgXcQ' });
  assert.deepStrictEqual(ytUrl.parseInput('dQw4w9WgXcQ'), { kind: 'video', videoId: 'dQw4w9WgXcQ' });
  assert.deepStrictEqual(ytUrl.parseInput('https://www.youtube.com/@mkbhd'), { kind: 'channel', handle: '@mkbhd' });
  assert.deepStrictEqual(ytUrl.parseInput('UCBJycsmduvYEL83R_U4JriQ'), { kind: 'channel', channelId: 'UCBJycsmduvYEL83R_U4JriQ' });
  assert.strictEqual(ytUrl.parseInput('https://evil.example.com/watch?v=dQw4w9WgXcQ'), null);
  // Plain 11-letter words must not hijack search as a video ID
  assert.strictEqual(ytUrl.parseInput('programming'), null);
  assert.strictEqual(ytUrl.parseInput('PLAYSTATION'), null);
});

// 2. InnerTube Feed Parsing & Ad Filtering
test('ytParser extracts videos, strips adSlotRenderer, and preserves continuation token', () => {
  const sample = {
    contents: {
      twoColumnBrowseResultsRenderer: {
        tabs: [{
          tabRenderer: {
            content: {
              richGridRenderer: {
                contents: [
                  { richItemRenderer: { content: { adSlotRenderer: { videoRenderer: { videoId: 'ADVIDE00001', title: { simpleText: 'Ad Should Be Stripped' } } } } } },
                  {
                    richItemRenderer: {
                      content: {
                        videoRenderer: {
                          videoId: 'abcDEF12345',
                          title: { runs: [{ text: 'Rust vs C++' }] },
                          ownerText: { runs: [{ text: 'TechChannel', navigationEndpoint: { browseEndpoint: { browseId: 'UC1234567890123456789012', canonicalBaseUrl: '/@tech' } } }] },
                          lengthText: { simpleText: '12:34' },
                          shortViewCountText: { simpleText: '12万次观看' },
                          publishedTimeText: { simpleText: '2天前' }
                        }
                      }
                    }
                  },
                  {
                    continuationItemRenderer: {
                      continuationEndpoint: { continuationCommand: { token: 'CONT_TOKEN_1' } }
                    }
                  }
                ]
              }
            }
          }
        }]
      }
    }
  };
  const parsed = ytParser.parseFeed(sample);
  assert.strictEqual(parsed.videos.length, 1);
  assert.strictEqual(parsed.videos[0].id, 'abcDEF12345');
  assert.strictEqual(parsed.videos[0].author, 'TechChannel');
  assert.strictEqual(parsed.videos[0].channelId, 'UC1234567890123456789012');
  assert.strictEqual(parsed.videos[0].handle, '@tech');
  assert.strictEqual(parsed.videos[0].durationSec, 754);
  assert.strictEqual(parsed.continuation, 'CONT_TOKEN_1');
});

// 3. Video detail, chapters & comments
test('ytParser extracts chapters, subtitles, and comments + replies continuation', () => {
  const chapters = ytParser.parseChaptersFromDescription('Intro text\n0:00 开场介绍\n02:15 核心架构\n10:30 总结');
  assert.strictEqual(chapters.length, 3);
  assert.strictEqual(chapters[1].startSec, 135);
  assert.strictEqual(chapters[1].title, '核心架构');

  const commentRes = ytParser.parseComments({
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [{
          payload: {
            commentEntityPayload: {
              properties: { commentId: 'C1', content: { content: '非常流畅的无广告体验！' }, publishedTime: '1小时前' },
              author: { displayName: 'Alice', avatarThumbnailUrl: 'https://yt3.ggpht.com/a.jpg', channelId: 'UCabc' },
              toolbar: { likeCountNotliked: '99', replyCount: '3' }
            }
          }
        }]
      }
    },
    onResponseReceivedEndpoints: [{
      reloadContinuationItemsCommand: {
        continuationItems: [
          {
            commentThreadRenderer: {
              commentViewModel: { commentViewModel: { commentId: 'C1' } },
              replies: {
                commentRepliesRenderer: {
                  contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'REP_1' } } } }]
                }
              }
            }
          },
          { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: 'NEXT_C' } } } }
        ]
      }
    }]
  });
  assert.strictEqual(commentRes.comments.length, 1);
  assert.strictEqual(commentRes.comments[0].author, 'Alice');
  assert.strictEqual(commentRes.comments[0].replyContinuation, 'REP_1');
  assert.strictEqual(commentRes.continuation, 'NEXT_C');
});

// 4. RSS Feed parsing
test('ytParser parses YouTube Atom RSS XML cleanly', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
    <entry>
      <yt:videoId>xyz98765432</yt:videoId>
      <yt:channelId>UC1234567890123456789012</yt:channelId>
      <title>New Video &amp; Demo</title>
      <author><name>Creator</name></author>
      <published>2027-01-01T00:00:00+00:00</published>
      <media:statistics views="4200"/>
    </entry>
  </feed>`;
  const items = ytParser.parseRss(xml);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].id, 'xyz98765432');
  assert.strictEqual(items[0].title, 'New Video & Demo');
  assert.strictEqual(items[0].author, 'Creator');
  assert.ok(items[0].publishedMs > 0);
});

// 5. Subtitles (json3, VTT, XML) + bilingual alignment
test('ytSubtitles parses json3/VTT/XML and aligns bilingual cues', () => {
  const en = ytSubtitles.parseJson3({
    events: [
      { tStartMs: 1000, dDurationMs: 2500, segs: [{ utf8: 'Hello ' }, { utf8: 'world' }] },
      { tStartMs: 4000, dDurationMs: 2000, segs: [{ utf8: 'Second line' }] }
    ]
  });
  const zh = ytSubtitles.parseVtt('WEBVTT\n\n00:00:01.000 --> 00:00:03.500\n你好世界\n\n00:00:04.000 --> 00:00:06.000\n第二行');
  const active = ytSubtitles.activeAt(en, zh, 2.0);
  assert.deepStrictEqual(active, { primary: 'Hello world', secondary: '你好世界' });
  assert.strictEqual(ytSubtitles.activeAt(en, zh, 3.8), null);

  const xmlCues = ytSubtitles.parseXml('<transcript><text start="1.5" dur="2.0">Line &amp; 1</text></transcript>');
  assert.strictEqual(xmlCues.length, 1);
  assert.strictEqual(xmlCues[0].text, 'Line & 1');

  // Overlapping ASR cues: earlier long cue must still be found after a shorter nested cue ends
  const overlap = [
    { start: 1.0, end: 5.0, text: 'Long background line' },
    { start: 3.5, end: 4.2, text: 'Short overlap' },
    { start: 4.8, end: 6.0, text: 'Next line' }
  ];
  assert.strictEqual(ytSubtitles.findCue(overlap, 4.5).text, 'Long background line');
});

// 6. Verify modules.json & shared HTML syntax integrity
test('shared/modules.json references existing JS files and valid HTML template', () => {
  const mod = JSON.parse(fs.readFileSync(path.join(root, 'shared/modules.json'), 'utf8'));
  const all = [...mod.platform, ...mod.yt, ...mod.core];
  for (const m of all) {
    const p = path.join(root, 'shared', m + '.js');
    assert.ok(fs.existsSync(p), 'Missing module: ' + p);
    // Syntax check via Function constructor
    new Function(fs.readFileSync(p, 'utf8'));
  }
  const html = fs.readFileSync(path.join(root, 'shared/index.html'), 'utf8');
  assert.ok(html.includes('/*STYLE*/') && html.includes('/*CODE*/'));
});

console.log(`All ${passed} shared tests passed.`);
