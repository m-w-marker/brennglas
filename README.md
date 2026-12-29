# Brennglas

<p align="center"><b>
<a href="#setup">Setup</a> &nbsp;·&nbsp;
<a href="#layout-to-video">Layout to video</a> &nbsp;·&nbsp;
<a href="#claude-as-your-director">Claude as your director</a> &nbsp;·&nbsp;
<a href="#models">Models and licenses</a> &nbsp;·&nbsp;
<a href="#model-files">Model files</a>
</b></p>

**Ask Claude for a spot. Get a cut clip, rendered on your own GPU.**

[![A day with Mara: the same woman in five shots, directed by Claude over MCP](screenshots/mara.webp)](screenshots/mara.mp4)

*The same woman in five shots: Claude placed a saved character in new scenes, animated and cut them. No training, no face swap.*

[![A 16 second spot for a made up ceramics brand, directed by Claude over MCP](screenshots/spot.webp)](screenshots/spot.mp4)

*A 16 second spot from a two line request, with logo and end card.*

[![A finished café shot, bottom right the grey Blender layout it follows: same camera move, the two mannequins became a guest and a barista](screenshots/layout.webp)](screenshots/layout.mp4)

*A grey Blender layout (bottom right) became the finished shot. Camera and people follow it frame by frame.*

Brennglas is a local web app for open image and video models. ComfyUI renders everything on your GPU, no cloud, no login.
It is also an MCP server, so Claude can direct whole clips for you.

<table>
<tr>
<td width="50%"><img src="screenshots/edit.png" alt="Edit with reference images"><br><b>Edit with reference images</b>, before/after slider, edit chains.</td>
<td width="50%"><img src="screenshots/video.png" alt="Image to video with camera preset"><br><b>Image to video with sound</b>, camera presets and looks.</td>
</tr>
<tr>
<td width="50%"><img src="screenshots/chain.png" alt="Image chain: three images with a prompt between each pair, and the finished film"><br><b>Image chain</b>, two to twelve images become one film, with a prompt for every step.</td>
<td width="50%"><img src="screenshots/menu.png" alt="Menu: what to make, how, and a card per model"><br><b>What, how, which model</b>: every model shows what it can do and its license.</td>
</tr>
<tr>
<td width="50%"><img src="screenshots/video-editor.png" alt="Video editor with timeline, effects, titles and clip sound"><br><b>Video editor</b>, live playback, transitions, titles, effects, clip sound, colour, logo and music.</td>
<td width="50%"><img src="screenshots/image-editor.png" alt="Image editor with layers and mask"><br><b>Image editor</b>, layers, masks and lasso, background removal with one click.</td>
</tr>
</table>

## What it does

- Text to image and editing with up to 16 reference images.
- Consistent characters and products: save one once, put up to three into any scene. The character sheet comes from the model or from your own photos (kept pixel exact, empty panels filled in), and single panels can be redone.
- Text to video, image to video, first plus last frame, with sound. Camera presets, or exact camera paths with Wan Fun Camera.
- Longer films: an image chain turns 2 to 12 images into one film, with a prompt and a length for every step (LTX-2.5, MiniMax H3). Extend lets a finished video run on, motion and sound carry over (LTX-2.5).
- Afterwards: order the 4K version and smooth 48 fps together with the video, both start on their own when it is done. The original stays.
- Reference to video with MiniMax H3: your character does what the person in a reference video does, in a new place, or takes that person's place in the clip.
- Video to video with MiniMax H3: your clip keeps its motion (depth or gray guide), a prompt or a new start image changes the look, the original sound can stay.
- Edit any frame of a video: drop a clip from your disk or the gallery into an edit model, pick the frame, rework it, then continue video to video from exactly that frame.
- Prompt templates per model (product shot, architecture, day to night, replace a mannequin in a render, weather or style for H3 video and more), filled in English with the part to change marked.
- [Layout to video](#layout-to-video): a grey 3D animation sets camera and motion, one rendered frame sets the look.
- Upscaling of images up to 4× and 16K, and of videos and render sequences to 4K or 8K.
- Background removal (BiRefNet, Lucida) with transparency, also as a layer mask in the image editor.
- Music with ACE-Step 1.5 XL: 10 s to 10 min at a set length, tempo and key, instrumental or with vocals, and covers that play an existing track, or a section of it, in a new style; results go straight into the video editor
- A video editor for cuts, transitions, trimming, speed, reverse, clip sound with fades and J/L cuts, titles and subtitles, effects (glitch, shake, zoom punch, lens flare, light leak and more), color grading with film grain and vignette, several music and sound clips, logo and end card.
- An image editor to rework results between generations: layers with masks, blend modes, opacity, hue/saturation and levels adjustment layers, brush and eraser, lasso cut-outs, snapping, crop. Save to the gallery or send straight to an edit model.
- Projects: keep the images, videos, music and cuts of one piece of work together, choose where new results go, and copy everything into a folder with readable names.
- Both editors save as you work, with undo, and export a cut or image as one file with everything in it.
- A prompt assistant that writes good English prompts from short notes in any language.
- Gallery with search and series, live preview, queue. English and German interface.

## Setup

You need Windows 10 or 11, an NVIDIA GPU with 12 GB or more (tested on 24 GB, simulated on 12 GB) and about 10 GB plus 5 to 50 GB per model. On 12 to 16 GB cards, plan 32 GB RAM for images and 64 GB for video.

1. `git clone https://github.com/m-w-marker/brennglas.git` or download the ZIP. Pick a drive with free space, not your user folder.
2. Double click `install.bat`. It opens a page in your browser (German or English): pick ComfyUI, the essentials and the models, accept their licenses, press Install. Nothing is installed system wide.
3. Double click `start.bat`. The gallery starts with eight sample images; Remix shows how each was made.

<img src="screenshots/installer.png" alt="Installer page in the browser: model table with download size, recommended RAM and license per model"><br>
The installer page: size, recommended RAM and license per model, pick Recommended, All or single models.

Run `install.bat` again to add models. **Updating:** `git pull` (or unpack the new ZIP over the old folder), then `install.bat` once. Your gallery and settings stay.

**Uninstalling:** double click `uninstall.bat` and tick what should go. The program parts are pre-selected; models and your own images, videos and music stay unless you select them, and your own work needs a second confirmation. ComfyUI is never touched.

<details><summary>Manual setup, and what install.bat adds</summary>

In a Command Prompt with Node.js 22.18 or newer:

```
cd brennglas\app
corepack pnpm install
copy .env.example .env
```

Set `COMFY_DIR` in `app\.env` to your portable ComfyUI folder (the one with `python_embeded`), then get the [model files](#model-files).
For music covers, run `node server\src\install\comfy-node.ts` in `app` once: it puts a small node of ours into ComfyUI's `custom_nodes`
(`start.bat` and `install.bat` do this on their own).
Start ComfyUI, run `pnpm dev` in `app` and open http://127.0.0.1:5173.

`install.bat` uses your portable [ComfyUI](https://github.com/comfyanonymous/ComfyUI) 0.45 or newer or downloads it (about 2 GB), adds
as essentials (pre-selected, you can untick them) ffmpeg ([FFmpeg-Builds](https://github.com/FFmpeg-Builds/FFmpeg-Builds), GPL, about 90 MB) for cutting and video upscaling and
[VideoHelperSuite](https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite) and [WAS Node Suite](https://github.com/WASasquatch/was-node-suite-comfyui)
for the video upscalers and RIFE. For gated models the page links the Hugging Face page and takes a read token once.

</details>

## Layout to video

For 3D artists: block out a shot, keep it grey, get the finished film.

1. Render the viewport animation as MP4 at 24 fps. People are mannequins with a ball head.
2. Render frame 0 of the same camera in your usual renderer. It sets the look.
3. Choose Video, then Layout, drop both in and describe the shot in a sentence.

LTX-2.5 with Lightricks' Layout-To-Render IC-LoRA, ComfyUI core nodes only. Five seconds at 720p take under two minutes on an RTX 3090 (24 GB).
No renderer? Claude can turn the first layout frame into a photo, as in the clip above.

## Claude as your director

[![m-w-marker/brennglas MCP server](https://glama.ai/mcp/servers/m-w-marker/brennglas/badges/score.svg)](https://glama.ai/mcp/servers/m-w-marker/brennglas)

With the built-in MCP server Claude plans a shot list, renders and checks start images, animates the shots, redoes weak ones and cuts the clip with music, logo and end card. Everything shows up live in your gallery. Try:

> Make a 15 second spot for our ceramics brand HALDE. Three shots of the blue vase in a calm Japandi living room, golden hour light, our logo in the corner and an end card.

**Connect Claude Desktop:** `install.bat` shows a ready config block at the end. Paste it in Settings → Developer → Edit Config, then restart Claude Desktop completely (also from the tray). Brennglas must be running.<br>
**Claude Code:** open the Brennglas folder, `.mcp.json` registers the server.

<details><summary>Config by hand, tools, other clients</summary>

Replace `<brennglas folder>` with your path, every backslash twice. With your own Node.js 22.18 or newer, `"node"` works as `command`.

```json
{
  "mcpServers": {
    "brennglas": {
      "command": "<brennglas folder>\\app\\runtime\\node\\node.exe",
      "args": ["<brennglas folder>\\app\\mcp\\src\\index.ts"]
    }
  }
}
```

Tools: `generate_media`, `upscale_media` (images up to 4× and 16k, videos up to 8K), `wait_for_job`, `get_item`, `cancel_job`, `inspect_image` (full resolution crops), `list_figures`, `create_figure`, `update_figure` and `delete_figure` (characters), `extract_last_frame`, `concat_videos` (cut, transitions, trim, speed, reverse, grading, effects, titles, music, logo, end card), `list_models`, `list_gallery`, `list_projects`, `set_project` and `add_to_project` (projects), `delete_item`, `enhance_prompt`. The server also gives Claude a short directing guide.

If the tools do not show up, Settings → Developer shows the log; usually a path has single backslashes or Brennglas is not running.
Other local (stdio) MCP clients such as Codex CLI or LM Studio should work but are not tested. Brennglas only listens on your own computer.

</details>

## Models

Each model has its own license; Brennglas shows it before first use. Short summary, not legal advice.

| Model | Use | License | Commercial use |
|---|---|---|---|
| Qwen-Image-2.1 Turbo | image, edit | [Qwen Research](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo) | No. Research and evaluation only. |
| FLUX 3 Image Klein | image, edit | [FLUX Kommunity](https://huggingface.co/black-forest-labs/flux-3-image-klein) | Below USD 5M yearly revenue, with content filters or output review. |
| Krea 2 Turbo | image | [Krea 2 Community](https://huggingface.co/krea/Krea-2-Turbo) | Below USD 1M yearly revenue, with content filters or an equivalent review. |
| Z-Image Turbo | image | [Apache 2.0](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo) | Yes. |
| LTX-2.5 22B, Layout-To-Render | video with sound, image chain, extend, layout to video | [LTX-2.x Community](https://github.com/Lightricks/LTX-2/blob/main/LICENSE-2_x) | Below USD 10M yearly revenue. |
| MiniMax H3 Video | video with sound, image chain, video to video, reference to video | [MiniMax H3 Community](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE) | Below USD 20M yearly revenue. Not in the EU, UK, South Korea or USA without approval from MiniMax ([form](https://platform.minimax.io/h3-license)); the installer offers it in a step of its own. |
| Wan 2.2 Fun Camera 14B | video with camera path | [Apache 2.0](https://huggingface.co/alibaba-pai/Wan2.2-Fun-A14B-Control-Camera) | Yes. |
| SeedVR2 7B | upscaling | [Apache 2.0](https://huggingface.co/ByteDance-Seed/SeedVR2-7B) | Yes. |
| RealPLKSR 4× (Nomos2), DAT2 4× (Nomos2 hq) | image upscaling | [CC BY 4.0](https://huggingface.co/Phips/4xNomos2_realplksr_dysample) | Yes, with attribution (Philip Hofmann). |
| SPAN 2× (Nomos Uni) | video upscaling | [CC BY 4.0](https://huggingface.co/Phips/2xNomosUni_span_multijpg) | Yes, with attribution (Philip Hofmann). |
| RealPLKSR 2× | video upscaling | [Apache 2.0](https://github.com/Phhofm/models/releases/tag/2xPublic_realplksr_dysample_layernorm_real) | Yes. |
| RelayVSR 4× | video upscaling | [Apache 2.0](https://huggingface.co/Comfy-Org/RelayVSR) | Yes. |
| RIFE 4.26 | frame interpolation | [MIT](https://huggingface.co/Comfy-Org/frame_interpolation) | Yes. |
| BiRefNet, Lucida | background removal | [MIT](https://huggingface.co/ZhengPeng7/BiRefNet) | Yes. |
| Gemma 4 E2B, Qwen 3.5 9B | prompt assistant | [Apache 2.0](https://huggingface.co/Qwen/Qwen3.5-9B) | Yes. |

MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright © 2026 MiniMax. All Rights Reserved.
Brennglas asks you to confirm that license before the first H3 video, in the browser and for Claude alike. Label H3 videos you publish as machine-generated (Exhibit A of the license). Report misuse of H3 in Brennglas via the [issues](https://github.com/m-w-marker/brennglas/issues).

Missing a model? [Open an issue](https://github.com/m-w-marker/brennglas/issues).

## Speed and hardware

Times measured on an RTX 3090 at 2 MP (video: the stated size). RTX 3060/4060-class cards are roughly 2 to 3× slower
(community SDXL benchmarks). The app shows these times under the model and, after a few runs, your own times.

Every model also ran on a simulated 12 GB card at about the same speed: ComfyUI keeps the weights in system RAM and streams
them to the GPU. On smaller cards RAM is the limit, not VRAM. For video on 12 GB cards NVIDIA recommends 540p.
The RAM column is estimated from the measured memory use, not tested on a computer with that little RAM.

<!-- model-speed:start -->
| Model | RTX 3090 | With prompt enhancer | Recommended RAM for 12 to 16 GB cards |
|---|---|---|---|
| Z-Image Turbo | image ~10 s | image ~38 s | 32 GB |
| Krea 2 Turbo | image ~35 s | image ~38 s | 32 GB |
| FLUX 3 Image Klein | image ~10 s, edit ~24 s | image ~14 s, edit ~28 s | 32 GB |
| Qwen-Image-2.1 Turbo | image ~9 s, edit ~19 s | image ~26 s, edit ~39 s | 32 GB |
| LTX-2.5 22B | image to video ~44 s, first + last frame ~60 s (720p, 5 s; 1080p ~2 min) |  | 64 GB |
| MiniMax H3 Video | text to video ~6 min, image to video ~6.8 min, first + last frame ~7.6 min (~1 MP, 5 s, turbo 8 steps) |  | 64 GB |
| Wan 2.2 Fun Camera 14B | image to video ~1.6 min (480p, 5 s; 720p ~5.5 min) |  | 64 GB |
| LTX-2.5 Layout-To-Render | layout to video ~1.7 min (720p, 5 s) |  | 64 GB |
| MiniMax H3 Video to Video | video to video ~8.4 min (~1 MP, 5 s, turbo 8 steps, depth) |  | 64 GB (estimated) |
| MiniMax H3 Reference to Video | reference to video ~10.8 min (1344×768, 5 s, turbo 4 steps, 1 picture and 1 video) |  | 64 GB (estimated) |
| SeedVR2 7B | upscale ~13 s (image to 4k) |  | 32 GB (estimated) |
| RealPLKSR 4× | upscale ~6 s (2 MP image, 4×, model loaded) |  | 16 GB (estimated) |
| DAT2 4× | upscale ~35 s (2 MP image, 4×) |  | 16 GB (estimated) |
| SPAN 2× | video upscale ~62 s (100 frames 1080p → 4K) |  | 32 GB (estimated) |
| RealPLKSR 2× | video upscale ~4.4 min (100 frames 1080p → 4K) |  | 32 GB (estimated) |
| RelayVSR 4× | video upscale ~3 min (100 frames 1080p → 8K) |  | 64 GB (estimated) |
| RIFE 4.26 | frame interpolation ~6 s (100 frames 1088² → 48 fps) |  | 16 GB (estimated) |
| BiRefNet | background removal ~1 s (12 MP photo, model loaded) |  | 16 GB (estimated) |
| Lucida | background removal ~1 s (12 MP photo, model loaded) |  | 16 GB (estimated) |
| ACE-Step 1.5 XL | music ~29 s, cover ~22 s (60 s of music) |  | 32 GB (estimated) |
<!-- model-speed:end -->

## Model files

`install.bat` downloads them for you. By hand, put each file into the named folder under `ComfyUI\models`; shared files are needed once.

<!-- model-files:start -->
Gated on Hugging Face: [FLUX 3 Image Klein](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy), [LTX-2.5 22B](https://huggingface.co/Lightricks/LTX-2.5), [LTX-2.5 Layout-To-Render](https://huggingface.co/Lightricks/LTX-2.5).
Log in, open the model page and accept the license once. Then their links work in your browser.

<details><summary>Z-Image Turbo</summary>

| File | Folder | Purpose |
|---|---|---|
| [z_image_turbo_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/diffusion_models/z_image_turbo_int8_convrot.safetensors) | `diffusion_models` | model |
| [qwen_3_4b_fp8_mixed.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/text_encoders/qwen_3_4b_fp8_mixed.safetensors) | `text_encoders` | text encoder, prompt enhancer (image) |
| [ae.safetensors](https://huggingface.co/Comfy-Org/z_image_turbo/resolve/main/split_files/vae/ae.safetensors) | `vae` | VAE |

</details>

<details><summary>Krea 2 Turbo</summary>

| File | Folder | Purpose |
|---|---|---|
| [krea2_turbo_fp8_scaled.safetensors](https://huggingface.co/Comfy-Org/Krea-2/resolve/main/diffusion_models/krea2_turbo_fp8_scaled.safetensors) | `diffusion_models` | model |
| [qwen3vl_4b_fp8_scaled.safetensors](https://huggingface.co/Comfy-Org/Krea-2/resolve/main/text_encoders/qwen3vl_4b_fp8_scaled.safetensors) | `text_encoders` | text encoder, prompt enhancer (image) |
| [qwen_image_vae.safetensors](https://huggingface.co/Comfy-Org/Krea-2/resolve/main/vae/qwen_image_vae.safetensors) | `vae` | VAE |

</details>

<details><summary>FLUX 3 Image Klein</summary>

| File | Folder | Purpose |
|---|---|---|
| [flux3-image-klein-int8-convrot.safetensors](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy/resolve/main/diffusion_models/flux3-image-klein-int8-convrot.safetensors) | `diffusion_models` | model |
| [qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy/resolve/main/text_encoders/qwen3.5_9b_flux3_prompt_upsampler_w4a8.safetensors) | `text_encoders` | prompt enhancer |
| [qwen3vl_4b_int8_convrot.safetensors](https://huggingface.co/black-forest-labs/flux-3-image-klein-comfy/resolve/main/text_encoders/qwen3vl_4b_int8_convrot.safetensors) | `text_encoders` | text encoder |
| [flux2-vae.safetensors](https://huggingface.co/Comfy-Org/flux2-dev/resolve/main/split_files/vae/flux2-vae.safetensors) | `vae` | VAE |

</details>

<details><summary>Qwen-Image-2.1 Turbo</summary>

| File | Folder | Purpose |
|---|---|---|
| [qwen_image_2.1_turbo_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/diffusion_models/qwen_image_2.1_turbo_int8_convrot.safetensors) | `diffusion_models` | model |
| [qwen3.5_9b_qwen_image_2.1_pe_i2i.int8_convrot.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3.5_9b_qwen_image_2.1_pe_i2i.int8_convrot.safetensors) | `text_encoders` | prompt enhancer (edit) |
| [qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3.5_9b_qwen_image_2.1_pe_t2i.int8_convrot.safetensors) | `text_encoders` | prompt enhancer (image) |
| [qwen3vl_8b_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/text_encoders/qwen3vl_8b_int8_convrot.safetensors) | `text_encoders` | text encoder |
| [qwen_image_2.1_vae_bf16.safetensors](https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors) | `vae` | VAE |

</details>

<details><summary>LTX-2.5 22B</summary>

| File | Folder | Purpose |
|---|---|---|
| [ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors) | `diffusion_models` | model |
| [ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors) | `latent_upscale_models` | latent upscaler |
| [gemma4_e2b_it_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/gemma-4/resolve/main/text_encoders/gemma4_e2b_it_int8_convrot.safetensors) | `text_encoders` | prompt enhancer |
| [gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors) | `text_encoders` | text encoder |
| [ltx-2.5-audio-vae-bf16.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ltx-2.5-audio-vae-bf16.safetensors) | `vae` | VAE |
| [ltx-2.5-video-vae-bf16.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ltx-2.5-video-vae-bf16.safetensors) | `vae` | VAE |

</details>

<details><summary>MiniMax H3 Video</summary>

| File | Folder | Purpose |
|---|---|---|
| [minimax_h3_fl2va_pruned_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors) | `diffusion_models` | model |
| [minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors) | `loras` | LoRA |
| [minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors) | `loras` | LoRA |
| [qwen3vl_32b_minimax_h3_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors) | `text_encoders` | text encoder |
| [minimax_h3_audio_vae_fp32.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors) | `vae` | VAE |
| [minimax_h3_video_vae_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_int8_convrot.safetensors) | `vae` | VAE |

</details>

<details><summary>Wan 2.2 Fun Camera 14B</summary>

| File | Folder | Purpose |
|---|---|---|
| [wan2.2_fun_camera_high_noise_14B_fp8_scaled.safetensors](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_fun_camera_high_noise_14B_fp8_scaled.safetensors) | `diffusion_models` | model |
| [wan2.2_fun_camera_low_noise_14B_fp8_scaled.safetensors](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_fun_camera_low_noise_14B_fp8_scaled.safetensors) | `diffusion_models` | model |
| [wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors) | `loras` | LoRA |
| [wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors) | `loras` | LoRA |
| [qwen3.5_9b_w4a8_gptq.safetensors](https://huggingface.co/Comfy-Org/Qwen3.5/resolve/main/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors) | `text_encoders` | prompt enhancer (image to video) |
| [umt5_xxl_fp8_e4m3fn_scaled.safetensors](https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors) | `text_encoders` | text encoder |
| [wan_2.1_vae.safetensors](https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors) | `vae` | VAE |

</details>

<details><summary>LTX-2.5 Layout-To-Render</summary>

| File | Folder | Purpose |
|---|---|---|
| [ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors) | `diffusion_models` | model |
| [ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors) | `latent_upscale_models` | latent upscaler |
| [ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors](https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Layout-To-Render/resolve/main/ltx-2.5-22b-ic-lora-layout-to-render-1.0.safetensors) | `loras` | LoRA |
| [gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors) | `text_encoders` | text encoder |
| [ltx-2.5-video-vae-bf16.safetensors](https://huggingface.co/Lightricks/LTX-2.5/resolve/main/vae/ltx-2.5-video-vae-bf16.safetensors) | `vae` | VAE |

</details>

<details><summary>MiniMax H3 Video to Video</summary>

| File | Folder | Purpose |
|---|---|---|
| [minimax_h3_fl2va_pruned_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors) | `diffusion_models` | model |
| [depth_anything_3_mono_large.safetensors](https://huggingface.co/Comfy-Org/Depth-Anything-3/resolve/main/geometry_estimation/depth_anything_3_mono_large.safetensors) | `geometry_estimation` | depth model |
| [minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors) | `loras` | LoRA |
| [minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors) | `loras` | LoRA |
| [minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/model_patches/minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors) | `model_patches` | ControlNet |
| [qwen3vl_32b_minimax_h3_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors) | `text_encoders` | text encoder |
| [minimax_h3_audio_vae_fp32.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors) | `vae` | VAE |
| [minimax_h3_video_vae_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_int8_convrot.safetensors) | `vae` | VAE |

</details>

<details><summary>MiniMax H3 Reference to Video</summary>

| File | Folder | Purpose |
|---|---|---|
| [minimax_h3_ref2va_pruned_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors) | `diffusion_models` | model |
| [minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors) | `loras` | LoRA |
| [qwen3vl_32b_minimax_h3_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors) | `text_encoders` | text encoder |
| [minimax_h3_audio_vae_fp32.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors) | `vae` | VAE |
| [minimax_h3_video_vae_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/MiniMax-H3/resolve/main/vae/minimax_h3_video_vae_int8_convrot.safetensors) | `vae` | VAE |

</details>

<details><summary>SeedVR2 7B</summary>

| File | Folder | Purpose |
|---|---|---|
| [seedvr2_7b_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/diffusion_models/seedvr2_7b_int8_convrot.safetensors) | `diffusion_models` | model |
| [seedvr2_ema_vae_fp16.safetensors](https://huggingface.co/Comfy-Org/SeedVR2/resolve/main/vae/seedvr2_ema_vae_fp16.safetensors) | `vae` | VAE |

</details>

<details><summary>RealPLKSR 4×</summary>

| File | Folder | Purpose |
|---|---|---|
| [4xNomos2_realplksr_dysample.safetensors](https://huggingface.co/Phips/4xNomos2_realplksr_dysample/resolve/main/4xNomos2_realplksr_dysample.safetensors) | `upscale_models` | upscale_models |

</details>

<details><summary>DAT2 4×</summary>

| File | Folder | Purpose |
|---|---|---|
| [4xNomos2_hq_dat2.safetensors](https://huggingface.co/Phips/4xNomos2_hq_dat2/resolve/main/4xNomos2_hq_dat2.safetensors) | `upscale_models` | upscale_models |

</details>

<details><summary>SPAN 2×</summary>

| File | Folder | Purpose |
|---|---|---|
| [2xNomosUni_span_multijpg.safetensors](https://huggingface.co/Phips/2xNomosUni_span_multijpg/resolve/main/2xNomosUni_span_multijpg.safetensors) | `upscale_models` | upscale_models |

</details>

<details><summary>RealPLKSR 2×</summary>

| File | Folder | Purpose |
|---|---|---|
| [2xPublic_realplksr_dysample_layernorm_real.safetensors](https://github.com/Phhofm/models/releases/download/2xPublic_realplksr_dysample_layernorm_real/2xPublic_realplksr_dysample_layernorm_real.safetensors) | `upscale_models` | upscale_models |

</details>

<details><summary>RelayVSR 4×</summary>

| File | Folder | Purpose |
|---|---|---|
| [relayvsr_x4_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/RelayVSR/resolve/main/diffusion_models/relayvsr_x4_int8_convrot.safetensors) | `diffusion_models` | model |
| [relayvsr_flash_vae_x4_fp32.safetensors](https://huggingface.co/Comfy-Org/RelayVSR/resolve/main/vae/relayvsr_flash_vae_x4_fp32.safetensors) | `vae` | VAE |

</details>

<details><summary>RIFE 4.26</summary>

| File | Folder | Purpose |
|---|---|---|
| [rife_v4.26.safetensors](https://huggingface.co/Comfy-Org/frame_interpolation/resolve/main/frame_interpolation/rife_v4.26.safetensors) | `frame_interpolation` | frame_interpolation |

</details>

<details><summary>Prompt assistant (Gemma 4 E2B, Qwen 3.5 9B)</summary>

| File | Folder | Purpose |
|---|---|---|
| [gemma4_e2b_it_int8_convrot.safetensors](https://huggingface.co/Comfy-Org/gemma-4/resolve/main/text_encoders/gemma4_e2b_it_int8_convrot.safetensors) | `text_encoders` | language model |
| [qwen3.5_9b_w4a8_gptq.safetensors](https://huggingface.co/Comfy-Org/Qwen3.5/resolve/main/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors) | `text_encoders` | language model |

</details>

<details><summary>BiRefNet</summary>

| File | Folder | Purpose |
|---|---|---|
| [birefnet.safetensors](https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/birefnet.safetensors) | `background_removal` | model |

</details>

<details><summary>Lucida</summary>

| File | Folder | Purpose |
|---|---|---|
| [lucida.safetensors](https://huggingface.co/Comfy-Org/BiRefNet/resolve/main/background_removal/lucida.safetensors) | `background_removal` | model |

</details>

<details><summary>ACE-Step 1.5 XL</summary>

| File | Folder | Purpose |
|---|---|---|
| [acestep_v1.5_xl_sft_bf16.safetensors](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/diffusion_models/acestep_v1.5_xl_sft_bf16.safetensors) | `diffusion_models` | model |
| [qwen_0.6b_ace15.safetensors](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_0.6b_ace15.safetensors) | `text_encoders` | text encoder |
| [qwen_4b_ace15.safetensors](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/text_encoders/qwen_4b_ace15.safetensors) | `text_encoders` | text encoder |
| [ace_1.5_vae.safetensors](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/split_files/vae/ace_1.5_vae.safetensors) | `vae` | VAE |

</details>
<!-- model-files:end -->

## Ideas

A light version over cloud APIs without a strong GPU, 16 GB cards (in the works), remote access: [tell me](https://github.com/m-w-marker/brennglas/issues) what you need.

## License

Brennglas is [AGPL-3.0-only](LICENSE): free to use; if you share a changed version or run it as a service for others, publish your code. The models have their own licenses, see above.
