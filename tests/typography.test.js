import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const sheet=readFileSync(new URL('../style.css',import.meta.url),'utf8');
const declarations=property=>[...sheet.matchAll(new RegExp('(?:^|[;{])\\s*'+property+'\\s*:\\s*([^;}]+)','gm'))].map(match=>match[1].trim());

test('extension pages and dialogs use one font stack and a role-based type scale',()=>{
  assert.match(sheet,/--sm-font:[^;]*system-ui\s*,\s*sans-serif;/);
  assert.deepEqual(new Set(declarations('font-family')),new Set(['var(--sm-font)']));
  assert.deepEqual(new Set(declarations('font')),new Set(['inherit']));
  const roles=['meta','body','heading','display'];
  assert.deepEqual(new Set(declarations('font-size')),new Set(roles.map(role=>'var(--sm-type-'+role+')')));
  const pixels=roles.map(role=>Number(sheet.match(new RegExp('--sm-type-'+role+':(\\d+)px'))?.[1]));
  assert.deepEqual(pixels,[12,13,16,22]);
});
