import { ec_set_manifest, ec_alloc, ec_manifest_ptr, ec_manifest_len, fp } from "./abi";
import {
  bufp, copyN, clamp01, clampf, luma709, fbm2, hash2, blurChan, sampleBilinear,
  edgeMode, fill, screen
} from "./core";

// Float offsets are written as named placeholders and resolved by
// tools/paramindex.py, so a colour or point in the middle cannot shift them.
// The stub keeps the file compilable if it is ever built unrewritten.
@inline function FP(id: string): i32 { return 0; }

const MANIFEST = `{"api":1,"id":"org.effectcraft.reimpl.sapphire-filmdamage","name":"S_FilmDamage","category":"Stylize","version":"1.0.0","author":"EffectCraft reimplementation","description":"Sapphire S_FilmDamage: film print damage - grain, stains, dust, hairs, scratches, gate weave, shake, vignette, flicker and defocus, each with its own density and variance controls.","params":[
{"id":"grain_amp","name":"Grain Amp","type":"slider","default":0.25,"min":0,"max":4,"sliderMax":1,"decimals":4},
{"id":"grain_details","name":"Grain Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"grain_amp_red","name":"Grain Amp Red","type":"slider","default":0.9,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_amp_green","name":"Grain Amp Green","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_amp_blue","name":"Grain Amp Blue","type":"slider","default":1.6,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_amp_darks","name":"Grain Amp Darks","type":"slider","default":0.2,"min":0,"max":1,"decimals":3},
{"id":"grain_amp_brights","name":"Grain Amp Brights","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"grain_blur","name":"Grain Blur","type":"slider","default":0,"min":0,"max":20,"sliderMax":6,"decimals":2},
{"id":"grain_blur_red","name":"Grain Blur Red","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_blur_green","name":"Grain Blur Green","type":"slider","default":0.9,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_blur_blue","name":"Grain Blur Blue","type":"slider","default":1.2,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"grain_mono","name":"Grain Mono","type":"checkbox","default":false},
{"id":"grain_hold","name":"Grain Hold","type":"popup","options":["Field","Frame","3:2 Pulldown at 0","3:2 Pulldown at 1","3:2 Pulldown at 2","3:2 Pulldown at 3","3:2 Pulldown at 4"],"default":1},
{"id":"color_correct","name":"Color Correct","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"saturation","name":"Saturation","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"scale_lights","name":"Scale Lights","type":"slider","default":1,"min":0,"max":4,"sliderMax":2,"decimals":3},
{"id":"offset_darks","name":"Offset Darks","type":"slider","default":0,"min":-1,"max":1,"decimals":3},
{"id":"tint_lights","name":"Tint Lights","type":"color","default":[1,1,1,1]},
{"id":"tint_darks","name":"Tint Darks","type":"color","default":[1,0,0,1]},
{"id":"stain_density","name":"Stain Density","type":"slider","default":0.3,"min":0,"max":1,"decimals":3},
{"id":"stains_details","name":"Stains Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_stain_density","name":"Vary Stain Density","type":"slider","default":0.2,"min":0,"max":1,"decimals":3},
{"id":"stain_print","name":"Stain Print","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"stain_negative","name":"Stain Negative","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"stain_size","name":"Stain Size","type":"slider","default":1,"min":0,"max":10,"sliderMax":4,"decimals":3},
{"id":"vary_stain_size","name":"Vary Stain Size","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"stain_opacity","name":"Stain Opacity","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_stain_opacity","name":"Vary Stain Opacity","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_stain_brightness","name":"Vary Stain Brightness","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_stain_color","name":"Vary Stain Color","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"stain_color1","name":"Stain Color1","type":"color","default":[1,0,0,1]},
{"id":"stain_color2","name":"Stain Color2","type":"color","default":[1,0.247,0.122,1]},
{"id":"dust_density","name":"Dust Density","type":"slider","default":2.5,"min":0,"max":40,"sliderMax":12,"decimals":2},
{"id":"dust_details","name":"Dust Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_dust_density","name":"Vary Dust Density","type":"slider","default":0.2,"min":0,"max":1,"decimals":3},
{"id":"dust_on_print","name":"Dust On Print","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"dust_on_negative","name":"Dust On Negative","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"dust_size","name":"Dust Size","type":"slider","default":1.01,"min":0,"max":20,"sliderMax":6,"decimals":3},
{"id":"vary_dust_size","name":"Vary Dust Size","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"dust_opacity","name":"Dust Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"vary_dust_opacity","name":"Vary Dust Opacity","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_dust_brightness","name":"Vary Dust Brightness","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vary_dust_color","name":"Vary Dust Color","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"dust_color1","name":"Dust Color1","type":"color","default":[1,1,1,1]},
{"id":"dust_color2","name":"Dust Color2","type":"color","default":[1,1,1,1]},
{"id":"hairs","name":"Hairs","type":"slider","default":0.15,"min":0,"max":1,"decimals":3},
{"id":"hair_details","name":"Hair Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"hair_persistence","name":"Hair Persistence","type":"slider","default":3,"min":0,"max":120,"sliderMax":20,"decimals":2},
{"id":"hair_wiggle_amp","name":"Hair Wiggle Amp","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"hair_wiggle_freq","name":"Hair Wiggle Freq","type":"slider","default":1,"min":0,"max":20,"sliderMax":6,"decimals":3},
{"id":"hair_opacity","name":"Hair Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"hair_size","name":"Hair Size","type":"slider","default":1,"min":0.05,"max":10,"sliderMax":4,"decimals":3},
{"id":"vary_hair_size","name":"Vary Hair Size","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"hair_color","name":"Hair Color","type":"color","default":[0.6,0.6,0.6,1]},
{"id":"scratches","name":"Scratches","type":"slider","default":0.4,"min":0,"max":1,"decimals":3},
{"id":"scratches_details","name":"Scratches Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"black_scratches","name":"Black Scratches","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"white_scratches","name":"White Scratches","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"black_scratch_length","name":"Black Scratch Length","type":"slider","default":10,"min":0,"max":100,"sliderMax":40,"decimals":2},
{"id":"white_scratch_length","name":"White Scratch Length","type":"slider","default":2,"min":0,"max":100,"sliderMax":40,"decimals":2},
{"id":"scratch_width","name":"Scratch Width","type":"slider","default":0.15,"min":0.01,"max":5,"sliderMax":2,"decimals":3},
{"id":"vary_scratches_width","name":"Vary Scratches Width","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"scratches_taper","name":"Scratches Taper","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"scratch_opacity","name":"Scratch Opacity","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"scratch_roughness","name":"Scratch Roughness","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"scratch_rough_freq","name":"Scratch Rough Freq","type":"slider","default":150,"min":1,"max":1000,"sliderMax":300,"decimals":2},
{"id":"gaps","name":"Gaps","type":"slider","default":0.28,"min":0,"max":1,"decimals":3},
{"id":"gaps_freq","name":"Gaps Freq","type":"slider","default":120,"min":1,"max":1000,"sliderMax":300,"decimals":2},
{"id":"scratch_area_center","name":"Scratch Area Center","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"scratch_area_width","name":"Scratch Area Width","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"weave_amount","name":"Weave Amount","type":"slider","default":1,"min":0,"max":10,"sliderMax":4,"decimals":3},
{"id":"weave_frequency","name":"Weave Frequency","type":"slider","default":0.1,"min":0,"max":10,"sliderMax":2,"decimals":3},
{"id":"shake_amplitude","name":"Shake Amplitude","type":"slider","default":1,"min":0,"max":10,"sliderMax":4,"decimals":3},
{"id":"shake_details","name":"Shake Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"shake_frequency","name":"Shake Frequency","type":"slider","default":1,"min":0,"max":20,"sliderMax":6,"decimals":3},
{"id":"shake_jumpiness","name":"Shake Jumpiness","type":"slider","default":1,"min":0,"max":1,"decimals":3},
{"id":"shake_random","name":"Shake Random","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"shake_always","name":"Shake Always","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"interframe_border_height","name":"Interframe Border Height","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"shake_time_offset","name":"Shake Time Offset","type":"slider","default":0,"min":-10,"max":10,"decimals":3},
{"id":"shake_motion_blur","name":"Shake Motion Blur","type":"slider","default":0.1,"min":0,"max":1,"decimals":3},
{"id":"vignette_darkness","name":"Vignette Darkness","type":"slider","default":0.4,"min":0,"max":1,"decimals":3},
{"id":"vignette_details","name":"Vignette Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vignette_radius","name":"Vignette Radius","type":"slider","default":1,"min":0.05,"max":4,"sliderMax":2,"decimals":3},
{"id":"vignette_edge_softness","name":"Vignette Edge Softness","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"vignette_rel_height","name":"Vignette Rel Height","type":"slider","default":0.75,"min":0.05,"max":2,"decimals":3},
{"id":"flicker","name":"Flicker","type":"slider","default":0.08,"min":0,"max":1,"decimals":3},
{"id":"flicker_details","name":"Flicker Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"flicker_rand_amp","name":"Flicker Rand Amp","type":"slider","default":0.47,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"flicker_rand_freq","name":"Flicker Rand Freq","type":"slider","default":10.2,"min":0,"max":60,"sliderMax":20,"decimals":2},
{"id":"flicker_wave_amp","name":"Flicker Wave Amp","type":"slider","default":0.04,"min":0,"max":1,"decimals":3},
{"id":"flicker_wave_freq","name":"Flicker Wave Freq","type":"slider","default":5,"min":0,"max":30,"sliderMax":10,"decimals":2},
{"id":"defocus","name":"Defocus","type":"slider","default":0.3,"min":0,"max":10,"sliderMax":4,"decimals":3},
{"id":"defocus_details","name":"Defocus Details","type":"slider","default":0.5,"min":0,"max":1,"decimals":3},
{"id":"defocus_rand_amp","name":"Defocus Rand Amp","type":"slider","default":1,"min":0,"max":2,"sliderMax":1,"decimals":3},
{"id":"defocus_rand_freq","name":"Defocus Rand Freq","type":"slider","default":10,"min":0,"max":60,"sliderMax":20,"decimals":2},
{"id":"defocus_wave_amp","name":"Defocus Wave Amp","type":"slider","default":0,"min":0,"max":1,"decimals":3},
{"id":"defocus_wave_freq","name":"Defocus Wave Freq","type":"slider","default":5,"min":0,"max":30,"sliderMax":10,"decimals":2},
{"id":"seed","name":"Seed","type":"slider","default":0.123,"min":0,"max":100,"sliderMax":10,"decimals":4},
{"id":"opacity","name":"Opacity","type":"popup","options":["All Opaque","Normal","As Premult"],"default":2},
{"id":"flip_stamps_vertically","name":"Flip Stamps Vertically","type":"checkbox","default":false},
{"id":"blur_mask","name":"Blur Mask","type":"slider","default":12,"min":0,"max":200,"sliderMax":50,"decimals":2}
]}`;

export function ec_api_version(): i32 { return 1; }
export { ec_manifest_ptr, ec_manifest_len, ec_alloc };

// A hold period in frames, from the Grain Hold popup. Field holds for half a
// frame, pulldown positions 2..6 for two.
@inline function holdTime(t: f32, mode: i32): f32 {
  if (mode == 0) return Mathf.floor(t * <f32>2.0) * <f32>0.5;
  if (mode == 1) return Mathf.floor(t);
  return Mathf.floor(t * <f32>0.5) * <f32>2.0;
}

export function ec_render(pixels: i32, width: i32, height: i32,
                          params: i32, nparams: i32,
                          time: f64, scaleF: f64): i32 {
  if (width <= 0 || height <= 0) return 0;
  const w = width, h = height, n = w * h * 4;
  const p = <usize>pixels;
  const src = bufp(0, n);
  copyN(src, p, n);

  const grainAmp = fp(params, 0);
  const grainDetails = clamp01(fp(params, 1));
  const gAR = fp(params, 2);
  const gAG = fp(params, 3);
  const gAB = fp(params, 4);
  const gDarks = clamp01(fp(params, 5));
  const gBrights = clamp01(fp(params, 6));
  const grainBlur = fp(params, 7);
  const gBR = fp(params, 8);
  const gBG = fp(params, 9);
  const gBB = fp(params, 10);
  const grainMono = fp(params, 11) >= 0.5;
  const grainHold = <i32>fp(params, 12);

  const colorCorrect = clamp01(fp(params, 13));
  const sat = fp(params, 14);
  const scaleLights = fp(params, 15);
  const offsetDarks = fp(params, 16);
  const tlR = fp(params, 17), tlG = fp(params, 17 + 1),
        tlB = fp(params, 17 + 2);
  const tdR = fp(params, 21), tdG = fp(params, 21 + 1),
        tdB = fp(params, 21 + 2);

  const stainDensity = clamp01(fp(params, 25));
  const stainsDetails = clamp01(fp(params, 26));
  const stainSize = Mathf.max(fp(params, 30), <f32>0.05);
  const stainOpacity = clamp01(fp(params, 32));
  const stainPrint = clamp01(fp(params, 28));
  const stainNegative = clamp01(fp(params, 29));
  const sc1R = fp(params, 36), sc1G = fp(params, 36 + 1),
        sc1B = fp(params, 36 + 2);
  const sc2R = fp(params, 40), sc2G = fp(params, 40 + 1),
        sc2B = fp(params, 40 + 2);

  const dustDensity = Mathf.max(fp(params, 44), <f32>0.0);
  const dustSize = Mathf.max(fp(params, 49), <f32>0.1);
  const dustOpacity = clamp01(fp(params, 51));
  const dustPrint = clamp01(fp(params, 47));
  const dustNeg = clamp01(fp(params, 48));
  const dc1R = fp(params, 55), dc1G = fp(params, 55 + 1),
        dc1B = fp(params, 55 + 2);
  const dc2R = fp(params, 59), dc2G = fp(params, 59 + 1),
        dc2B = fp(params, 59 + 2);

  const hairs = clamp01(fp(params, 63));
  const hairPersist = Mathf.max(fp(params, 65), <f32>0.1);
  const hairWiggleAmp = fp(params, 66);
  const hairWiggleFreq = fp(params, 67);
  const hairOpacity = clamp01(fp(params, 68));
  const hairSize = Mathf.max(fp(params, 69), <f32>0.05);
  const hrR = fp(params, 71), hrG = fp(params, 71 + 1),
        hrB = fp(params, 71 + 2);

  const scratches = clamp01(fp(params, 75));
  const blackScr = clamp01(fp(params, 77));
  const whiteScr = clamp01(fp(params, 78));
  const blackLen = fp(params, 79);
  const whiteLen = fp(params, 80);
  const scrWidth = Mathf.max(fp(params, 81), <f32>0.01);
  const scrTaper = clamp01(fp(params, 83));
  const scrOpacity = clamp01(fp(params, 84));
  const scrRough = clamp01(fp(params, 85));
  const scrRoughFreq = Mathf.max(fp(params, 86), <f32>1.0);
  const gaps = clamp01(fp(params, 87));
  const gapsFreq = Mathf.max(fp(params, 88), <f32>1.0);
  const scrAreaC = clamp01(fp(params, 89));
  const scrAreaW = Mathf.max(clamp01(fp(params, 90)), <f32>0.01);

  const weaveAmount = fp(params, 91);
  const weaveFreq = fp(params, 92);
  const shakeAmp = fp(params, 93);
  const shakeFreq = fp(params, 95);
  const shakeJump = clamp01(fp(params, 96));
  const shakeTimeOff = fp(params, 100);
  const shakeBlur = clamp01(fp(params, 101));
  const borderH = clamp01(fp(params, 99));

  const vigDark = clamp01(fp(params, 102));
  const vigRadius = Mathf.max(fp(params, 104), <f32>0.05);
  const vigSoft = clamp01(fp(params, 105));
  const vigRelH = Mathf.max(fp(params, 106), <f32>0.05);

  const flicker = clamp01(fp(params, 107));
  const flRandAmp = fp(params, 109);
  const flRandFreq = fp(params, 110);
  const flWaveAmp = fp(params, 111);
  const flWaveFreq = fp(params, 112);

  const defocus = Mathf.max(fp(params, 113), <f32>0.0);
  const dfRandAmp = fp(params, 115);
  const dfRandFreq = fp(params, 116);
  const dfWaveAmp = fp(params, 117);
  const dfWaveFreq = fp(params, 118);

  const seed = fp(params, 119);
  const opacity = <i32>fp(params, 120);

  const t = <f32>time;
  const gt = holdTime(t, grainHold);
  const base = <f32>Mathf.max(<f32>w, <f32>h);
  const invBase = <f32>1.0 / base;
  const sc = <f32>scaleF <= 0.0 ? <f32>1.0 : <f32>scaleF;
  // Pixel-valued controls are in composition pixels, the buffer may be scaled.
  const px = sc;

  // ---------------------------------------------------------------- transform
  // Gate weave (per-row horizontal jitter) and whole-frame shake, sampled in
  // one pass so the frame is never copied twice.
  const weavePx = weaveAmount * <f32>1.6 * px;
  const shakeRnd = hash2(Mathf.floor((t + shakeTimeOff) * shakeFreq), seed) - <f32>0.5;
  const shakeX = shakeAmp * shakeRnd * <f32>2.0 * px;
  const shakeY = shakeAmp * (hash2(seed, Mathf.floor((t + shakeTimeOff) * shakeFreq)) - <f32>0.5) * <f32>2.0 * px;
  const doTransform = Mathf.abs(weavePx) > <f32>0.01 || Mathf.abs(shakeX) > <f32>0.01
                      || Mathf.abs(shakeY) > <f32>0.01 || borderH > <f32>0.001;
  const tmp = bufp(1, n);
  if (doTransform) {
    edgeMode = 1;
    const borderPx = borderH * <f32>h * <f32>0.5;
    for (let y = 0; y < h; y++) {
      // Weave is a slow horizontal wobble whose phase advances per row.
      const wv = weavePx * Mathf.sin(<f32>y * invBase * weaveFreq * <f32>6.2831853 + t * <f32>0.7);
      const sy = <f32>y - shakeY;
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const fx = <f32>x - shakeX - wv;
        // Interframe border: black band across the top and bottom of the gate.
        if (<f32>y < borderPx || <f32>y >= <f32>h - borderPx) {
          store<f32>(tmp + o, 0.0); store<f32>(tmp + o + 4, 0.0);
          store<f32>(tmp + o + 8, 0.0); store<f32>(tmp + o + 12, 0.0);
          continue;
        }
        for (let c = 0; c < 4; c++) {
          store<f32>(tmp + o + <usize>c * 4, sampleBilinear(src, w, h, fx, sy, c, 1));
        }
      }
    }
    copyN(src, tmp, n);
  }

  // ------------------------------------------------------------ colour correct
  if (colorCorrect > 0.0) {
    const satOn = Mathf.abs(sat - <f32>1.0) > <f32>0.0001;
    const lightOn = Mathf.abs(scaleLights - <f32>1.0) > <f32>0.0001;
    const darkOn = Mathf.abs(offsetDarks) > <f32>0.0001;
    const tintOn = Mathf.abs(tlR + tlG + tlB - <f32>3.0) > <f32>0.001
                   || Mathf.abs(tdR + tdG + tdB - <f32>3.0) > <f32>0.001;
    const cc: f32 = colorCorrect;
    for (let i = 0; i < w * h; i++) {
      const o = <usize>(i * 16);
      const sa = load<f32>(src + o + 12);
      const inv: f32 = sa > <f32>0.0001 ? <f32>1.0 / sa : <f32>1.0;
      const orr = load<f32>(src + o) * inv;
      const ogg = load<f32>(src + o + 4) * inv;
      const obb = load<f32>(src + o + 8) * inv;
      let r = orr, g = ogg, b = obb;
      if (satOn) {
        const l = luma709(r, g, b);
        r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
      }
      if (darkOn) { r += offsetDarks; g += offsetDarks; b += offsetDarks; }
      if (lightOn) { r *= scaleLights; g *= scaleLights; b *= scaleLights; }
      if (tintOn) {
        // Two tint colours: the darks end gets Tint Darks, the lights end Tint
        // Lights, weighted by how dark the pixel is.
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const dk: f32 = clamp01(<f32>1.0 - mn);
        const lt: f32 = <f32>1.0 - dk;
        r *= tlR * lt + tdR * dk;
        g *= tlG * lt + tdG * dk;
        b *= tlB * lt + tdB * dk;
      }
      store<f32>(src + o, (orr + (r - orr) * cc) * sa);
      store<f32>(src + o + 4, (ogg + (g - ogg) * cc) * sa);
      store<f32>(src + o + 8, (obb + (b - obb) * cc) * sa);
    }
  }

  // ------------------------------------------------------------------- stains
  if (stainDensity > 0.0 && (stainPrint > 0.0 || stainNegative > 0.0)) {
    const f = <f32>1.0 / Mathf.max(stainSize, <f32>0.05);
    for (let y = 0; y < h; y++) {
      const py: f32 = <f32>y * invBase * f;
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const pxn: f32 = <f32>x * invBase * f;
        const v = fbm2(pxn, py, 4, seed + <f32>3.0);
        const thresh: f32 = <f32>1.0 - stainDensity;
        if (v <= thresh) continue;
        const k: f32 = (v - thresh) / Mathf.max(<f32>1.0 - thresh, <f32>0.0001);
        const a: f32 = k * stainOpacity * (stainNegative > 0.0 ? stainNegative : stainPrint);
        if (a <= 0.0) continue;
        // Two colours blended by the same field, so a stain has a gradient.
        const u = clamp01(v * <f32>2.0 - <f32>1.0);
        const tr = sc1R + (sc2R - sc1R) * u;
        const tg = sc1G + (sc2G - sc1G) * u;
        const tb = sc1B + (sc2B - sc1B) * u;
        const sa = load<f32>(src + o + 12);
        const inv: f32 = sa > <f32>0.0001 ? <f32>1.0 / sa : <f32>1.0;
        const r = load<f32>(src + o) * inv, g = load<f32>(src + o + 4) * inv,
              b = load<f32>(src + o + 8) * inv;
        store<f32>(src + o, (r + (r * tr - r) * a) * sa);
        store<f32>(src + o + 4, (g + (g * tg - g) * a) * sa);
        store<f32>(src + o + 8, (b + (b * tb - b) * a) * sa);
      }
    }
  }

  // ----------------------------------------------------------------- vignette
  if (vigDark > 0.0) {
    const cx: f32 = <f32>0.5, cy: f32 = <f32>0.5;
    const soft: f32 = <f32>0.02 + vigSoft * <f32>0.6;
    for (let y = 0; y < h; y++) {
      // Rel Height squashes the vignette ellipse so it follows the frame.
      const dy: f32 = (<f32>y / <f32>h - cy) / vigRelH;
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const dx: f32 = <f32>x / <f32>w - cx;
        const d = Mathf.sqrt(dx * dx + dy * dy) / Mathf.max(vigRadius, <f32>0.001);
        if (d <= <f32>1.0 - soft) continue;
        const k: f32 = d >= <f32>1.0 ? <f32>1.0 : (d - (<f32>1.0 - soft)) / soft;
        const gain: f32 = <f32>1.0 - vigDark * k;
        store<f32>(src + o, load<f32>(src + o) * gain);
        store<f32>(src + o + 4, load<f32>(src + o + 4) * gain);
        store<f32>(src + o + 8, load<f32>(src + o + 8) * gain);
      }
    }
  }

  // ------------------------------------------------------- damage (dust etc.)
  // Dust, hairs and scratches live in their own buffer so Defocus only touches
  // the damage, the way a defocused print loses its blemishes but not detail.
  const hasDamage = dustDensity > 0.0 || hairs > 0.0 || scratches > 0.0;
  const dam = bufp(2, n);
  fill(dam, n, 0.0);
  if (hasDamage) {
    // Dust: sparse round specks on a jittered grid.
    if (dustDensity > 0.0) {
      const per = dustDensity;
      const cell: f32 = <f32>Mathf.max(<f32>w, <f32>h) / Mathf.max(Mathf.sqrt(per * <f32>8.0), <f32>1.0);
      const nx = <i32>Mathf.max(<f32>1.0, Mathf.ceil(<f32>w / cell));
      const ny = <i32>Mathf.max(<f32>1.0, Mathf.ceil(<f32>h / cell));
      for (let j = 0; j < ny; j++) {
        for (let i2 = 0; i2 < nx; i2++) {
          const rr = hash2(<f32>i2 * <f32>1.7 + seed, <f32>j * <f32>2.3);
          const gx = (<f32>i2 + rr) * cell;
          const gy = (<f32>j + hash2(<f32>j + seed, <f32>i2)) * cell;
          const sz = dustSize * px * (<f32>0.4 + hash2(gx, gy) * <f32>1.2);
          const op = dustOpacity * (dustPrint > dustNeg ? dustPrint : dustNeg);
          drawDot(dam, w, h, gx, gy, sz, dc1R, dc1G, dc1B, op);
        }
      }
    }

    // Hairs: a wandering line whose pose is fixed for Hair Persistence frames.
    if (hairs > 0.0) {
      const slot = Mathf.floor(t / hairPersist);
      const count = <i32>Mathf.max(<f32>1.0, hairs * <f32>4.0);
      for (let k = 0; k < count; k++) {
        const hx = hash2(<f32>k * <f32>3.1 + seed, slot);
        const hy = hash2(slot, <f32>k * <f32>5.7 + seed);
        const ang = hash2(<f32>k + slot, seed) * <f32>6.2831853;
        const len = (<f32>0.2 + hash2(seed, <f32>k) * <f32>0.8) * base * hairSize;
        const wig = hairWiggleAmp * hairWiggleFreq * <f32>20.0;
        let px0 = hx * <f32>w, py0 = hy * <f32>h;
        const dxs = Mathf.cos(ang), dys = Mathf.sin(ang);
        const steps = <i32>Mathf.max(len / <f32>4.0, <f32>8.0);
        for (let s = 0; s <= steps; s++) {
          const u: f32 = <f32>s / <f32>steps;
          const wob = Mathf.sin(u * wig + t) * wig;
          drawDot(dam, w, h, px0 + dxs * len * u - dys * wob, py0 + dys * len * u + dxs * wob,
                  px * hairSize * <f32>0.6, hrR, hrG, hrB, hairOpacity);
        }
      }
    }

    // Scratches: vertical lines inside the scratch area, with random gaps and
    // a rough edge so they do not read as ruled lines.
    if (scratches > 0.0) {
      const count = <i32>Mathf.max(<f32>1.0, scratches * <f32>6.0);
      const areaHalf = scrAreaW * <f32>0.5 * <f32>w;
      for (let k = 0; k < count; k++) {
        const isBlack = hash2(<f32>k * <f32>7.7, seed) < blackScr / Mathf.max(blackScr + whiteScr, <f32>0.0001);
        const sx = scrAreaC * <f32>w + (hash2(<f32>k + seed, <f32>1.3) - <f32>0.5) * areaHalf * <f32>2.0;
        const lenN = isBlack ? blackLen : whiteLen;
        const lenPx = Mathf.min(lenN / <f32>10.0 * <f32>h, <f32>h);
        const yStart = hash2(<f32>k * <f32>2.9, seed + <f32>5.0) * (<f32>h - lenPx);
        const wide = scrWidth * px * (<f32>0.5 + hash2(seed, <f32>k) * <f32>1.5);
        const cr = isBlack ? <f32>0.0 : <f32>1.0;
        for (let y = <i32>yStart; y < <i32>(yStart + lenPx) && y < h; y++) {
          const u: f32 = (<f32>y - yStart) / Mathf.max(lenPx, <f32>1.0);
          // Taper thins both ends; roughness breaks the line up.
          const taper: f32 = scrTaper > <f32>0.0
            ? clamp01((u < <f32>0.5 ? u : <f32>1.0 - u) * <f32>2.0 / Mathf.max(scrTaper, <f32>0.001))
            : <f32>1.0;
          if (taper <= 0.0) continue;
          const rough = <f32>1.0 - scrRough * fbm2(u * scrRoughFreq, <f32>k, 2, seed);
          const brk = fbm2(<f32>0.37 * <f32>k, u * gapsFreq, 2, seed + <f32>9.0);
          if (brk < gaps) continue;
          const a: f32 = scrOpacity * taper * rough * clamp01((brk - gaps) / Mathf.max(<f32>1.0 - gaps, <f32>0.001));
          if (a <= 0.001) continue;
          const x0 = sx + (fbm2(u * <f32>6.0, <f32>k, 2, seed) - <f32>0.5) * wide * <f32>2.0;
          const half = wide * <f32>0.5;
          for (let x = <i32>(x0 - half); x <= <i32>(x0 + half); x++) {
            if (x < 0 || x >= w) continue;
            const o = <usize>((y * w + x) * 16);
            store<f32>(dam + o, cr);
            store<f32>(dam + o + 4, cr);
            store<f32>(dam + o + 8, cr);
            store<f32>(dam + o + 12, a);
          }
        }
      }
    }

    // Defocus the damage: random and wave components modulate the radius.
    const dfr = dfRandAmp * (hash2(Mathf.floor(t * dfRandFreq), seed) - <f32>0.5);
    const dfw = dfWaveAmp * Mathf.sin(t * dfWaveFreq);
    const rad = Mathf.max(defocus * px * (<f32>1.0 + dfr + dfw), <f32>0.0);
    if (rad >= <f32>0.5) {
      const scratch2 = bufp(3, n);
      blurChan(dam, scratch2, w, h, rad, 0, 2);
    }

    // Composite the damage over the frame.
    for (let i = 0; i < w * h; i++) {
      const o = <usize>(i * 16);
      const da = load<f32>(dam + o + 12);
      if (da <= <f32>0.0) continue;
      const dc = load<f32>(dam + o);
      const sa = load<f32>(src + o + 12);
      // Damage replaces the pixel where it is opaque (a scratch is a scratch).
      store<f32>(src + o, dc * da + load<f32>(src + o) * (<f32>1.0 - da));
      store<f32>(src + o + 4, dc * da + load<f32>(src + o + 4) * (<f32>1.0 - da));
      store<f32>(src + o + 8, dc * da + load<f32>(src + o + 8) * (<f32>1.0 - da));
      store<f32>(src + o + 12, sa + (da - sa * da));
    }
  }

  // -------------------------------------------------------------------- grain
  if (grainAmp > 0.0) {
    const gain: f32 = grainAmp * <f32>0.25;
    const f: f32 = <f32>0.5 + grainDetails * <f32>3.0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = <usize>((y * w + x) * 16);
        const nz = fbm2(<f32>x / base * base * f, <f32>y / base * base * f, 2, gt + seed)
                 - <f32>0.5;
        const r = load<f32>(src + o), g = load<f32>(src + o + 4), b = load<f32>(src + o + 8);
        const sa = load<f32>(src + o + 12);
        // Grain is weighted toward the darks or the brights as the luma moves.
        const l = luma709(r, g, b);
        const wgt: f32 = gDarks + (gBrights - gDarks) * l;
        // Mono grain is one field for all three channels; colour grain uses a
        // separate field per channel so the specks are not aligned.
        const dr = grainMono ? nz : (hash2(<f32>x + gt, <f32>y) - <f32>0.5);
        const dg = grainMono ? nz : (hash2(<f32>x, <f32>y + gt) - <f32>0.5);
        const db = grainMono ? nz : (hash2(<f32>x + gt, <f32>y + gt) - <f32>0.5);
        store<f32>(src + o, clampf(r + dr * gain * gAR * wgt, <f32>0.0, <f32>8.0));
        store<f32>(src + o + 4, clampf(g + dg * gain * gAG * wgt, <f32>0.0, <f32>8.0));
        store<f32>(src + o + 8, clampf(b + db * gain * gAB * wgt, <f32>0.0, <f32>8.0));
        store<f32>(src + o + 12, sa);
      }
    }
  }

  // ------------------------------------------------------------------ flicker
  const flRand = (hash2(Mathf.floor(t * flRandFreq), seed + <f32>1.0) - <f32>0.5)
                 * flRandAmp * flicker;
  const flWave = Mathf.sin(t * flWaveFreq * <f32>6.2831853) * flWaveAmp * flicker;
  const flGain: f32 = clampf(<f32>1.0 + flRand + flWave, <f32>0.0, <f32>4.0);
  if (Mathf.abs(flGain - <f32>1.0) > <f32>0.0001) {
    for (let i = 0; i < w * h; i++) {
      const o = <usize>(i * 16);
      store<f32>(src + o, load<f32>(src + o) * flGain);
      store<f32>(src + o + 4, load<f32>(src + o + 4) * flGain);
      store<f32>(src + o + 8, load<f32>(src + o + 8) * flGain);
    }
  }

  // -------------------------------------------------------------------- write
  if (opacity == 0) {
    for (let i = 0; i < w * h; i++) {
      const o = <usize>(i * 16);
      store<f32>(src + o + 12, <f32>1.0);
    }
  }
  copyN(p, src, n);
  return 0;
}

// A soft round speck: `r` pixels of radius, feathered at the edge.
@inline function drawDot(buf: usize, w: i32, h: i32, cx: f32, cy: f32, r: f32,
                         cr: f32, cg: f32, cb: f32, a: f32): void {
  const rr = r < <f32>0.5 ? <f32>0.5 : r;
  const x0 = <i32>Mathf.floor(cx - rr), x1 = <i32>Mathf.ceil(cx + rr);
  const y0 = <i32>Mathf.floor(cy - rr), y1 = <i32>Mathf.ceil(cy + rr);
  for (let y = y0; y <= y1; y++) {
    if (y < 0 || y >= h) continue;
    for (let x = x0; x <= x1; x++) {
      if (x < 0 || x >= w) continue;
      const dx = <f32>x - cx, dy = <f32>y - cy;
      const d = Mathf.sqrt(dx * dx + dy * dy) / rr;
      if (d >= <f32>1.0) continue;
      const k: f32 = a * (<f32>1.0 - d * d);
      const o = <usize>((y * w + x) * 16);
      const old = load<f32>(buf + o + 12);
      if (k <= old) continue;
      store<f32>(buf + o, cr);
      store<f32>(buf + o + 4, cg);
      store<f32>(buf + o + 8, cb);
      store<f32>(buf + o + 12, k);
    }
  }
}

ec_set_manifest(MANIFEST);
