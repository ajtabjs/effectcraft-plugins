// Magic Bullet Looks: a chain interpreter over the looks the presets carry.
//
// A look is a list of tools applied in order, each with a bag of numbers the
// vendor stored by index. `src/looks-data.ts` holds the chains and the labels;
// this module holds the two halves of the tool set (`looks-grade.ts` for the
// per-pixel colour tools, `looks-spatial.ts` for the ones that need a blur or a
// resample) and walks the chain.
//
// Strength is applied once, at the end, against the frame the plug-in received:
// the look is rendered on a copy and mixed back, so a strength of zero is
// exactly the input and a strength of one is the full grade. That is what the
// presets mean when they store a Strength percentage beside the payload.

import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import { bufp, copyN, clamp01 } from "./core";
import { gradeTool, setArgN } from "./looks-grade";
import { spatialTool } from "./looks-spatial";
import { LOOK_NAMES, LOOK_OFF, LOOK_DATA } from "./looks-data";

// The popup's option list is built from the table so the two can never drift.
function lookOptions(): string {
  const out: string[] = [];
  for (let i = 0; i < LOOK_NAMES.length; i++) {
    out.push('"' + LOOK_NAMES[i] + '"');
  }
  return out.join(",");
}

const LOOK_LIST: string = lookOptions();

// The manifest is assembled rather than written out, because the popup carries
// one option per look and the table is the only source for those names. The
// template generator cannot read a computed manifest, so `tools/mklooks.py`
// writes `tools/engine-extra.json` with the same content for it.
const MANIFEST_HEAD = `{"api":1,"id":"org.effectcraft.reimpl.looks","name":"Looks","category":"Color","version":"1.0.0","author":"EffectCraft reimplementation","description":"Magic Bullet Looks: the look chains the After Effects preset collection carries, rebuilt as a tool chain over the frame.","params":[
{"id":"look","name":"Look","type":"popup","default":0,"options":[`;
const MANIFEST_TAIL = `]},
{"id":"strength","name":"Strength","type":"slider","default":100,"min":0,"max":100,"decimals":1}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

const MAXARGS: i32 = 512;

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const n: i32 = width * height * 4;
  const p = <usize>pixels;

  const look = <i32>Mathf.round(fp(params, 0));
  const strength = clamp01(fp(params, 1) / <f32>100.0);
  if (strength <= 0.0) return 0;
  if (look < 0 || look >= LOOK_OFF.length) return 0;

  // The chain is rendered on a copy so Strength has something to blend against.
  // At full strength the copy is pointless and the frame is graded in place.
  let work: usize = p;
  if (strength < 0.99995) {
    work = bufp(9, n);
    copyN(work, p, n);
  }

  const args = bufp(8, MAXARGS);
  const t = <f32>time;

  let at = LOOK_OFF[look];
  const tools = <i32>LOOK_DATA[at];
  at++;
  for (let k = 0; k < tools; k++) {
    const code = <i32>LOOK_DATA[at]; at++;
    const count = <i32>LOOK_DATA[at]; at++;
    const use: i32 = count < MAXARGS ? count : MAXARGS;
    for (let i = 0; i < use; i++) {
      store<f32>(args + <usize>i * 4, LOOK_DATA[at + i]);
    }
    at += count;
    setArgN(use);

    // A tool that wants a blur or a resample handles itself first; anything it
    // does not claim is a per-pixel colour move.
    if (spatialTool(code, work, n, args, width, height, t)) continue;
    gradeTool(code, work, n, args, width, height, t);
  }

  if (strength < 0.99995) {
    for (let o = 0; o < n * 4; o += 16) {
      const u = <usize>o;
      store<f32>(p + u, load<f32>(p + u) + (load<f32>(work + u) - load<f32>(p + u)) * strength);
      store<f32>(p + u + 4, load<f32>(p + u + 4) + (load<f32>(work + u + 4) - load<f32>(p + u + 4)) * strength);
      store<f32>(p + u + 8, load<f32>(p + u + 8) + (load<f32>(work + u + 8) - load<f32>(p + u + 8)) * strength);
      store<f32>(p + u + 12, load<f32>(work + u + 12));
    }
  }
  return 0;
}

ec_set_manifest(MANIFEST_HEAD + LOOK_LIST + MANIFEST_TAIL);
