// LeafMem 记忆星系（Phase 18 T3）——dark 模式知识图谱渲染器
// 移植自 web-graphics showcase v1.5.1（配方参照快照），生产权威＝本文件。
// 契约：容器相对（graph-main）/ 同源 api() / destroy 全清单 / 语义边继承 / 空态降级。
// 数据：/v1/graph {nodes,edges,mems}（T0 mems 投影）；mems 空→无星尘模式诚实披露。

const GX_KIND_COLOR = { person:'#f87171', project:'#60a5fa', tech:'#c4b5fd', tool:'#fbbf24', org:'#2dd4bf',
  topic:'#7fe0c3', asset:'#9db4d0', agent:'#ffd9a0', domain:'#c9a8ff', namespace:'#7f93b0', unverified:'#5c6f8a' };
const GX_SEM_RELS = new Set(['derives_from','projects_to','references','supersedes','caused_by','prerequisite_of']);

let gxLoader = null;
function gxLoadLibs() {
  if (window.__GX_LIBS__) return Promise.resolve(window.__GX_LIBS__);
  if (gxLoader) return gxLoader;
  gxLoader = (async () => {
    // gsap UMD（经典脚本）
    if (!window.gsap) await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = '/console/vendor/gsap/gsap.min.js';
      s.onload = res; s.onerror = () => rej(new Error('gsap 加载失败'));
      document.head.appendChild(s);
    });
    // three ES module：动态 import + importmap 由 index.html 提供
    const THREE = await import('three');
    const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
    const { EffectComposer } = await import('three/addons/postprocessing/EffectComposer.js');
    const { RenderPass } = await import('three/addons/postprocessing/RenderPass.js');
    const { UnrealBloomPass } = await import('three/addons/postprocessing/UnrealBloomPass.js');
    const { OutputPass } = await import('three/addons/postprocessing/OutputPass.js');
    const { CSS2DRenderer, CSS2DObject } = await import('three/addons/renderers/CSS2DRenderer.js');
    window.__GX_LIBS__ = { THREE, OrbitControls, EffectComposer, RenderPass, UnrealBloomPass, OutputPass, CSS2DRenderer, CSS2DObject };
    return window.__GX_LIBS__;
  })();
  return gxLoader;
}

// 销毁上一实例（renderPage 入口与主题切换都走这里）
window.gxDestroy = function () {
  if (window.__gxInstance) { window.__gxInstance.destroy(); window.__gxInstance = null; }
};

window.gxRender = async function (holder, d, opts) {
  window.gxDestroy();
  const { THREE, OrbitControls, EffectComposer, RenderPass, UnrealBloomPass, OutputPass, CSS2DRenderer, CSS2DObject } = await gxLoadLibs();
  const gsap = window.gsap;
  const api = opts.api, esc = opts.esc, KIND_COLOR = opts.KIND_COLOR;
  const onDetail = opts.onDetail; // (node|null) => void，复用控制台 showEntityDetail
  const openMemDrawer = opts.openMemDrawer || (() => {}); // 星尘点击→控制台 openDrawer(id)

  // ── 数据适配（API 对象→索引元组；edges 保留 relation；mems 可空降级）──
  const nodes = d.nodes || [];
  const N = nodes.length;
  const idx = new Map(nodes.map((n, i) => [n.id, i]));
  const edges = (d.edges || []).filter(e => idx.has(e.source_entity_id) && idx.has(e.target_entity_id))
    .map(e => ({ a: idx.get(e.source_entity_id), b: idx.get(e.target_entity_id), w: e.weight ?? 1, rel: e.relation }));
  const E = edges.length;
  const mems = (d.mems || []).filter(m => idx.has(m.entity_id));
  const M = mems.length;
  const kindOf = i => nodes[i].kind;
  const lcOf = i => nodes[i].link_count || 0;
  const maxLc = Math.max(1, ...nodes.map(n => n.link_count || 0));
  const colorOf = i => new THREE.Color(GX_KIND_COLOR[kindOf(i)] || KIND_COLOR[kindOf(i)] || '#9db4d0');
  const brightOf = i => Math.log(1 + lcOf(i)) / Math.log(1 + maxLc);

  // ── 容器与渲染器（容器相对，禁 window 级假设）──
  const box = () => holder.getBoundingClientRect();
  let W = Math.max(50, box().width), H = Math.max(50, box().height);
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;cursor:grab';
  holder.appendChild(canvas);
  const DPR = Math.min(devicePixelRatio || 1, 2);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(DPR); renderer.setSize(W, H, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.info.autoReset = false;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#07090f');
  scene.fog = new THREE.FogExp2('#07090f', .0012);
  const camera = new THREE.PerspectiveCamera(46, W / H, .1, 2000);
  camera.position.set(0, 170, 360);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true; controls.dampingFactor = .06;
  controls.target.set(0, 0, 0); controls.autoRotate = false; controls.autoRotateSpeed = .25;
  controls.minDistance = 14; controls.maxDistance = 460;
  controls.zoomToCursor = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  const rtHDR = new THREE.WebGLRenderTarget(W * DPR, H * DPR, { type: THREE.HalfFloatType, samples: 4 });
  const composer = new EffectComposer(renderer, rtHDR);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(W, H), .8, .35, .14);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  const labelRenderer = new CSS2DRenderer();
  labelRenderer.setSize(W, H);
  labelRenderer.domElement.style.cssText = 'position:absolute;inset:0;pointer-events:none;z-index:4';
  holder.appendChild(labelRenderer.domElement);

  // ── 布局（分量感知：稠密主分量旋臂盘 rad∝(1-bright)^1.35；小分量盘外散布）──
  const pos = new Float32Array(N * 3), vel = new Float32Array(N * 3);
  { let s = 42; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const kinds = [...new Set(nodes.map(n => n.kind))];
    for (let i = 0; i < N; i++) {
      const a = kinds.indexOf(kindOf(i)) / kinds.length * Math.PI * 2 + rnd() * .9;
      const r = 30 + rnd() * 55;
      pos[i*3] = Math.cos(a) * r; pos[i*3+1] = (rnd() - .5) * 36; pos[i*3+2] = Math.sin(a) * r;
    } }
  const adj = Array.from({ length: N }, () => []);
  for (const e of edges) { adj[e.a].push([e.b, e.w]); adj[e.b].push([e.a, e.w]); }
  const parent = [...Array(N).keys()];
  const find = x => parent[x] === x ? x : (parent[x] = find(parent[x]));
  for (const e of edges) parent[find(e.a)] = find(e.b);
  const compMembers = {};
  for (let i = 0; i < N; i++) { const r = find(i); (compMembers[r] = compMembers[r] || []).push(i); }
  const compRoots = Object.keys(compMembers).map(Number).sort((a, b) => compMembers[b].length - compMembers[a].length);
  const bigRoot = compRoots[0], bigN = compMembers[bigRoot].length;
  const bigEdges = edges.filter(e => find(e.a) === bigRoot).length;
  const bigDense = 2 * bigEdges / (bigN * (bigN - 1));
  function tick(alpha, members) {
    const cell = 14, grid = new Map();
    for (const i of members) {
      const k = ((pos[i*3]/cell)|0)+','+((pos[i*3+1]/cell)|0)+','+((pos[i*3+2]/cell)|0);
      (grid.get(k) || grid.set(k, []).get(k)).push(i);
    }
    const mset = new Set(members);
    for (const [k, ids] of grid) {
      const [gx, gy, gz] = k.split(',').map(Number);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const other = grid.get((gx+dx)+','+(gy+dy)+','+(gz+dz)); if (!other) continue;
        for (const i of ids) for (const j of other) {
          if (j <= i) continue;
          let dx3 = pos[i*3]-pos[j*3], dy3 = pos[i*3+1]-pos[j*3+1], dz3 = pos[i*3+2]-pos[j*3+2];
          const d2 = dx3*dx3+dy3*dy3+dz3*dz3+1;
          if (d2 > 420) continue;
          const f = alpha*(170+220*(brightOf(i)+brightOf(j)))/d2, dd = Math.sqrt(d2);
          dx3/=dd; dy3/=dd; dz3/=dd;
          vel[i*3]+=dx3*f; vel[i*3+1]+=dy3*f; vel[i*3+2]+=dz3*f;
          vel[j*3]-=dx3*f; vel[j*3+1]-=dy3*f; vel[j*3+2]-=dz3*f;
        }
      }
    }
    for (const i of members) for (const [j, w] of adj[i]) {
      if (j < i || !mset.has(j)) continue;
      let dx = pos[j*3]-pos[i*3], dy = pos[j*3+1]-pos[i*3+1], dz = pos[j*3+2]-pos[i*3+2];
      const dd = Math.sqrt(dx*dx+dy*dy+dz*dz)+.01;
      const f = (dd-16)*.012*alpha*Math.min(2, Math.log(1+w)/3);
      dx/=dd; dy/=dd; dz/=dd;
      vel[i*3]+=dx*f; vel[i*3+1]+=dy*f; vel[i*3+2]+=dz*f;
      vel[j*3]-=dx*f; vel[j*3+1]-=dy*f; vel[j*3+2]-=dz*f;
    }
    const maxV = 3.2;
    for (const i of members) {
      const g = .0007*(1+brightOf(i)*2.6)*alpha;
      vel[i*3]-=pos[i*3]*g; vel[i*3+1]-=pos[i*3+1]*(g+.0034*alpha); vel[i*3+2]-=pos[i*3+2]*g;
      const sp = Math.hypot(vel[i*3], vel[i*3+1], vel[i*3+2]);
      if (sp > maxV) { const s = maxV/sp; vel[i*3]*=s; vel[i*3+1]*=s; vel[i*3+2]*=s; }
      pos[i*3]+=vel[i*3]; pos[i*3+1]+=vel[i*3+1]; pos[i*3+2]+=vel[i*3+2];
      vel[i*3]*=.86; vel[i*3+1]*=.86; vel[i*3+2]*=.86;
    }
  }
  const scatter = new Float32Array(N * 3); scatter.set(pos);
  if (bigDense > 0.4 && bigN > 20) {
    const ms = compMembers[bigRoot].slice().sort((a, b) => lcOf(b) - lcOf(a));
    const ARMS = 3;
    ms.forEach((i, j) => {
      const b = brightOf(i);
      const rad = 8 + Math.pow(1-b, 1.35)*76 + (((j*2654435761)>>>0)%1000)/1000*6;
      const arm = j % ARMS;
      const th = arm/ARMS*Math.PI*2 + rad*.06 + (((j*40503)>>>0)%1000)/1000*.55;
      const yJit = ((((j*2654435761)>>>0)%997)/997-.5);
      pos[i*3] = Math.cos(th)*rad; pos[i*3+1] = yJit*(3+(1-b)*12); pos[i*3+2] = Math.sin(th)*rad;
    });
    for (const r of compRoots.slice(1)) { const ms2 = compMembers[r]; for (let t = 0; t < 160; t++) tick(Math.max(.15, 1-t/160), ms2); }
  } else {
    for (let t = 0; t < 240; t++) tick(Math.max(.12, 1-t/240), compMembers[bigRoot]);
    for (const r of compRoots.slice(1)) { const ms2 = compMembers[r]; for (let t = 0; t < 160; t++) tick(Math.max(.15, 1-t/160), ms2); }
  }
  if (![...pos].every(Number.isFinite)) throw new Error('星系布局数值发散');
  { const small = compRoots.slice(1);
    small.forEach((r, ri) => {
      const ms = compMembers[r];
      const a = ri/small.length*Math.PI*2 + (ri%3)*.35;
      const R = 100 + ((ri*2654435761)>>>0)%40;
      const cx = Math.cos(a)*R, cz = Math.sin(a)*R, cy = (((ri*40503)>>>0)%1000/1000-.5)*70;
      let mx2 = 1, cx0 = 0, cy0 = 0, cz0 = 0;
      for (const i of ms) { cx0+=pos[i*3]; cy0+=pos[i*3+1]; cz0+=pos[i*3+2]; }
      cx0/=ms.length; cy0/=ms.length; cz0/=ms.length;
      for (const i of ms) mx2 = Math.max(mx2, Math.hypot(pos[i*3]-cx0, pos[i*3+1]-cy0, pos[i*3+2]-cz0));
      const s2 = Math.min(1, 7*Math.sqrt(ms.length)/mx2);
      for (const i of ms) { pos[i*3]=(pos[i*3]-cx0)*s2+cx; pos[i*3+1]=(pos[i*3+1]-cy0)*s2+cy; pos[i*3+2]=(pos[i*3+2]-cz0)*s2+cz; }
    }); }

  // ── 状态（过滤/选中/弱边；语义边无条件保留——继承 12-04 修复）──
  const ST = { filterKind: null, selected: -1, weakOn: false, spinWanted: true };
  const nbrCache = i => new Set(adj[i].map(([j]) => j));
  const topEdge = new Uint8Array(E);
  { const byNode = Array.from({ length: N }, () => []);
    edges.forEach((e, k) => { if (GX_SEM_RELS.has(e.rel)) { topEdge[k] = 1; return; } byNode[e.a].push([e.w, k]); byNode[e.b].push([e.w, k]); });
    for (const list of byNode) { list.sort((x, y) => y[0]-x[0]); list.slice(0, 5).forEach(([, k]) => topEdge[k] = 1); } }
  const kindVisible = i => !ST.filterKind || kindOf(i) === ST.filterKind;
  const edgeVisible = k => {
    const e = edges[k];
    if (!kindVisible(e.a) || !kindVisible(e.b)) return false;
    if (!ST.weakOn && !topEdge[k] && !(ST.selected >= 0 && (e.a === ST.selected || e.b === ST.selected))) return false;
    return true;
  };

  // ── 层1 恒星 ──
  const starGeo = new THREE.BufferGeometry();
  const starCol = new Float32Array(N*3), starSize = new Float32Array(N), starSeed = new Float32Array(N), starState = new Float32Array(N);
  const sorted = [...Array(N).keys()].sort((a, b) => lcOf(b) - lcOf(a));
  for (let i = 0; i < N; i++) {
    const c = colorOf(i); starCol.set([c.r, c.g, c.b], i*3);
    starSize[i] = 2.6 + Math.sqrt(lcOf(i)/maxLc)*16;
    starSeed[i] = Math.random(); starState[i] = 1;
  }
  starGeo.setAttribute('position', new THREE.BufferAttribute(scatter, 3));
  starGeo.setAttribute('aColor', new THREE.BufferAttribute(starCol, 3));
  starGeo.setAttribute('aSize', new THREE.BufferAttribute(starSize, 1));
  starGeo.setAttribute('aSeed', new THREE.BufferAttribute(starSeed, 1));
  starGeo.setAttribute('aState', new THREE.BufferAttribute(starState, 1));
  const starUni = { uTime:{value:0}, uMaxPoint:{value:22*DPR}, uTwinkle:{value:-1}, uTwinkleAmp:{value:0}, uPixel:{value:DPR}, uBoost:{value:1} };
  const starMat = new THREE.ShaderMaterial({
    uniforms: starUni, transparent: true, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    vertexShader: `
      attribute vec3 aColor; attribute float aSize,aSeed,aState;
      uniform float uTime,uMaxPoint,uTwinkle,uTwinkleAmp,uPixel,uBoost;
      varying vec3 vC; varying float vA;
      void main(){
        if(aState<0.01){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=0.; vA=0.; vC=vec3(0.); return; }
        vec4 mv=modelViewMatrix*vec4(position,1.);
        float breathe=1.+.06*sin(uTime*.8+aSeed*40.);
        float tw=(abs(aSeed*float(${N})-uTwinkle)<.5)?uTwinkleAmp:0.;
        float hi=step(1.5,aState);
        float sz=aSize*uBoost*breathe*(1.+hi*.4+tw*2.2)*uPixel*(160./-mv.z);
        gl_PointSize=min(sz,uMaxPoint);
        vC=aColor*(1.+hi*.3+tw*1.5);
        float centerClear=mix(.85,1.,smoothstep(8.,24.,length(position)));
        vA=(.85+.5*aSeed)*aState*(1.+hi*.5)*centerClear;
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `
      varying vec3 vC; varying float vA;
      void main(){
        vec2 d=gl_PointCoord-.5; float r=length(d)*2.;
        if(r>1.)discard;
        float g=exp(-r*r*4.5);
        float core=exp(-r*r*30.)*.9;
        float fall=(g*.55+core)*vA;
        vec3 col=vC*(0.75+core*1.1);
        gl_FragColor=vec4(col*fall, fall);
      }`
  });
  const starPoints = new THREE.Points(starGeo, starMat);
  scene.add(starPoints);

  // ── 标签层（控制台规则：top 配额+碰撞剔除+语义缩放；选中态邻域全标错位）──
  const labelObjs = [];
  for (let i = 0; i < N; i++) {
    const div = document.createElement('div');
    div.textContent = nodes[i].name;
    div.style.cssText = 'font-size:11px;color:#cfdcf0;text-shadow:0 1px 4px #000,0 0 8px rgba(0,0,0,.9);letter-spacing:.02em;white-space:nowrap';
    const lb = new CSS2DObject(div);
    lb.position.set(pos[i*3], pos[i*3+1], pos[i*3+2]);
    lb.visible = false;
    scene.add(lb); labelObjs.push(lb);
  }
  let baseDist = 196;
  function labelQuota() {
    const usableW = Math.max(0, W-80);
    const perRow = Math.max(2, Math.floor(usableW/70));
    const rows = Math.max(2, Math.min(6, Math.floor((H-160)/110)));
    const top = Math.max(12, Math.min(45, perRow*rows));
    return { top, mid: Math.min(135, top*3) };
  }
  function updateLabels() {
    camera.updateMatrixWorld();
    const zoomK = baseDist/Math.max(1, camera.position.distanceTo(controls.target));
    const { top, mid } = labelQuota();
    const sel = ST.selected;
    const nbrs = sel >= 0 ? nbrCache(sel) : null;
    const visCount = ST.filterKind ? nodes.filter((n, i) => kindVisible(i)).length : N;
    let cand;
    if (sel >= 0) cand = [sel, ...nbrs];
    else if (visCount <= 60) cand = nodes.map((n, i) => i).filter(kindVisible);
    else { const lim = zoomK > 2.5 ? N : zoomK > 1.5 ? mid : top; cand = sorted.filter(kindVisible).slice(0, lim); }
    const placed = [];
    const collide = r => placed.some(p => r.left < p.right && p.left < r.right && r.top < p.bottom && p.top < r.bottom);
    const show = new Set();
    const v = new THREE.Vector3();
    const cap = sel >= 0 ? Infinity : top;
    if (sel >= 0) show.add(sel);
    let order = cand;
    if (sel >= 0) {
      const sp = new THREE.Vector3(pos[sel*3], pos[sel*3+1], pos[sel*3+2]).project(camera);
      const sx0 = (sp.x*.5+.5)*W, sy0 = (-sp.y*.5+.5)*H;
      order = cand.filter(i => i !== sel).map(i => {
        v.set(pos[i*3], pos[i*3+1], pos[i*3+2]).project(camera);
        return [i, Math.hypot((v.x*.5+.5)*W-sx0, (-v.y*.5+.5)*H-sy0)];
      }).sort((a, b) => a[1]-b[1]).map(([i]) => i);
    }
    const OFFSETS = [[0,0],[0,-26],[30,-4],[-30,-4],[24,-22],[-24,-22],[24,14],[-24,14],[0,24],[0,-40]];
    for (const i of order) {
      if (show.size >= cap) break;
      v.set(pos[i*3], pos[i*3+1], pos[i*3+2]).project(camera);
      if (v.z > 1) continue;
      const sx = (v.x*.5+.5)*W, sy = (-v.y*.5+.5)*H;
      if (sx < -40 || sx > W+40 || sy < -20 || sy > H+20) continue;
      const el = labelObjs[i].element;
      el.style.marginLeft = '0'; el.style.marginTop = '0'; el.dataset.small = '';
      const lw = nodes[i].name.length*11+8, lh = 14;
      let ok = false;
      const tries = sel >= 0 ? OFFSETS : [[0,0]];
      for (const [ox, oy] of tries) {
        const r = { left:sx-lw/2+ox, right:sx+lw/2+ox, top:sy+oy+8, bottom:sy+oy+8+lh };
        if (!collide(r)) { placed.push(r); show.add(i); el.style.marginLeft = ox+'px'; el.style.marginTop = oy+'px'; ok = true; break; }
      }
      if (!ok && sel >= 0) {
        const lw2 = nodes[i].name.length*9+6;
        for (const [ox, oy] of OFFSETS) {
          const r = { left:sx-lw2/2+ox, right:sx+lw2/2+ox, top:sy+oy+8, bottom:sy+oy+20 };
          if (!collide(r)) { placed.push(r); show.add(i); el.style.marginLeft = ox+'px'; el.style.marginTop = oy+'px'; el.dataset.small = '1'; ok = true; break; }
        }
        if (!ok) { show.add(i); el.dataset.small = '1'; }
      }
    }
    for (let i = 0; i < N; i++) {
      const on = show.has(i);
      labelObjs[i].visible = on;
      if (on) {
        const el = labelObjs[i].element;
        const isSel = i === sel, isNbr = nbrs && nbrs.has(i);
        el.style.color = isSel ? '#f5c56b' : isNbr ? '#e8f2ff' : '#cfdcf0';
        el.style.fontWeight = isSel ? '600' : '400';
        el.style.fontSize = (isSel ? 13 : el.dataset.small === '1' ? 9.5 : 11)+'px';
      }
    }
  }

  // ── 层2 记忆星尘（mems 空→无星尘模式）──
  let dustPoints = null, dustGeo = null, dustUni = null, dustAnchor = null, dustPos = null;
  if (M > 0) {
    dustGeo = new THREE.BufferGeometry();
    dustPos = new Float32Array(M*3);
    const dustCol = new Float32Array(M*3), dustSize = new Float32Array(M), dustSeed = new Float32Array(M), dustState = new Float32Array(M);
    dustAnchor = new Float32Array(M);
    const maxAge = Math.max(1, ...mems.map(m => m.age_days || 0));
    for (let j = 0; j < M; j++) {
      const m = mems[j];
      const anchor = idx.get(m.entity_id);
      const c = colorOf(anchor);
      const orbit = 1.2 + Math.pow(Math.random(), 2.2)*(2.5+((m.age_days||0)/maxAge)*6.5);
      const th = Math.random()*Math.PI*2, ph = Math.acos(2*Math.random()-1);
      dustPos[j*3] = pos[anchor*3]+Math.sin(ph)*Math.cos(th)*orbit;
      dustPos[j*3+1] = pos[anchor*3+1]+Math.cos(ph)*orbit*.6;
      dustPos[j*3+2] = pos[anchor*3+2]+Math.sin(ph)*Math.sin(th)*orbit;
      dustCol.set([c.r, c.g, c.b], j*3);
      dustSize[j] = .4+(m.importance||.5)*.9;
      dustSeed[j] = Math.random(); dustAnchor[j] = anchor; dustState[j] = 1;
    }
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dustCol, 3));
    dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSize, 1));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
    dustGeo.setAttribute('aState', new THREE.BufferAttribute(dustState, 1));
    dustUni = { uTime:{value:0}, uPixel:{value:DPR}, uMaxPoint:{value:3.5*DPR}, uFade:{value:0} };
    const dustMat = new THREE.ShaderMaterial({
      uniforms: dustUni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `
        attribute vec3 aColor; attribute float aSize,aSeed,aState;
        uniform float uTime,uPixel,uMaxPoint,uFade;
        varying vec3 vC; varying float vA;
        void main(){
          if(aState<0.01){ gl_Position=vec4(2.,2.,2.,1.); gl_PointSize=0.; vA=0.; vC=vec3(0.); return; }
          vec3 p=position;
          p+=.35*vec3(sin(uTime*.22+aSeed*31.),sin(uTime*.18+aSeed*57.),sin(uTime*.25+aSeed*83.));
          vec4 mv=modelViewMatrix*vec4(p,1.);
          gl_PointSize=min(aSize*uPixel*(52./-mv.z),uMaxPoint);
          float flick=.75+.25*sin(uTime*(.5+aSeed)+aSeed*90.);
          float centerClear=mix(.45,1.,smoothstep(10.,30.,length(position)));
          vC=aColor; vA=.4*flick*uFade*centerClear*aState;
          gl_Position=projectionMatrix*mv;
        }`,
      fragmentShader: `
        varying vec3 vC; varying float vA;
        void main(){
          vec2 d=gl_PointCoord-.5; float r=length(d)*2.;
          if(r>1.)discard;
          gl_FragColor=vec4(vC, exp(-r*r*5.)*vA);
        }`
    });
    dustPoints = new THREE.Points(dustGeo, dustMat);
    scene.add(dustPoints);
  }

  // ── 层3 星链（基础层＋选中高亮叠层；语义边紫色通道）──
  const lineGeo = new THREE.BufferGeometry();
  const linePos = new Float32Array(E*6), lineCol = new Float32Array(E*6), lineState = new Float32Array(E*2);
  const maxW = Math.max(1, ...edges.map(e => e.w));
  const SEM_COL = new THREE.Color('#a78bfa');
  for (let k = 0; k < E; k++) {
    const e = edges[k];
    linePos.set([pos[e.a*3], pos[e.a*3+1], pos[e.a*3+2], pos[e.b*3], pos[e.b*3+1], pos[e.b*3+2]], k*6);
    const isSem = GX_SEM_RELS.has(e.rel);
    const ca = isSem ? SEM_COL : colorOf(e.a), cb = isSem ? SEM_COL : colorOf(e.b);
    // 🔴 01-01 小龙：紫线亮度须与普通线一致（.3 vs .03-.105 ＝3-10 倍亮度特权，太抢眼）。
    // 语义边靠色相（紫）区分，亮度用同一权重公式＋普通强边上限 clamp（w 小不至于全暗）。
    const tRaw = .03+.075*Math.pow(Math.log(1+e.w)/Math.log(1+maxW), 1.4);
    const t = isSem ? Math.min(.105, Math.max(.06, tRaw)) : tRaw;
    lineCol.set([ca.r*t, ca.g*t, ca.b*t, cb.r*t, cb.g*t, cb.b*t], k*6);
    lineState[k*2] = lineState[k*2+1] = 1;
  }
  lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
  lineGeo.setAttribute('aColor', new THREE.BufferAttribute(lineCol, 3));
  lineGeo.setAttribute('aState', new THREE.BufferAttribute(lineState, 1));
  const lineUni = { uFade:{value:0} };
  const lineMat = new THREE.ShaderMaterial({
    uniforms: lineUni, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aColor; attribute float aState; uniform float uFade;
      varying vec3 vC; varying float vA;
      void main(){ vC=aColor; vA=aState*uFade;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vC; varying float vA;
      void main(){ if(vA<0.004)discard; gl_FragColor=vec4(vC,vA); }`
  });
  scene.add(new THREE.LineSegments(lineGeo, lineMat));
  const hlGeo = new THREE.BufferGeometry(), hlSemGeo = new THREE.BufferGeometry();
  const hlMat = new THREE.LineBasicMaterial({ color: 0x9fd4f5, transparent: true, opacity: .14, blending: THREE.AdditiveBlending, depthWrite: false });
  // 🔴 01-01：语义关系高亮保紫（与 d3 浅色态同规则），禁全蓝一层吞掉语义色
  const hlSemMat = new THREE.LineBasicMaterial({ color: 0xa78bfa, transparent: true, opacity: .14, blending: THREE.AdditiveBlending, depthWrite: false });
  const hlLines = new THREE.LineSegments(hlGeo, hlMat);
  scene.add(hlLines);
  scene.add(new THREE.LineSegments(hlSemGeo, hlSemMat));
  const semAdj = Array.from({ length: N }, () => []);
  edges.forEach(e => { if (GX_SEM_RELS.has(e.rel)) { semAdj[e.a].push(e.b); semAdj[e.b].push(e.a); } });
  let ring = null;
  function markRing(i) {
    if (ring) { scene.remove(ring); ring.geometry.dispose(); ring.material.dispose(); ring = null; }
    if (i < 0) return;
    const r = (2.6+Math.sqrt(lcOf(i)/maxLc)*16)*.16+1.4;
    ring = new THREE.Mesh(new THREE.RingGeometry(r, r+.28, 48),
      new THREE.MeshBasicMaterial({ color: 0xf5c56b, transparent: true, opacity: .8, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    ring.position.set(pos[i*3], pos[i*3+1], pos[i*3+2]);
    scene.add(ring);
  }

  // ── 层4 深空背景 ──
  const bgGroup = new THREE.Group();
  { const B = 1200, bg = new Float32Array(B*3), bc = new Float32Array(B*3);
    for (let i = 0; i < B; i++) {
      const th = Math.random()*Math.PI*2, ph = Math.acos(2*Math.random()-1), R = 600+Math.random()*500;
      bg.set([Math.sin(ph)*Math.cos(th)*R, Math.cos(ph)*R, Math.sin(ph)*Math.sin(th)*R], i*3);
      const w = .18+Math.random()*.28, tint = Math.random(); // 01-01 降亮度：装饰星须明显暗于数据星尘，防被当可点数据
      bc.set([w*(tint<.12?1:.85), w*.9, w*(tint>.88?1:.95)], i*3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(bg, 3));
    g.setAttribute('color', new THREE.BufferAttribute(bc, 3));
    bgGroup.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.1, vertexColors: true, transparent: true, opacity: .45, sizeAttenuation: false, depthWrite: false })));
    scene.add(bgGroup); }

  // ── HUD（scope 到容器，禁全屏遮罩）──
  const hud = document.createElement('div');
  hud.style.cssText = 'position:absolute;left:12px;bottom:10px;z-index:5;font-size:11px;color:#8fa3c0;background:rgba(10,16,30,.7);border:1px solid rgba(120,160,220,.2);border-radius:14px;padding:4px 12px;pointer-events:none;letter-spacing:.05em';
  holder.appendChild(hud);
  const chips = document.createElement('div');
  chips.style.cssText = 'position:absolute;right:12px;bottom:10px;z-index:6;display:flex;gap:6px';
  chips.innerHTML = `<button class="graph-tool-btn gx-spin on" style="pointer-events:auto">◎ 环绕</button>
    <button class="graph-tool-btn gx-dust on" style="pointer-events:auto${M ? '' : ';display:none'}">✦ 星尘</button>
    <button class="graph-tool-btn gx-weak" style="pointer-events:auto">⋯ 弱边</button>`;
  holder.appendChild(chips);
  const tip = document.createElement('div');
  tip.style.cssText = 'position:absolute;z-index:9;pointer-events:none;display:none;background:rgba(8,12,24,.92);border:1px solid rgba(120,160,220,.25);border-radius:6px;padding:8px 11px;color:#dce6f5;font-size:12px;max-width:300px;line-height:1.55';
  holder.appendChild(tip);
  const loading = document.createElement('div');
  loading.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;z-index:7;background:#07090f;color:#7f93b0;font-size:13px;letter-spacing:.3em;transition:opacity 1s';
  loading.textContent = '星 系 成 形 中';
  holder.appendChild(loading);

  // ── applyStates 唯一同步点 ──
  function applyStates() {
    const sel = ST.selected;
    starUni.uBoost.value = ST.filterKind ? 2.6 : 1;
    const nbrs = sel >= 0 ? nbrCache(sel) : null;
    const sa = starGeo.attributes.aState.array;
    for (let i = 0; i < N; i++) {
      if (!kindVisible(i)) { sa[i] = 0; continue; }
      if (sel < 0) { sa[i] = 1; continue; }
      sa[i] = i === sel ? 2.2 : nbrs.has(i) ? 2.0 : 0.10;
    }
    starGeo.attributes.aState.needsUpdate = true;
    if (dustGeo) {
      const da = dustGeo.attributes.aState.array;
      for (let j = 0; j < M; j++) {
        const a = dustAnchor[j];
        if (!kindVisible(a)) { da[j] = 0; continue; }
        if (sel < 0) { da[j] = 1; continue; }
        da[j] = (a === sel || nbrs.has(a)) ? 1.2 : 0.05;
      }
      dustGeo.attributes.aState.needsUpdate = true;
    }
    const la = lineGeo.attributes.aState.array;
    let visE = 0;
    for (let k = 0; k < E; k++) {
      const v = edgeVisible(k);
      const e = edges[k];
      let s = v ? 1 : 0;
      if (v && sel >= 0) s = (e.a === sel || e.b === sel) ? 0 : 0.12;
      la[k*2] = la[k*2+1] = s; if (v) visE++;
    }
    lineGeo.attributes.aState.needsUpdate = true;
    const pts = [], semPts = [];
    if (sel >= 0) {
      const semSet = new Set(semAdj[sel]);
      for (const [j] of adj[sel]) {
        if (!kindVisible(j)) continue;
        const seg = [new THREE.Vector3(pos[sel*3], pos[sel*3+1], pos[sel*3+2]), new THREE.Vector3(pos[j*3], pos[j*3+1], pos[j*3+2])];
        (semSet.has(j) ? semPts : pts).push(...seg);
      }
      // 语义邻居可能不在强共现 adj 里（w 小被 top-k 挤掉）——补画，保证语义关系选中必可见
      for (const j of semSet) {
        if (!kindVisible(j) || adj[sel].some(([x]) => x === j)) continue;
        semPts.push(new THREE.Vector3(pos[sel*3], pos[sel*3+1], pos[sel*3+2]), new THREE.Vector3(pos[j*3], pos[j*3+1], pos[j*3+2]));
      }
    }
    hlGeo.setFromPoints(pts); hlSemGeo.setFromPoints(semPts);
    const visN = ST.filterKind ? nodes.filter((n, i) => kindVisible(i)).length : N;
    const hidden = E - visE;
    hud.textContent = '◎ ' + (sel >= 0
      ? `锁定：${nodes[sel].name} · ${nbrs.size} 强共现邻居 · 空白点击返回`
      : (ST.filterKind ? `过滤：${ST.filterKind} · ${visN} 实体` : `全图 · ${N} 实体`))
      + ` · ${visE} 星链` + (hidden > 0 ? `（隐藏 ${hidden} 弱边）` : '') + (M === 0 ? ' · 星尘数据不可用' : '');
    // 图例 pill 态同步（控制台 toggleGraphFilter 已管 outline/opacity，这里同步 ST）
    document.querySelectorAll('.graph-legend-pill').forEach(p => {
      const on = p.dataset.kind === ST.filterKind;
      p.style.outline = on ? '2px solid ' + (KIND_COLOR[ST.filterKind] || '#64748b') : 'none';
      p.style.opacity = (!ST.filterKind || on) ? 1 : .35;
    });
  }

  // ── 拾取（屏幕空间最近星，容器相对；星尘可点=主实体）──
  const _pv = new THREE.Vector3(), _mv = new THREE.Vector3();
  function starScreen(i) {
    camera.updateMatrixWorld();
    _pv.set(pos[i*3], pos[i*3+1], pos[i*3+2]);
    _mv.copy(_pv).applyMatrix4(camera.matrixWorldInverse);
    if (_mv.z > -0.5) return null;
    _pv.project(camera);
    const sx = (_pv.x*.5+.5)*W, sy = (-_pv.y*.5+.5)*H;
    const px = Math.min(22, starSize[i]*starUni.uBoost.value*(160/-_mv.z))*DPR*.5;
    return [sx, sy, Math.max(10, px+5)];
  }
  // 返回 {i:实体索引, j:星尘索引(-1=命中恒星本体)}；均未命中 i=-1。
  // 🔴 01-01：星尘命中半径 8→11px（3.5dp 小点+边缘远星 8px 仍难点中）；
  // 星尘 hover 显示记忆摘要、点击开记忆全文 drawer——「星尘是数据不是装饰」闭环。
  function pick(lx, ly) {
    let best = -1, bestD = 1e9;
    for (let i = 0; i < N; i++) {
      if (!kindVisible(i) || starGeo.attributes.aState.array[i] < 0.05) continue;
      const s = starScreen(i); if (!s) continue;
      const dd = Math.hypot(s[0]-lx, s[1]-ly);
      if (dd < s[2] && dd < bestD) { best = i; bestD = dd; }
    }
    if (best >= 0 || !dustGeo || !dustPoints || !dustPoints.visible) return { i: best, j: -1 };
    let bestJ = -1;
    for (let j = 0; j < M; j++) {
      const a = dustAnchor[j];
      if (!kindVisible(a) || dustGeo.attributes.aState.array[j] < 0.05) continue;
      camera.updateMatrixWorld();
      _pv.set(dustPos[j*3], dustPos[j*3+1], dustPos[j*3+2]);
      _mv.copy(_pv).applyMatrix4(camera.matrixWorldInverse);
      if (_mv.z > -0.5) continue;
      _pv.project(camera);
      const sx = (_pv.x*.5+.5)*W, sy = (-_pv.y*.5+.5)*H;
      const dd = Math.hypot(sx-lx, sy-ly);
      if (dd < 11 && dd < bestD) { best = a; bestJ = j; bestD = dd; }
    }
    return { i: best, j: bestJ };
  }

  // ── 交互 ──
  let hovered = -1, lastInteract = 0, downXY = null, destroyed = false;
  const tweens = [];
  const TW = (target, vars) => { const t = gsap.to(target, vars); tweens.push(t); return t; };
  function localXY(ev) { const r = box(); return [ev.clientX-r.left, ev.clientY-r.top]; }
  function flyTo(i, dist) {
    const p = new THREE.Vector3(pos[i*3], pos[i*3+1], pos[i*3+2]);
    const dir = camera.position.clone().sub(p).normalize();
    dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI/12);
    const nbrs = [...nbrCache(i)];
    if (nbrs.length) {
      const ds = nbrs.map(j => Math.hypot(pos[j*3]-p.x, pos[j*3+1]-p.y, pos[j*3+2]-p.z)).sort((a, b) => a-b);
      dist = Math.max(dist, Math.min(230, ds[Math.floor(ds.length*.8)]*1.9));
    }
    const dest = p.clone().add(dir.multiplyScalar(dist));
    TW(controls.target, { x:p.x, y:p.y, z:p.z, duration:.9, ease:'power2.inOut' });
    TW(camera.position, { x:dest.x, y:dest.y, z:dest.z, duration:.9, ease:'power2.inOut' });
  }
  function selectNode(i) {
    ST.selected = i;
    controls.autoRotate = false;
    markRing(i); applyStates(); flyTo(i, 40);
    onDetail(nodes[i]);
  }
  function clearSelection(resetCam) {
    ST.selected = -1; markRing(-1); applyStates();
    onDetail(null);
    if (resetCam) {
      TW(controls.target, { x:0, y:0, z:0, duration:1, ease:'power2.inOut' });
      TW(camera.position, { x:0, y:96, z:178, duration:1, ease:'power2.inOut',
        onComplete: () => { baseDist = camera.position.distanceTo(controls.target); if (ST.spinWanted) controls.autoRotate = true; } });
    }
  }
  function fitVisible() {
    const idxs = []; for (let i = 0; i < N; i++) if (kindVisible(i)) idxs.push(i);
    if (!idxs.length) return;
    const c = new THREE.Vector3();
    for (const i of idxs) c.add(new THREE.Vector3(pos[i*3], pos[i*3+1], pos[i*3+2]));
    c.divideScalar(idxs.length);
    let mx = 0; for (const i of idxs) mx = Math.max(mx, c.distanceTo(new THREE.Vector3(pos[i*3], pos[i*3+1], pos[i*3+2])));
    const dist = Math.min(380, Math.max(30, mx*1.25+8));
    const dir = camera.position.clone().sub(controls.target).normalize();
    const dest = c.clone().add(dir.multiplyScalar(dist));
    TW(controls.target, { x:c.x, y:c.y, z:c.z, duration:1, ease:'power2.inOut' });
    TW(camera.position, { x:dest.x, y:dest.y, z:dest.z, duration:1, ease:'power2.inOut',
      onComplete: () => { baseDist = camera.position.distanceTo(controls.target); updateLabels(); } });
  }
  let hoveredJ = -1;
  const onMove = ev => {
    const [lx, ly] = localXY(ev);
    const { i, j } = pick(lx, ly);
    if (i !== hovered || j !== hoveredJ) {
      hovered = i; hoveredJ = j;
      canvas.style.cursor = i >= 0 ? 'pointer' : 'grab';
      if (i >= 0) {
        controls.autoRotate = false;
        tip.style.display = 'block';
        if (j >= 0) {
          const m = mems[j];
          tip.innerHTML = `<span style="color:#f5c56b;font-size:10px">✦ 记忆星尘</span> · ${esc(m.kind || '?')} · 重要度 ${(m.importance ?? .5).toFixed(2)} · ${m.age_days ?? '?'} 天前<br><span style="opacity:.92">${esc(String(m.summary || '').slice(0, 90))}</span><br><span style="opacity:.6">归属实体：${esc(nodes[i].name)} · 点击＝看这条记忆全文</span>`;
        } else {
          tip.innerHTML = `<b>${esc(nodes[i].name)}</b><br><span style="color:#f5c56b;font-size:10px">${esc(kindOf(i).toUpperCase())}</span> · 被 ${lcOf(i)} 条记忆提及 · ${adj[i].length} 强共现<br><span style="opacity:.6">点击＝锁定邻域＋实体详情（含关系说明与出处记忆）</span>`;
        }
      } else { tip.style.display = 'none'; if (ST.spinWanted && ST.selected < 0) controls.autoRotate = true; }
    }
    if (i >= 0) { tip.style.left = Math.min(W-310, lx+16)+'px'; tip.style.top = (ly+14)+'px'; }
  };
  const onDown = ev => { downXY = [ev.clientX, ev.clientY]; lastInteract = performance.now(); };
  const onUp = ev => {
    if (!downXY) return;
    const moved = Math.hypot(ev.clientX-downXY[0], ev.clientY-downXY[1]); downXY = null;
    if (moved > 5) return;
    const [lx, ly] = localXY(ev);
    const { i, j } = pick(lx, ly);
    if (j >= 0 && mems[j].memory_id) { openMemDrawer(mems[j].memory_id); return; } // 星尘＝真实记忆，点击直达全文
    if (i >= 0) selectNode(i); else clearSelection(true);
  };
  const onCtx = ev => ev.preventDefault();
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('contextmenu', onCtx);
  const onCtrlStart = () => { controls.autoRotate = false; lastInteract = performance.now(); };
  const onCtrlEnd = () => { lastInteract = performance.now(); };
  controls.addEventListener('start', onCtrlStart);
  controls.addEventListener('end', onCtrlEnd);
  // chips
  const spinBtn = chips.querySelector('.gx-spin'), dustBtn = chips.querySelector('.gx-dust'), weakBtn = chips.querySelector('.gx-weak');
  spinBtn.onclick = () => { ST.spinWanted = !ST.spinWanted; spinBtn.classList.toggle('on', ST.spinWanted); controls.autoRotate = ST.spinWanted && ST.selected < 0; };
  if (dustBtn) dustBtn.onclick = () => { if (!dustPoints) return; dustPoints.visible = !dustPoints.visible; dustBtn.classList.toggle('on', dustPoints.visible); };
  weakBtn.onclick = () => { ST.weakOn = !ST.weakOn; weakBtn.classList.toggle('on', ST.weakOn); applyStates(); };
  // 工具栏复用：gt-fit→fitVisible；gt-weak→弱边；gt-arrow/relayout 在星系态隐藏（parity 表标注暂缺）
  const fitBtn = document.getElementById('gt-fit');
  if (fitBtn) fitBtn.onclick = () => fitVisible();
  const gtWeak = document.getElementById('gt-weak');
  if (gtWeak) gtWeak.onclick = () => weakBtn.onclick();
  for (const id of ['gt-arrow', 'gt-relayout']) { const b = document.getElementById(id); if (b) b.style.display = 'none'; }

  // ── 入场 ──
  const morph = { t: 0 };
  tweens.push(gsap.to(morph, { t: 1, duration: 3.2, ease: 'power2.inOut', onUpdate: () => {
    const arr = starGeo.attributes.position.array;
    for (let i = 0; i < N*3; i++) arr[i] = scatter[i]+(pos[i]-scatter[i])*morph.t;
    starGeo.attributes.position.needsUpdate = true;
  }, onComplete: () => { controls.autoRotate = ST.spinWanted; } }));
  TW(camera.position, { x:0, y:96, z:178, duration:4, ease:'power2.inOut', onComplete: () => { baseDist = camera.position.distanceTo(controls.target); updateLabels(); } });
  TW(lineUni.uFade, { value: 1, duration: 2, delay: 2 });
  if (dustUni) TW(dustUni.uFade, { value: 1, duration: 2.5, delay: 2.4 });
  const loadTimer = setTimeout(() => { loading.style.opacity = '0'; setTimeout(() => loading.remove(), 1100); }, 500);

  // ── 渲染循环 ──
  let raf = 0, nextTwinkle = 2, labelTick = 0;
  const clock = new THREE.Clock();
  applyStates();
  function loop() {
    if (destroyed) return;
    raf = requestAnimationFrame(loop);
    const t = clock.getElapsedTime();
    starUni.uTime.value = t; if (dustUni) dustUni.uTime.value = t;
    if (t > nextTwinkle && ST.selected < 0) {
      const pick2 = sorted[Math.random()*sorted.length*.03|0];
      starUni.uTwinkle.value = starSeed[pick2]*N;
      tweens.push(gsap.fromTo(starUni.uTwinkleAmp, { value: 0 }, { value: 1, duration: .5, yoyo: true, repeat: 1, ease: 'sine.inOut' }));
      nextTwinkle = t+1.5+Math.random()*4;
    }
    if (ST.spinWanted && ST.selected < 0 && performance.now()-lastInteract > 6000) controls.autoRotate = true;
    if (ring) ring.lookAt(camera.position);
    controls.update();
    if (++labelTick % 12 === 0) updateLabels();
    renderer.info.reset();
    composer.render();
    labelRenderer.render(scene, camera);
  }
  loop();
  const onRs = () => {
    const r = box(); W = Math.max(50, r.width); H = Math.max(50, r.height);
    camera.aspect = W/H; camera.updateProjectionMatrix();
    renderer.setSize(W, H, false); composer.setSize(W, H); labelRenderer.setSize(W, H);
  };
  const ro = new ResizeObserver(onRs);
  ro.observe(holder);

  // ── 桥接（控制台 toggleGraphFilter/showEntityDetail 复用）──
  window.__graphRedraw = () => { ST.filterKind = window.graphFilter ? window.graphFilter.kind : null; if (ST.selected >= 0 && !kindVisible(ST.selected)) clearSelection(false); applyStates(); fitVisible(); };
  window.__graphFocusById = id => { const i = idx.get(id); if (i != null) selectNode(i); };
  window.__graphClearSelection = () => clearSelection(true);
  window.__gxState = ST;
  window.__gxDbg = {
    N, M, E, pos, nodes, edges,
    proj: i => { camera.updateMatrixWorld(); const v = new THREE.Vector3(pos[i*3], pos[i*3+1], pos[i*3+2]).project(camera); const r = box(); return [r.left+(v.x*.5+.5)*W, r.top+(-v.y*.5+.5)*H]; },
    starState: i => starGeo.attributes.aState.array[i],
    lineState: k => lineGeo.attributes.aState.array[k*2],
    hlCount: () => hlGeo.attributes.position ? hlGeo.attributes.position.count : 0,
    target: () => controls.target.toArray().map(v => +v.toFixed(2)),
    labels: () => labelObjs.filter(l => l.visible).length,
    select: selectNode, name: i => nodes[i].name, top: sorted.slice(0, 20),
    dustProj: j => { camera.updateMatrixWorld(); const v = new THREE.Vector3(dustPos[j*3], dustPos[j*3+1], dustPos[j*3+2]).project(camera); const r = box(); return [r.left+(v.x*.5+.5)*W, r.top+(-v.y*.5+.5)*H]; },
    pickAt: (lx, ly) => pick(lx, ly), mems: () => mems,
  };

  // ── destroy 全清单（评审 Must#2）──
  function destroy() {
    destroyed = true;
    cancelAnimationFrame(raf);
    clearTimeout(loadTimer);
    for (const t of tweens) t.kill();
    gsap.killTweensOf(camera.position); gsap.killTweensOf(controls.target); gsap.killTweensOf(morph);
    ro.disconnect();
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('contextmenu', onCtx);
    controls.removeEventListener('start', onCtrlStart);
    controls.removeEventListener('end', onCtrlEnd);
    controls.dispose();
    scene.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose()); }
    });
    composer.passes.forEach(p => { if (p.dispose) p.dispose(); });
    rtHDR.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove(); labelRenderer.domElement.remove();
    hud.remove(); chips.remove(); tip.remove(); loading.remove();
    if (window.__gxDbg) window.__gxDbg = null;
    if (window.__gxState) window.__gxState = null;
  }
  window.__gxInstance = { destroy };
  return window.__gxInstance;
};