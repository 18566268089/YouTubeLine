'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

// Provide minimal global mock for platform so library.js can run in Node
let persisted = { revision: '0', data: {} };
global.platform = {
  read: async () => persisted,
  save: async (rev, body) => {
    persisted = { revision: String(Number(rev) + 1), data: JSON.parse(body) };
    return { revision: persisted.revision };
  }
};

const library = require(path.join(root, 'shared/library.js'));

async function main() {
  console.log('Running MyUT library & iOS/Android asset tests...');

  await library.load();

  // Subscriptions
  assert.strictEqual(library.isSubscribed('UC1234567890123456789012'), false);
  assert.strictEqual(library.toggleSubscription({ channelId: 'UC1234567890123456789012', name: 'MKBHD' }), true);
  assert.strictEqual(library.isSubscribed('UC1234567890123456789012'), true);

  // Favorites folders
  const folder = library.createFolder('编程学习');
  assert.ok(folder && folder.id);
  const v1 = { id: 'abcDEF12345', title: 'Test Video 1', author: 'MKBHD', durationSec: 300 };
  const v2 = { id: 'xyz98765432', title: 'Test Video 2', author: 'MKBHD', durationSec: 180 };
  assert.strictEqual(library.toggleFavorite(folder.id, v1), true);
  assert.strictEqual(library.isFavorited(v1.id), true);
  assert.deepStrictEqual(library.foldersContaining(v1.id), [folder.id]);

  // History & resume position
  library.recordWatch(v1, 125, 300);
  assert.strictEqual(library.getResumeSec(v1.id), 125);
  // Explicitly passing 0 (e.g. video completed) must reset saved resume position to 0
  library.recordWatch(v1, 0, 300);
  assert.strictEqual(library.getResumeSec(v1.id), 0);
  library.recordWatch(v1, 296, 300); // near end resets resume
  assert.strictEqual(library.getResumeSec(v1.id), 0);

  // Verify platform.js checks iOS before Android (since iOS uses baseURL https://myut.invalid/)
  const platformSrc = fs.readFileSync(path.join(root, 'shared/platform.js'), 'utf8');
  assert.ok(platformSrc.indexOf('const isIOS') < platformSrc.indexOf('const isAndroid'), 'isIOS must be checked before isAndroid');
  assert.ok(platformSrc.includes('!isIOS &&'), 'isAndroid must exclude isIOS');

  // Play queue
  library.addToQueue(v1);
  library.addToQueue(v2);
  assert.strictEqual(library.nextInQueue(v1.id).id, v2.id);
  assert.strictEqual(library.prevInQueue(v2.id).id, v1.id);
  library.removeFromQueue(v1.id);
  assert.strictEqual(library.inQueue(v1.id), false);

  // Flush encrypted save mock
  await library.flushSave();
  assert.strictEqual(persisted.data.subscriptions.length, 1);
  assert.strictEqual(persisted.data.queue.length, 1);
  console.log('  OK: library subscriptions, favorites, history resume, queue, and persistence');

  // Verify iOS project integrity
  const iosFiles = [
    'ios/project.yml',
    'ios/build-ios.sh',
    'ios/MyUT/AppDelegate.swift',
    'ios/MyUT/MainViewController.swift',
    'ios/MyUT/ProxyConfig.swift',
    'ios/MyUT/StateStore.swift',
    'ios/MyUT/YouTubeApi.swift',
    'ios/MyUT/PlaybackController.swift',
    'ios/MyUT/DownloadManager.swift',
    'ios/MyUT/Updater.swift',
    'ios/MyUT/Info.plist',
    'ios/MyUT/Assets.xcassets/AppIcon.appiconset/AppIcon.png',
    '.github/workflows/build-ios.yml'
  ];
  for (const rel of iosFiles) {
    assert.ok(fs.existsSync(path.join(root, rel)), 'Missing iOS file: ' + rel);
  }
  const yml = fs.readFileSync(path.join(root, 'ios/project.yml'), 'utf8');
  assert.ok(yml.includes('PRODUCT_BUNDLE_IDENTIFIER: app.myut.mobile'));
  assert.ok(yml.includes('Resources/index.html'));
  console.log('  OK: iOS Swift project, AppIcon, project.yml, build-ios.sh, and GitHub Actions workflow');

  // Verify Android project integrity
  const androidFiles = [
    'build.gradle',
    'settings.gradle',
    'build-android.ps1',
    'android/AndroidManifest.xml',
    'android/MainActivity.kt',
    'android/ProxyConfig.kt',
    'android/StateStore.kt',
    'android/YouTubeApi.kt',
    'android/PlaybackController.kt',
    'android/MediaPlaybackService.kt',
    'android/Downloads.kt',
    'android/Updater.kt',
    'android/res/xml/file_paths.xml'
  ];
  for (const rel of androidFiles) {
    assert.ok(fs.existsSync(path.join(root, rel)), 'Missing Android file: ' + rel);
  }
  console.log('  OK: Android Kotlin project and build scripts');
  console.log('All library & cross-platform integrity tests passed.');
}

main().catch(err => { console.error(err); process.exit(1); });
