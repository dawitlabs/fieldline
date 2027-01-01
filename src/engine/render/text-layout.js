export const FONT_STACKS = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", "Noto Sans", Arial, sans-serif',
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", "Noto Serif", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono", "Noto Sans Mono", monospace',
};

export function fontString(style, size = style.fontSize) {
  return `${style.fontStyle === "italic" ? "italic " : ""}${style.fontWeight} ${size}px ${FONT_STACKS[style.fontFamily] ?? FONT_STACKS.sans}`;
}

/**
 * Measures text widths. In the browser it wraps a shared 2D context; in Node tests an approximate
 * monospace measure is used. Results are cached by font + string.
 */
export class TextMeasurer {
  constructor(ctx = null) {
    this.ctx = ctx;
    this.cache = new Map();
    this.layouts = new Map();
  }

  static forBrowser() {
    const canvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
    return new TextMeasurer(canvas.getContext("2d"));
  }

  width(text, font) {
    const key = `${font}\u0000${text}`;
    let w = this.cache.get(key);
    if (w === undefined) {
      if (this.ctx) {
        this.ctx.font = font;
        w = this.ctx.measureText(text).width;
      } else {
        const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
        w = [...text].length * size * 0.55;
      }
      if (this.cache.size > 20_000) this.cache.clear();
      this.cache.set(key, w);
    }
    return w;
  }

  /**
   * Breaks text into lines no wider than maxWidth (Infinity = only explicit newlines). Words longer
   * than the width break by grapheme-ish code points.
   * @returns {{lines: Array<{text:string, width:number}>, width:number, height:number, lineHeight:number}}
   */
  layout(text, style, maxWidth = Infinity) {
    const font = fontString(style);
    const key = `${font}\u0000${style.lineHeight}\u0000${maxWidth}\u0000${text}`;
    const cached = this.layouts.get(key);
    if (cached) return cached;
    const lineHeight = style.fontSize * style.lineHeight;
    const lines = [];
    for (const para of text.split("\n")) {
      if (maxWidth === Infinity || maxWidth <= 0) {
        lines.push({ text: para, width: this.width(para, font) });
        continue;
      }
      let line = "";
      const flush = () => {
        const t = line.replace(/\s+$/, "");
        lines.push({ text: t, width: this.width(t, font) });
        line = "";
      };
      const append = (token) => {
        if (this.width(token, font) <= maxWidth) {
          line = token;
          return;
        }
        // Too long for one line: break after hyphens first, then between characters.
        const parts = token.includes("-") ? token.split(/(?<=-)/) : [token];
        for (const part of parts) {
          if (line !== "" && this.width(line + part, font) <= maxWidth) {
            line += part;
            continue;
          }
          if (line !== "") flush();
          if (this.width(part, font) <= maxWidth) {
            line = part;
            continue;
          }
          for (const ch of part) {
            if (line !== "" && this.width(line + ch, font) > maxWidth) flush();
            line += ch;
          }
        }
      };
      for (const token of para.split(/(\s+)/)) {
        if (token === "") continue;
        if (line === "") append(/^\s+$/.test(token) ? "" : token);
        else if (this.width(line + token, font) <= maxWidth) line += token;
        else if (/^\s+$/.test(token)) flush();
        else {
          flush();
          append(token);
        }
      }
      flush();
    }
    const result = {
      lines,
      width: lines.reduce((m, l) => Math.max(m, l.width), 0),
      height: lines.length * lineHeight,
      lineHeight,
    };
    if (this.layouts.size > 5_000) this.layouts.clear();
    this.layouts.set(key, result);
    return result;
  }
}

/** Size a text element should take for its content (auto width or wrapped at its width). */
export function measureTextElement(measurer, el) {
  const auto = el.type === "text" && el.data.autoWidth;
  const layout = measurer.layout(el.text || " ", el.style, auto ? Infinity : Math.max(el.w, 1));
  return { w: auto ? Math.ceil(layout.width + 2) : el.w, h: Math.ceil(Math.max(layout.height, el.style.fontSize * el.style.lineHeight)) };
}
