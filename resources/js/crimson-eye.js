/**
 * Crimson Eye — ekranın rastgele yerlerinde belirip fareyi izleyen ASCII kızıl göz.
 * crimson_eye.py'nin (numpy + OpenCV) tarayıcıya taşınmış hâli: sahne her karede
 * hücre hücre hesaplanır, her hücreye parlaklığına göre bir karakter basılır.
 *
 * - Masaüstünde ve fareli cihazlarda çalışır; dokunmatikte ve "hareketi azalt"
 *   ayarında hiç başlamaz.
 * - 20-35 sn görünür, söner, birkaç saniye sonra başka bir yerde yeniden açılır.
 * - Tıklamaları engellemez; imleç yaklaşınca kırpar ve × düğmesi çıkar.
 *   × yalnızca o oturum için kapatır, sonraki ziyarette göz geri gelir.
 */

const COLS = 66, ROWS = 31;          // karakter ızgarası
const CW = 5, CH = 9;                // sahne biriminde hücre boyutu
const W = COLS * CW, H = ROWS * CH;  // 330 x 279
const AX = W / H;                    // normalize x aralığı: ±AX
const DISPLAY_W = 270;               // ekranda CSS px genişliği
const FPS = 30;
const RAMP = ' .:;+*x%&$#@';         // karanlıktan aydınlığa
const DRIP = '|';
const EYE_A = 1.02;                  // gözün yarı genişliği (yarı yükseklik = 1)
const IRIS_R = 0.40;
const UNIT = 224;                    // orijinalde normalize 1 birim = 224 yarı-çözünürlük px
const VSX = 4, VSY = 6;              // damar tuvalinde hücre başına örnek
const VEIN_GAIN = 2.4 * 1.3;         // hücreler orijinalden iri, damarlar sönük kalmasın
const HL = 1.5;                      // parlama noktaları tek hücreden küçük kalmasın
const SESSION_KEY = 'ba-crimson-eye-closed';
const LEGACY_KEY = 'ba-crimson-eye-off';  // eski sürüm kalıcı kapatıyordu, temizlenir
const VISIBLE_MS = [20000, 35000];
const HIDDEN_MS = [3000, 8000];
const FADE_MS = 800;

const RED = [0.90, 0.04, 0.05];
const VRED = [1.0, 0.03, 0.06];

// ------------------------------------------------------------- yardımcılar
function mulberry32(a) {
    return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makeRng(seed) {
    const r = mulberry32(seed);
    return {
        random: r,
        uniform: (a, b) => a + (b - a) * r(),
        integer: (a, b) => a + Math.floor(r() * (b - a)), // b hariç
        normal: (mu, sd) => {
            const u = 1 - r(), v = r();
            return mu + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
        },
    };
}

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

function smooth(x, a, b) {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
}

/** gw x gh rastgele ızgarayı COLS x ROWS'a kübik büyütür (cv2.INTER_CUBIC gibi). */
function cubicNoise(rng, gw, gh) {
    const g = Array.from({ length: gh }, () => Array.from({ length: gw }, rng.random));
    const at = (y, x) => g[clamp(y, 0, gh - 1)][clamp(x, 0, gw - 1)];
    const k = (x) => {
        const a = -0.75, t = Math.abs(x);
        if (t <= 1) return (a + 2) * t ** 3 - (a + 3) * t ** 2 + 1;
        if (t < 2) return a * t ** 3 - 5 * a * t ** 2 + 8 * a * t - 4 * a;
        return 0;
    };
    const out = new Float32Array(COLS * ROWS);
    for (let r = 0; r < ROWS; r++) {
        const sy = (r + 0.5) * gh / ROWS - 0.5, y0 = Math.floor(sy);
        for (let c = 0; c < COLS; c++) {
            const sx = (c + 0.5) * gw / COLS - 0.5, x0 = Math.floor(sx);
            let v = 0;
            for (let m = -1; m <= 2; m++) {
                const wy = k(sy - (y0 + m));
                for (let n = -1; n <= 2; n++) v += at(y0 + m, x0 + n) * wy * k(sx - (x0 + n));
            }
            out[r * COLS + c] = v;
        }
    }
    return out;
}

/** Göz kenarından irise doğru dallanan damar parçaları (normalize koordinatta). */
function growVeins(rng) {
    const segs = [];
    for (let i = 0; i < 46; i++) {
        const ang = rng.uniform(0, 2 * Math.PI);
        const x = Math.cos(ang) * EYE_A * 1.30;   // göz kayınca boşluk kalmasın diye dışarıdan
        const y = Math.sin(ang) * 0.62;
        const hd = ang + Math.PI + rng.normal(0, 0.35);
        const w = rng.uniform(2.2, 4.5);
        const tb = rng.uniform(0.8, 5.5);
        const stop = rng.uniform(0.95, 1.45) * IRIS_R;
        const stack = [[x, y, hd, w, rng.integer(34, 72), tb]];
        while (stack.length) {
            let [x, y, hd, w, life, tb] = stack.pop();
            while (life > 0 && w > 0.6) {
                hd += rng.normal(0, 0.22);
                const nx = x + Math.cos(hd) * 4 / UNIT, ny = y + Math.sin(hd) * 4 / UNIT;
                if (Math.hypot(nx, ny) < stop) break;          // irisin altında dur
                const th = Math.max(1, Math.round(w / 2));
                segs.push({ x0: x, y0: y, x1: nx, y1: ny, v: Math.min(1, w / 3.5), lw: (th + 1.5) / UNIT, tb });
                x = nx; y = ny; w *= 0.95; life -= 1; tb += 0.025;
                if (rng.random() < 0.06) {
                    const side = (rng.random() < 0.5 ? -1 : 1) * rng.uniform(0.4, 0.9);
                    stack.push([x, y, hd + side, w * 0.7, Math.floor(life * 0.6), tb]);
                }
            }
        }
    }
    return segs.sort((a, b) => a.tb - b.tb);
}

function canvas(w, h, opts) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return [c, c.getContext('2d', opts)];
}

// ------------------------------------------------------------------- göz
class CrimsonEye {
    constructor(target, seed = 7) {
        const rng = makeRng(seed);
        this.N = COLS * ROWS;
        this.X = new Float32Array(this.N);
        this.Y = new Float32Array(this.N);
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < COLS; c++) {
                const i = r * COLS + c;
                this.X[i] = ((c + 0.5) * CW - W / 2) / (H / 2);
                this.Y[i] = ((r + 0.5) * CH - H / 2) / (H / 2);
            }
        }
        const a = cubicNoise(rng, 9, 5), b = cubicNoise(rng, 24, 12);
        this.nLo = a.map((v, i) => clamp(0.6 * v + 0.4 * b[i], 0, 1));
        this.nHi = Float32Array.from({ length: this.N }, rng.random);

        const f = Array.from({ length: 96 }, rng.random);
        this.fiber = f.map((v, i) => (v + f[(i + 95) % 96]) / 2);

        // hücrelerin doğum anı: göz merkezden dışa doğru belirir
        this.tRev = new Float32Array(this.N);
        for (let i = 0; i < this.N; i++) {
            const dist = Math.hypot(this.X[i], this.Y[i] * 1.4);
            this.tRev[i] = 0.5 + 3.8 * (0.65 * clamp(dist / 1.3, 0, 1) + 0.35 * this.nHi[i]);
        }

        this.segs = growVeins(rng);
        this.segIdx = 0;
        const VW = COLS * VSX, VH = ROWS * VSY;
        this.vsx = VW / (2 * AX); this.vsy = VH / 2;
        [this.veinC, this.veinX] = canvas(VW, VH);
        this.veinX.setTransform(this.vsx, 0, 0, this.vsy, AX * this.vsx, this.vsy);
        this.veinX.lineCap = 'round';
        this.veinX.globalCompositeOperation = 'lighten';   // üst üste binince en parlak kalsın
        [, this.sampX] = canvas(VW, VH, { willReadFrequently: true });
        this.vein = new Float32Array(this.N);
        this.veinKey = '';

        // kan damlaları: [x, başlangıç, hız, en fazla uzunluk]
        this.drips = [[-0.13, 4.2, 0.16, 0.44], [-0.08, 5.1, 0.10, 0.26], [0.03, 6.6, 0.07, 0.15]];

        this.rgb = new Float32Array(this.N * 3);
        this.over = new Uint8Array(this.N);
        this.jitter = new Float32Array(this.N);
        this.jitterFrame = -1;
        this.glitch = null;
        this.glitchFrame = -1;

        // tuvaller
        this.canvas = target;
        this.ctx = target.getContext('2d');
        this.resize();
    }

    /** Yeni belirişte damarlar baştan büyüsün. */
    reset() {
        this.segIdx = 0;
        this.veinKey = '';
        this.veinX.save();
        this.veinX.setTransform(1, 0, 0, 1, 0, 0);
        this.veinX.clearRect(0, 0, this.veinC.width, this.veinC.height);
        this.veinX.restore();
    }

    resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const s = (DISPLAY_W / W) * dpr;
        const cw = Math.round(W * s), ch = Math.round(H * s);
        this.canvas.width = cw; this.canvas.height = ch;
        this.canvas.style.width = DISPLAY_W + 'px';
        this.canvas.style.height = Math.round(DISPLAY_W * H / W) + 'px';
        this.scale = s;
        [this.glyphC, this.glyphX] = canvas(cw, ch);
        this.glyphX.setTransform(s, 0, 0, s, 0, 0);
        this.glyphX.font = `bold ${CH * 0.875}px Consolas, "Cascadia Mono", Menlo, "Courier New", monospace`;
        this.glyphX.textAlign = 'center';
        this.glyphX.textBaseline = 'middle';
        [this.bloomC, this.bloomX] = canvas(Math.ceil(cw / 4), Math.ceil(ch / 4));
        this.hasFilter = typeof this.bloomX.filter === 'string';
    }

    /** Damarları (bakışla kaydırılmış) hücre başına ortalama yoğunluğa indirir. */
    sampleVeins(t, gx, gy) {
        let born = false;
        const vx = this.veinX;
        while (this.segIdx < this.segs.length && this.segs[this.segIdx].tb < t) {
            const s = this.segs[this.segIdx++];
            const g = Math.round(s.v * 255);
            vx.strokeStyle = `rgb(${g},${g},${g})`;
            vx.lineWidth = s.lw;
            vx.beginPath(); vx.moveTo(s.x0, s.y0); vx.lineTo(s.x1, s.y1); vx.stroke();
            born = true;
        }
        const ox = Math.round(gx * this.vsx * 2) / 2, oy = Math.round(gy * this.vsy * 2) / 2;
        const key = ox + ',' + oy;
        if (!born && key === this.veinKey) return;
        this.veinKey = key;

        const sx = this.sampX, VW = COLS * VSX;
        sx.clearRect(0, 0, VW, ROWS * VSY);
        sx.drawImage(this.veinC, ox, oy);
        const d = sx.getImageData(0, 0, VW, ROWS * VSY).data;
        const inv = 1 / (VSX * VSY * 255);
        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < COLS; c++) {
                let sum = 0;
                for (let yy = 0; yy < VSY; yy++) {
                    let p = ((r * VSY + yy) * VW + c * VSX) * 4;
                    for (let xx = 0; xx < VSX; xx++, p += 4) sum += d[p];
                }
                const v = clamp(sum * inv * VEIN_GAIN, 0, 1);
                this.vein[r * COLS + c] = smooth(v, 0.22, 0.60);
            }
        }
    }

    scene(t, gx, gy, blink) {
        this.sampleVeins(t, gx, gy);
        const { X, Y, nLo, tRev, fiber, vein, rgb } = this;
        const rp = 0.125 + 0.018 * Math.sin(t * 2.3) + 0.05 * Math.exp(-(((t - 4.6) / 0.5) ** 2));
        const washT = smooth(t, 3.5, 9.0);

        for (let i = 0; i < this.N; i++) {
            const x = X[i], y = Y[i];
            // ---- göz kapakları
            const u = clamp(x / EYE_A, -1, 1), k = 1 - u * u;
            let yu = -0.46 * k ** 0.75 + 0.05 * u;
            let yl = 0.36 * k ** 0.9 + 0.05 * u;
            const closed = 0.6 * yl;
            yu += (closed - yu) * blink;
            yl += (closed - yl) * blink;
            const outside = Math.abs(x) >= EYE_A;
            const d = outside ? -1 : Math.min(y - yu, yl - y);
            const inside = smooth(d, 0, 0.035);

            // ---- arka plan / deri
            let lum = 0.07 + 0.11 * nLo[i];
            if (d < 0) lum += 0.20 * Math.exp(d / 0.13);                     // göz çevresi ışıltısı
            lum *= 1 - 0.85 * smooth(d, -0.055, -0.005);                      // kirpik çizgisi
            if (!outside) lum *= 1 - 0.5 * Math.exp(-(((y - (yu - 0.24)) / 0.05) ** 2)); // kapak kıvrımı
            lum *= 1 - 0.45 * smooth(Math.hypot(x / 1.25, y), 0.75, 1.25);    // vinyet
            let r = lum, g = lum * 0.26, b = lum * 0.20;

            if (inside > 0) {
                // ---- göz akı
                const ua = Math.min(Math.abs(x) / EYE_A, 1);
                const sl = clamp(0.97 - 0.50 * ua ** 2.2 - 0.30 * Math.exp(-Math.max(d, 0) / 0.05)
                    - 0.28 * Math.exp(-Math.max(y - yu, 0) / 0.10), 0.05, 1);
                const corner = 1 - 0.45 * ua ** 3;                            // köşeler kızarık
                let sr = sl, sg = sl * 0.94 * corner, sb = sl * 0.90 * corner;
                const vn = vein[i], vm = Math.max(sl, 0.8);
                sr += (VRED[0] * vm - sr) * vn; sg += (VRED[1] * vm - sg) * vn; sb += (VRED[2] * vm - sb) * vn;
                const wash = washT * Math.exp(-(((x - gx + 0.08) / 0.34) ** 2)) * smooth(y - gy, 0.02, 0.26);
                const wa = clamp(wash * (0.35 + 0.45 * nLo[i]), 0, 1);       // kan lekesi küreyle kayar
                sr += (RED[0] * 0.9 - sr) * wa; sg += (RED[1] * 0.9 - sg) * wa; sb += (RED[2] * 0.9 - sb) * wa;

                // ---- iris + göz bebeği
                const dx = x - gx, dy = y - gy, rr = Math.hypot(dx, dy);
                const im = smooth(IRIS_R - rr, 0, 0.03);
                let er = sr, eg = sg, eb = sb;
                if (im > 0) {
                    const ang = Math.atan2(dy, dx);
                    const fib = fiber[Math.floor((ang + Math.PI) / (2 * Math.PI) * 96) % 96];
                    const rn = rr / IRIS_R;
                    let il = (0.40 + 0.60 * Math.exp(-(((rn - 0.62) / 0.26) ** 2))) * (0.50 + 0.50 * fib);
                    il *= 1 - 0.75 * smooth(rn, 0.84, 1.0);                   // koyu limbus halkası
                    il *= 1 + 0.40 * clamp(-dx / IRIS_R, -1, 1);              // ışık soldan
                    il = clamp(il, 0, 1);
                    const pupil = 1 - smooth(rp + 0.02 - rr, 0, 0.03);
                    const hl = Math.exp(-(((dx + 0.15) / (0.045 * HL)) ** 2 + ((dy + 0.16) / (0.045 * HL)) ** 2))
                        + 0.5 * Math.exp(-(((dx - 0.11) / (0.03 * HL)) ** 2 + ((dy - 0.12) / (0.03 * HL)) ** 2));
                    const ir = il * (0.80 + il * 0.20) * pupil + hl;
                    const ig = il * (0.02 + il * 0.22) * pupil + hl;
                    const ib = il * (0.04 + il * 0.10) * pupil + hl;
                    er = sr * (1 - im) + ir * im; eg = sg * (1 - im) + ig * im; eb = sb * (1 - im) + ib * im;
                }
                r = r * (1 - inside) + er * inside;
                g = g * (1 - inside) + eg * inside;
                b = b * (1 - inside) + eb * inside;
            }

            // ---- belirme + doğum parlaması
            const rev = smooth(t - tRev[i], 0, 0.5);
            const flash = Math.exp(-(((t - tRev[i]) / 0.12) ** 2));
            rgb[i * 3] = clamp(r * rev + flash * 0.55, 0, 1);
            rgb[i * 3 + 1] = clamp(g * rev + flash * 0.20, 0, 1);
            rgb[i * 3 + 2] = clamp(b * rev + flash * 0.16, 0, 1);
        }

        // ---- kan damlaları ('|' karakteri)
        this.over.fill(0);
        for (const [xd, t0, sp, mx] of this.drips) {
            if (t <= t0) continue;
            const c = Math.floor((xd * (H / 2) + W / 2) / CW);
            const k = 1 - (xd / EYE_A) ** 2;
            const y0 = 0.36 * k ** 0.9 + 0.05 * xd / EYE_A;
            const ln = Math.min(mx, (t - t0) * sp);
            const r0 = Math.floor((y0 * (H / 2) + H / 2) / CH) + 1;
            const r1 = Math.floor(((y0 + ln) * (H / 2) + H / 2) / CH) + 1;
            for (let rr = r0; rr <= Math.min(r1, ROWS - 1); rr++) {
                const i = rr * COLS + c;
                const a = rr === r1 ? 1 : 0.55 + 0.25 * this.nHi[i];
                const add = rr === r1 ? 0.25 : 0;
                rgb[i * 3] = clamp(RED[0] * a + add, 0, 1);
                rgb[i * 3 + 1] = clamp(RED[1] * a + add, 0, 1);
                rgb[i * 3 + 2] = clamp(RED[2] * a + add, 0, 1);
                this.over[i] = 1;
            }
        }
    }

    render(t, gx, gy, blink) {
        this.scene(t, gx, gy, blink);
        const frame = Math.floor(t * FPS);

        // titreşim 15 Hz, glitch kararı 10 Hz
        if (frame >> 1 !== this.jitterFrame) {
            this.jitterFrame = frame >> 1;
            for (let i = 0; i < this.N; i++) this.jitter[i] = Math.random();
        }
        const gf = Math.floor(frame / 3);
        if (gf !== this.glitchFrame) {
            this.glitchFrame = gf;
            this.glitch = t > 1 && Math.random() < 0.10
                ? { r0: Math.floor(Math.random() * (ROWS - 4)), n: 1 + Math.floor(Math.random() * 3), shift: Math.floor(Math.random() * 9) - 4 }
                : null;
        }
        const ka = this.glitch ? 2 : 0.6;   // kromatik sapma (sahne px)

        const gx2 = this.glyphX, n = RAMP.length;
        gx2.globalCompositeOperation = 'source-over';
        gx2.clearRect(0, 0, W, H);
        gx2.globalCompositeOperation = 'lighter';
        const { rgb, nHi, jitter, over } = this;
        for (let r = 0, i = 0; r < ROWS; r++) {
            const cy = (r + 0.5) * CH;
            for (let c = 0; c < COLS; c++, i++) {
                const R = rgb[i * 3], G = rgb[i * 3 + 1], B = rgb[i * 3 + 2];
                const lum = Math.max(R, G, B);
                let ch;
                if (over[i]) ch = DRIP;
                else {
                    if (lum < 0.02) continue;
                    const jit = lum * (1 + 0.22 * (jitter[i] - 0.5));
                    const idx = clamp(Math.round(jit ** 0.8 * (n - 1) + (nHi[i] - 0.5) * 1.2), 0, n - 1);
                    if (idx === 0) continue;
                    ch = RAMP[idx];
                }
                const m = (0.40 + 0.60 * lum) / Math.max(lum, 1e-4) * 255;
                const cx = (c + 0.5) * CW;
                // kırmızı sağa, camgöbeği sola
                gx2.fillStyle = `rgb(${(R * m) | 0},0,0)`;
                gx2.fillText(ch, cx + ka, cy);
                gx2.fillStyle = `rgb(0,${(G * m) | 0},${(B * m) | 0})`;
                gx2.fillText(ch, cx - ka, cy);
            }
        }

        // birleştir: glyph katmanı + glitch şeridi + ışıma
        const ctx = this.ctx, cw = this.canvas.width, chh = this.canvas.height, s = this.scale;
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, cw, chh);
        ctx.drawImage(this.glyphC, 0, 0);
        if (this.glitch) {
            const y0 = Math.round(this.glitch.r0 * CH * s), h = Math.round(this.glitch.n * CH * s);
            ctx.clearRect(0, y0, cw, h);
            ctx.drawImage(this.glyphC, 0, y0, cw, h, Math.round(this.glitch.shift * CW * s), y0, cw, h);
        }
        const bx = this.bloomX, bw = this.bloomC.width, bh = this.bloomC.height;
        bx.clearRect(0, 0, bw, bh);
        if (this.hasFilter) bx.filter = 'blur(1.8px)';
        bx.drawImage(this.canvas, 0, 0, bw, bh);
        if (this.hasFilter) bx.filter = 'none';
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.45;
        ctx.drawImage(this.bloomC, 0, 0, cw, chh);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
    }
}

// ----------------------------------------------------------------- widget
function injectStyles() {
    const css = `
#crimson-eye-wrap{position:fixed;left:0;top:0;z-index:40;line-height:0;pointer-events:none;
  opacity:0;transition:opacity ${FADE_MS}ms ease}
#crimson-eye-wrap.is-on{opacity:1}
#crimson-eye{display:block;pointer-events:none;
  -webkit-mask-image:radial-gradient(ellipse 50% 50% at 50% 50%,#000 62%,transparent 100%);
          mask-image:radial-gradient(ellipse 50% 50% at 50% 50%,#000 62%,transparent 100%);
  background:radial-gradient(ellipse 50% 50% at 50% 50%,rgba(0,0,0,.7) 40%,transparent 100%)}
#crimson-eye-close{position:absolute;right:26px;top:26px;
  width:22px;height:22px;border-radius:9999px;border:1px solid rgba(255,255,255,.12);
  background:rgba(23,23,23,.85);color:#a3a3a3;font:14px/20px Inter,sans-serif;text-align:center;
  cursor:pointer;opacity:0;pointer-events:none;transition:opacity .2s ease}
#crimson-eye-wrap.is-on.is-near #crimson-eye-close{opacity:1;pointer-events:auto}
#crimson-eye-close:hover{color:#fff;background:#c026d3}`;
    const el = document.createElement('style');
    el.textContent = css;
    document.head.appendChild(el);
}

const between = ([a, b]) => a + Math.random() * (b - a);

export function initCrimsonEye() {
    if (!window.matchMedia('(hover: hover) and (pointer: fine) and (min-width: 768px)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    try {
        localStorage.removeItem(LEGACY_KEY);
        if (sessionStorage.getItem(SESSION_KEY) === '1') return;
    } catch { /* gizli sekme */ }

    injectStyles();
    const wrap = document.createElement('div');
    wrap.id = 'crimson-eye-wrap';
    wrap.setAttribute('aria-hidden', 'true');
    const cv = document.createElement('canvas');
    cv.id = 'crimson-eye';
    const close = document.createElement('button');
    close.id = 'crimson-eye-close';
    close.type = 'button';
    close.tabIndex = -1;
    close.title = 'Gözü kapat';
    close.textContent = '×';
    wrap.append(cv, close);
    document.body.appendChild(wrap);

    const eye = new CrimsonEye(cv);
    const st = {
        gx: 0, gy: 0, mx: null, my: null, lastMove: -1e9, blinkAt: -1e9,
        raf: 0, last: 0, start: performance.now(), visible: false, timer: 0, x: null, y: null,
    };
    const now = () => (performance.now() - st.start) / 1000;
    const size = () => ({ w: DISPLAY_W, h: Math.round(DISPLAY_W * H / W) });

    /** İmleçten ve bir önceki yerden uzak, ekran içinde rastgele bir nokta seçer. */
    function pickSpot() {
        const { w, h } = size(), m = 16;
        const maxX = Math.max(m, window.innerWidth - w - m), maxY = Math.max(m, window.innerHeight - h - m);
        let best = null, bestScore = -1;
        for (let i = 0; i < 12; i++) {
            const x = m + Math.random() * (maxX - m), y = m + Math.random() * (maxY - m);
            const cx = x + w / 2, cy = y + h / 2;
            const dMouse = st.mx === null ? 1e4 : Math.hypot(cx - st.mx, cy - st.my);
            const dPrev = st.x === null ? 1e4 : Math.hypot(x - st.x, y - st.y);
            const score = Math.min(dMouse, 320) + Math.min(dPrev, 260);
            if (score > bestScore) { best = { x, y }; bestScore = score; }
            if (dMouse >= 320 && dPrev >= 260) break;
        }
        return best;
    }

    function appear() {
        const { x, y } = pickSpot();
        st.x = x; st.y = y;
        wrap.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        eye.reset();
        st.start = performance.now();
        st.blinkAt = -1e9;
        st.visible = true;
        requestAnimationFrame(() => wrap.classList.add('is-on'));
        st.timer = setTimeout(vanish, between(VISIBLE_MS));
    }

    function vanish() {
        wrap.classList.remove('is-on', 'is-near');
        st.timer = setTimeout(() => {
            st.visible = false;
            st.timer = setTimeout(appear, between(HIDDEN_MS));
        }, FADE_MS);
    }

    /** İmleç göze yaklaşınca kırp ve × düğmesini göster. */
    function checkNear() {
        if (!st.visible || st.mx === null) return;
        const { w, h } = size();
        const dx = (st.mx - (st.x + w / 2)) / (w * 0.40), dy = (st.my - (st.y + h / 2)) / (h * 0.40);
        const wasNear = wrap.classList.contains('is-near');
        const inBox = st.mx >= st.x && st.mx <= st.x + w && st.my >= st.y && st.my <= st.y + h;
        const near = dx * dx + dy * dy < 1 || (wasNear && inBox);   // × köşede, ona giderken kaybolmasın
        if (near && !wasNear && now() - st.blinkAt > 1.2) st.blinkAt = now();
        wrap.classList.toggle('is-near', near);
    }

    const onMove = (e) => {
        st.mx = e.clientX; st.my = e.clientY;
        st.lastMove = performance.now();
        checkNear();
    };
    const onLeave = () => { st.lastMove = -1e9; };
    const onResize = () => {
        eye.resize();
        if (st.x === null) return;
        const { w, h } = size();
        st.x = clamp(st.x, 16, Math.max(16, window.innerWidth - w - 16));
        st.y = clamp(st.y, 16, Math.max(16, window.innerHeight - h - 16));
        wrap.style.transform = `translate(${Math.round(st.x)}px, ${Math.round(st.y)}px)`;
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onLeave);
    window.addEventListener('resize', onResize);
    close.addEventListener('click', () => {
        clearTimeout(st.timer);
        cancelAnimationFrame(st.raf);
        window.removeEventListener('pointermove', onMove);
        document.documentElement.removeEventListener('mouseleave', onLeave);
        window.removeEventListener('resize', onResize);
        try { sessionStorage.setItem(SESSION_KEY, '1'); } catch { /* yok say */ }
        wrap.classList.remove('is-on', 'is-near');
        setTimeout(() => wrap.remove(), FADE_MS);
    });

    const tick = (ms) => {
        st.raf = requestAnimationFrame(tick);
        if (!st.visible || ms - st.last < 1000 / FPS - 2) return;
        st.last = ms;
        const t = now();

        // hedef bakış: fare varsa ona, yoksa yavaş süzülme
        let tx, ty;
        if (st.mx !== null && performance.now() - st.lastMove < 5000) {
            const { w, h } = size();
            const dx = st.mx - (st.x + w / 2), dy = st.my - (st.y + h / 2);
            tx = 0.50 * Math.tanh(dx / (w * 1.4));
            ty = 0.15 * Math.tanh(dy / (h * 1.2));
        } else {
            tx = 0.06 * Math.sin(t * 0.7) + 0.03 * Math.sin(t * 1.9 + 1.0);
            ty = 0.02 * Math.sin(t * 1.1);
        }
        st.gx += (tx - st.gx) * 0.25;   // yumuşak geçiş
        st.gy += (ty - st.gy) * 0.25;

        // göz kırpma: 7.5 sn'den sonra 6.3 sn'de bir, ayrıca imleç yaklaşınca
        const tb = t > 7 ? (t - 7.5) % 6.3 : 99;
        const tc = t - st.blinkAt;
        const blink = Math.max(Math.exp(-(((tb - 0.15) / 0.09) ** 2)), Math.exp(-(((tc - 0.15) / 0.09) ** 2)));

        eye.render(t, st.gx, st.gy, blink);
    };
    st.raf = requestAnimationFrame(tick);
    st.timer = setTimeout(appear, between([1500, 4000]));
}
