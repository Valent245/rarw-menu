import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
// Adapted from the artifact "Pinta la estatua 3D". three.js is served from vendor/ (no CDN).

const vista = document.getElementById('vista'), estado = document.getElementById('estado');
// Modo pantalla (app "mascota" del kiosco): solo mirar. Sin tocar, sin guardar; sigue a la nube por el panel.
// Con ?recuadro es la mascota del recuadro del inicio (apps/menu/matriz.js): 128x64, la dibuja quien la llama.
const recuadro = new URLSearchParams(location.search).has('recuadro');
const pantalla = !!window.RARW_PANTALLA || recuadro;
if (pantalla) vista.style.pointerEvents = 'none';
let avisoTimer;
function aviso(texto = '', fijo = false) {
  clearTimeout(avisoTimer);
  estado.textContent = texto;
  if (texto && !fijo) avisoTimer = setTimeout(() => estado.textContent = '', 5000);
}

const renderer = new THREE.WebGLRenderer({antialias:false, alpha:true});
vista.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x6b5a9a, 2));
const sol = new THREE.DirectionalLight(0xfff4e0, 1.3);
sol.position.set(2, 3, 4);
scene.add(sol);

// Efecto PS1: vértices que "saltan" a una rejilla de píxeles y color de 15 bits con tramado
const snap = {value: new THREE.Vector2(80, 60)};
function psx(mat, capa = null) {
  mat.customProgramCacheKey = () => capa ? 'psx-capa' : 'psx';
  mat.onBeforeCompile = sh => {
    sh.uniforms.uSnap = snap;
    sh.vertexShader = 'uniform vec2 uSnap;\n' + sh.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>
      gl_Position.xy = floor(gl_Position.xy / gl_Position.w * uSnap + 0.5) / uSnap * gl_Position.w;`);
    if (capa) {
      // Capa de pintura: una textura propia que se mezcla encima del color del modelo, con las UV originales
      sh.uniforms.uPintura = {value: capa.tex};
      sh.vertexShader = 'attribute vec2 uvPintura;\nvarying vec2 vUvPintura;\n' + sh.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvUvPintura = uvPintura;');
      sh.fragmentShader = 'uniform sampler2D uPintura;\nvarying vec2 vUvPintura;\n' + sh.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\nvec4 pinta = texture2D(uPintura, vUvPintura);\ndiffuseColor.rgb = mix(diffuseColor.rgb, pinta.rgb, pinta.a);');
    }
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>',
      `#include <dithering_fragment>
      const float B[16] = float[16](0.,8.,2.,10.,12.,4.,14.,6.,3.,11.,1.,9.,15.,7.,13.,5.);
      ivec2 q = ivec2(mod(gl_FragCoord.xy, 4.0));
      gl_FragColor.rgb = floor(gl_FragColor.rgb * 31.0 + (B[q.x + q.y * 4] + 0.5) / 16.0) / 31.0;`);
  };
  return mat;
}

const figura = new THREE.Group();
scene.add(figura);
const grupo = new THREE.Group();
figura.add(grupo);
let piezas = [];

// Pedestal a cuadros (no se pinta)
const cuadros = document.createElement('canvas');
cuadros.width = cuadros.height = 8;
const cc = cuadros.getContext('2d');
for (let i = 0; i < 64; i++) { cc.fillStyle = (i + (i >> 3)) % 2 ? '#6d6a8a' : '#57547a'; cc.fillRect(i % 8, i >> 3, 1, 1); }
const texPed = new THREE.CanvasTexture(cuadros);
texPed.magFilter = texPed.minFilter = THREE.NearestFilter;
texPed.colorSpace = THREE.SRGBColorSpace;
const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(.85, .95, .3, 8), psx(new THREE.MeshLambertMaterial({map: texPed})));
pedestal.position.y = -1.45;
figura.add(pedestal);
if (recuadro) pedestal.visible = false; // en el recuadro camina: el pedestal no la sigue

// Una capa de pintura por material original (las mallas que comparten material comparten capa)
const TAM_CAPA = 1024, ANCHO_CAPA = TAM_CAPA * 2; // mitad izquierda y derecha del modelo
let capas = new Map();
function capaDe(m) {
  if (capas.has(m.uuid)) return capas.get(m.uuid);
  const cv = document.createElement('canvas');
  cv.width = ANCHO_CAPA; cv.height = TAM_CAPA;
  const ctx = cv.getContext('2d');
  const tex = new THREE.CanvasTexture(cv);
  tex.flipY = false;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  // img es lo que se ve; pint (pintura) y txt (textos) se crean solo cuando la capa recibe su primer texto
  const capa = {cv, ctx, img: ctx.createImageData(ANCHO_CAPA, TAM_CAPA), tex, sucia: null, pint: null, txt: null};
  capas.set(m.uuid, capa);
  return capa;
}

// Materiales PS1 (con la textura original) y colores base por vértice, según el material de cada grupo
function materialesPintables(o, g) {
  const g0 = o.geometry, n = g0.attributes.position.count;
  // Materiales propios (con su textura) y colores base por vértice según el material de cada grupo
  const mats = [].concat(o.material);
  const nuevos = mats.map(m => {
    if (m.map) { m.map.magFilter = THREE.NearestFilter; }
    const capa = g0.attributes.uv ? capaDe(m) : null;
    const nm = psx(new THREE.MeshLambertMaterial({vertexColors: true, map: m.map || null, side: m.side ?? THREE.FrontSide,
      transparent: !!m.transparent, opacity: m.opacity ?? 1, alphaTest: m.alphaTest || 0}), capa);
    nm.userData.capa = capa;
    nm.name = m.name;
    return nm;
  });
  const base = new Float32Array(n*3), c = new THREE.Color(), vc = g0.attributes.color;
  const pintarRango = (desde, cuantos, m) => {
    const col = m.color || new THREE.Color(1, 1, 1);
    for (let k = desde; k < desde + cuantos; k++) {
      const i = g0.index ? g0.index.getX(k) : k;
      if (i >= n) continue;
      c.copy(col);
      if (vc && m.vertexColors) c.multiply(new THREE.Color().fromBufferAttribute(vc, i));
      c.toArray(base, i*3);
    }
  };
  const total = g0.index ? g0.index.count : n;
  if (g0.groups.length && Array.isArray(o.material)) for (const gr of g0.groups) pintarRango(gr.start, Math.min(gr.count, total - gr.start), mats[gr.materialIndex] || mats[0]);
  else pintarRango(0, total, mats[0]);
  g.setAttribute('color', new THREE.BufferAttribute(base.slice(), 3));
  // Para pintar en textura: UV propias y el material de cada triángulo
  if (g0.attributes.uv) {
    // Muchos modelos tienen UV en espejo (los dos lados usan la misma parte de la textura).
    // Para que la pintura no salga simétrica, cada lado del modelo pinta en su propia mitad de la capa.
    const uv = g0.attributes.uv, P0 = g0.attributes.position, up = new Float32Array(uv.count * 2);
    g0.computeBoundingBox();
    const medioX = (g0.boundingBox.min.x + g0.boundingBox.max.x) / 2;
    for (let t = 0; t < uv.count; t += 3) {
      const lado = (P0.getX(t) + P0.getX(t+1) + P0.getX(t+2)) / 3 < medioX ? 0 : .5;
      for (let j = t; j < Math.min(t + 3, uv.count); j++) {
        const u = uv.getX(j), v = uv.getY(j);
        up[j*2] = (u - Math.floor(u)) * .5 + lado;
        up[j*2+1] = v - Math.floor(v);
      }
    }
    g.setAttribute('uvPintura', new THREE.BufferAttribute(up, 2));
    const tris = total / 3, triMat = new Uint8Array(tris);
    if (g0.groups.length && Array.isArray(o.material)) for (const gr of g0.groups) triMat.fill(gr.materialIndex, gr.start / 3, Math.min(tris, (gr.start + gr.count) / 3));
    g.userData.triMat = triMat;
    g.userData.capas = nuevos.map(x => x.userData.capa);
  }
  return {nuevos, base};
}

// ---------- Convertir cualquier escena cargada en piezas pintables ----------
// Cada malla se "hornea" en su pose actual (también las que tienen esqueleto) y se pinta por vértice.
function hornear(raiz) {
  raiz.updateMatrixWorld(true);
  const salida = [], v = new THREE.Vector3();
  raiz.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes.position) return;
    const g0 = o.geometry, n = g0.attributes.position.count;
    const g = new THREE.BufferGeometry();
    const pos = new Float32Array(n*3);
    for (let i = 0; i < n; i++) { o.getVertexPosition(i, v); v.applyMatrix4(o.matrixWorld).toArray(pos, i*3); }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    if (g0.index) g.setIndex(g0.index.clone());
    if (g0.attributes.uv) g.setAttribute('uv', g0.attributes.uv.clone());
    if (g0.attributes.normal && !o.isSkinnedMesh) {
      g.setAttribute('normal', g0.attributes.normal.clone());
      g.attributes.normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(o.matrixWorld));
    } else g.computeVertexNormals();
    for (const gr of g0.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);

    const {nuevos, base} = materialesPintables(o, g);
    const malla = new THREE.Mesh(g, Array.isArray(o.material) ? nuevos : nuevos[0]);
    malla.userData.base = base;
    salida.push(malla);
  });
  return salida;
}

function encajarAnimado() {
  envoltorio.scale.setScalar(1); envoltorio.position.set(0, 0, 0);
  const rotFig = figura.rotation.clone(); figura.rotation.set(0, 0, 0);
  figura.updateMatrixWorld(true);
  const caja = new THREE.Box3().setFromObject(envoltorio, true), t = caja.getSize(new THREE.Vector3());
  const esc = Math.min(2.75 / (t.y || 1), 2.2 / (t.x || 1), 2.2 / (t.z || 1));
  envoltorio.scale.setScalar(esc);
  envoltorio.position.set(-(caja.min.x + caja.max.x)/2 * esc, -1.3 - caja.min.y * esc, -(caja.min.z + caja.max.z)/2 * esc);
  figura.rotation.copy(rotFig);
}
// Escalar y apoyar todo sobre el pedestal
function encajar() {
  const caja = new THREE.Box3();
  for (const p of piezas) { p.geometry.computeBoundingBox(); caja.union(p.geometry.boundingBox); }
  const t = caja.getSize(new THREE.Vector3());
  const esc = Math.min(2.75 / (t.y || 1), 2.2 / (t.x || 1), 2.2 / (t.z || 1));
  const m = new THREE.Matrix4().makeScale(esc, esc, esc).multiply(new THREE.Matrix4().makeTranslation(
    -(caja.min.x + caja.max.x)/2, -caja.min.y - 1.3/esc, -(caja.min.z + caja.max.z)/2));
  for (const p of piezas) { p.geometry.applyMatrix4(m); p.geometry.computeBoundingSphere(); }
}

let mezclador = null, envoltorio = null;
// Clips por nombre: Idle de base, Feliz de vez en cuando y al soltar el pincel, Caminar en el paseo del recuadro.
// Un modelo sin esos nombres se queda con su Idle (o su primer clip) y nada más.
let acciones = {}, clipActual = null, proximoFeliz = 0, pasoNatural = 0;
const azarEntre = (a, b) => a + Math.random() * (b - a);
function prepararClips(clips) {
  acciones = {};
  for (const c of clips) acciones[c.name] = mezclador.clipAction(c);
  acciones.Idle = acciones.Idle || mezclador.clipAction(clips.find(c => /idle/i.test(c.name)) || clips[0]);
  for (const a of [acciones.Feliz, acciones.Girar]) if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; }
  mezclador.addEventListener('finished', e => { if (e.action === acciones.Feliz && clipActual === 'Feliz') ponerClip('Idle'); });
  acciones.Idle.play(); clipActual = 'Idle';
  proximoFeliz = performance.now() + azarEntre(20000, 40000);
}
function ponerClip(nombre, fundido = .4) {
  const a = acciones[nombre];
  if (!a || nombre === clipActual) return;
  a.reset().play();
  if (fundido) acciones[clipActual]?.crossFadeTo(a, fundido, false);
  else acciones[clipActual]?.stop(); // cambio en seco (al terminar Girar, cuando la figura ya se dio vuelta)
  clipActual = nombre;
  if (nombre === 'Feliz') proximoFeliz = performance.now() + azarEntre(20000, 40000);
}
function limpiar() {
  for (const p of piezas) { [].concat(p.material).forEach(m => m.dispose()); if (!p.isSkinnedMesh) p.geometry.dispose(); }
  if (mezclador) mezclador.stopAllAction();
  mezclador = envoltorio = null; acciones = {}; clipActual = null; pasoNatural = 0;
  for (const c of capas.values()) c.tex.dispose();
  capas = new Map();
  textos.length = 0; listarTextos();
  grupo.clear();
}
function mostrar(raiz, {girar = 0, clips = []} = {}) {
  // Geometría sin índices: así cada triángulo puede tener sus propias UV de pintura
  raiz.traverse(o => { if (o.isMesh && o.geometry?.index && o.geometry.attributes.uv) o.geometry = o.geometry.toNonIndexed(); });
  proxies = null;
  let animado = false;
  raiz.traverse(o => { if (o.isSkinnedMesh) animado = true; });
  animado = animado && clips.length > 0;
  if (animado) {
    // Con esqueleto y animación: se conserva el modelo tal cual y se reproduce su animación
    const mallas = [];
    raiz.traverse(o => { if (o.isMesh && o.geometry?.attributes.position) mallas.push(o); });
    limpiar();
    for (const o of mallas) {
      const {nuevos, base} = materialesPintables(o, o.geometry);
      o.material = Array.isArray(o.material) ? nuevos : nuevos[0];
      o.userData.base = base;
      o.frustumCulled = false;
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
      o.geometry.computeBoundingSphere();
    }
    piezas = mallas;
    envoltorio = new THREE.Group();
    envoltorio.add(raiz);
    grupo.add(envoltorio);
    mezclador = new THREE.AnimationMixer(raiz);
    prepararClips(clips);
    mezclador.update(0);
    if (girar) raiz.rotation.x += girar;
    encajarAnimado();
    // el clip Caminar avanza 1,45 m por vuelta (se le quitó el avance al exportarlo): el paseo va a esa velocidad
    if (acciones.Caminar) pasoNatural = 1.45 * envoltorio.scale.x / acciones.Caminar.getClip().duration;
  } else {
    limpiar();
    const nuevas = hornear(raiz);
    if (!nuevas.length) throw new Error('el archivo no tiene mallas');
    piezas = nuevas;
    if (girar) for (const p of piezas) p.geometry.rotateX(girar);
    encajar();
    grupo.add(...piezas);
  }
  document.getElementById('pausa').hidden = !mezclador;
  rellenarBordes();
  // Ropa: piezas cuyo material es ropa_remera o ropa_short; se ponen y se quitan con sus botones.
  // Accesorios: piezas con material acc_<nombre> (este modelo todavía no tiene); cada uno recibe su botón solo.
  for (const p of piezas) {
    const n = [].concat(p.material).map(m => m.name).find(x => x.startsWith('ropa_') || x.startsWith('acc_'));
    p.userData.ropa = n ? n.replace(/^ropa_/, '').replace(/\.\d+$/, '') : null;
  }
  ponerAccesorios([...new Set(piezas.map(p => p.userData.ropa).filter(n => n && n.startsWith('acc_')))]);
  ponerRopa([...new Set(piezas.map(p => p.userData.ropa).filter(n => n && !n.startsWith('acc_')))]);
  figura.rotation.set(0, 0, 0);
  prepararCaras();
  const verts = piezas.reduce((a, p) => a + p.geometry.attributes.position.count, 0);
  return verts;
}

// ---------- Caras del personaje ----------
// La textura de la cara es un atlas de 8 expresiones (2 columnas x 4 filas): se cambia desplazando la UV,
// igual que el grupo UV_animation del .blend (modo 0-3 columna izquierda, 4-7 columna derecha).
const materiales = nombreMat => piezas.flatMap(p => [].concat(p.material)).filter(m => m.name.startsWith(nombreMat));
// Expresiones automáticas: casi siempre la cara 1, y cada tanto un parpadeo (cara 5) o un guiño (caras 3 y 4)
let temporizadorCaras = null, carasApi = null;
// Reacción mientras se pinta: la cara depende de la zona del cuerpo, de la velocidad y de cuánto tiempo sigues en la misma zona
let zona = null, zonaDesde = 0, ultimoToque = null, mirarA = null;
function reaccionar(q) {
  if (!carasApi || !q.visto) return;
  const pF = figura.worldToLocal(q.visto.p.clone());
  const nF = q.visto.n.clone().transformDirection(new THREE.Matrix4().copy(figura.matrixWorld).invert());
  const x = Math.abs(pF.x), y = pF.y, ahora = performance.now(); // la figura mide de -1,3 (pies) a 1,45 (cabeza)
  mirarA = pF; // la cabeza sigue al pincel
  let k, z;
  if (y > .8) { z = nF.z > .3 && y < 1.25 ? 'cara' : 'pelo'; k = z === 'cara' ? 5 : 7; } // cara: enojada · pelo: contenta
  else if (x > .33 && y > -.35) { z = 'brazos'; k = 6; }                              // brazos y manos: mira
  else if (y > .3) { z = 'pecho'; k = 1; }                                             // pecho: sorpresa
  else if (y > -.15) { z = 'cadera'; k = 1; }                                          // cadera: asombro
  else { z = y < -1 ? 'pies' : 'piernas'; k = 2; }                                     // piernas y pies: guiño
  const vel = ultimoToque && ahora > ultimoToque.t ? ultimoToque.p.distanceTo(pF) / ((ahora - ultimoToque.t) / 1000) : 0;
  ultimoToque = {p: pF, t: ahora};
  if (z !== zona) { zona = z; zonaDesde = ahora; }
  // cosquillas: pintar rápido en los pies o en los costados la hace reír (contenta y guiño, alternando)
  if (vel > 1.2 && (z === 'pies' || (z === 'pecho' && x > .2))) k = Math.floor(ahora / 140) % 2 ? 7 : 2;
  else if (ahora - zonaDesde > 4000) k = z === 'cara' ? 4 : 5; // mucho rato en la misma zona: se enoja (en la cara cierra los ojos)
  carasApi.reaccion(k);
}
// Al soltar el pincel sonríe un momento y vuelve a su cara de siempre
function soltarReaccion(sonrisa = true) {
  zona = ultimoToque = mirarA = null;
  if (carasApi) carasApi.soltar(sonrisa);
  if (sonrisa) ponerClip('Feliz');
}
function prepararCaras() {
  carasApi = null;
  // three.js quita los ":" de los nombres: mixamorig:Head llega como mixamorigHead (headx era el del rig anterior)
  cabeza = figura.getObjectByName('mixamorigHead') || figura.getObjectByName('headx') || figura.getObjectByName('head.x') || null;
  cabezaLista = false;
  clearTimeout(temporizadorCaras);
  const cara = materiales('girl_face').find(m => m.map);
  if (!cara) return;
  const ponerCara = k => cara.map.offset.set((k >= 4 ? 1 : 0) * .5, (k % 4) * .25);
  const azar = (a, b) => a + Math.random() * (b - a);
  const siguiente = () => {
    ponerCara(0);
    temporizadorCaras = setTimeout(() => {
      const r = Math.random();
      if (r < .6) {                       // parpadeo, a veces doble
        ponerCara(4);
        const doble = Math.random() < .25;
        temporizadorCaras = setTimeout(() => {
          if (!doble) return siguiente();
          ponerCara(0);
          temporizadorCaras = setTimeout(() => { ponerCara(4); temporizadorCaras = setTimeout(siguiente, azar(110, 160)); }, azar(120, 200));
        }, azar(110, 170));
      } else {                            // guiños, a veces mira de reojo o sonríe sola
        ponerCara(r < .75 ? 2 : r < .82 ? 3 : r < .92 ? 6 : 7);
        temporizadorCaras = setTimeout(siguiente, azar(450, 900));
      }
    }, azar(1800, 4500));
  };
  let reaccionando = false;
  carasApi = {
    reaccion(k) { clearTimeout(temporizadorCaras); reaccionando = true; ponerCara(k); },
    soltar(sonrisa) {
      if (!reaccionando) return;
      reaccionando = false; clearTimeout(temporizadorCaras);
      if (sonrisa) ponerCara(7);
      temporizadorCaras = setTimeout(siguiente, 900);
    }
  };
  siguiente();
}
// Cabeza viva: mira al pincel mientras pintas y, si no, mira a su alrededor cada tanto (hueso mixamorig:Head del modelo).
// La dirección se calcula en el espacio del hueso, así no importa hacia dónde gira la estatua ni cómo está armado el hueso.
let cabeza = null, cabezaLista = false, mirarSola = null, proximaMirada = 0;
const cabezaBase = new THREE.Quaternion(), giroCabeza = new THREE.Quaternion(), giroMeta = new THREE.Quaternion(), qInv = new THREE.Quaternion();
const vCabeza = new THREE.Vector3(), vFrente = new THREE.Vector3(), vMeta = new THREE.Vector3(), SIN_GIRO = new THREE.Quaternion();
// Antes de animar se saca el giro del cuadro anterior: el mezclador de three.js solo reescribe el hueso cuando
// su valor cambia, y la animación Idle queda quieta un instante al empezar cada vuelta. Sin esto el giro se
// sumaba dos veces y la cabeza saltaba 30-60° cada 2 segundos.
function quitarGiroCabeza() { if (cabeza && cabezaLista) cabeza.quaternion.copy(cabezaBase); }
function moverCabeza(dt) {
  if (!cabeza) return;
  cabezaBase.copy(cabeza.quaternion); cabezaLista = true; // pose de la animación, sin nuestro giro
  if (!mirarA && performance.now() > proximaMirada) {
    proximaMirada = performance.now() + 2000 + Math.random() * 3500;
    mirarSola = Math.random() < .4 ? null : new THREE.Vector3((Math.random() - .5) * 3, .9 + (Math.random() - .3) * .8, 2.5);
  }
  const meta = mirarA || mirarSola; // en el espacio de la figura
  giroMeta.identity();
  if (meta) {
    cabeza.updateWorldMatrix(true, false);
    cabeza.getWorldPosition(vCabeza);
    cabeza.getWorldQuaternion(qInv).invert();
    vFrente.set(0, 0, 1).transformDirection(figura.matrixWorld).applyQuaternion(qInv);       // hacia dónde mira ahora
    vMeta.copy(meta).applyMatrix4(figura.matrixWorld).sub(vCabeza).normalize().applyQuaternion(qInv); // hacia dónde tiene que mirar
    giroMeta.setFromUnitVectors(vFrente, vMeta);
    const angulo = 2 * Math.acos(Math.min(1, Math.abs(giroMeta.w)));
    if (angulo > .6) giroMeta.slerpQuaternions(SIN_GIRO, giroMeta.clone(), .6 / angulo); // gira la cabeza, no el cuello entero
  }
  giroCabeza.slerp(giroMeta, Math.min(1, dt * 6));
  cabeza.quaternion.multiply(giroCabeza);
}

// Costuras: alrededor de cada pieza de la textura hay fondo, y la tarjeta de video lo mezcla en los bordes.
// Se marca qué píxeles cubren las UV del modelo y se extiende el color de cada pieza unos píxeles hacia afuera.
function rellenarBordes() {
  const porMapa = new Map();
  for (const p of piezas) {
    const g = p.geometry, uv = g.attributes.uv;
    if (!uv) continue;
    const mats = [].concat(p.material), triMat = g.userData.triMat;
    for (let t = 0; t < uv.count / 3; t++) {
      const m = mats[triMat ? triMat[t] : 0] || mats[0];
      if (!m.map || !m.map.image || m.name.startsWith('girl_face')) continue; // la cara cambia de expresión moviendo la UV
      if (!porMapa.has(m.map)) porMapa.set(m.map, []);
      porMapa.get(m.map).push(uv.array, t);
    }
  }
  for (const [mapa, lista] of porMapa) {
    const img = mapa.image, W = img.width, H = img.height;
    if (!W || !H || mapa.userData.rellenado) continue;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const datos = ctx.getImageData(0, 0, W, H), d = datos.data, cubre = new Uint8Array(W * H);
    for (let k = 0; k < lista.length; k += 2) {
      const a = lista[k], t = lista[k+1];
      const x0 = a[t*6]*W, y0 = a[t*6+1]*H, x1 = a[t*6+2]*W, y1 = a[t*6+3]*H, x2 = a[t*6+4]*W, y2 = a[t*6+5]*H;
      const den = (y1 - y2)*(x0 - x2) + (x2 - x1)*(y0 - y2);
      if (Math.abs(den) < 1e-9) continue;
      const ax = Math.max(0, Math.floor(Math.min(x0, x1, x2))), bx = Math.min(W-1, Math.ceil(Math.max(x0, x1, x2)));
      const ay = Math.max(0, Math.floor(Math.min(y0, y1, y2))), by = Math.min(H-1, Math.ceil(Math.max(y0, y1, y2)));
      for (let y = ay; y <= by; y++) for (let x = ax; x <= bx; x++) {
        const px = x + .5, py = y + .5;
        const w0 = ((y1 - y2)*(px - x2) + (x2 - x1)*(py - y2)) / den, w1 = ((y2 - y0)*(px - x2) + (x0 - x2)*(py - y2)) / den;
        if (w0 >= -.02 && w1 >= -.02 && 1 - w0 - w1 >= -.02) cubre[y*W + x] = 1;
      }
    }
    // el borde de cada pieza (2 píxeles) también se repinta: ahí la compresión JPEG deja manchas claras
    for (let paso = 0; paso < 2; paso++) {
      const quitar = [];
      for (let i = 0; i < W*H; i++) if (cubre[i]) {
        const x = i % W, y = (i / W) | 0;
        if ((x > 0 && !cubre[i-1]) || (x < W-1 && !cubre[i+1]) || (y > 0 && !cubre[i-W]) || (y < H-1 && !cubre[i+W])) quitar.push(i);
      }
      for (const i of quitar) cubre[i] = 0;
    }
    // los píxeles de fondo junto a una pieza toman el color de su vecino, 10 pasadas
    let borde = [];
    for (let i = 0; i < W*H; i++) if (!cubre[i]) {
      const x = i % W, y = (i / W) | 0;
      if ((x > 0 && cubre[i-1]) || (x < W-1 && cubre[i+1]) || (y > 0 && cubre[i-W]) || (y < H-1 && cubre[i+W])) borde.push(i);
    }
    for (let paso = 0; paso < 10 && borde.length; paso++) {
      const nuevos = [];
      for (const i of borde) {
        if (cubre[i]) continue;
        const x = i % W, y = (i / W) | 0, vec = [x > 0 ? i-1 : -1, x < W-1 ? i+1 : -1, y > 0 ? i-W : -1, y < H-1 ? i+W : -1];
        const j = vec.find(v => v >= 0 && cubre[v] === 1);
        if (j === undefined) continue;
        d[i*4] = d[j*4]; d[i*4+1] = d[j*4+1]; d[i*4+2] = d[j*4+2]; d[i*4+3] = d[j*4+3];
        nuevos.push(i);
      }
      for (const i of nuevos) cubre[i] = 1;
      borde = [];
      for (const i of nuevos) {
        const x = i % W, y = (i / W) | 0;
        for (const v of [x > 0 ? i-1 : -1, x < W-1 ? i+1 : -1, y > 0 ? i-W : -1, y < H-1 ? i+W : -1]) if (v >= 0 && !cubre[v]) borde.push(v);
      }
      borde = [...new Set(borde)];
    }
    ctx.putImageData(datos, 0, 0);
    mapa.image = cv;
    mapa.minFilter = THREE.NearestFilter; // sin versiones reducidas que mezclen el fondo (y más fiel a la PS1)
    mapa.generateMipmaps = false;
    mapa.userData.rellenado = true;
    mapa.needsUpdate = true;
  }
}

function borrar() {
  for (const c of capas.values()) { c.img.data.fill(0); c.pint = c.txt = null; c.ctx.clearRect(0, 0, ANCHO_CAPA, TAM_CAPA); c.tex.needsUpdate = true; }
  textos.length = 0; listarTextos();
  for (const p of piezas) { p.geometry.attributes.color.array.set(p.userData.base); p.geometry.attributes.color.needsUpdate = true; }
}

// ---------- Leer archivos ----------
function leerGLB(buf) {
  return new Promise((ok, mal) => {
    // Las texturas se cargan como <img>, no con fetch, para que funcionen dentro de la página
    const cib = window.createImageBitmap;
    try {
      window.createImageBitmap = undefined;
      const l = new GLTFLoader();
      l.parse(buf, '', g => { g.scene.animations = g.animations; ok(g.scene); }, mal);
    } catch (e) { mal(e); } finally { window.createImageBitmap = cib; }
  });
}
// "Borrar todo" pregunta antes, dentro de la página
const confirmar = document.getElementById('confirmar');
document.getElementById('borrar').onclick = () => { confirmar.hidden = !confirmar.hidden; actualizarAjustes(); };
document.getElementById('noBorrar').onclick = () => { confirmar.hidden = true; actualizarAjustes(); };
document.getElementById('siBorrar').onclick = () => {
  confirmar.hidden = true;
  actualizarAjustes();
  borrar();
  cambio();
  if (!carasApi) return; // sorpresa y después contenta, como recién bañada
  carasApi.reaccion(1);
  clearTimeout(reaccionRopa);
  reaccionRopa = setTimeout(() => { carasApi.reaccion(7); reaccionRopa = setTimeout(() => soltarReaccion(false), 900); }, 500);
};
function cambiarPrenda(id, e) {
  const on = !e.currentTarget.classList.contains('on');
  e.currentTarget.classList.toggle('on', on);
  e.currentTarget.setAttribute('aria-pressed', on);
  for (const p of piezas) if (p.userData.ropa === id) p.visible = on;
  cambio();
  proxies = null;
  // Reacción al vestirla o desvestirla
  // poner remera: contenta · quitar: enojada · poner short: guiño · quitar: asombro · otras prendas: contenta / asombro
  const cara = id.startsWith('acc_') ? undefined : ({remera: on ? 7 : 5, short: on ? 2 : 1}[id] ?? (on ? 7 : 1));
  if (carasApi && cara !== undefined) { carasApi.reaccion(cara); clearTimeout(reaccionRopa); reaccionRopa = setTimeout(() => soltarReaccion(false), 1500); }
}
// Columnas de ropa: cada prenda (material ropa_<nombre>) va a la columna cuyo prefijo coincide con su nombre.
// Para sumar una prenda nueva alcanza con exportar el modelo con material ropa_campera, ropa_medias, etc.
const COLUMNAS_ROPA = [
  {titulo: 'Camperas', icono: '🧥', prefijos: ['campera', 'buzo', 'saco', 'chaqueta']},
  {titulo: 'Remeras', icono: '👕', prefijos: ['remera', 'camisa', 'top', 'musculosa']},
  {titulo: 'Shorts / Pantal.', icono: '🩳', prefijos: ['short', 'pantalon', 'jean', 'pollera', 'falda']},
  {titulo: 'Ropa interior', icono: '🩲', prefijos: ['interior', 'corpino', 'bombacha', 'calzon']},
  {titulo: 'Medias', icono: '🧦', prefijos: ['medias', 'media']},
];
function ponerRopa(nombres) {
  const caja = document.getElementById('columnasRopa');
  caja.replaceChildren();
  for (const col of COLUMNAS_ROPA) {
    const sec = document.createElement('section');
    const fila = Object.assign(document.createElement('div'), {className: 'fila'});
    sec.append(Object.assign(document.createElement('h4'), {textContent: col.titulo}), fila);
    // shortcut: una prenda que no coincide con ningún prefijo va a Remeras; sumar su prefijo arriba si pasa
    const mias = nombres.filter(n => (COLUMNAS_ROPA.find(c => c.prefijos.some(p => n.startsWith(p))) || COLUMNAS_ROPA[1]) === col);
    for (const id of mias) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ic on'; b.setAttribute('aria-pressed', 'true');
      b.append(col.icono, Object.assign(document.createElement('small'), {textContent: id[0].toUpperCase() + id.slice(1).replace(/_/g, ' ')}));
      b.dataset.prenda = id;
      b.onclick = e => cambiarPrenda(id, e);
      fila.append(b);
    }
    if (!mias.length) fila.append(Object.assign(document.createElement('p'), {className: 'pronto', textContent: 'Próximamente'}));
    caja.append(sec);
  }
}
const grupoAcc = document.querySelector('[data-grupo="accesorio"]');
function ponerAccesorios(nombres) {
  grupoAcc.querySelectorAll('.ic').forEach(b => b.remove());
  grupoAcc.querySelector('.pronto').hidden = nombres.length > 0;
  for (const id of nombres) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ic on'; b.setAttribute('aria-pressed', 'true');
    b.append('💍', Object.assign(document.createElement('small'), {textContent: id.slice(4).replace(/_/g, ' ')}));
    b.dataset.prenda = id;
    b.onclick = e => cambiarPrenda(id, e);
    grupoAcc.append(b);
  }
}
// Categorías a la izquierda de la figura: cada una muestra su fila de íconos abajo
const botonesCat = document.querySelectorAll('#categorias button');
// Jugar: las secciones del bot (el formulario) y el botón Enviar solo se ven ahí; lo marcado se conserva al cambiar
function mostrarJugar(on) {
  if (on) guardarYa(); // Enviar cierra la página: que no quede nada sin guardar
  document.getElementById('f').hidden = !on;
  const mb = window.Telegram?.WebApp?.MainButton;
  if (mb) on ? mb.show() : mb.hide();
}
mostrarJugar(false);
for (const b of botonesCat) b.onclick = () => {
  mostrarJugar(b.dataset.cat === 'jugar');
  for (const o of botonesCat) o.classList.toggle('on', o === b);
  for (const g of document.querySelectorAll('[data-grupo]')) g.hidden = g.dataset.grupo !== b.dataset.cat;
  confirmar.hidden = true;
  document.getElementById('iconos').scrollLeft = 0;
  actualizarAjustes();
};
// Tamaño con Pincel, Borrador y Texto; color con Pincel y Texto; la fila y la lista de textos solo con Texto
function actualizarAjustes() {
  const enPincel = document.querySelector('[data-cat="pincel"]').classList.contains('on') && confirmar.hidden;
  document.getElementById('ajustes').hidden = !enPincel;
  document.getElementById('filaColor').hidden = herramienta === 'borrador';
  document.getElementById('filaTexto').hidden = document.getElementById('listaTextos').hidden = !(enPincel && herramienta === 'texto');
}
let reaccionRopa = null;
let pausado = false;
document.getElementById('pausa').onclick = e => {
  pausado = !pausado;
  e.currentTarget.textContent = pausado ? '▶' : '⏸';
  e.currentTarget.setAttribute('aria-label', pausado ? 'Seguir la animación' : 'Pausar la animación');
};

// Personaje por defecto (exportado del .blend sin el contorno; esqueleto y clips de Mixamo).
// Subir ?v= al cambiar el modelo: Telegram puede guardar el viejo en caché.
fetch('estatua.glb?v=17').then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }).then(async buf => {
  const raiz = await leerGLB(buf);
  if (!piezas.length) mostrar(raiz, {clips: raiz.animations});
  if (nube) await cargarNube();
  if (estado.textContent === 'Cargando estatua…') aviso();
}).catch(() => aviso('No se pudo cargar el personaje.'));

// ---------- Colores ----------
const color = new THREE.Color('#e53935');
let colorBytes = [0xe5, 0x39, 0x35];
function elegir(hex) {
  color.set(hex);
  colorBytes = [parseInt(hex.slice(1,3),16), parseInt(hex.slice(3,5),16), parseInt(hex.slice(5,7),16)];
}
document.getElementById('libre').oninput = e => elegir(e.target.value);

// ---------- Pintar y girar ----------
const rayo = new THREE.Raycaster();
// Para tocar el modelo animado se usa una copia fija de su forma, calculada una vez al empezar cada trazo
// (deformar todo el esqueleto en cada paso del pincel era lo que trababa la pintura)
let proxies = null;
const matProxy = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
function prepararProxies() {
  const v = new THREE.Vector3();
  proxies = piezas.filter(o => o.visible).map(o => {
    if (!o.isSkinnedMesh) return o;
    const P = o.geometry.attributes.position, arr = new Float32Array(P.count * 3);
    for (let i = 0; i < P.count; i++) o.getVertexPosition(i, v).applyMatrix4(o.matrixWorld).toArray(arr, i*3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, matProxy);
    m.userData.original = o;
    m.updateMatrixWorld();
    return m;
  });
}
function tocar(x, y) {
  if (!piezas.length) return null;
  if (!proxies) prepararProxies();
  const r = renderer.domElement.getBoundingClientRect();
  rayo.setFromCamera(new THREE.Vector2((x-r.left)/r.width*2-1, -(y-r.top)/r.height*2+1), camera);
  return rayo.intersectObjects(proxies, false)[0];
}
// Pinta en la capa de textura todos los píxeles cuyo punto 3D (en la pose de reposo) cae dentro del pincel.
// Se recorre solo los triángulos cercanos y se rasterizan en el espacio UV.
function pintarTextura(g, p, r, nh, prueba = null, col = colorBytes) {
  const pos = g.attributes.position.array, uv = g.attributes.uvPintura.array, idx = g.index ? g.index.array : null;
  const tris = idx ? idx.length / 3 : pos.length / 9, r2 = r*r, SW = ANCHO_CAPA, SH = TAM_CAPA;
  const [cr, cg, cb] = col;
  for (let t = 0; t < tris; t++) {
    const a = idx ? idx[t*3] : t*3, b = idx ? idx[t*3+1] : t*3+1, c = idx ? idx[t*3+2] : t*3+2;
    const ax = pos[a*3], ay = pos[a*3+1], az = pos[a*3+2], bx = pos[b*3], by = pos[b*3+1], bz = pos[b*3+2], cx = pos[c*3], cy = pos[c*3+1], cz = pos[c*3+2];
    if (Math.min(ax, bx, cx) > p.x + r || Math.max(ax, bx, cx) < p.x - r || Math.min(ay, by, cy) > p.y + r || Math.max(ay, by, cy) < p.y - r ||
        Math.min(az, bz, cz) > p.z + r || Math.max(az, bz, cz) < p.z - r) continue;
    // cara de espaldas al pincel: no se pinta (evita atravesar al otro lado)
    const e1x = bx-ax, e1y = by-ay, e1z = bz-az, e2x = cx-ax, e2y = cy-ay, e2z = cz-az;
    if ((e1y*e2z - e1z*e2y)*nh.x + (e1z*e2x - e1x*e2z)*nh.y + (e1x*e2y - e1y*e2x)*nh.z < 0) continue;
    const capa = g.userData.capas[g.userData.triMat[t]] || g.userData.capas[0];
    if (!capa) continue;
    const u0 = uv[a*2]*SW, v0 = uv[a*2+1]*SH, u1 = uv[b*2]*SW, v1 = uv[b*2+1]*SH, u2 = uv[c*2]*SW, v2 = uv[c*2+1]*SH;
    const den = (v1 - v2)*(u0 - u2) + (u2 - u1)*(v0 - v2);
    if (Math.abs(den) < 1e-9) continue;
    const x0 = Math.max(0, Math.floor(Math.min(u0, u1, u2)) - 1), x1 = Math.min(SW-1, Math.ceil(Math.max(u0, u1, u2)) + 1);
    const y0 = Math.max(0, Math.floor(Math.min(v0, v1, v2)) - 1), y1 = Math.min(SH-1, Math.ceil(Math.max(v0, v1, v2)) + 1);
    const lado = Math.min(Math.hypot(u1-u0, v1-v0), Math.hypot(u2-u1, v2-v1), Math.hypot(u0-u2, v0-v2));
    const marg = -Math.min(.5, 1.5 / Math.max(lado, 1e-3)); // se pasa un poco del borde para no dejar costuras
    const d = capa.img.data;
    if (prueba && !capa.txt) { capa.pint = d.slice(); capa.txt = new Uint8ClampedArray(d.length); } // primer texto de esta capa
    const base = capa.pint || d, tx = capa.txt;
    let pintado = false;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + .5, py = y + .5;
      const w0 = ((v1 - v2)*(px - u2) + (u2 - u1)*(py - v2)) / den, w1 = ((v2 - v0)*(px - u2) + (u0 - u2)*(py - v2)) / den, w2 = 1 - w0 - w1;
      if (w0 < marg || w1 < marg || w2 < marg) continue;
      const qx = ax*w0 + bx*w1 + cx*w2 - p.x, qy = ay*w0 + by*w1 + cy*w2 - p.y, qz = az*w0 + bz*w1 + cz*w2 - p.z;
      if (prueba ? !prueba(qx, qy, qz) : qx*qx + qy*qy + qz*qz > r2) continue;
      const k = (y*SW + x)*4;
      if (prueba) { tx[k] = d[k] = cr; tx[k+1] = d[k+1] = cg; tx[k+2] = d[k+2] = cb; tx[k+3] = d[k+3] = 255; } // texto, encima de todo
      else {
        if (borrando) base[k+3] = 0; // borrador: deja ver otra vez el modelo (los textos se borran desde su lista)
        else { base[k] = cr; base[k+1] = cg; base[k+2] = cb; base[k+3] = 255; }
        if (tx) { const o = tx[k+3] ? tx : base; d[k] = o[k]; d[k+1] = o[k+1]; d[k+2] = o[k+2]; d[k+3] = o[k+3]; }
      }
      pintado = true;
    }
    if (pintado) {
      const z = capa.sucia || (capa.sucia = {x0: SW, y0: SH, x1: 0, y1: 0});
      z.x0 = Math.min(z.x0, x0); z.y0 = Math.min(z.y0, y0); z.x1 = Math.max(z.x1, x1); z.y1 = Math.max(z.y1, y1);
    }
  }
}
// Sube a la GPU solo lo pintado, una vez por movimiento
function volcarCapas() {
  for (const c of capas.values()) if (c.sucia) {
    const z = c.sucia;
    c.ctx.putImageData(c.img, 0, 0, z.x0, z.y0, z.x1 - z.x0 + 1, z.y1 - z.y0 + 1);
    c.tex.needsUpdate = true;
    c.sucia = null;
  }
}

const inv = new THREE.Matrix4(), va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
// Punto tocado en la pose de reposo de la pieza (donde vive la pintura)
function puntoEn(x, y) {
  const hit = tocar(x, y);
  if (!hit) return null;
  const o = hit.object.userData.original || hit.object;
  const visto = {p: hit.point.clone(), n: hit.face.normal.clone().transformDirection(hit.object.matrixWorld)}; // donde se ve, en la pose actual
  if (o === hit.object) return {o, pL: o.worldToLocal(hit.point.clone()), nL: hit.face.normal.clone(), visto};
  const P = o.geometry.attributes.position;
  va.fromBufferAttribute(P, hit.face.a); vb.fromBufferAttribute(P, hit.face.b); vc.fromBufferAttribute(P, hit.face.c);
  const pL = new THREE.Vector3().addScaledVector(va, hit.barycoord.x).addScaledVector(vb, hit.barycoord.y).addScaledVector(vc, hit.barycoord.z);
  const nL = new THREE.Vector3().subVectors(vb, va).cross(new THREE.Vector3().subVectors(vc, va)).normalize();
  return {o, pL, nL, visto};
}
function estampar({o, pL, nL}) {
  if (o.userData.ropa && !borrando) return; // el pincel solo pinta el cuerpo; el borrador sí limpia la ropa
  const pW = pL.clone().applyMatrix4(o.matrixWorld), nW = nL.clone().transformDirection(o.matrixWorld);
  const radio = document.getElementById('tam').value / 1000; // 0,003 a 0,012 (la figura mide 2,75)
  for (const m of piezas) {
    if (!m.visible || !!m.userData.ropa !== !!o.userData.ropa) continue; // la piel y la ropa se pintan por separado
    inv.copy(m.matrixWorld).invert();
    const p = pW.clone().applyMatrix4(inv), nh = nW.clone().transformDirection(inv);
    const r = radio / m.matrixWorld.getMaxScaleOnAxis(), r2 = r*r;
    const bs = m.geometry.boundingSphere;
    if (bs.center.distanceTo(p) > bs.radius + r) continue;
    if (m.geometry.attributes.uvPintura) { pintarTextura(m.geometry, p, r, nh); continue; }
    const pos = m.geometry.attributes.position.array, nor = m.geometry.attributes.normal.array, c = m.geometry.attributes.color;
    let cambio = false;
    for (let i = 0; i < c.count; i++) {
      const dx = pos[i*3] - p.x, dy = pos[i*3+1] - p.y, dz = pos[i*3+2] - p.z;
      if (dx*dx + dy*dy + dz*dz > r2) continue;
      if (nor[i*3]*nh.x + nor[i*3+1]*nh.y + nor[i*3+2]*nh.z < 0) continue; // no atravesar al otro lado
      if (borrando) c.setXYZ(i, m.userData.base[i*3], m.userData.base[i*3+1], m.userData.base[i*3+2]);
      else c.setXYZ(i, color.r, color.g, color.b);
      cambio = true;
    }
    if (cambio) c.needsUpdate = true;
  }
}
// ---------- Texto ----------
// El texto se dibuja en un lienzo y se proyecta sobre la superficie como una calcomanía, mirando a la cámara.
function mascaraTexto(txt) {
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d'), alto = 48;
  ctx.font = 'bold ' + alto + 'px monospace';
  cv.width = Math.max(8, Math.ceil(ctx.measureText(txt).width) + 8); cv.height = alto + 16;
  ctx.font = 'bold ' + alto + 'px monospace';
  ctx.textBaseline = 'middle'; ctx.fillStyle = '#000';
  ctx.fillText(txt, 4, cv.height / 2);
  return {a: ctx.getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height};
}
// t: {txt, col, hex, tam, k, derW, q} — se guarda para poder rehacer los textos (al borrar uno o cambiarle el tamaño)
function estamparTexto(t) {
  const mk = t.mk || (t.mk = mascaraTexto(t.txt));
  const {o, pL, nL} = t.q, derW = t.derW, altoW = t.tam * t.k, anchoW = altoW * mk.w / mk.h;
  const pW = pL.clone().applyMatrix4(o.matrixWorld), nW = nL.clone().transformDirection(o.matrixWorld);
  let alguno = false;
  for (const m of piezas) {
    if (!m.geometry.attributes.uvPintura || !m.visible || !!m.userData.ropa !== !!o.userData.ropa) continue;
    inv.copy(m.matrixWorld).invert();
    const esc = m.matrixWorld.getMaxScaleOnAxis();
    const p = pW.clone().applyMatrix4(inv), n = nW.clone().transformDirection(inv);
    const der = derW.clone().transformDirection(inv);
    der.addScaledVector(n, -der.dot(n)).normalize();
    const arr = new THREE.Vector3().crossVectors(n, der);
    const hw = anchoW / 2 / esc, hh = altoW / 2 / esc, R = Math.hypot(hw, hh);
    const bs = m.geometry.boundingSphere;
    if (bs.center.distanceTo(p) > bs.radius + R) continue;
    pintarTextura(m.geometry, p, R, n, (qx, qy, qz) => {
      const prof = qx*n.x + qy*n.y + qz*n.z;
      if (Math.abs(prof) > hh) return false;
      const sx = (qx*der.x + qy*der.y + qz*der.z) / (2*hw) + .5, sy = .5 - (qx*arr.x + qy*arr.y + qz*arr.z) / (2*hh);
      if (sx < 0 || sx >= 1 || sy < 0 || sy >= 1) return false;
      return mk.a[((sy * mk.h | 0) * mk.w + (sx * mk.w | 0)) * 4 + 3] > 110;
    }, t.col);
    alguno = true;
  }
  if (!alguno) aviso('Este modelo no tiene UV: el texto no se puede poner');
}
// ---------- Herramientas: una sola activa; el botón resaltado siempre es la herramienta en uso ----------
// (antes cada botón alternaba encendido/apagado: un doble toque o tocar el que ya estaba elegido cambiaba de herramienta sin querer)
let herramienta = 'pincel', modoTexto = false, borrando = false;
const tamanos = {pincel: 3, borrador: 6, texto: 5}; // cada herramienta recuerda su tamaño
const NOMBRE_TAM = {pincel: 'Pincel', borrador: 'Borrador', texto: 'Tamaño de letra'};
const botonesHerr = {pincel: document.getElementById('modoPincel'), borrador: document.getElementById('borrador'), texto: document.getElementById('texto')};
const campoTexto = document.getElementById('textoValor'), deslizTam = document.getElementById('tam');
function elegirHerramienta(h) {
  const cambia = h !== herramienta;
  herramienta = h; modoTexto = h === 'texto'; borrando = h === 'borrador';
  for (const [k, b] of Object.entries(botonesHerr)) { b.classList.toggle('on', k === h); b.setAttribute('aria-pressed', k === h); }
  deslizTam.value = tamanos[h];
  document.getElementById('nombreTam').textContent = NOMBRE_TAM[h];
  actualizarAjustes();
  if (!cambia) return;
  if (h === 'texto') { campoTexto.focus(); aviso('Escribe el texto y toca la figura; arrastra para ubicarlo y suelta para dejarlo. Se achica al acercarte.'); }
  else if (h === 'borrador') aviso('Borrador: pasa sobre la pintura para quitarla. Los textos se borran desde su lista, en Texto.');
}
for (const [k, b] of Object.entries(botonesHerr)) b.onclick = () => elegirHerramienta(k);
deslizTam.oninput = () => { tamanos[herramienta] = +deslizTam.value; };

// Cada texto puesto queda en una lista para borrarlo solo a él
const textos = [];
const TODA = {x0: 0, y0: 0, x1: ANCHO_CAPA - 1, y1: TAM_CAPA - 1};
function rehacerTextos() { // la pintura sigue intacta debajo; se vuelven a estampar los textos que quedan
  for (const c of capas.values()) if (c.txt) { c.txt.fill(0); c.img.data.set(c.pint); c.sucia = {...TODA}; }
  for (const t of textos) estamparTexto(t);
}
let rehacerPendiente = 0;
function programarRehacer() { // cambios en vivo desde la lista: a lo sumo un redibujo por cuadro
  if (!rehacerPendiente) rehacerPendiente = requestAnimationFrame(() => { rehacerPendiente = 0; rehacerTextos(); });
  cambio();
}
function listarTextos() {
  const ul = document.getElementById('listaTextos');
  ul.replaceChildren();
  if (!textos.length) ul.append(Object.assign(document.createElement('li'), {className: 'vacio', textContent: 'Los textos que pongas van a aparecer acá.'}));
  for (const t of textos) {
    const li = document.createElement('li'), b = document.createElement('button');
    // color propio de este texto
    const muestra = Object.assign(document.createElement('input'), {type: 'color', className: 'muestra', value: t.hex});
    muestra.setAttribute('aria-label', 'Color del texto ' + t.txt);
    muestra.oninput = () => { t.hex = muestra.value; t.col = [1, 3, 5].map(i => parseInt(t.hex.slice(i, i + 2), 16)); programarRehacer(); };
    b.type = 'button'; b.textContent = '🗑'; b.setAttribute('aria-label', 'Borrar el texto ' + t.txt);
    b.onclick = () => { textos.splice(textos.indexOf(t), 1); rehacerTextos(); listarTextos(); cambio(); };
    // tamaño de este texto: se redibuja en vivo, a lo sumo una vez por cuadro
    const tam = Object.assign(document.createElement('input'), {type: 'range', min: 3, max: 12, value: t.tam});
    tam.setAttribute('aria-label', 'Tamaño del texto ' + t.txt);
    tam.oninput = () => { t.tam = +tam.value; programarRehacer(); };
    li.append(muestra, Object.assign(document.createElement('span'), {className: 't', textContent: t.txt}), tam, b);
    ul.append(li);
  }
}
listarTextos();

// Vista previa del texto: se vuelve a las capas como estaban al tocar y se estampa en el punto nuevo
function moverTexto(x, y) {
  for (const [c, s] of activo.copia) {
    c.img.data.set(s.img);
    if (s.txt) c.txt.set(s.txt); else c.pint = c.txt = null;
    c.sucia = {...TODA};
  }
  let q = puntoEn(x, y);
  if (q && q.o.userData.ropa) { q = null; aviso('El texto solo se puede poner sobre el cuerpo'); } // no sobre ropa ni accesorios
  activo.texto.q = q;
  if (!q) return; // fuera de la figura (o sobre la ropa): no queda texto si se suelta ahí
  estamparTexto(activo.texto);
  reaccionar(q);
}

// Un trazo: un solo rayo por movimiento y estampas intermedias en 3D entre el punto anterior y el nuevo
let ultimo = null;
function pintarHasta(x, y) {
  const q = puntoEn(x, y);
  if (!q) { ultimo = null; return; }
  if (ultimo && ultimo.o === q.o) {
    const escala = q.o.matrixWorld.getMaxScaleOnAxis(), dist = ultimo.pL.distanceTo(q.pL) * escala;
    const paso = Math.max(.001, document.getElementById('tam').value / 1000 * .35);
    if (dist < .4) {
      const n = Math.min(60, Math.ceil(dist / paso));
      for (let i = 1; i < n; i++) estampar({o: q.o, pL: ultimo.pL.clone().lerp(q.pL, i / n), nL: ultimo.nL.clone().lerp(q.nL, i / n).normalize()});
    }
  }
  estampar(q);
  reaccionar(q);
  ultimo = q;
}

// Cámara con zoom y desplazamiento
let zoom = 1;
const foco = new THREE.Vector2(0, 0);
function colocarCamara() {
  const base = recuadro ? 4.6 : Math.max(6, 3.5 / camera.aspect); // en el recuadro, más cerca: la figura llena el alto
  if (recuadro) foco.y = .1;
  camera.position.set(foco.x, foco.y + .35 / zoom, base / zoom);
  camera.lookAt(foco.x, foco.y, 0);
  camera.updateProjectionMatrix();
}
function puntoPlano(x, y) {
  const r = renderer.domElement.getBoundingClientRect();
  rayo.setFromCamera(new THREE.Vector2((x-r.left)/r.width*2-1, -(y-r.top)/r.height*2+1), camera);
  const o = rayo.ray.origin, d = rayo.ray.direction, t = -o.z / d.z;
  return new THREE.Vector2(o.x + d.x*t, o.y + d.y*t);
}
function zoomEn(f, x, y) {
  const antes = puntoPlano(x, y);
  zoom = THREE.MathUtils.clamp(zoom * f, 1, 10);
  if (zoom === 1) foco.set(0, 0);
  colocarCamara();
  if (zoom > 1) { const despues = puntoPlano(x, y); foco.add(antes.sub(despues)); colocarCamara(); }
}
function desplazar(dx, dy) {
  if (zoom === 1) return;
  const alto = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const k = alto / vista.clientHeight;
  foco.x -= dx * k; foco.y += dy * k;
  colocarCamara();
}
vista.addEventListener('wheel', e => { if (!e.ctrlKey) return; e.preventDefault(); zoomEn(Math.exp(-e.deltaY * .0015), e.clientX, e.clientY); }, {passive: false});
vista.addEventListener('contextmenu', e => e.preventDefault());
const centroVista = () => { const r = vista.getBoundingClientRect(); return [r.left + r.width/2, r.top + r.height/2]; };
document.getElementById('masZoom').onclick = () => zoomEn(1.5, ...centroVista());
document.getElementById('menosZoom').onclick = () => zoomEn(1/1.5, ...centroVista());
document.getElementById('sinZoom').onclick = () => { zoom = 1; foco.set(0, 0); colocarCamara(); };

// Un dedo / clic: pintar sobre la figura o girar desde el fondo. Clic derecho: desplazar. Dos dedos: zoom y desplazar.
const punteros = new Map();
let activo = null, pellizco = null;
const medio = () => { const [a, b] = [...punteros.values()]; return {x: (a.x + b.x)/2, y: (a.y + b.y)/2, d: Math.hypot(a.x - b.x, a.y - b.y)}; };
vista.addEventListener('pointerdown', e => {
  if (e.target.closest('button')) return;
  vista.setPointerCapture(e.pointerId);
  punteros.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (punteros.size === 2) { activo = null; pellizco = medio(); return; }
  if (punteros.size > 2) return;
  proxies = null; // la figura pudo moverse o girar desde el último trazo
  const modo = e.button === 1 || e.button === 2 ? 'mover' : tocar(e.clientX, e.clientY) ? 'pintar' : 'girar';
  activo = {id: e.pointerId, x: e.clientX, y: e.clientY, modo};
  ultimo = null;
  if (modo === 'pintar' && modoTexto) {
    const txt = campoTexto.value.trim();
    if (!txt) aviso('Primero escribe el texto');
    else {
      // El texto sigue al dedo mientras se arrastra y queda donde se suelta
      activo.texto = {txt, col: [...colorBytes], hex: '#' + color.getHexString(), q: null,
        tam: tamanos.texto, k: 10 / 1000 / Math.sqrt(zoom) /* más chico cuanto más cerca */,
        derW: new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)};
      activo.copia = new Map([...capas.values()].map(c => [c, {img: c.img.data.slice(), txt: c.txt && c.txt.slice()}]));
      moverTexto(e.clientX, e.clientY);
    }
    activo.modo = 'texto';
  } else if (modo === 'pintar') pintarHasta(e.clientX, e.clientY);
});
vista.addEventListener('pointermove', e => {
  if (!punteros.has(e.pointerId)) return;
  punteros.set(e.pointerId, {x: e.clientX, y: e.clientY});
  if (pellizco && punteros.size >= 2) {
    const m = medio();
    if (pellizco.d > 0) zoomEn(m.d / pellizco.d, m.x, m.y);
    desplazar(m.x - pellizco.x, m.y - pellizco.y);
    pellizco = m;
    return;
  }
  if (!activo || e.pointerId !== activo.id) return;
  if (activo.modo === 'texto') { if (activo.copia) moverTexto(e.clientX, e.clientY); return; }
  const dx = e.clientX - activo.x, dy = e.clientY - activo.y;
  if (activo.modo === 'pintar') {
    pintarHasta(e.clientX, e.clientY);
  } else if (activo.modo === 'mover') desplazar(dx, dy);
  else {
    figura.rotation.y += dx * .01;
    figura.rotation.x = THREE.MathUtils.clamp(figura.rotation.x + dy*.005, -.5, .5);
  }
  activo.x = e.clientX; activo.y = e.clientY;
});
for (const ev of ['pointerup','pointercancel']) vista.addEventListener(ev, e => {
  punteros.delete(e.pointerId);
  if (punteros.size < 2) pellizco = null;
  if (activo && e.pointerId === activo.id) {
    if (activo.texto?.q) { textos.push(activo.texto); listarTextos(); }
    if (activo.modo === 'pintar' || activo.modo === 'texto') { soltarReaccion(); cambio(); }
    activo = null;
  }
});

// Resolución baja (~330 líneas, como la PS1) escalada con píxeles nítidos
new ResizeObserver(() => {
  const w = vista.clientWidth, h = vista.clientHeight;
  const pr = recuadro ? 1 : Math.min(devicePixelRatio, (pantalla ? 240 : 330) / h); // en el teléfono del kiosco, 240 líneas: menos trabajo
  renderer.setPixelRatio(pr);
  renderer.setSize(w, h);
  const r = recuadro ? 2 : 4; // en 128x64 la rejilla de la PS1 tiene que ser más fina
  snap.value.set(w*pr/r, h*pr/r);
  camera.aspect = w / h;
  colocarCamara();
}).observe(vista);
// Only draws while the box is on screen and the page is visible
let antes = performance.now(), enVista = true;
function cuadro() {
  const ahora = performance.now(), dt = Math.min((ahora - antes) / 1000, .1);
  if (pantalla && !recuadro && ahora - antes < 30) return; // a lo sumo 30 cuadros por segundo en el kiosco
  antes = ahora;
  if (recuadro) pasear(dt, ahora);
  const animo = !!mezclador && !pausado && !(activo && (activo.modo === 'pintar' || activo.modo === 'texto')); // se queda quieta mientras pintas
  quitarGiroCabeza();
  if (animo && clipActual === 'Idle' && ahora > proximoFeliz) ponerClip('Feliz');
  if (animo) mezclador.update(dt);
  moverCabeza(dt);
  volcarCapas();
  renderer.render(scene, camera);
}
function bucle() { antes = performance.now(); renderer.setAnimationLoop(enVista && !document.hidden && !recuadro ? cuadro : null); }
// En el recuadro casi siempre está quieta en el centro; cada tanto gira un poco y vuelve, o camina hacia un costado
// mirando hacia donde va, se queda un rato y regresa. Al caminar usa el clip Caminar, un poco más lento que el
// original (RITMO) y avanzando a la misma velocidad que sus pies; sin ese clip, un rebote con balanceo. Si el
// modelo trae Girar, a veces llega al costado, da media vuelta con ese clip y vuelve sin pararse.
const paseo = {modo: 'quieta', hasta: 0, x: 0, z: 0, meta: 0, giro: 0, giroMeta: 0};
const RITMO = .7;
function pasear(dt, ahora) {
  const p = paseo;
  if (!p.hasta) p.hasta = ahora + azarEntre(8000, 15000);
  if (p.modo === 'quieta' && ahora > p.hasta) {
    if (p.x === 0 && Math.random() < .5) { p.modo = 'girar'; p.giroMeta = (Math.random() < .5 ? -1 : 1) * azarEntre(.5, .8); p.hasta = ahora + 2500; }
    else { p.modo = 'caminar'; p.meta = p.x !== 0 ? 0 : (Math.random() < .5 ? -1 : 1) * azarEntre(1.4, 2.2); }
  }
  if (p.modo === 'girar' && ahora > p.hasta) { p.modo = 'quieta'; p.giroMeta = 0; p.hasta = ahora + azarEntre(15000, 35000); }
  // Girar termina con la cadera dada vuelta 180°: en ese mismo cuadro se gira la figura 180° y se cambia a Caminar
  // en seco (con fundido, la cadera pasaría por 90° y se vería un giro de más)
  if (p.modo === 'mediaVuelta' && !acciones.Girar.isRunning()) {
    const cadera = figura.getObjectByName('mixamorigHips'), antes = cadera?.getWorldPosition(new THREE.Vector3());
    p.giro = p.giroMeta = Math.sign(p.meta - p.x) * Math.PI / 2;
    p.modo = 'caminar'; ponerClip('Caminar', 0);
    if (cadera) { // la figura gira sobre su centro, no sobre la cadera: se corre para que la cadera quede donde estaba
      figura.rotation.set(0, p.giro, 0); mezclador.update(0); figura.updateMatrixWorld(true);
      const d = antes.sub(cadera.getWorldPosition(new THREE.Vector3()));
      p.x += d.x; p.z += d.z;
    }
  }
  let camina = false;
  if (p.modo === 'caminar') {
    const d = p.meta - p.x, v = (pasoNatural ? pasoNatural * RITMO : .7) * dt;
    p.giroMeta = Math.sign(d) * Math.PI / 2;
    if (Math.abs(d) <= v) {
      p.x = p.meta;
      // en un costado, a veces da media vuelta con el clip Girar y vuelve caminando sin pararse
      if (p.x && acciones.Girar && Math.random() < .5) { p.modo = 'mediaVuelta'; p.meta = 0; ponerClip('Girar', .2); }
      else { p.modo = 'quieta'; p.giroMeta = 0; p.hasta = ahora + (p.x ? azarEntre(5000, 10000) : azarEntre(15000, 35000)); }
    }
    else if (Math.abs(p.giro - p.giroMeta) < .3) { // primero se da vuelta, después camina
      p.x += Math.sign(d) * v; camina = true;
      p.z -= Math.sign(p.z) * Math.min(Math.abs(p.z), v * .3); // lo que corrió la media vuelta se recupera caminando
    }
  }
  p.giro += (p.giroMeta - p.giro) * Math.min(1, dt * 4);
  if (acciones.Caminar) {
    acciones.Caminar.timeScale = RITMO;
    if (camina !== (clipActual === 'Caminar')) ponerClip(camina ? 'Caminar' : 'Idle', .25);
    figura.position.set(p.x, 0, p.z);
    figura.rotation.set(0, p.giro, 0);
    return;
  }
  const fase = ahora / 170, rebote = camina;
  figura.position.set(p.x, rebote ? Math.abs(Math.sin(fase)) * .07 : 0, 0);
  figura.rotation.set(0, p.giro, rebote ? Math.sin(fase) * .05 : 0);
}
// el recuadro pide cada cuadro y copia el lienzo enseguida (WebGL lo borra después de mostrarlo)
if (recuadro) { window.mascotaCuadro = () => { cuadro(); return renderer.domElement; }; window.mascotaPaseo = paseo; }
new IntersectionObserver(([e]) => { enVista = e.isIntersecting; bucle(); }).observe(vista);
document.addEventListener('visibilitychange', bucle);
bucle();
// in Telegram, a vertical drag on the figure must not close the page
const tg = window.Telegram?.WebApp;
if (tg?.isVersionAtLeast?.('7.7')) tg.disableVerticalSwipes();

// ---------- Nube: el muñeco (ropa, pintura y textos) se guarda y se ve igual para todos (ver nube-estatua/) ----------
const nube = pantalla ? {url: '/api/mascota', t: ''} : window.RARW_NUBE || null;
let revNube = null;
let cargandoNube = !!nube, guardarTimer = 0, ultimoGuardado = 0, sinGuardar = false, guardando = false;
function marcarGuardado(t) { const g = document.getElementById('guardado'); g.textContent = t; g.hidden = !t; }
const urlEstado = () => nube.url + '/estado?t=' + encodeURIComponent(nube.t);
const SIN_PERMISO = 'Tu acceso venció: escribí /menu al bot';
function cambio() {
  if (!nube || cargandoNube || pantalla) return;
  sinGuardar = true;
  marcarGuardado('Sin guardar…');
  clearTimeout(guardarTimer);
  guardarTimer = setTimeout(guardar, 2500);
}
function guardarYa() { if (sinGuardar) { clearTimeout(guardarTimer); ultimoGuardado = 0; guardar(); } }
document.addEventListener('visibilitychange', () => { if (document.hidden) guardarYa(); });
const lienzoPng = document.createElement('canvas');
lienzoPng.width = ANCHO_CAPA; lienzoPng.height = TAM_CAPA;
function estadoActual() {
  const ropaOff = [...new Set(piezas.filter(p => p.userData.ropa && !p.visible).map(p => p.userData.ropa))];
  const pintura = [...capas.values()].map(c => {
    const datos = c.pint || c.img.data; // solo la pintura: los textos van como lista
    let algo = false;
    for (let i = 3; i < datos.length; i += 4) if (datos[i]) { algo = true; break; }
    if (!algo) return null;
    lienzoPng.getContext('2d').putImageData(new ImageData(datos, ANCHO_CAPA, TAM_CAPA), 0, 0);
    return lienzoPng.toDataURL('image/png');
  });
  const lista = textos.filter(t => piezas.includes(t.q.o)).map(t => ({txt: t.txt, hex: t.hex, tam: t.tam, k: t.k,
    pi: piezas.indexOf(t.q.o), pL: t.q.pL.toArray(), nL: t.q.nL.toArray(), der: t.derW.toArray()}));
  return {v: 1, ropaOff, textos: lista, pintura};
}
async function guardar() {
  if (!sinGuardar) return;
  const espera = ultimoGuardado + 3000 - Date.now(); // a lo sumo una escritura cada 3 s (el plan gratis tiene tope diario)
  if (espera > 0) { guardarTimer = setTimeout(guardar, espera); return; }
  sinGuardar = false; ultimoGuardado = Date.now(); guardando = true;
  marcarGuardado('Guardando…');
  try {
    const r = await fetch(urlEstado(), {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(estadoActual())});
    if (r.status === 401) { marcarGuardado(SIN_PERMISO); return; }
    if (!r.ok) throw new Error(r.status);
    revNube = (await r.json()).rev; // lo propio no se vuelve a bajar
    marcarGuardado(sinGuardar ? 'Sin guardar…' : 'Guardado ✓');
  } catch (e) {
    sinGuardar = true;
    marcarGuardado('Sin conexión: reintento en 10 s');
    clearTimeout(guardarTimer);
    guardarTimer = setTimeout(guardar, 10000);
  } finally { guardando = false; }
}
// Menú: no traer lo de otros encima de algo propio (sin guardar, guardándose o con el dedo apoyado) ni con la página oculta
const ocupado = () => !pantalla && (sinGuardar || guardando || activo || document.hidden);
async function cargarNube() {
  marcarGuardado('Cargando muñeco…');
  try {
    const r = await fetch(urlEstado());
    if (r.status === 401) return marcarGuardado(SIN_PERMISO);
    if (!r.ok) throw new Error(r.status);
    const {rev, estado} = await r.json();
    revNube = rev;
    if (estado) await aplicarEstado(estado);
    marcarGuardado('Guardado ✓');
  } catch (e) {
    marcarGuardado('Sin conexión: no se pudo cargar el muñeco');
  } finally {
    cargandoNube = false;
    if (pantalla) marcarGuardado('');
    setInterval(seguirNube, 5000);
  }
}
// Cada 5 s pregunta si cambió (pantalla: el panel guarda 4 s; menú: directo a la nube); si cambió, borra y aplica el estado nuevo (mismas capas y texturas)
let siguiendo = false;
async function seguirNube() {
  if (siguiendo || ocupado()) return;
  siguiendo = true;
  try {
    const r = await fetch(urlEstado() + '&rev=' + encodeURIComponent(revNube));
    if (!r.ok) return;
    const d = await r.json();
    if (d.igual || d.rev === revNube || ocupado()) return; // ocupado: lo propio se guarda después y gana
    cargandoNube = true;
    borrar();
    if (d.estado) await aplicarEstado(d.estado);
    else await aplicarEstado({});
    revNube = d.rev;
  } catch (e) { // sin red: queda como estaba y vuelve a probar en 5 s
  } finally { siguiendo = false; if (!pantalla) cargandoNube = false; }
}
async function aplicarEstado(e) {
  const off = new Set(e.ropaOff || []);
  for (const p of piezas) if (p.userData.ropa) p.visible = !off.has(p.userData.ropa);
  for (const b of document.querySelectorAll('[data-prenda]')) {
    const on = !off.has(b.dataset.prenda);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  }
  proxies = null;
  const lista = [...capas.values()];
  await Promise.all((e.pintura || []).map(async (url, i) => {
    const c = lista[i];
    if (!url || !c) return;
    const img = new Image();
    img.src = url;
    await img.decode();
    const ctx = lienzoPng.getContext('2d');
    ctx.clearRect(0, 0, ANCHO_CAPA, TAM_CAPA);
    ctx.drawImage(img, 0, 0);
    c.img.data.set(ctx.getImageData(0, 0, ANCHO_CAPA, TAM_CAPA).data);
    c.sucia = {...TODA};
  }));
  for (const t of e.textos || []) {
    const o = piezas[t.pi];
    if (!o) continue;
    const rec = {txt: t.txt, hex: t.hex, col: [1, 3, 5].map(i => parseInt(t.hex.slice(i, i + 2), 16)), tam: t.tam, k: t.k,
      derW: new THREE.Vector3().fromArray(t.der), q: {o, pL: new THREE.Vector3().fromArray(t.pL), nL: new THREE.Vector3().fromArray(t.nL)}};
    textos.push(rec);
    estamparTexto(rec);
  }
  listarTextos();
}
