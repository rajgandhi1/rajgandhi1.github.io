import {
    AdditiveBlending, BufferAttribute, BufferGeometry, Color, Group, LineBasicMaterial, LineSegments, LinearFilter, Mesh, PerspectiveCamera, PlaneGeometry, Points, SRGBColorSpace,
    Scene, ShaderMaterial, TextureLoader, Vector2, WebGLRenderer,
} from './vendor/three.min.js';

const END = 3.2;             // scroll units. Keep in step with .live .hero height in hero.css
const FRAMES = 12;           // rendered poses per hand, from resting to reaching
const CAM = 10, FOV = 40;
const ART = 2916 / 1791;     // painting width / height
const HORIZON = 0.324;       // how far down the painting the horizon sits
const BACKDROP = -40;        // where the painting hangs during the flight
const FLIGHT = 15;           // how far the camera travels into the painting
// Picture area of each hand render, in hand units. The fingertip sits TIP in from the inner edge
const HAND_W = 4.2, TIP = 0.25;
const HANDS = [
    { name: 'human', side: -1, h: 3.4, y: -0.75 },
    { name: 'robot', side: 1, h: 2.2, y: 0.2 },
];

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ramp = (t, a, b) => { const x = clamp((t - a) / (b - a)); return x * x * (3 - 2 * x); };
const mix = (a, b, k) => a + (b - a) * k;
const file = name => new URL(name, import.meta.url).href;

const stage = document.getElementById('stage');
const hero = document.getElementById('hero');
const captions = [...document.querySelectorAll('.caption')].map(el => ({ el, a: +el.dataset.in, b: +el.dataset.out }));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const STILLS = [0, 0.95, END];

// Brush dabs and hairline cracks, so renders and painting share one surface
const SURFACE = `
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
    }
    float cracks(vec2 p) {
        p += 0.35 * vec2(noise(p * 2.3), noise(p * 2.3 + 9.0));
        vec2 i = floor(p), f = fract(p); float a = 9.0, b = 9.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(x, y), q = i + g;
            float d = length(g + vec2(hash(q), hash(q + 17.0)) - f);
            if (d < a) { b = a; a = d; } else b = min(b, d);
        }
        return 1.0 - smoothstep(0.0, 0.035, b - a);
    }
    vec3 aged(vec3 c, vec2 p) {
        float dab = noise(p * vec2(26.0, 60.0)) - 0.5;
        c *= 1.0 + dab * 0.13;
        return c * (1.0 - 0.07 * cracks(p * 3.2) * smoothstep(0.35, 0.75, noise(p * 0.9 + 4.0)));
    }
`;
const PLANE_VERT = 'varying vec2 vUv; varying vec2 vP; void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xy; gl_Position = projectionMatrix * viewMatrix * w; }';

const loader = new TextureLoader();
async function texture(name) {
    const t = await loader.loadAsync(file(name));
    t.colorSpace = SRGBColorSpace;
    t.minFilter = LinearFilter;
    t.generateMipmaps = false;
    return t;
}

// Things that stand up in the painting, near to far: [left, right, top, foot], as fractions of the picture
const STANDING = [
    [0.660, 0.787, 0.69, 0.935], [0.785, 1.0, 0.71, 0.96], [0.285, 0.372, 0.745, 0.945], [0.135, 0.31, 0.82, 0.97], [0, 0.085, 0.51, 0.80],
    [0.635, 0.80, 0.545, 0.68], [0.18, 0.385, 0.60, 0.745], [0.12, 0.405, 0.43, 0.625], [0.765, 0.95, 0.44, 0.62], [0, 0.48, 0.30, 0.42], [0.675, 1, 0.30, 0.42],
];

/** Reads the painting and gives every point a depth: water and ground lie flat, trees and rocks stand, clouds pass overhead. */
function readDepth(image, nx, ny, span) {
    const c = document.createElement('canvas');
    c.width = nx; c.height = ny;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, image.width * (1 - span) / 2, 0, image.width * span, image.height, 0, 0, nx, ny);
    const px = ctx.getImageData(0, 0, nx, ny).data;
    const raw = new Float32Array(nx * ny);
    const ground = v => Math.min(46, 4 / (Math.max(v - HORIZON, 0.001) * 0.85));
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const o = (y * nx + x) * 4, u = 0.5 + (x / nx - 0.5) * span, v = y / ny;
        const light = (px[o] * 0.3 + px[o + 1] * 0.59 + px[o + 2] * 0.11) / 255;
        let far = v < HORIZON ? Math.min(46, 6 / ((HORIZON - v) * 0.85 + 0.001)) - light * 2 : ground(v);
        if (v > HORIZON - 0.03 && px[o + 2] < px[o + 1] * 0.88) {      // green or stone, not water
            const s = STANDING.find(([a, b, top, foot]) => u >= a && u <= b && v >= top && v <= foot);
            // Leave a third of the points on the ground, so nothing is hollow behind a tree
            if (s && Math.random() > 0.35) far = Math.min(far, ground(s[3] + 0.012 * Math.sin(u * 90) - 0.02 * Math.random()) * (1.04 - light * 0.16));
        }
        raw[y * nx + x] = CAM - far;
    }
    return raw;
}

async function start() {
    const small = Math.min(innerWidth, innerHeight) < 620;
    const s = small ? '_s' : '';
    const renderer = new WebGLRenderer({ canvas: document.getElementById('view'), antialias: true, powerPreference: 'high-performance' });
    const [sky, ...first] = await Promise.all([texture(`img/sky${s}.webp`), ...HANDS.map(h => texture(`img/${h.name}_00${s}.webp`))]);

    const scene = new Scene();
    scene.background = new Color('#8fb7c4');
    const camera = new PerspectiveCamera(FOV, 1, 0.1, 60);

    // --- Painting -----------------------------------------------------------------
    const painting = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({
        uniforms: { map: { value: sky }, uDim: { value: 1 }, uFlash: { value: 0 } },
        vertexShader: PLANE_VERT, depthWrite: false, depthTest: false,
        fragmentShader: `${SURFACE} uniform sampler2D map; uniform float uDim, uFlash; varying vec2 vUv, vP;
            void main() {
                vec3 c = aged(texture2D(map, vUv).rgb, vUv * vec2(${ART.toFixed(3)}, 1.0) * 2.0);
                c = mix(mix(c, vec3(0.03, 0.17, 0.20), 0.42 * smoothstep(${(1-HORIZON).toFixed(3)}, ${(0.97-HORIZON).toFixed(3)}, vUv.y)), c, uDim) + uFlash * vec3(1.0, 0.62, 0.22) * exp(-length(vP) * 0.55) * 0.55;
                gl_FragColor = vec4(c, 1.0);
                #include <colorspace_fragment>
            }`,
    }));
    painting.renderOrder = -2;
    scene.add(painting);

    // --- Construction lines: a true 3D corridor that looks like a flat perspective drawing until the view moves
    const lines = [], frames = [6, 3, 0, -4, -10, -20, -44];
    for (const z of frames) for (const [a, b, c, d] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) lines.push(a, b, z, c, d, z);
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) if (x || y) lines.push(x, y, 6, x, y, -44);
    const corridor = new LineSegments(new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(lines), 3)),
        new LineBasicMaterial({ color: '#fff3d0', transparent: true, opacity: 0.14, depthWrite: false, depthTest: false }));
    corridor.renderOrder = -1;
    scene.add(corridor);

    // --- Hands --------------------------------------------------------------------
    const hands = HANDS.map((h, i) => {
        const frames = [first[i]];
        const m = new ShaderMaterial({
            uniforms: { map: { value: first[i] }, glow: { value: null }, uSpark: { value: 0 }, uFade: { value: 1 } },
            vertexShader: PLANE_VERT, transparent: true, depthTest: false, depthWrite: false,
            fragmentShader: `${SURFACE} uniform sampler2D map, glow; uniform float uSpark, uFade; varying vec2 vUv, vP;
                void main() {
                    vec4 t = texture2D(map, vUv);
                    if (t.a < 0.004) discard;
                    vec3 c = aged(t.rgb, vUv * vec2(${(HAND_W / h.h).toFixed(3)}, 1.0) * 1.3);
                    c += texture2D(glow, vUv).rgb * uSpark;
                    gl_FragColor = vec4(c, t.a * uFade);
                    #include <colorspace_fragment>
                }`,
        });
        const mesh = new Mesh(new PlaneGeometry(HAND_W, h.h), m);
        mesh.position.set(h.side * (HAND_W / 2 - TIP), h.y, 0);
        const group = new Group();
        group.add(mesh);
        group.renderOrder = 5;
        mesh.renderOrder = 5 + i;
        scene.add(group);
        return { ...h, frames, material: m, group };
    });

    // --- Spark --------------------------------------------------------------------
    const spark = new Mesh(new PlaneGeometry(16, 16), new ShaderMaterial({
        uniforms: { uPower: { value: 0 }, uRing: { value: 0 }, uTime: { value: 0 } },
        vertexShader: 'varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        transparent: true, blending: AdditiveBlending, depthTest: false, depthWrite: false,
        fragmentShader: `uniform float uPower, uRing, uTime; varying vec2 vP;
            void main() {
                float r = length(vP), a = atan(vP.y, vP.x);
                float star = 0.010 / (abs(vP.y) * 14.0 + r * 0.55 + 0.012) + 0.007 / (abs(vP.x) * 18.0 + r * 0.9 + 0.012);
                float rays = pow(0.5 + 0.5 * sin(a * 13.0 + uTime * 0.4) * sin(a * 7.0 - uTime * 0.3), 3.0) * exp(-r * 1.1);
                vec3 c = vec3(1.0, 0.72, 0.34) * (exp(-r * 5.0) * 0.8 + star * 0.55 + rays * 0.35 * uPower) * uPower;
                float ring = exp(-pow((r - uRing) * 10.0, 2.0)) * smoothstep(8.0, 1.0, uRing) * step(0.001, uRing);
                c += vec3(1.0, 0.66, 0.3) * ring * 0.4;
                c *= smoothstep(8.0, 5.0, r);
                gl_FragColor = vec4(c, 1.0);
                #include <colorspace_fragment>
            }`,
    }));
    spark.renderOrder = 9;
    scene.add(spark);

    // --- Points -------------------------------------------------------------------
    const count = small ? 90000 : 260000;
    // shortcut: an upright phone only gets points for the middle of the painting. Rebuild on rotate if that matters
    const span = small && innerWidth < innerHeight ? 0.55 : 1;
    const nx = Math.floor(Math.sqrt(count * ART * span)), ny = Math.floor(count / nx), n = nx * ny;
    const depth = readDepth(sky.image, nx, ny, span);
    const uv = new Float32Array(n * 2), rnd = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
        // Scatter within each cell, or the grid shows up as moire
        uv[i * 2] = 0.5 + ((i % nx + Math.random()) / nx - 0.5) * span;
        uv[i * 2 + 1] = 1 - (Math.floor(i / nx) + Math.random()) / ny;
        rnd[i * 2] = Math.random();
        rnd[i * 2 + 1] = Math.random();
    }
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aUv', new BufferAttribute(uv, 2));
    geo.setAttribute('aRnd', new BufferAttribute(rnd, 2));
    geo.setAttribute('aZ', new BufferAttribute(depth, 1));
    const pm = new ShaderMaterial({
        uniforms: {
            map: { value: sky }, uSize: { value: new Vector2() }, uShift: { value: 0 }, uPx: { value: 1 }, uGrid: { value: 1 },
            uShow: { value: 0 }, uBreak: { value: 0 }, uSettle: { value: 0 }, uTime: { value: 0 },
        },
        transparent: true,
        vertexShader: `
            attribute vec2 aUv, aRnd; attribute float aZ;
            uniform sampler2D map; uniform vec2 uSize; uniform float uShift, uPx, uGrid, uShow, uBreak, uSettle, uTime;
            varying vec4 vColor;
            void main() {
                vec2 flat2 = (aUv - 0.5) * uSize + vec2(0.0, uShift);
                // The picture breaks outwards from the touch
                float k = clamp(uBreak * 2.0 - length(flat2) * 0.11 - aRnd.x * 0.15, 0.0, 1.0); k = k * k * (3.0 - 2.0 * k);
                // Slide each painted point along its own line of sight: unchanged from the front, solid from anywhere else
                float home = smoothstep(0.0, 1.0, clamp(uSettle * 1.5 - aRnd.x * 0.5, 0.0, 1.0));      // and back onto the painting at the end
                float z = mix(aZ * k, ${BACKDROP.toFixed(1)}, home), along = (${CAM.toFixed(1)} - z) / ${CAM.toFixed(1)}, burst = sin(k * 3.14159);
                vec3 p = vec3(flat2 * along, z);
                float w = aRnd.y * 6.2832;
                p += burst * 0.5 * vec3(cos(w), sin(w), sin(w * 3.0)) * aRnd.x + k * (1.0 - home) * 0.03 * vec3(sin(uTime * 0.6 + w), cos(uTime * 0.5 + w), 0.0);
                vec3 c = texture2D(map, aUv).rgb * (1.0 + 0.10 * k) + vec3(1.0, 0.72, 0.34) * burst * 0.2;
                vec4 mv = viewMatrix * vec4(p, 1.0);
                float dist = -mv.z;
                gl_PointSize = clamp(uGrid * mix(2.0, 1.55, k) * along * uPx / max(dist, 0.3), 1.0, 46.0);
                gl_Position = projectionMatrix * mv;
                // Let points melt away before they hit the lens
                vColor = vec4(c, uShow * smoothstep(0.6, 2.4, dist));
            }`,
        fragmentShader: `varying vec4 vColor;
            void main() {
                float r = length(gl_PointCoord - 0.5);
                if (r > 0.5 || vColor.a < 0.02) discard;
                gl_FragColor = vColor;
                #include <colorspace_fragment>
            }`,
    });
    const points = new Points(geo, pm);
    points.frustumCulled = false;
    points.visible = false;
    points.renderOrder = 1;
    scene.add(points);

    // --- Layout -------------------------------------------------------------------
    const viewH = 2 * CAM * Math.tan(FOV * Math.PI / 360);
    let width, height, portrait, unit, drop, shift, climb;
    function resize() {
        width = stage.clientWidth;
        height = stage.clientHeight;
        portrait = width < height;
        const dpr = Math.min(devicePixelRatio, small ? 1.75 : 2);
        renderer.setPixelRatio(dpr);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        const viewW = viewH * camera.aspect;
        drop = (portrait ? 0.14 : 0.075) * viewH;          // the fingertips meet this far above the middle
        unit = portrait ? viewW * 0.25 : Math.min(viewW * 0.158, viewH * 0.285);
        // Cover the screen with a margin for the parallax
        const h = Math.max(viewH, viewW / ART) * 1.1;
        pm.uniforms.uSize.value.set(h * ART, h);
        shift = viewH * 0.53 - drop - h / 2;                 // hang the painting from its top edge, to keep the sky
        climb = ((0.5 - HORIZON) * h + shift) / CAM;         // slope of the line from the eye to the horizon
        pm.uniforms.uShift.value = shift;
        pm.uniforms.uGrid.value = h / ny;
        pm.uniforms.uPx.value = height * dpr / (2 * Math.tan(FOV * Math.PI / 360));
        corridor.scale.set(viewW * 0.36, viewH * 0.36, 1);
        camera.setViewOffset(width, height, 0, drop / viewH * height, width, height);
    }
    // Idle drift eases to a stop a few seconds after the last input, and so does the drawing
    let woken = performance.now(), clock = 0;
    const wake = () => { woken = performance.now(); };
    new ResizeObserver(() => { resize(); wake(); }).observe(stage);
    resize();
    addEventListener('scroll', wake, { passive: true });
    calm.addEventListener('change', wake);
    renderer.domElement.addEventListener('webglcontextrestored', wake);

    const pointer = { x: 0, y: 0, sx: 0, sy: 0 };
    addEventListener('pointermove', e => {
        if (e.pointerType === 'touch') return;
        wake();
        pointer.x = e.clientX / width * 2 - 1;
        pointer.y = 1 - e.clientY / height * 2;
    }, { passive: true });

    document.documentElement.classList.add('live');

    function draw(t, clock, age) {
        const still = calm.matches;
        const px = still ? 0 : pointer.sx, py = still ? 0 : pointer.sy;

        // Hands: drift, reach, touch, and part for good
        const away = ramp(t, 1.05, 1.5);
        const reach = ramp(t, 0.08, 0.85);
        const arrive = still ? 1 : 1 - Math.pow(1 - clamp(age / 2.4), 3);
        const near = still ? 0 : (1 - clamp(Math.hypot(px, py - 0.2) * 1.3)) * 0.35;
        const pose = clamp(reach + (1 - reach) * (near + 0.08 + 0.08 * Math.sin(clock * 0.8)));
        const gap = mix(0.36 - near * 0.35, -0.03, reach) + (1 - arrive) * 1.5 + away * 3.4;
        const loose = 1 - reach * 0.92;
        for (const [i, h] of hands.entries()) {
            const f = Math.round(pose * (FRAMES - 1));
            h.material.uniforms.map.value = h.frames[f] ?? h.frames.findLast(Boolean);
            const bob = Math.sin(clock * 0.75 + i * 2.1) * 0.035 * loose;
            h.group.position.set(h.side * gap * unit + px * 0.1 * loose * unit, (h.side * gap * 0.2 + bob + py * 0.06 * loose) * unit, 0);
            h.group.scale.setScalar(unit * (1 + away * 0.5));
            h.group.rotation.z = Math.sin(clock * 0.6 + i * 1.7) * 0.012 * loose;
            h.group.visible = away < 0.995;
            h.material.uniforms.uFade.value = 1 - ramp(away, 0.55, 0.98);
        }

        const flash = ramp(t, 0.8, 0.92) * (1 - ramp(t, 0.98, 1.6));
        const ember = (0.16 + 0.3 * reach + near * 0.5) * (1 - away) * arrive * (0.9 + 0.1 * Math.sin(clock * 9) * Math.sin(clock * 5.3));
        spark.material.uniforms.uPower.value = ember + flash * 1.3;
        spark.material.uniforms.uRing.value = ramp(t, 0.85, 1.65) * 8;
        spark.material.uniforms.uTime.value = clock;
        spark.scale.setScalar(unit * 0.55);
        for (const h of hands) h.material.uniforms.uSpark.value = h.material.uniforms.glow.value ? clamp(ember * 0.5 + flash) * ramp(pose, 0.75, 1) : 0;

        // Painting gives way to points
        const inside = ramp(t, 0.95, 1.12) * (1 - ramp(t, 2.62, 2.9));
        const u = pm.uniforms;
        points.visible = inside > 0;
        u.uShow.value = inside;
        u.uBreak.value = ramp(t, 1.0, 1.95);
        u.uSettle.value = ramp(t, 2.0, 2.7);
        u.uTime.value = clock;
        painting.material.uniforms.uDim.value = 1 - ramp(t, 1.1, 1.7) * (1 - ramp(t, 2.25, 2.75));
        painting.material.uniforms.uFlash.value = flash;
        // Same view from the front, wherever it stands
        const far = t > 0.95 ? BACKDROP : 0, k = (CAM - far) / CAM;
        painting.position.set(-px * 0.12, shift * k - py * 0.08, far);
        painting.scale.set(u.uSize.value.x * k, u.uSize.value.y * k, 1);
        corridor.material.opacity = 0.2 * arrive * (1 + flash) * (1 - ramp(t, 1.0, 1.5));

        // The camera flies level over the water, straight at the horizon
        const fly = ramp(t, 1.05, 2.9), travel = FLIGHT * fly;
        camera.position.set(px * 0.9 * fly + Math.sin(fly * Math.PI) * 0.7, climb * travel + py * 0.4 * fly, CAM - travel);
        camera.rotation.set(py * 0.02 * fly, -px * 0.05 * fly - Math.sin(fly * Math.PI * 2) * 0.04, 0);
        renderer.render(scene, camera);

        for (const { el, a, b } of captions) {
            const o = still ? +(t >= a && t <= b) : ramp(t, a, a + 0.2) * (1 - ramp(t, b, b + 0.25));
            el.style.opacity = o;
            el.classList.toggle('on', o > 0.5);
        }
    }

    // Everything the opening does not need loads behind it
    for (const h of hands) {
        texture(`img/${h.name}_glow${s}.webp`).then(t => { h.material.uniforms.glow.value = t; wake(); }).catch(console.error);
        for (let f = 1; f < FRAMES; f++) texture(`img/${h.name}_${String(f).padStart(2, '0')}${s}.webp`).then(t => { renderer.initTexture(t); h.frames[f] = t; wake(); }).catch(console.error);
    }

    const wanted = () => clamp(-hero.getBoundingClientRect().top / (hero.offsetHeight - height)) * END;
    let t = wanted(), last = performance.now(), born = last;
    stage.classList.add('ready');
    renderer.setAnimationLoop(now => {
        const dt = clamp((now - last) / 1000, 0, 0.1);
        last = now;
        const awake = 1 - ramp(now - woken, 2500, 4500);
        if (!awake || hero.getBoundingClientRect().bottom < 0) return;
        if (!calm.matches) clock += dt * awake;
        const goal = wanted();
        if (calm.matches) t = STILLS[Math.round(goal / END * (STILLS.length - 1))];
        else t += (goal - t) * (1 - Math.exp(-6 * dt));
        const ease = 1 - Math.exp(-4 * dt);
        pointer.sx += (pointer.x - pointer.sx) * ease;
        pointer.sy += (pointer.y - pointer.sy) * ease;
        draw(t, clock, (now - born) / 1000);
    });
}

// Links in the closing menu can be tabbed to from anywhere, so bring them into view
for (const { el, a } of captions) {
    el.addEventListener('focusin', () => {
        if (!el.classList.contains('on')) scrollTo({ top: hero.offsetTop + Math.min((a + 0.5) / END, 1) * (hero.offsetHeight - innerHeight) });
    });
}

// Without WebGL, or on a screen too short to pin (such as 400% zoom), the menu simply sits below the opening picture
(innerHeight < 300 ? Promise.resolve() : start()).catch(e => {
    console.error(e);
    document.documentElement.classList.remove('live');
});
