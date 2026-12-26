import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8');
const upload=read('multi-platform-upload-v2.tsx');
const editor=read('video-editor-v2.tsx');
const css=read('video-editor-v2.css');

test('1CE Upload opens the video editor in the same page and preview column',()=>{
 assert.match(upload,/import \{VideoEditorPanel,VideoTemplatePreview,isVideoFile,isVideoFrameEmpty,parseBeatFileName,renderTemplatePng,defaultSegmentLength,defaultLayout,beatVideoLook,emptyVideoLook/);
 assert.match(upload,/aria-label="Video editor"/);
 assert.match(upload,/Edit video/);
 assert.match(upload,/aria-expanded=\{editorVisible\}/);
 assert.match(upload,/<VideoEditorPanel/);
 assert.match(upload,/<VideoTemplatePreview/);
});

test('video editor keeps real export',()=>{
 assert.match(editor,/export function VideoTemplatePreview/);
 assert.match(editor,/export async function renderTemplatePng/);
 assert.match(editor,/export async function recordTemplateVideo/);
 assert.match(editor,/Download MP4/);
 assert.match(editor,/MediaRecorder/);
 assert.match(editor,/Pinyon Script/);
 assert.match(css,/@font-face/);
 assert.match(css,/PinyonScript-Regular\.ttf/);
});

test('the editor ships with the cover/template options already selected in Upload',()=>{
 assert.match(upload,/blackTemplate/);
 assert.match(upload,/renderTemplatePng\(editor,image,segmentPeaks,0,backgroundFile\)/);
 assert.match(editor,/defaultLayout/);
 assert.match(editor,/defaultBackground/);
 assert.match(editor,/Video 9:16/);
});