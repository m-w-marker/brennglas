import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CLIP_GRADE_KEYS, COLLECTION_NAME_MAX, CUT_ASPECTS, FRAME_ZOOM_MAX, FRAME_ZOOM_MIN, FX_KINDS, TEXT_ALIGNS, TEXT_FONTS, TEXT_STYLES, GRADE_KEYS, GRADE_LOOKS, gradeMin, MAX_EXTRA_VIEWS, STILL_MAX, STILL_MIN, STILL_MOTIONS, uploadedSheet } from '@brennglas/shared';
import type { FieldSpec, Grade, GradeLook, Figure, FigureKind, FigureSheetRequest, Generation, ImageSource, ParamValue, WorkflowInfo } from '@brennglas/shared';
import { z } from 'zod';
import { BASE, backend, en, findProject, intoProject, licenceBlock, removeReport, galleryVideoFile, resolveEnum, toAudio, toProject, toSource, toTrack, toVideo, upscaleKind } from './backend.ts';

// Regie-Anleitung: Claude bekommt sie in jedem Projekt, sobald der Server verbunden ist
const INSTRUCTIONS = `Brennglas renders images, videos and music locally on the user's GPU; every result shows up live in the user's gallery.
Work like a director when asked for a film, spot or sequence:
1. Plan a shot list first: per shot the subject, action, camera move, shot size and look. Keep characters, products and
   the setting consistent across shots by repeating the same concrete descriptions.
2. Create a strong start image per shot (text to image), check the preview, regenerate if it is off. For continuity,
   edit the previous image instead (edit mode with the earlier result as main image) or use extract_last_frame of the previous shot.
   Before animating, check hands, faces, products and lettering with inspect_image: the video model carries every flaw of the
   start image through the whole shot. FLUX 3 Klein is weak at gripping hands; prefer relaxed poses (bag on the forearm,
   hand loosely at the handle) or try several seeds.
3. Animate each shot with image to video. LTX-2.5 (ltx25-i2v) has camera presets, look and sound; Wan Fun Camera
   (wan22cam-i2v) gives precise pan/zoom/roll paths but no sound. Large LTX moves need >= 5 s and pe=true or a detailed prompt.
   First + last frame (ltx25-flf2v) makes controlled transitions between two images. For a chain of images render one such clip per
   pair and join them with concat_videos and fade 0.33: the model redraws the shared image slightly, a hard cut would jump.
   Images of the same scene from a similar camera work best, others dissolve instead of moving.
   To let a finished shot go on, use ltx25-extend (params.clip = its gallery id, duration = how much longer): motion and sound of
   its last second carry on. The result holds only the new part; "film" is the id of both joined, done a few seconds later.
4. Look at each result preview; redo a shot rather than keep a weak one. Then join the shots with concat_videos (fade 0 for cuts,
   0.3 to 0.8 for soft transitions).
5. Finish in concat_videos, not in the model: one continuous music track (music, the shots' own sounds are ducked under it), the logo
   as a sharp overlay (logo) and an end card image (endcard). Never let the video model render logos or lettering; it smears.
   Titles, lower thirds (name and role) and subtitles go in texts; several songs or sound effects at set times go in audio.
   A dip to black (transition fadeblack) separates scenes, fade_in/fade_out open from and end on black. Trim, speed up or reverse
   single shots with edits. A gallery image can be a shot too (edits still: seconds and a slow zoom or pan), a frozen frame of a
   video holds a moment (still with at). For social media set aspect 9:16 or 1:1 and move each shot's framing (edits frame) onto
   the subject. Give the whole film one look with grade (or a ready look), not shot by shot in the prompts: the same
   grade over all shots ties them together; logo and end card stay ungraded. A single shot that is brighter, warmer or more
   saturated than its neighbours gets its own correction in edits (grade per shot), the film grade lies on top. Effects (effects: glitch,
   flash, zoom punch, shake …) work best short and on a beat of the music or at a cut, sparingly; a flash or punch exactly on the cut
   hides it. A lens flare or light leak wants room instead: 2 to 5 s, softly faded, for warmth or over a soft transition. The user can open the result in Brennglas' editor
   (tab "Video editor" / "Schnitt" in the top bar), play it live, trim or split shots, change single transitions, the grading or one
   shot's color and render again.
Background removal (cut-out with transparency, e.g. a product or person for a montage): generate_media with workflow
birefnet-cutout (solid objects, products, clean edges) or lucida-cutout (hair, fur, glass and other see-through things; may make
opaque but bright areas partly transparent), images=[the id]. The result is a PNG with alpha in the gallery.
Music: generate_media with an ACE-Step workflow (mode music from list_models). Set duration in seconds, bpm, key and meter as fields, not in the
prompt; the prompt names style, mood and instruments. Instrumental unless vocals=true (then lyrics). Mode cover plays an existing
track anew: params.source = gallery id or audio file, a section of 10 s to 10 min, as long as the original, or only a section
of it with start and duration in seconds; only use tracks the user has the rights to.
bpm and key must match the original or the cover drifts away from it. Leave them out to have them estimated (tempo may come out half or
double, the key a fifth off); if the user knows them, pass them.
Tracks run from about 10 s to 10 min; it is no tool for short sound effects. You cannot hear the result: give the user the link and
let them judge. A track's gallery id works as music or audio file in concat_videos.
Known LTX limits and what helps:
- Camera presets are text appended to the prompt, not a camera path. "Tracking shot" is a sideways move; for a subject walking
  towards the camera use "Lead shot (subject walks towards camera)" or "Slow pull out" and say "full body in frame".
- Whatever is outside the start image gets invented (extra people, props). Show the whole set in the start image.
- Stage directions are suggestions ("turns to the camera" may become a turn away). When the end pose matters, generate the
  end image too and use first + last frame (ltx25-flf2v).
- Faces in wide shots have few pixels and lose likeness: prefer medium/close shots, or 1080p for wide shots.
- For an exact camera path use Wan Fun Camera (no sound, max 720p) and add sound via the music track.
Recurring characters and products (same person or product in several shots):
1. Use an existing one from list_figures, or create_figure (person, creature or product) from a photo with the face clearly visible, or a packshot (any gallery id
   or file; make one with text to image first if needed). Name the clothing in outfit; check the
   returned sheet against the portrait: face shape and build must match.
2. Per shot generate the start image with figures=[name] and an edit workflow. For people prefer qwen21-edit: it keeps face shape
   and build, flux3-edit tends to widen faces and bodies. Qwen is non-commercial; for commercial work use flux3-edit (products
   too), where a close-up portrait helps. Prompt only the scene, aspect sets the format, up to 3 figures per
   scene, images add further references (a location).
   Do not start from the previous shot here; the figure's sheet keeps the identity, chaining edits drifts.
3. Check the face with inspect_image against the portrait before animating; regenerate with another seed if it differs.
   Medium and close shots hold the likeness best; in wide shots describe face and hair in the prompt.
Layout to video (ltx25layout-l2v), when the user has a 3D layout (grey clay viewport or simple boxes from Max, Blender, Unreal):
1. The layout video (params.layout: file path or gallery id, 24 fps) sets camera, placement and motion exactly; people may be
   simple dummies (box body, sphere head). Length follows the layout (snapped to 8k+1 frames, at most 10 s).
2. The first frame (images[0]) sets the look: ask the user for their clean render of the shot's frame 0 (they have a
   renderer). Only without one build it from the layout's first frame with qwen21-edit, naming every shape by its place and
   what it becomes, each dummy as one person; a generic "the figures become people" turns lamps and balls into people too.
   Never use the grey frame itself as first frame (the result stays grey). Mention nothing that is not modelled: whatever the
   edit invents does not follow the layout and flickers or vanishes in the video. Use megapixels=4 for the edit.
   When you build the layout yourself (e.g. in Blender): only the heads are smooth spheres (lamps as drums, plants faceted),
   smooth by angle instead of fully smooth, ambient occlusion in the first frame, render it at about 4 MP.
3. Prompt: one or two sentences describing the finished shot; do not write "clay", "3D" or "render". The result is silent.
LoRAs: image models have loraOn, lora (only matching files are listed) and loraStrength; the LoRA's trigger word is appended
automatically (set loraTrigger to override, "" for none). Style LoRAs on Krea 2 and Z-Image; Qwen/FLUX edit offer helper LoRAs
(Consistency keeps edits pixel-aligned, Outpaint fills gray padding).
Edit strength (denoise, 0.8 to 1): 1 is the free edit, below that the edit starts from the original and keeps layout and
perspective. Around 0.9 turns a 3D render into a photo without rebuilding it; below 0.85 hardly anything changes.
Projects group everything of one piece of work (gallery items, the user's cuts and image edits). New results go into the active project;
list_projects shows it. If the user names a project for a film or series, set it once with set_project instead of repeating it per job,
and tell them. add_to_project sorts in what already exists.
Call list_models first to see models, fields and option names. Prefer English prompts. Tell the user the gallery ids and links.`;

const server = new McpServer({ name: 'brennglas', version: '0.25.1' }, { instructions: INSTRUCTIONS });

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (e: unknown): CallToolResult => ({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Felder kompakt für Claude: lange Enum-Werte (Prompt-Bausteine) nur mit Namen, die versteht resolveEnum. */
function describeField(key: string, s: FieldSpec): Record<string, unknown> {
  const out: Record<string, unknown> = { key, type: s.type, label: en(s.label) };
  if (s.default !== undefined && !(typeof s.default === 'string' && s.default.length > 60)) out.default = s.default;
  if (s.min !== undefined) out.min = s.min;
  if (s.max !== undefined) out.max = s.max;
  if (s.presets) out.presets = s.presets.map((p) => `${en(p.label)}=${p.value}`);
  if (s.options) out.options = s.options.map((o) => (o.length > 40 || !o ? en(s.optionLabels?.[o]) ?? o : o));
  // Kurze Werte wie edit/motion sagen allein nicht, was sie tun
  if (s.optionHints && s.options?.every((o) => o && o.length <= 40)) out.optionHints = Object.fromEntries(s.options.map((o) => [o, [en(s.optionLabels?.[o]), en(s.optionHints?.[o])].filter(Boolean).join(' – ')]));
  if (s.hint) out.hint = en(s.hint);
  if (s.type === 'video') out.hint = ['gallery id of a video or absolute path of a local mp4, webm or mov file.', en(s.hint)].filter(Boolean).join(' ');
  if (s.type === 'audio') out.hint = ['gallery id of a music item or absolute path of a local mp3, wav, m4a, aac, flac or ogg file.', en(s.hint)].filter(Boolean).join(' ');
  if (s.detect) {
    delete out.default;
    out.hint = s.detect.what === 'duration' ? 'Leave out to cover the original from start to its end; a smaller value covers only that many seconds from start.' : `Leave out to have it estimated from the original (exact for own gallery tracks); ${s.detect.what === 'bpm' ? 'the estimate may count half or double tempo' : 'the estimate may be a fifth off'}. If the user knows the value, pass it.`;
  }
  if (s.optional) out.optional = true;
  if (s.advanced) out.advanced = true;
  // LoRA: Trigger je Datei aus Katalog/Metadaten – zeigt Claude, welchen Look eine LoRA macht
  if (s.triggers && Object.keys(s.triggers).length) out.triggers = s.triggers;
  return out;
}

async function catalogue() {
  const [models, workflows] = await Promise.all([backend.models(), backend.workflows()]);
  const byName = new Map(workflows.map((w) => [w.name, w]));
  return { models, byName };
}

/** Ergebnis für Claude: Zusammenfassung als Text, dazu das 512-px-Vorschaubild, damit es beurteilt werden kann. */
async function report(g: Generation): Promise<CallToolResult> {
  const info = {
    id: g.id, status: g.status, workflow: g.workflow, prompt: g.prompt,
    ...(g.expandedPrompt && g.expandedPrompt !== g.prompt ? { expandedPrompt: g.expandedPrompt } : {}),
    ...(g.status === 'done' ? { ...(g.audio ? {} : { size: `${g.width}x${g.height}` }), seconds: g.durationMs ? Math.round(g.durationMs / 1000) : null } : {}),
    ...(g.status === 'done' ? g.audio ? { audio: `${BASE}/api/images/${g.id}/audio`, note: 'The attached picture is only the waveform.' } : { image: `${BASE}/api/images/${g.id}/full`, ...(g.video ? { video: `${BASE}/api/images/${g.id}/video` } : {}) } : {}),
    ...(g.status === 'done' && typeof g.params.filmId === 'string' ? { film: g.params.filmId } : {}),
    ...(g.error ? { error: g.error } : {}),
    ...(g.status === 'queued' || g.status === 'running' ? { hint: 'Still rendering; call wait_for_job with this id.' } : {}),
  };
  const content: CallToolResult['content'] = [{ type: 'text', text: JSON.stringify(info, null, 1) }];
  if (g.status === 'done') {
    const data = await backend.thumb(g.id);
    if (data) content.push({ type: 'image', data, mimeType: 'image/webp' });
  }
  return { content, ...(g.status === 'error' ? { isError: true } : {}) };
}

/** Figur per ID oder Name (ohne Groß-/Kleinschreibung). */
async function resolveFigures(refs: string[]): Promise<Figure[]> {
  const all = await backend.figures();
  return refs.map((r) => {
    const want = r.trim().toLowerCase();
    const hit = all.find((f) => f.id === r) ?? all.find((f) => f.name.toLowerCase() === want);
    if (!hit) throw new Error(`Unknown figure "${r}"; known: ${all.map((f) => f.name).join(', ') || 'none'}`);
    return hit;
  });
}

/** "16:9", "9:16", "1:1" oder Zahl Breite/Höhe. */
function parseAspect(a: string | number): number {
  const m = typeof a === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(a) : null;
  const v = typeof a === 'number' ? a : m ? Number(m[1]) / Number(m[2]) : Number(a);
  if (!Number.isFinite(v) || v < 0.25 || v > 4) throw new Error(`aspect "${a}": use e.g. "16:9", "9:16", "4:5" or a number between 0.25 and 4`);
  return v;
}

async function waitFor(id: string, seconds: number): Promise<Generation> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const g = await backend.generation(id);
    if (g.status !== 'queued' && g.status !== 'running') return g;
    if (Date.now() >= until) return g;
    await sleep(2000);
  }
}

server.registerTool('list_models', {
  title: 'List Brennglas models',
  description: 'Lists the local image, video and music models with their modes, the workflow name per mode, and every input field (type, default, range, options). '
    + 'Call this first. Enum options can be passed by their shown name (e.g. camera "Arc left"). Models with "missing" files cannot run. '
    + 'speed is the measured time per mode as a factor (1 = FLUX text to image at 2 MP, about 10 s on an RTX 3090), enhanced = with prompt enhancer; '
    + 'use it to plan waiting times. speed and enhanced hold for speedStage (without it: 2 MP for image models, any setting otherwise); '
    + 'speedAt holds the same factors for other stages: megapixels ("4"), megapixels with the number of input images when more than one '
    + '("2·3img": figures count as portrait + sheet plus the blank canvas), video size and length ("1080p·5s"). '
    + 'A stage missing there was not measured. ramGB is the recommended system RAM for 12–16 GB graphics cards; '
    + 'ramEstimated true = not measured, call it an estimate.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async () => {
  try {
    const { models, byName } = await catalogue();
    const out = models.map((m) => ({
      id: m.id, name: typeof m.name === 'string' ? m.name : m.name.en, license: `${m.license.name} (commercial: ${m.license.commercial})`,
      ...(m.license.request ? { licenceConfirmed: m.licenseAck, licenceNote: `Runs only after the user confirmed the licence once in Brennglas in the browser (choosing the model there opens the dialog). Summary without warranty: ${en(m.license.summary) ?? ''} Approval form: ${m.license.request}` } : {}),
      ...(m.bench ? { speed: m.bench.speed, ...(m.bench.speedEnhanced ? { enhanced: m.bench.speedEnhanced } : {}),
        ...(m.bench.speedAt ? { speedAt: m.bench.speedAt } : {}), ...(m.bench.stage ? { speedStage: m.bench.stage } : {}),
        ...(m.bench.basis ? { speedBasis: typeof m.bench.basis === 'string' ? m.bench.basis : m.bench.basis.en } : {}), ramGB: m.bench.ramGB, ramEstimated: !m.bench.ramMeasured } : {}),
      ...(m.missing?.length ? { missing: m.missing.map((f) => (m.downloads[f] ? `${f} (download: ${m.downloads[f]})` : f)) } : {}),
      modes: Object.fromEntries(Object.entries(m.modes).filter(([, w]) => w && byName.get(w)?.kind !== 'video').map(([mode, w]) => {
        const wf = byName.get(w as string) as WorkflowInfo;
        return [mode, { workflow: wf.name, ...(wf.refs ? { extraImages: wf.refs, refToken: wf.refToken } : {}),
          fields: Object.entries(wf.inputs).map(([k, s]) => describeField(k, s)) }];
      })),
    }));
    return text(JSON.stringify(out));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('generate_media', {
  title: 'Generate image, video or music',
  description: 'Starts a job in Brennglas (it appears live in the user\'s gallery). Pick the workflow from list_models. '
    + 'images: gallery ids or absolute file paths; the first is the main/start image, further ones are references (for first+last frame video, the second is the last frame). '
    + 'Waits up to wait_seconds, then returns the result with a preview image, or the id to pass to wait_for_job. Videos take 30 s to several minutes. '
    + 'Camera moves in image to video (LTX): large moves (arc, orbit, crane, drone, bullet time) only show from about 5 s; with 3 s the model '
    + 'falls back to a gentle push-in. For those use duration >= 5 and either pe=true or a detailed prompt that also describes the camera path. '
    + 'Runs locally on the user\'s GPU (no credits); jobs queue and render one after another, a running one can be stopped with cancel_job. '
    + 'With figures, aspect sets the scene format and the figures\' sheets are added as references. For upscaling use upscale_media. '
    + 'Fails right away on an unknown workflow, field option or image; a failed render returns status "error" with the reason.',
  inputSchema: {
    workflow: z.string().describe('Workflow name, e.g. "zimage-t2i", "ltx25-i2v", "wan22cam-i2v"'),
    prompt: z.string().optional().describe('Prompt text; English works best'),
    params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Field values by key, see list_models'),
    images: z.array(z.string()).optional().describe('Gallery ids, "upload:…" refs from extract_last_frame, or absolute paths of local image files; '
      + 'a gallery video gives its frame 0, "<video id>@<n>" its frame n (counted like the start frame of video to video); '
      + 'a local video file (mp4, webm, mov, mkv) gives its frame 0, "<path>@<n>" its frame n, e.g. "<absolute folder>/shot.mp4@24"'),
    figures: z.array(z.string()).max(3).optional().describe('Figure names or ids (see list_figures): new scene with these characters/products '
      + 'on an empty canvas; needs an edit workflow, prompt = the scene only, images become further references'),
    aspect: z.union([z.string(), z.number()]).optional().describe('Scene format with figures, e.g. "16:9" (default), "9:16", "4:5"'),
    wait_seconds: z.number().min(0).max(600).default(90).describe('Seconds to wait for the result before returning the id; 0 = start only, then use wait_for_job'),
    project: z.string().optional().describe('Project (name or id) the result goes into; without it the active project of the user, see list_projects'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, async ({ workflow, prompt, params, images, figures, aspect, wait_seconds, project }) => {
  try {
    const { models, byName } = await catalogue();
    const wf = byName.get(workflow);
    if (!wf) throw new Error(`Unknown workflow ${workflow}; see list_models`);
    if (wf.kind === 'text') throw new Error(`${workflow} writes text; use enhance_prompt`);
    const locked = licenceBlock(models, workflow);
    if (locked) throw new Error(locked);
    const p: Record<string, ParamValue> = {};
    for (const [k, v] of Object.entries(params ?? {})) {
      const spec = wf.inputs[k];
      p[k] = spec?.type === 'enum' && typeof v === 'string' ? resolveEnum(spec, v)
        : spec?.type === 'video' && typeof v === 'string' ? await toVideo(v)
        : spec?.type === 'audio' && typeof v === 'string' ? await toAudio(v) : v;
    }
    const sources = await Promise.all((images ?? []).map(toSource));
    const figs = figures?.length ? (await resolveFigures(figures)).map((f) => f.id) : undefined;
    if (!figs && aspect !== undefined) throw new Error('aspect only applies with figures; for text to image use the size fields of the model');
    const { id } = await backend.generate({
      workflow, prompt, params: p, ...await intoProject(project), ...(sources.length ? { images: sources } : {}),
      ...(figs ? { figures: figs, aspect: aspect === undefined ? 16 / 9 : parseAspect(aspect) } : {}),
    });
    return await report(await waitFor(id, wait_seconds));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('upscale_media', {
  title: 'Upscale an image or video',
  description: 'Upscales an image into a new gallery item, with method: seedvr2 (default, best for stills, about a minute up to 8192 px; '
    + 'up to 4x the long edge and at most 16384 px, above 8192 in two stages with tiles, about 4 to 6 minutes), realplksr4 (classic 4x, a few seconds, up to 8192), dat2 (classic 4x, finer, about 40 s; both turn render noise into speckles). '
    + 'A video (gallery id of a video, a video file or a folder of frames) goes frame by frame into the folder dst, up to 7680 px, '
    + 'with method: span (default, fast, sharpens), realplksr (2x, finer, slower), relayvsr (4x, for 8K or 4x then down to 4K, '
    + 'pulses slightly on grainy footage), or rife (no upscale: computes frames in between, factor times the frame rate). '
    + 'Videos take far longer than an image, so start them with wait_seconds 0 and check with get_item. A second run into the same '
    + 'dst skips finished frames; a dst holding frames of another method, size or factor is refused. With video mp4 the result also '
    + 'appears in the gallery as a video, prores and none stay in dst only. Upscale finished shots, not start images. '
    + 'Fails if the method is not installed or the source cannot be read.',
  inputSchema: {
    source: z.string().describe('Gallery id, "upload:…" ref, or absolute path of an image, a video file or a folder of frames'),
    long_edge: z.number().int().min(512).max(16384).optional().describe('Target size of the long edge in px. seedvr2: default 6144 or 2x the source if larger, '
      + 'at most 4x the source and 16384. realplksr4/dat2: default 6144, max 8192. Videos: default 3840 (relayvsr 7680), max 7680'),
    method: z.enum(['seedvr2', 'realplksr4', 'dat2', 'span', 'realplksr', 'relayvsr', 'rife']).optional()
      .describe('Image: seedvr2 (default), realplksr4, dat2 · video: span (default), realplksr, relayvsr upscale; rife interpolates'),
    factor: z.number().int().min(2).max(8).optional().describe('Video with rife only: frame rate times this, default 2'),
    strength: z.number().min(0).max(1).optional().describe('Image with seedvr2 only: share of SeedVR2 against plain Lanczos scaling, default 0.75; lower if it over-sharpens'),
    dst: z.string().optional().describe('Video only, required there: absolute path of the target folder, created if missing'),
    video: z.enum(['mp4', 'prores', 'none']).default('mp4').describe('Video only: file written next to the frames; none = frames only'),
    frames: z.enum(['jpg', 'png16', 'png8']).default('jpg').describe('Video only: format of the single frames; png16 for grading, about 4x larger'),
    wait_seconds: z.number().min(0).max(600).default(180).describe('Seconds to wait for the result; 0 = start only, then use wait_for_job or get_item'),
    project: z.string().optional().describe('Project (name or id) the result goes into; without it the active project of the user, see list_projects'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, async ({ source, long_edge, method, factor, strength, dst, video, frames, wait_seconds, project }) => {
  try {
    const into = await intoProject(project);
    const models = await backend.models();
    const file = upscaleKind(source) === 'video';
    const galleryVideo = !file && /^[0-9a-f-]{36}$/i.test(source) && (await backend.generation(source)).video;
    if (file || galleryVideo) {
      if (!dst) throw new Error('dst (target folder) is required for a video');
      const vid = method ?? 'span';
      const vm = models.find((x) => x.id === vid);
      const vwf = vm?.modes.video ?? vm?.modes.interp;
      if (!vm || !vwf) throw new Error(`${vid} is no video method; use span, realplksr, relayvsr or rife`);
      if (vm.missing?.length) throw new Error(`${vm.short} is not installed, missing: ${vm.missing.join(', ')}`);
      if (vid === 'rife' ? long_edge : factor) throw new Error(vid === 'rife' ? 'rife keeps the size; long_edge only applies to upscaling' : 'factor only applies to rife');
      if (long_edge && long_edge > 7680) throw new Error('long_edge for videos is at most 7680');
      const src = file ? source : await galleryVideoFile(source);
      const params: Record<string, ParamValue> = { src, dst, still: frames, format: video === 'none' ? 'png' : video,
        ...(long_edge ? { size: long_edge } : {}), ...(factor ? { multiplier: factor } : {}) };
      const { id } = await backend.generate({ workflow: vwf, params, ...into });
      return await report(await waitFor(id, wait_seconds));
    }
    if (dst) throw new Error('dst only applies to videos; an upscaled image goes to the gallery');
    if (factor) throw new Error('factor only applies to rife on a video');
    const img = method ?? 'seedvr2';
    const m = models.find((x) => x.id === img);
    if (!m?.modes.upscale) throw new Error(`${img} is no image method; use seedvr2, realplksr4 or dat2`);
    if (m.missing?.length) throw new Error(`${m.short} is not installed, missing: ${m.missing.join(', ')}`);
    if (strength !== undefined && img !== 'seedvr2') throw new Error('strength only applies to seedvr2');
    const params: Record<string, ParamValue> = { ...(long_edge ? { target: long_edge } : {}), ...(strength === undefined ? {} : { strength }) };
    const { id } = await backend.generate({ workflow: m.modes.upscale, params, images: [await toSource(source)], ...into });
    return await report(await waitFor(id, wait_seconds));
  } catch (e) {
    return fail(e);
  }
});

const figureLine = (f: Figure) => JSON.stringify({ id: f.id, name: f.name, kind: f.kind, sheet: f.sheetId, sheetStatus: f.sheet?.status ?? 'missing' });

server.registerTool('list_figures', {
  title: 'List characters and products',
  description: 'Lists the saved figures (recurring people and products) with name, kind and the gallery id of their reference sheet. '
    + 'Pass a name in generate_media.figures to put the figure into a new scene. Returns one JSON line per figure, newest first, or a hint '
    + 'when there are none; to add one use create_figure, to remove one delete_figure.',
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async () => {
  try {
    const all = await backend.figures();
    return text(all.map(figureLine).join('\n') || 'No figures yet; create one with create_figure.');
  } catch (e) {
    return fail(e);
  }
});

const kindField = z.enum(['person', 'creature', 'product'])
  .describe('person = human-like character (also cartoon or humanoid monster), creature = animal or being without human shape, product = object or packshot');
const nameField = z.string().min(1).max(60).describe('Short name used in prompts, e.g. "Mara"');

// Gemeinsam für create_figure und update_figure: alles, was das Blatt bestimmt
const sheetFields = {
  outfit: z.string().max(200).optional().describe('Person: clothing in every view · creature and product: details the photo does not show. Fill it whenever the portrait misses parts (legs, shoes, the back), otherwise the model invents them'),
  extra_views: z.array(z.string()).max(MAX_EXTRA_VIEWS).optional()
    .describe(`Up to ${MAX_EXTRA_VIEWS} more photos of the same figure in the same outfit (side view, close-up), used as references while rendering`),
  views: z.array(z.string().nullable()).length(4).optional()
    .describe('One photo per panel, placed pixel-exact; null leaves a panel empty and the workflow renders it to match the photos. person: full body front, full body back, medium shot 45°, head close-up · '
      + 'creature: front, side, back, head close-up · product: front, 45°, back, detail'),
  sheet: z.string().optional().describe('A finished sheet (own collage) taken as it is instead of rendering'),
  workflow: z.string().optional().describe('Edit workflow that renders the sheet; default qwen21-edit for people and creatures (non-commercial), flux3-edit for products, the other one if that is not installed'),
  template: z.boolean().optional().describe('Render on the grey mannequin template (fixed grid) or freely on white. Default: with template for qwen21-edit, without for flux3-edit (FLUX copies the template shapes)'),
};
type SheetArgs = { outfit?: string; extra_views?: string[]; views?: (string | null)[]; sheet?: string; workflow?: string; template?: boolean };

/** Blatt-Auftrag; extra = Referenzen, wenn extra_views fehlt (update_figure behält die alten). */
async function sheetRequest(kind: FigureKind, portrait: ImageSource, a: SheetArgs, extra?: ImageSource[]): Promise<FigureSheetRequest> {
  // Vorgabe wie im Web-Dialog: das bevorzugte Modell nur, wenn es installiert ist, sonst das andere
  const prefer = kind === 'product' ? ['flux3-edit', 'qwen21-edit'] : ['qwen21-edit', 'flux3-edit'];
  const installed = new Set((await backend.models()).filter((m) => m.missing?.length === 0).map((m) => m.modes.edit));
  const refs = a.extra_views ? await Promise.all(a.extra_views.map(toSource)) : extra;
  return {
    kind, portrait, workflow: a.workflow ?? prefer.find((w) => installed.has(w)) ?? prefer[0] as string,
    ...(a.outfit ? { outfit: a.outfit } : {}), ...(a.template === undefined ? {} : { template: a.template }),
    ...(refs?.length ? { extra: refs } : {}),
    ...(a.views ? { views: await Promise.all(a.views.map((v) => (v === null ? null : toSource(v)))) } : {}),
    ...(a.sheet ? { sheet: await toSource(a.sheet) } : {}),
  };
}

server.registerTool('create_figure', {
  title: 'Create a character or product',
  description: 'Saves a recurring character, creature or product for consistent shots: renders a reference sheet (four views, on the '
    + 'mannequin template or freely on white, see template; in the style of the portrait) and returns its preview. The face should be clearly visible; with flux3-edit a close-up works '
    + 'best. Takes about 30 to 90 s. To use real photos instead of rendering, pass views (one photo per panel, null panels get rendered '
    + 'to match) or sheet (a finished sheet); photos are placed pixel-exact. Afterwards refer to the figure by its name in generate_media.figures. To change it later use '
    + 'update_figure. Fails if the name is taken; if the sheet fails, the figure is removed again so the name stays free.',
  inputSchema: {
    name: nameField,
    kind: kindField.default('person'),
    portrait: z.string().describe('Gallery id, "upload:…" ref or absolute path of the portrait or packshot; scenes use it next to the sheet'),
    ...sheetFields,
    wait_seconds: z.number().min(0).max(600).default(180).describe('Seconds to wait for the sheet; if it is not done yet, call wait_for_job with the returned id'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, async ({ name, kind, portrait, wait_seconds, ...a }) => {
  try {
    const f = await backend.createFigure({ name, ...await sheetRequest(kind, await toSource(portrait), a) });
    const g = await waitFor(f.sheetId, wait_seconds);
    const failed = g.status === 'error' || g.status === 'cancelled';
    // Gescheitertes Blatt: Figur wieder weg, sonst blockiert sie den Namen
    if (failed) await backend.deleteFigure(f.id);
    const r = await report(g);
    r.content.unshift({ type: 'text', text: failed ? `Sheet failed, figure "${f.name}" was removed again; fix the portrait or try another workflow.` : `Figure "${f.name}" saved (id ${f.id}); its sheet:` });
    return r;
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('delete_figure', {
  title: 'Delete a character or product',
  description: 'Removes a saved figure by name or id, e.g. a failed one or one to create again with other settings. Only call it when the '
    + 'user asks. Its reference sheet stays in the gallery (delete it afterwards with delete_item if wanted); scenes already rendered '
    + 'with the figure are not touched. Returns a confirmation; fails on an unknown name with the list of known figures.',
  inputSchema: { figure: z.string().describe('Name or id of the figure, see list_figures') },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
}, async ({ figure }) => {
  try {
    const [f] = await resolveFigures([figure]);
    if (!f) throw new Error(`Unknown figure "${figure}"`);
    await backend.deleteFigure(f.id);
    return text(`Figure "${f.name}" deleted; its sheet ${f.sheetId} is still in the gallery.`);
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('update_figure', {
  title: 'Change a character or product',
  description: 'Changes a saved figure: rename it, change its kind or give it a new reference sheet. Any sheet field (portrait, outfit, '
    + 'extra_views, views, sheet, workflow, template, redo_panel) renders a new sheet; redo_panel renders just one panel again; the portrait and extra views left out are taken from the old '
    + 'sheet; kind alone keeps the old sheet, add a sheet field to render one for the new kind. The figure switches to the new sheet only once it is done, the old sheet stays in the gallery and scenes already rendered '
    + 'are not touched. If the sheet is still rendering after wait_seconds, call wait_for_job with the returned id and then update_figure '
    + 'with sheet_id. Returns the figure (with the new sheet\'s preview); fails on an unknown figure or a taken name, and a failed '
    + 'sheet leaves the figure as it was.',
  inputSchema: {
    figure: z.string().describe('Name or id of the figure, see list_figures'),
    name: nameField.optional().describe('New name'),
    kind: kindField.optional(),
    portrait: z.string().optional().describe('New portrait or packshot (gallery id, "upload:…" ref or absolute path); default: the old one'),
    ...sheetFields,
    sheet_id: z.string().optional().describe('Gallery id of a finished sheet to switch to, e.g. one that was still rendering in an earlier call'),
    redo_panel: z.number().int().min(1).max(4).optional()
      .describe('Render only this panel (1 to 4, order as in views) of the current sheet again; the other panels stay pixel-exact. Combine with outfit, workflow or template if needed, not with views or sheet. Not for a figure whose current sheet was uploaded as a finished sheet'),
    wait_seconds: z.number().min(0).max(600).default(180).describe('Seconds to wait for a new sheet'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, async ({ figure, name, kind, portrait, sheet_id, redo_panel, wait_seconds, ...a }) => {
  try {
    const [f] = await resolveFigures([figure]);
    if (!f) throw new Error(`Unknown figure "${figure}"`);
    const render = portrait !== undefined || redo_panel !== undefined || Object.values(a).some((v) => v !== undefined);
    if (render && sheet_id) throw new Error('Pass either sheet_id or the fields of a new sheet, not both');
    // Der Server rechnet bei redo nur das Feld neu und übergeht views/sheet still (figures.ts makeSheet)
    if (redo_panel !== undefined && (a.views || a.sheet)) throw new Error('redo_panel renders one panel of the current sheet; leave out views and sheet');
    if (redo_panel !== undefined && uploadedSheet(f.sheet)) throw new Error('redo_panel needs a rendered sheet or one made from photos per panel; this figure has an uploaded sheet with its own layout');
    if (!render && !sheet_id && name === undefined && kind === undefined) throw new Error('Nothing to change: pass name, kind, sheet fields or sheet_id');
    let sheet: Generation | undefined;
    if (render) {
      // Szenen holen das Porträt als Referenz 1 des Blatts, weitere Ansichten folgen dahinter
      const old = (index: number): ImageSource => ({ kind: 'input', id: f.sheetId, index });
      const extra = portrait === undefined ? Array.from({ length: Math.max(0, (f.sheet?.refCount ?? 1) - 1) }, (_, i) => old(i + 2)) : undefined;
      const req = await sheetRequest(kind ?? f.kind, portrait === undefined ? old(1) : await toSource(portrait), a, extra);
      const { sheetId } = await backend.renderSheet(redo_panel === undefined ? req : { ...req, redo: { sheetId: f.sheetId, panel: redo_panel } });
      sheet = await waitFor(sheetId, wait_seconds);
      if (sheet.status !== 'done') {
        const r = await report(sheet);
        const busy = sheet.status === 'queued' || sheet.status === 'running';
        r.content.unshift({ type: 'text', text: busy ? `Sheet still rendering; once wait_for_job reports it done, call update_figure with figure "${f.name}" and sheet_id ${sheetId}.`
          : `Sheet failed, figure "${f.name}" is unchanged.` });
        return r;
      }
    }
    const nf = await backend.updateFigure(f.id, {
      ...(name === undefined ? {} : { name }), ...(kind === undefined ? {} : { kind }),
      ...(sheet ? { sheetId: sheet.id } : sheet_id ? { sheetId: sheet_id } : {}),
    });
    if (!sheet) return text(`Figure updated: ${figureLine(nf)}`);
    const r = await report(sheet);
    r.content.unshift({ type: 'text', text: `Figure updated: ${figureLine(nf)}; the old sheet ${f.sheetId} is still in the gallery. New sheet:` });
    return r;
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('wait_for_job', {
  title: 'Wait for a job',
  description: 'An item is one gallery entry (image, video, upscale or sheet), addressed by its gallery id; a job is an item still queued or running. '
    + 'Blocks until a queued or running job finishes, then returns its result: status, size, image/video links and a 512 px preview. '
    + 'Use it when generate_media, upscale_media, create_figure or update_figure came back with "Still rendering". If the timeout passes first, the status is still '
    + 'queued or running; call wait_for_job again with the same id. A job cancelled meanwhile returns at once with status "cancelled", '
    + 'a failed one with status "error" and the reason; an unknown id fails. To look at a job without waiting, use get_item.',
  inputSchema: {
    id: z.string().describe('Gallery id returned by generate_media, upscale_media, create_figure, update_figure or list_gallery'),
    timeout_seconds: z.number().min(1).max(600).default(180).describe('Longest wait; videos often need 60 to 300 s'),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ id, timeout_seconds }) => {
  try {
    return await report(await waitFor(id, timeout_seconds));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('get_item', {
  title: 'Get one gallery item',
  description: 'An item is one gallery entry (image, video, upscale or sheet), addressed by its gallery id; a job is an item still queued or running. '
    + 'Returns one gallery item right away, without waiting: status, workflow, prompt, size, image/video links and, when done, '
    + 'a 512 px preview (queued or running jobs have none yet). Use it to look up an id from list_gallery or to check a job\'s progress; '
    + 'to wait for the end use wait_for_job. Fails on an unknown id.',
  inputSchema: { id: z.string().describe('Gallery id') },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ id }) => {
  try {
    return await report(await backend.generation(id));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('cancel_job', {
  title: 'Cancel a job',
  description: 'An item is one gallery entry (image, video, upscale or sheet), addressed by its gallery id; a job is an item still queued or running. '
    + 'Cancels a queued or running job (image, video or upscale); the item stays in the gallery with status "cancelled". '
    + 'Use it when a job was started with wrong settings or takes too long. Returns the item with its new status. Fails on an unknown id '
    + 'and on a job that already ended (done, error or cancelled); to remove a finished item use delete_item.',
  inputSchema: { id: z.string().describe('Gallery id of the queued or running job') },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ id }) => {
  try {
    await backend.cancel(id);
    return await report(await backend.generation(id));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('delete_item', {
  title: 'Delete gallery items',
  description: 'An item is one gallery entry (image, video, upscale or sheet), addressed by its gallery id; a job is an item still queued or running. '
    + 'Permanently deletes finished, failed or cancelled gallery items together with their image and video files; this cannot be undone. '
    + 'Only call it when the user asks to delete those items. Give one id or a list in ids (e.g. all rejected takes of a shot at once). '
    + 'Each item is deleted on its own: one that cannot be deleted does not stop the others. Returns the deleted ids and, per failed id, '
    + 'the reason: unknown id, a running job (cancel it first with cancel_job) or the reference sheet of a figure (delete the figure first with delete_figure). '
    + 'If the backend is unreachable or the MCP server is outdated it stops at once and says so. Fails only when nothing could be deleted.',
  inputSchema: {
    id: z.string().optional().describe('Gallery id of one item to delete'),
    ids: z.array(z.string()).min(1).max(100).optional().describe('Several gallery ids to delete in one call (up to 100)'),
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
}, async ({ id, ids }) => {
  const all = [...(id ? [id] : []), ...(ids ?? [])];
  if (!all.length) return fail(new Error('Give id or ids.'));
  const { text: report, isError } = removeReport(await backend.removeMany(all));
  return { content: [{ type: 'text', text: report }], ...(isError ? { isError: true } : {}) };
});

server.registerTool('enhance_prompt', {
  title: 'Write a prompt with the local language model',
  description: 'Turns a short idea (any language) into a detailed English prompt for a target: "Generate image", "Edit image", '
    + '"Text to video (LTX)", "Image to video (LTX)" or "Wan camera move". Optional image (gallery id or path) for image-based targets. '
    + 'large=true uses Qwen 3.5 9B instead of Gemma 4 E2B. Takes 1 to 4 seconds, each call words it differently. '
    + 'Skip it when you already wrote a detailed prompt yourself and pass that straight to generate_media. Returns the prompt as plain text, '
    + 'nothing is added to the gallery; fails on an unknown target or when the language model is not installed.',
  inputSchema: {
    idea: z.string().describe('Short idea or rough prompt, any language'),
    target: z.enum(['Generate image', 'Edit image', 'Text to video (LTX)', 'Image to video (LTX)', 'Wan camera move']).default('Generate image')
      .describe('What the prompt is for'),
    large: z.boolean().default(false).describe('true = larger, slower model with better wording'),
    image: z.string().optional().describe('Gallery id or absolute path of the image the prompt refers to (edit, image to video)'),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ idea, target, large, image }) => {
  try {
    const { models, byName } = await catalogue();
    const wfName = models.find((m) => m.modes.prompt)?.modes.prompt;
    const wf = wfName ? byName.get(wfName) : undefined;
    const spec = wf?.inputs.target;
    if (!wf || !spec) throw new Error('Prompt assistant workflow not loaded');
    const r = await backend.enhance({
      workflow: wf.name, prompt: idea, params: { target: resolveEnum(spec, target), large },
      ...(image ? { images: [await toSource(image)] } : {}),
    });
    return text(r.text);
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('inspect_image', {
  title: 'Inspect part of an image at full resolution',
  description: 'Returns a region of a gallery image (or a video\'s preview frame) at full resolution, up to 1024 px. '
    + 'The previews from generate_media are only 512 px; use this to check hands, faces, products and lettering before animating. '
    + 'Region as fractions of the image: x, y = top-left corner, w, h = size (0 to 1). Default: the whole image. '
    + 'Returns the crop as an inline WebP image; read-only, fails on an unknown id. For a first look at the whole result the preview '
    + 'from generate_media, wait_for_job or get_item is enough; use this for the details.',
  inputSchema: {
    id: z.string().describe('Gallery id of an image or video'),
    x: z.number().min(0).max(1).default(0).describe('Left edge as a fraction of the width'),
    y: z.number().min(0).max(1).default(0).describe('Top edge as a fraction of the height'),
    w: z.number().min(0.02).max(1).default(1).describe('Width of the region as a fraction, e.g. 0.25 = a quarter'),
    h: z.number().min(0.02).max(1).default(1).describe('Height of the region as a fraction'),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ id, x, y, w, h }) => {
  try {
    return { content: [{ type: 'image', data: await backend.crop(id, { x, y, w, h }), mimeType: 'image/webp' }] };
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('extract_last_frame', {
  title: 'Last frame of a video',
  description: 'Extracts the last frame of a finished video as a new start image, for a follow-up shot that continues seamlessly. '
    + 'Returns an image reference ("upload:…") and its size, to pass in generate_media.images; it is not added to the gallery. '
    + 'Use the id of a finished shot from generate_media, wait_for_job or list_gallery. Fails if the id is not a finished video. '
    + 'For a cut to a separate scene start from a new image instead.',
  inputSchema: { id: z.string().describe('Gallery id of a finished video') },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ id }) => {
  try {
    const r = await backend.lastFrame(id);
    return text(JSON.stringify({ image: `upload:${r.inputId}`, size: `${r.width}x${r.height}` }));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('concat_videos', {
  title: 'Join shots into one clip',
  description: 'Joins finished videos and images (gallery ids, in order) into one MP4 or WebM that appears in the gallery. Shots are matched '
    + 'to the first video\x27s size and frame rate (or to aspect); shots without sound get silence, images are silent stills. '
    + 'Use it as the last step of a film, after every shot was checked; it does not change the shots, redo a weak one with generate_media first. '
    + 'Renders right away (seconds to a few minutes) and returns '
    + 'the new gallery id with a preview; fails if an id is unknown, an image has no edits still, or a music/logo file cannot be read.',
  inputSchema: {
    project: z.string().optional().describe('Project (name or id) the result goes into; without it the active project of the user, see list_projects'),
    ids: z.array(z.string()).min(1).max(30).describe('Gallery ids of finished videos or images, in playing order (one is enough to trim, grade, add sound or reframe a single shot); the same id may appear several '
      + 'times, e.g. two parts of one shot with different start/end in edits (a split) or a frozen frame between them'),
    aspect: z.enum(CUT_ASPECTS).default('auto').describe('Format of the film: auto = the first video\x27s; 16:9, 9:16 (vertical), 1:1 keep the first '
      + 'video\x27s short side, every shot fills the frame (centred unless edits frame says otherwise), the end card is fitted'),
    fade: z.number().min(0).max(3).default(0).describe('Seconds of each transition; 0 = hard cut'),
    transition: z.enum(['fade', 'fadeblack', 'fadewhite', 'wipeleft', 'slideleft']).default('fade')
      .describe('Kind of transition when fade > 0: fade = cross-dissolve, fadeblack/fadewhite = dip to black/white, wipeleft, slideleft'),
    fade_in: z.number().min(0).max(5).default(0).describe('Seconds of fade from black at the start (picture and sound)'),
    fade_out: z.number().min(0).max(5).default(0).describe('Seconds of fade to black at the end (picture and sound)'),
    format: z.enum(['mp4', 'webm']).default('mp4').describe('mp4 = H.264/AAC, plays everywhere; webm = VP9/Opus, royalty free'),
    music: z.string().optional().describe('Gallery id of a music item or absolute path of an audio file (mp3, wav, m4a, aac, flac, ogg); trimmed to the clip, fades out at the end'),
    music_volume: z.number().min(0).max(2).default(0.8).describe('Music level, 1 = unchanged'),
    shot_volume: z.number().min(0).max(1).default(0.35).describe('Level of the shots\' own sounds under the music'),
    logo: z.string().optional().describe('Gallery id or absolute path of a PNG (transparency kept), shown over the whole clip'),
    logo_position: z.enum(['tl', 'tr', 'bl', 'br']).default('br').describe('Corner: top/bottom + left/right'),
    logo_scale: z.number().min(0.03).max(0.5).default(0.12).describe('Logo width as a share of the video width'),
    endcard: z.string().optional().describe('Gallery id or absolute path of an image appended as the last shot'),
    endcard_seconds: z.number().min(0.5).max(10).default(2).describe('How long the end card is shown'),
    audio: z.array(z.object({
      file: z.string().describe('Gallery id of a music item or absolute path of an audio file (mp3, wav, m4a, aac, flac, ogg)'),
      at: z.number().min(0).default(0).describe('Second of the film where it starts'),
      start: z.number().min(0).default(0).describe('Second of the file to start from'),
      end: z.number().min(0).optional().describe('Second of the file to stop at; default the end of the file (or of the film)'),
      volume: z.number().min(0).max(2).default(1),
      fade_in: z.number().min(0).max(10).default(0),
      fade_out: z.number().min(0).max(10).default(0),
    })).max(50).optional().describe('Audio track: songs or sound effects at set times; the shots\x27 own sounds are ducked to shot_volume under it. '
      + 'Use instead of music when more than one file or a start later than 0 is needed'),
    texts: z.array(z.object({
      text: z.string().max(500).describe('The text; \\n starts a new line'),
      style: z.enum(TEXT_STYLES).default('title').describe('title = big centred title (with bg a title card that covers the picture), lower = lower third '
        + 'bottom left (name and role), sub = subtitle at the bottom'),
      at: z.number().min(0).describe('Second of the film where it appears'),
      len: z.number().min(0.2).max(600).optional().describe('How long it stays; default 3 to 4 s'),
      font: z.enum(TEXT_FONTS).optional(),
      size: z.number().min(0.02).max(0.3).optional().describe('Letter height as a share of the picture\x27s short side (the height in 16:9 and 1:1, the width in 9:16)'),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().describe('Text colour as #rrggbb'),
      bg: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional().describe('title: colour of a full title card; lower/sub: colour of the bar behind; null = none'),
      align: z.enum(TEXT_ALIGNS).optional(),
      y: z.number().min(0).max(1).optional().describe('Vertical centre of the text, 0 = top, 1 = bottom'),
      fade_in: z.number().min(0).max(5).optional(),
      fade_out: z.number().min(0).max(5).optional(),
    })).max(100).optional().describe('Text over the film, sharp and ungraded like the logo'),
    effects: z.array(z.object({
      kind: z.enum(FX_KINDS).describe('glitch = torn bands and blocks with RGB split, rgb = calm colour fringe, flicker = random darkening, scanlines, '
        + 'shake = camera shake, flash = white or black flash, punch = quick zoom that eases out, blur = blur in one direction, '
        + 'flare = lens flare (light source with rays and ghosts, drifts slowly), leak = light leak (soft patches of light drifting in from one edge); '
        + 'flare and leak add light, so they show best on darker shots'),
      track: z.number().int().min(0).max(1).default(0).describe('0 = track FX 1 (applied first), 1 = FX 2 (applied on top of FX 1); effects on one track should not overlap'),
      at: z.number().min(0).describe('Second of the film where it starts, e.g. on a beat of the music'),
      len: z.number().min(0.04).max(600).optional().describe('Seconds; default per kind (flash 0.25, punch 0.4, glitch and blur 0.5, rgb/flicker/shake 1, scanlines 2, flare and leak 3)'),
      start: z.number().min(0).optional().describe('Seconds into the effect where this clip begins, as after splitting one effect in two (default 0)'),
      strength: z.number().min(0).max(1).optional(),
      fade_in: z.number().min(0).max(10).optional().describe('Seconds to ramp the strength up from 0'),
      fade_out: z.number().min(0).max(10).optional().describe('Seconds to ramp it down to 0 at the end'),
      seed: z.number().int().min(0).max(1e6).optional().describe('Random pattern of glitch, flicker and shake, position and path of flare and leak; the same seed gives the same look; default 1, so vary it per clip'),
      amount: z.number().min(0).max(1).optional().describe('Own control per kind: glitch block size, rgb direction (0 right, 0.5 down, 1 left), flicker and shake '
        + 'tempo, scanlines density, punch zoom (5 to 50 %), blur direction (below 0.5 horizontal, else vertical), '
        + 'flare and leak colour (0 warm, 0.5 neutral, 1 cool)'),
      color: z.enum(['#ffffff', '#000000']).optional().describe('flash: white or black'),
    })).max(200).optional().describe('Effect clips on two tracks over the film (shots, gaps, end card), not on texts and logo; picture only'),
    edits: z.array(z.object({
      start: z.number().min(0).optional().describe('Seconds into the source where the shot starts'),
      end: z.number().min(0).optional().describe('Seconds into the source where the shot ends'),
      speed: z.number().min(0.5).max(2).optional().describe('Playback speed, 1 = unchanged'),
      reverse: z.boolean().optional().describe('Play backwards; the shot loses its own sound'),
      volume: z.number().min(0).max(2).optional().describe('Level of this shot\x27s own sound, 0 = muted, 1 = unchanged'),
      fade_in: z.number().min(0).max(10).optional().describe('Fade-in of this shot\x27s own sound in seconds, from where the sound starts'),
      fade_out: z.number().min(0).max(10).optional().describe('Fade-out of this shot\x27s own sound in seconds, ending where the sound ends'),
      sound_start: z.number().optional().describe('The shot\x27s own sound starts this many seconds after the picture (silent before); the picture is unchanged. '
        + 'Negative = J-cut: it starts that early under the previous shot, as far as the source reaches before the trimmed start; the previous shot\x27s sound '
        + 'then ends there (a rolled cut)'),
      sound_end: z.number().optional().describe('The shot\x27s own sound ends this many seconds before the picture (silent after). Negative = L-cut: it runs on '
        + 'under the next shot, as far as the source reaches after the trimmed end; the next shot\x27s sound then starts there (a rolled cut). Sounds of '
        + 'two shots overlap only in a transition: if both sides of a cut reach over it, they meet at the picture cut'),
      still: z.object({
        seconds: z.number().min(STILL_MIN).max(STILL_MAX).describe('How long the still is shown'),
        motion: z.enum(STILL_MOTIONS).default('none').describe('Slow camera move over the still: zoom in/out, pan left/right'),
        at: z.number().min(0).optional().describe('Freeze this second of the video id instead (the id is then a video); without it the id must be an image'),
      }).optional().describe('Show the id as a still image; start, end, speed and reverse are ignored then'),
      frame: z.object({
        zoom: z.number().min(FRAME_ZOOM_MIN).max(FRAME_ZOOM_MAX).default(1).describe('1 = the shot just fills the frame; below 1 it gets smaller with a border, e.g. to fit a 16:9 shot whole into a 9:16 film use (9/16)²≈0.316'),
        x: z.number().min(0).max(1).default(0.5).describe('Horizontal position of the window, 0 = left edge, 1 = right edge'),
        y: z.number().min(0).max(1).default(0.5).describe('Vertical position, 0 = top, 1 = bottom'),
      }).optional().describe('Framing: the shot fills the frame and this window is kept (reframe for 9:16, punch in on a detail)'),
      grade: z.object(Object.fromEntries(CLIP_GRADE_KEYS.map((k) => [k, z.number().min(-1).max(1).optional()])) as Record<(typeof CLIP_GRADE_KEYS)[number], z.ZodOptional<z.ZodNumber>>)
        .optional().describe('Correction of this shot only, to match it to its neighbours (-1 to 1, 0 = unchanged); the film grade is applied on top'),
    })).optional().describe('One entry per id, same order ({} = unchanged): trim, speed, direction, own sound (level, fades, start/end), still, framing and color correction of each shot'),
    look: z.enum(Object.keys(GRADE_LOOKS) as [GradeLook, ...GradeLook[]]).optional()
      .describe('Ready grading: warm, cool, film (contrast, slight vignette and grain), muted (desaturated); grade values override it'),
    grade: z.object(Object.fromEntries(GRADE_KEYS.map((k) => [k, z.number().min(gradeMin(k)).max(1).optional()])) as Record<keyof Grade, z.ZodOptional<z.ZodNumber>>)
      .optional().describe('Grading over all shots, 0 = unchanged: brightness, contrast, saturation, warmth (-1 cool … 1 warm) each -1 to 1, '
        + 'vignette and grain 0 to 1. Subtle values (0.1 to 0.4) look best; grain makes the file 2 to 3 times larger'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
}, async ({ ids, aspect, fade, transition, fade_in, fade_out, format, music, music_volume, shot_volume, logo, logo_position, logo_scale, endcard, endcard_seconds, audio, texts, effects, edits, look, grade, project }) => {
  try {
    const join = { duration: fade, type: transition };
    const g = look || grade ? { ...(look ? GRADE_LOOKS[look] : {}), ...Object.fromEntries(Object.entries(grade ?? {}).filter(([, v]) => v !== undefined)) } : null;
    return await report(await backend.concat({
      ids, fade, format, ...await intoProject(project), ...(aspect !== 'auto' ? { aspect } : {}), fadeIn: fade_in,
      ...(audio?.length ? { audio: await Promise.all(audio.map(async (a) => ({ path: await toTrack(a.file), at: a.at, start: a.start, end: a.end ?? null, volume: a.volume, fadeIn: a.fade_in, fadeOut: a.fade_out }))) } : {}),
      ...(texts?.length ? { texts: texts.map(({ fade_in: fi, fade_out: fo, ...x }) => ({ ...x, ...(fi !== undefined ? { fadeIn: fi } : {}), ...(fo !== undefined ? { fadeOut: fo } : {}) })) } : {}), fadeOut: fade_out, ...(edits ? { edits: edits.map(({ fade_in: fi, fade_out: fo, sound_start: ss, sound_end: se, ...e }) => ({ ...e, ...(fi ? { fadeIn: fi } : {}), ...(fo ? { fadeOut: fo } : {}), ...(ss ? { soundStart: ss } : {}), ...(se ? { soundEnd: se } : {}) })) } : {}), ...(g ? { grade: g } : {}),
      ...(effects?.length ? { effects: effects.map(({ fade_in: fi, fade_out: fo, ...x }) => ({ ...x, ...(fi !== undefined ? { fadeIn: fi } : {}), ...(fo !== undefined ? { fadeOut: fo } : {}) })) } : {}),
      ...(fade > 0 && transition !== 'fade' ? { joins: ids.slice(1).map(() => join), endJoin: join } : {}),
      musicVolume: music_volume, shotVolume: shot_volume, logoPosition: logo_position, logoScale: logo_scale,
      endcardSeconds: endcard_seconds, ...(music ? { music: await toTrack(music) } : {}), ...(logo ? { logo } : {}), ...(endcard ? { endcard } : {}),
    }));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('list_gallery', {
  title: 'List gallery items',
  description: 'An item is one gallery entry (image, video, upscale or sheet), addressed by its gallery id; a job is an item still queued or running. '
    + 'Lists items (newest first) with id, workflow, status and prompt, optionally filtered by a search text. '
    + 'Use the ids as images in generate_media, e.g. to animate an image or edit it further. Returns one line per item, at most 50 per page; '
    + 'when there are more, the last line names the cursor for the next page. search matches any part of the prompt or expanded prompt, ignoring case. '
    + 'For the details and preview of one item use get_item, for characters and products list_figures.',
  inputSchema: {
    limit: z.number().min(1).max(50).default(10).describe('How many items per page, newest first'),
    search: z.string().optional().describe('Only items whose prompt or expanded prompt contains this text'),
    cursor: z.number().int().optional().describe('Cursor from the last line of the previous page, for the next older items'),
    project: z.string().optional().describe('Only items of this project (name or id, see list_projects)'),
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ limit, search, cursor, project }) => {
  try {
    const page = await backend.gallery(limit, search, cursor, project === undefined ? undefined : (await toProject(project)).id);
    const lines = page.items.map((g) => `${g.id}  ${g.workflow}  ${g.status}${g.video ? '  video' : g.audio ? '  music' : ''}  ${g.prompt.slice(0, 100)}`);
    if (page.nextCursor !== null) lines.push(`More items: call list_gallery with cursor ${page.nextCursor}`);
    return text(lines.join('\n') || (cursor ? 'No more items.' : project !== undefined || search ? 'No matching items.' : 'Gallery is empty.'));
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('list_projects', {
  title: 'List projects',
  description: 'A project groups gallery items (images, videos, music) and the user\'s saved cuts and image edits of one piece of work; an item can be in several. '
    + 'Lists all projects, last changed first, with name, id, what they hold and which one is active. New results go into the active project, '
    + 'also those you start, unless generate_media, upscale_media or concat_videos name another one. For the items of a project use list_gallery with project.',
  inputSchema: {},
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async () => {
  try {
    const list = await backend.projects();
    const lines = list.map((p) => `${p.name}  ${p.id}${p.active ? '  ACTIVE' : ''}  ${Object.entries(p.counts).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ') || 'empty'}`);
    return text(lines.length ? lines.join('\n') + (list.some((p) => p.active) ? '' : '\nNo project is active, new results only go to the gallery.') : 'No projects yet; set_project with create true makes one.');
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('set_project', {
  title: 'Choose or create the active project',
  description: 'Sets the project that new results go into, for everything started from now on by you or the user (jobs already queued keep theirs). '
    + 'With create true a missing project is created first. Without project nothing is active and results only go to the gallery. '
    + 'This changes the user\'s own setting, so do it when they ask to work on a project; for a single job use the project field of generate_media instead. '
    + 'Fails if the project does not exist and create is false. Renaming and deleting projects is left to the user in Brennglas.',
  inputSchema: {
    project: z.string().max(COLLECTION_NAME_MAX).optional().describe('Name or id of the project; leave out for no project'),
    create: z.boolean().default(false).describe('Create the project if there is none with this name'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ project, create }) => {
  try {
    if (project === undefined) {
      await backend.activateProject(null);
      return text('No project is active now, new results only go to the gallery.');
    }
    const known = findProject(await backend.projects(), project);
    if (!known && create) await backend.createProject(project);
    const p = await toProject(project);
    if (!p.active) await backend.activateProject(p.id);
    return text(`New results go into the project "${p.name}" (${p.id}).`);
  } catch (e) {
    return fail(e);
  }
});

server.registerTool('add_to_project', {
  title: 'Add items to a project or take them out',
  description: 'Puts existing gallery items into a project, or with remove true takes them out of it. Only the grouping changes: '
    + 'the items stay in the gallery and in other projects, nothing is deleted. Unknown ids are skipped. Fails if the project does not exist.',
  inputSchema: {
    project: z.string().describe('Name or id of the project, see list_projects'),
    ids: z.array(z.string()).min(1).max(200).describe('Gallery ids, see list_gallery'),
    remove: z.boolean().default(false).describe('Take the items out instead of adding them'),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, async ({ project, ids, remove }) => {
  try {
    const p = await toProject(project);
    await backend.projectItems(p.id, ids, remove ? 'remove' : 'add');
    const now = await toProject(p.id);
    return text(`${remove ? 'Removed from' : 'Added to'} "${p.name}". It now holds ${now.counts.image} images, ${now.counts.video} videos, ${now.counts.music} music tracks.`);
  } catch (e) {
    return fail(e);
  }
});

await server.connect(new StdioServerTransport());
