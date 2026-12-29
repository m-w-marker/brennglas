"""Brennglas nodes for ComfyUI. Put here by Brennglas (start.bat, install.bat), overwritten on updates, removed by uninstall.bat."""
import torch
import comfy.model_management as mm
from comfy.ldm.ace.ace_step15 import get_silence_latent

LEVELS = (8, 8, 8, 5, 5, 5)
BASIS = (1, 8, 64, 512, 2560, 12800)
PATCH = 5


def quantize(z):
    """Codes as in the original ACE-Step: soft clamp, then a hard one. ComfyUI (0.45 and master, 2026-12) applies tanh twice,
    which turns the source track into mush. float32, since bf16 cannot hold indices up to 64000."""
    z = z.float()
    levels = torch.tensor(LEVELS, device=z.device, dtype=torch.float32)
    limit = 1 + 1 / (levels - 1)
    z = ((z / limit).tanh() * limit).clamp(-1, 1)
    digits = ((levels - 1) * (z + 1) / 2 + 0.5).floor()
    return (digits * torch.tensor(BASIS, device=z.device, dtype=torch.float32)).sum(-1).round().long()


class BrennglasCoverCodes:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",), "conditioning": ("CONDITIONING",), "latent": ("LATENT",)}}

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "run"
    CATEGORY = "Brennglas"
    DESCRIPTION = "ACE-Step 1.5 cover: turns the source track into audio codes and attaches them to the conditioning."

    @torch.no_grad()
    def run(self, model, conditioning, latent):
        dit = model.model.diffusion_model
        if not hasattr(dit, "tokenizer"):
            raise ValueError("Brennglas cover: this is not an ACE-Step 1.5 model")
        mm.load_models_gpu([model])
        tokenizer = dit.tokenizer
        device = mm.get_torch_device()
        x = latent["samples"].to(device, model.model.get_dtype_inference()).movedim(1, 2)
        length = -(-x.shape[1] // PATCH) * PATCH
        if length != x.shape[1]:
            silence = get_silence_latent(length, device).movedim(1, 2)[:, :length - x.shape[1]].to(x)
            x = torch.cat([x, silence.expand(x.shape[0], -1, -1)], 1)
        pooled = tokenizer.attention_pooler(tokenizer.audio_acoustic_proj(x.reshape(x.shape[0], length // PATCH, PATCH, -1)))
        codes = quantize(tokenizer.quantizer.project_in(pooled)).cpu().tolist()
        return ([[cond, {**extra, "audio_codes": codes}] for cond, extra in conditioning],)


NODE_CLASS_MAPPINGS = {"BrennglasCoverCodes": BrennglasCoverCodes}
NODE_DISPLAY_NAME_MAPPINGS = {"BrennglasCoverCodes": "Brennglas: Cover Codes (ACE-Step 1.5)"}
