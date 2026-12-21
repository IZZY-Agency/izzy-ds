// The debug manifest and the gallery object of the Android install (review codex-1: M12 the manifest judged by its
// parsed structure, M13 the gallery object found by its declaration). Every manifest and source here is a test input.
import { renameSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidInstallSteps, AndroidInstallError } from '../../../src/adapters/android/install.js';
import { androidProjectConfig, applyFileSteps, context, copyFixture, KIT_DIR, read, write } from './install-helpers.js';

const OPTIONS = { gradleRoot: 'android', module: ':app', variant: 'debug' };
const MANIFEST = 'android/app/src/debug/AndroidManifest.xml';
const GALLERY = 'android/app/src/debug/kotlin/com/example/app/izzyds/AppGallery.kt';
const ACTIVITY = 'agency.izzy.ds.kit.IzzyDsGalleryActivity';
const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
const TOOLS_NS = 'http://schemas.android.com/tools';

const plan = (root: string) => androidInstallSteps(context(root, {}, androidProjectConfig(OPTIONS)), KIT_DIR);
async function refusal(root: string): Promise<string> {
  const err = await plan(root).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, 'the install should refuse').toBeInstanceOf(AndroidInstallError);
  return (err as Error).message;
}
const stepAt = (list: PlanStep[], file: string) => list.find((s) => 'path' in s && s.path === file);

const manifest = (root: string, body: string, attrs = `xmlns:android="${ANDROID_NS}"`) =>
  write(root, MANIFEST, `<?xml version="1.0" encoding="utf-8"?>\n<manifest ${attrs}>\n    <application>\n${body}    </application>\n</manifest>\n`);
const wired = (p = 'android', value = 'com.example.app.izzyds.AppGallery', extra = '') =>
  `        <activity ${p}:name="${ACTIVITY}" ${p}:exported="false"${extra}>\n            <meta-data ${p}:name="izzyds.gallery" ${p}:value="${value}" />\n        </activity>\n`;

describe('M12: the debug manifest, judged by its parsed structure', () => {
  it('the prefix the manifest binds to the Android namespace is the one used', async () => {
    const root = copyFixture();
    manifest(root, '', `xmlns:a="${ANDROID_NS}"`);
    const step = stepAt(await plan(root), MANIFEST);
    expect(step?.kind).toBe('integrate');
    const after = (step as Extract<PlanStep, { kind: 'integrate' }>).after;
    expect(after).toContain(`a:name="${ACTIVITY}"`);
    expect(after).not.toContain('android:');
  });

  it('no prefix bound to the Android namespace: refused with the line to add', async () => {
    const root = copyFixture();
    manifest(root, '', '');
    expect(await refusal(root)).toContain(`xmlns:android="${ANDROID_NS}"`);
  });

  it('the activity named only in a comment is not wired; a wired one is no step', async () => {
    const root = copyFixture();
    manifest(root, `        <!-- ${wired().trim()} -->\n`);
    expect(stepAt(await plan(root), MANIFEST)?.kind).toBe('integrate');
    const done = copyFixture();
    manifest(done, wired());
    expect(stepAt(await plan(done), MANIFEST)).toBeUndefined();
  });

  it('a wired activity under another prefix is recognised', async () => {
    const root = copyFixture();
    manifest(root, wired('a'), `xmlns:a="${ANDROID_NS}"`);
    expect(stepAt(await plan(root), MANIFEST)).toBeUndefined();
  });

  it('an activity a tools:node removes, or one without its meta-data, is refused, naming what is missing', async () => {
    const removed = copyFixture();
    manifest(removed, wired('android', 'com.example.app.izzyds.AppGallery', ' tools:node="remove"'), `xmlns:android="${ANDROID_NS}" xmlns:tools="${TOOLS_NS}"`);
    expect(await refusal(removed)).toMatch(/tools:node/);
    const half = copyFixture();
    manifest(half, `        <activity android:name="${ACTIVITY}" android:exported="false" />\n`);
    expect(await refusal(half)).toMatch(/izzyds\.gallery/);
  });
});

describe('M13: the gallery object is the class the manifest names, found by its declaration', () => {
  async function installed(): Promise<string> {
    const root = copyFixture();
    applyFileSteps(root, await plan(root));
    return root;
  }

  it('moved to another file of the main sources: nothing is created', async () => {
    const root = await installed();
    const to = path.join(root, 'android/app/src/main/kotlin/com/example/app/Galleries.kt');
    mkdirSync(path.dirname(to), { recursive: true });
    renameSync(path.join(root, GALLERY), to);
    const list = await plan(root);
    expect(list.filter((s) => s.kind === 'create' && s.path.startsWith('android/app/'))).toEqual([]);
  });

  it('a file that only mentions the name in a comment or a string does not count', async () => {
    const root = await installed();
    const text = read(root, GALLERY);
    renameSync(path.join(root, GALLERY), path.join(root, 'android/app/src/debug/kotlin/com/example/app/izzyds/Old.kt.txt'));
    write(root, 'android/app/src/debug/kotlin/com/example/app/izzyds/Notes.kt', '// object AppGallery was here\npackage com.example.app.izzyds\n\nval note = "object AppGallery"\n');
    expect(stepAt(await plan(root), GALLERY)).toEqual({ kind: 'create', path: GALLERY, contents: text, owner: 'project' });
  });

  it('the manifest names another class: found in the debug sources, nothing is created; not found, it is created there', async () => {
    const root = copyFixture();
    manifest(root, wired('android', 'com.example.app.MyGallery'));
    const mine = 'android/app/src/debug/kotlin/com/example/app/MyGallery.kt';
    let list = await plan(root);
    const created = stepAt(list, mine);
    expect(created).toMatchObject({ kind: 'create', owner: 'project' });
    expect((created as Extract<PlanStep, { kind: 'create' }>).contents).toMatch(/package com\.example\.app\n[^]*object MyGallery : DsGallery/);
    expect(stepAt(list, GALLERY)).toBeUndefined();
    write(root, 'android/app/src/debug/java/Elsewhere.kt', 'package com.example.app\n\nobject MyGallery : agency.izzy.ds.kit.DsGallery {\n    override val entries = emptyList<agency.izzy.ds.kit.DsGalleryEntry>()\n}\n');
    list = await plan(root);
    expect(list.filter((s) => s.kind === 'create' && s.path.startsWith('android/app/'))).toEqual([]);
  });
});
