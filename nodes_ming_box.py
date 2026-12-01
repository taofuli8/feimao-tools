"""Ming-Image 官方 JSON 画框节点。

节点字段与 Ming 官方 JSON 一一对应，不在背后翻译、也不自动编造任何内容：

    {
      "canvas_settings": {"aspect_ratio", "ambient_lighting", "image_style"},
      "layers": [
        {"description", "coordinates", "hierarchy_and_relation", "color_specs"}
      ]
    }

- canvas_settings 三项直接作为节点输入；
- layers 由画框 UI 编辑，每个框就是官方的一层，四字段原样保留；
- coordinates 是官方字符串 "cx: x, cy: y, w: w, h: h"，拖框时由界面写回；
- 你填什么就输出什么，"粘贴提示词"贴完整官方 JSON 则原样透传。
"""
from __future__ import annotations

import json


def _text(value) -> str:
    return "" if value is None else str(value).strip()


def _layers(raw) -> list[dict]:
    """解析画框 UI 写回的 layers；只保留官方四字段，顺序原样不动。"""
    try:
        parsed = json.loads(raw or "[]")
    except json.JSONDecodeError:
        return []
    data = parsed.get("layers") if isinstance(parsed, dict) and "layers" in parsed else parsed
    if not isinstance(data, list):
        return []
    result = []
    for layer in data:
        if not isinstance(layer, dict):
            continue
        colors = layer.get("color_specs")
        result.append({
            "description": _text(layer.get("description")),
            "coordinates": _text(layer.get("coordinates")),
            "hierarchy_and_relation": _text(layer.get("hierarchy_and_relation")),
            "color_specs": [str(c) for c in colors] if isinstance(colors, list) else [],
        })
    return result


def _pasted(raw: str):
    text = _text(raw)
    if not text:
        return None
    if text.startswith("```"):
        text = text.strip("`")
        if text.lower().startswith("json"):
            text = text[4:].strip()
    start, end = text.find("{"), text.rfind("}")
    if not (0 <= start < end):
        return None
    try:
        data = json.loads(text[start:end + 1])
    except json.JSONDecodeError:
        return None
    return data if isinstance(data, dict) and "canvas_settings" in data and "layers" in data else None


class feimao_tools_Ming_Box:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "aspect_ratio": ("STRING", {"default": "16:9, 1360 × 768 px"}),
                "ambient_lighting": ("STRING", {"multiline": True, "default": ""}),
                "image_style": ("STRING", {"multiline": True, "default": ""}),
                "layers": ("STRING", {"multiline": True, "default": "[]"}),
                "宽度": ("INT", {"default": 1360, "min": 16, "max": 16384, "step": 16}),
                "高度": ("INT", {"default": 768, "min": 16, "max": 16384, "step": 16}),
                "粘贴提示词": ("STRING", {"multiline": True, "default": ""}),
            }
        }

    RETURN_TYPES = ("STRING", "INT", "INT")
    RETURN_NAMES = ("最终提示词", "宽度", "高度")
    FUNCTION = "compile"
    CATEGORY = "feimao tools"
    DESCRIPTION = (
        "Ming-Image 官方 Figma-style JSON 画框：节点字段就是官方字段 "
        "canvas_settings(aspect_ratio/ambient_lighting/image_style) 与 "
        "layers(description/coordinates/hierarchy_and_relation/color_specs)。"
        "画框拖拽只改写 coordinates；其余内容填什么就输出什么，不自动编造。"
        "粘贴提示词贴完整官方 JSON 时原样透传。"
    )

    def compile(self, aspect_ratio, ambient_lighting, image_style, layers, 宽度, 高度, 粘贴提示词=""):
        width = max(16, int(宽度))
        height = max(16, int(高度))
        pasted = _pasted(粘贴提示词)
        if pasted is not None:
            prompt = json.dumps(pasted, ensure_ascii=False, separators=(",", ":"))
            return (prompt, width, height)
        prompt = json.dumps({
            "canvas_settings": {
                "aspect_ratio": _text(aspect_ratio),
                "ambient_lighting": _text(ambient_lighting),
                "image_style": _text(image_style),
            },
            "layers": _layers(layers),
        }, ensure_ascii=False, separators=(",", ":"))
        return (prompt, width, height)


NODE_CLASS_MAPPINGS = {
    "feimao_tools_Ming_Box": feimao_tools_Ming_Box,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "feimao_tools_Ming_Box": "feimao tools Ming画框",
}
