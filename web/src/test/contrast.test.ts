import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tokensCss = readFileSync(resolve(__dirname, "../styles/tokens.css"), "utf8");
const baseCss = readFileSync(resolve(__dirname, "../styles/base.css"), "utf8");
const transcriptCss = readFileSync(resolve(__dirname, "../styles/transcript.css"), "utf8");

function block(theme: string): Record<string, string> {
  const match = tokensCss.match(new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`missing ${theme} tokens`);
  const map: Record<string, string> = {};
  for (const line of match[1].split(";")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key.startsWith("--")) map[key] = value;
  }
  return map;
}

function luminance(hex: string): number {
  const raw = hex.replace("#", "");
  const full = raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
  const channels = [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((v) =>
    v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function resolveColor(value: string, vars: Record<string, string>): string {
  let out = value;
  for (let pass = 0; pass < 4; pass++) {
    const next = out.replace(/var\((--[a-z0-9-]+)\)/gi, (match, name) => vars[name] ?? match);
    if (next === out) break;
    out = next;
  }
  return out;
}

function mixColor(value: string, vars: Record<string, string>): string {
  const resolved = resolveColor(value, vars);
  const match = /^color-mix\(in srgb,\s*(#[0-9a-f]{3,6})\s+(\d+(?:\.\d+)?)%,\s*(#[0-9a-f]{3,6})\)$/i.exec(
    resolved,
  );
  if (!match) return resolved;
  const first = match[1].replace("#", "");
  const second = match[3].replace("#", "");
  const expand = (hex: string) =>
    hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  const a = expand(first);
  const b = expand(second);
  const weight = Number(match[2]) / 100;
  const channels = [0, 2, 4].map((offset) => {
    const left = parseInt(a.slice(offset, offset + 2), 16);
    const right = parseInt(b.slice(offset, offset + 2), 16);
    return Math.round(left * weight + right * (1 - weight));
  });
  return "#" + channels.map((c) => c.toString(16).padStart(2, "0")).join("");
}

describe("theme contrast", () => {
  for (const theme of ["dark", "light", "oled"]) {
    it(`${theme} theme text, bubble, label, status and accent combinations meet WCAG AA`, () => {
      const t = block(theme);
      const pairs: Array<[string, string, string]> = [
        ["text", "--text", "--bg"],
        ["text on elevated", "--text", "--bg-elev"],
        ["text on raised", "--text", "--bg-elev-2"],
        ["secondary text", "--text-2", "--bg-elev"],
        ["muted text", "--muted", "--bg"],
        ["muted on raised", "--muted", "--bg-elev-2"],
        ["user bubble text", "--user-bubble-fg", "--user-bubble"],
        ["user bubble label", "--user-bubble-muted", "--user-bubble"],
        ["accent text", "--accent-strong", "--bg-elev"],
        ["primary button", "--on-accent", "--accent"],
        ["ok text", "--ok", "--bg"],
        ["warn text", "--warn", "--bg"],
        ["error text", "--error", "--bg"],
        ["selected rail text", "--rail-selected-fg", "--rail-selected-bg"],
        ["selected rail muted", "--rail-selected-muted", "--rail-selected-bg"],
      ];
      for (const [label, fg, bg] of pairs) {
        const ratio = contrast(mixColor(t[fg], t), mixColor(t[bg], t));
        expect(ratio, `${theme} ${label} (${t[fg]} on ${t[bg]})`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${theme} theme status dots clear 3:1 on rail and selected-row surfaces`, () => {
      const t = block(theme);
      const dots: Array<[string, string]> = [
        ["running accent dot", "--accent"],
        ["finished ok dot", "--ok"],
        ["error dot", "--error"],
        ["pending warn dot", "--warn"],
        ["paused muted dot", "--muted"],
      ];
      for (const [label, token] of dots) {
        const dot = mixColor(t[token], t);
        for (const [surfaceLabel, surface] of [
          ["rail background", "--bg-elev"],
          ["selected row", "--rail-selected-bg"],
        ] as Array<[string, string]>) {
          const ratio = contrast(dot, mixColor(t[surface], t));
          expect(
            ratio,
            `${theme} ${label} (${t[token]}) on ${surfaceLabel} (${t[surface]})`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }

  it("user bubbles and filled buttons consume theme foreground tokens", () => {
    expect(transcriptCss).toMatch(/\.msg-user\s*\{[^}]*color:\s*var\(--user-bubble-fg/);
    expect(transcriptCss).toMatch(/\.msg-user\s+\.msg-usage[^{]*\{[^}]*color:\s*var\(--user-bubble-muted/);
    expect(baseCss).toMatch(/button\.primary\s*\{[^}]*color:\s*var\(--on-accent/);
    expect(baseCss).toMatch(/button\.danger:hover[^{]*\{[^}]*color:\s*var\(--on-error/);
  });
});
