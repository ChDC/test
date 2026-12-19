// 采集页脚本：在手机浏览器中采集环境信息并上报到局域网服务器。

const clientId = (() => {
  const key = 'ldp.clientId';
  let id = localStorage.getItem(key);
  if (!id) {
    id = `w-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`;
    localStorage.setItem(key, id);
  }
  return id;
})();
const sessionId = `s-${Math.random().toString(36).slice(2, 10)}`;

// API 基址：默认同源；若把采集页放到静态托管（Netlify / Cloudflare Pages 等），
// 用 ?api=https://192.168.1.10:8443 指定上报目标，指定后会被记住。
const API_BASE = (() => {
  const params = new URLSearchParams(location.search);
  const raw = (params.get('api') || localStorage.getItem('ldp.apiBase') || '').trim();
  if (!raw) return '';
  try {
    const u = new URL(raw, location.href);
    if (!/^https?:$/.test(u.protocol)) return '';
    const base = u.origin + u.pathname.replace(/\/+$/, '');
    if (params.get('api')) localStorage.setItem('ldp.apiBase', base);
    return base;
  } catch {
    return '';
  }
})();

const apiUrl = (path) => `${API_BASE}${path}`;

const dom = {
  liveDot: document.getElementById('liveDot'),
  serverLabel: document.getElementById('serverLabel'),
  probeList: document.getElementById('probeList'),
  statusLine: document.getElementById('statusLine'),
  statusHint: document.getElementById('statusHint'),
  statFields: document.getElementById('statFields'),
  statProbes: document.getElementById('statProbes'),
  statTime: document.getElementById('statTime'),
  report: document.getElementById('report'),
  reportMeta: document.getElementById('reportMeta'),
  reportFilter: document.getElementById('reportFilter'),
  btnRecollect: document.getElementById('btnRecollect'),
  btnCopyJson: document.getElementById('btnCopyJson'),
  chkReport: document.getElementById('chkReport'),
  reportHint: document.getElementById('reportHint'),
  btnGeo: document.getElementById('btnGeo'),
  btnCam: document.getElementById('btnCam'),
  btnNotify: document.getElementById('btnNotify'),
  grantedKv: document.getElementById('grantedKv'),
  footNote: document.getElementById('footNote'),
  secureNotice: document.getElementById('secureNotice'),
  btnCa: document.getElementById('btnCa'),
  btnHttps: document.getElementById('btnHttps'),
};

const env = {};
const probeState = new Map();
const granted = {};

const PROBES = [
  { key: 'ua', name: '浏览器与系统标识' },
  { key: 'display', name: '屏幕与显示' },
  { key: 'graphics', name: '图形与 GPU' },
  { key: 'network', name: '网络链路' },
  { key: 'power', name: '电池与电源' },
  { key: 'storage', name: '存储配额' },
  { key: 'media', name: '媒体与编解码' },
  { key: 'permissions', name: '权限状态' },
  { key: 'sensors', name: '传感器' },
  { key: 'apis', name: 'API 支持矩阵' },
  { key: 'fingerprints', name: '环境哈希' },
  { key: 'timing', name: '性能与时序' },
];

// 报告分组：与仪表盘的分区保持一致
const REPORT_GROUPS = [
  ['ua', '浏览器与系统标识'],
  ['display', '屏幕与显示'],
  ['graphics', '图形与 GPU'],
  ['network', '网络链路'],
  ['power', '电源与电池'],
  ['storage', '存储配额'],
  ['media', '媒体与编解码'],
  ['permissions', '权限状态'],
  ['sensors', '传感器'],
  ['apis', 'API 支持矩阵'],
  ['fingerprints', '环境哈希'],
  ['timing', '性能与时序'],
  ['granted', '授权采集结果'],
  ['meta', '会话信息'],
];

// 是否把结果额外上报到局域网服务器（默认关闭，数据只在页面里展示）
let reportEnabled = localStorage.getItem('ldp.reportEnabled') === '1';

// 页面是否连着可上报的后端：本机服务的 /c 路由，或用 ?api= 显式指定了地址
const IS_SERVER_ROUTE = /\/c\/?$/.test(location.pathname) || location.pathname.endsWith('/collect');
const CAN_REPORT = Boolean(API_BASE) || IS_SERVER_ROUTE;

function buildProbeList() {
  dom.probeList.innerHTML = '';
  for (const probe of PROBES) {
    const li = document.createElement('li');
    li.dataset.state = 'idle';
    li.innerHTML = '<span class="icon">·</span><span class="name"></span><span class="meta"></span>';
    li.querySelector('.name').textContent = probe.name;
    dom.probeList.appendChild(li);
    probeState.set(probe.key, li);
  }
}

function setProbe(key, state, meta = '') {
  const li = probeState.get(key);
  if (!li) return;
  li.dataset.state = state;
  li.querySelector('.icon').textContent = state === 'ok' ? '✓' : state === 'warn' ? '!' : '·';
  li.querySelector('.meta').textContent = meta;
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} 超时`)), ms)),
  ]);
}

async function probe(key, fn, timeout = 9000) {
  const started = performance.now();
  setProbe(key, 'run', '采集中');
  try {
    const value = await withTimeout(Promise.resolve().then(fn), timeout, key);
    env[key] = value;
    setProbe(key, 'ok', `${Math.round(performance.now() - started)}ms`);
    return value;
  } catch (err) {
    env[key] = { error: err.message || String(err) };
    setProbe(key, 'warn', err.message || '失败');
    return null;
  }
}

function countFields(value) {
  if (value === null || value === undefined) return 0;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + countFields(item), 0);
  if (typeof value === 'object') {
    return Object.values(value).reduce((sum, item) => sum + countFields(item), 0);
  }
  return 1;
}

// ---------------- 报告渲染 ----------------

function flattenValue(value, prefix = '', out = []) {
  if (value === null || value === undefined) return out;
  if (Array.isArray(value)) {
    out.push([prefix, value.length ? JSON.stringify(value) : '[]']);
    return out;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) {
      out.push([prefix, '{}']);
      return out;
    }
    for (const [k, v] of entries) flattenValue(v, prefix ? `${prefix}.${k}` : k, out);
    return out;
  }
  if (typeof value === 'boolean') {
    out.push([prefix, value ? '是' : '否']);
    return out;
  }
  out.push([prefix, String(value)]);
  return out;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function groupSource(key) {
  if (key === 'granted') return granted;
  if (key === 'meta') {
    return {
      url: location.href,
      protocol: location.protocol,
      secureContext: window.isSecureContext,
      reportedAt: new Date().toISOString(),
      screenHint: `${window.screen?.width ?? '?'}x${window.screen?.height ?? '?'} @${window.devicePixelRatio ?? '?'}x`,
      deviceId: clientId,
      sessionId,
    };
  }
  return env[key];
}

function renderReport() {
  const keyword = dom.reportFilter.value.trim().toLowerCase();
  const sections = [];
  let total = 0;
  let shown = 0;

  for (const [key, title] of REPORT_GROUPS) {
    const source = groupSource(key);
    if (!source || typeof source !== 'object') continue;
    const rows = flattenValue(source, key);
    if (!rows.length) continue;
    total += rows.length;

    const body = rows
      .map(([k, v]) => {
        const haystack = `${k} ${v}`.toLowerCase();
        const match = !keyword || haystack.includes(keyword);
        if (match) shown += 1;
        return `<div class="rep-row" data-hay="${escapeHtml(haystack)}"${match ? '' : ' hidden'}><span class="rep-k">${escapeHtml(k)}</span><span class="rep-v">${escapeHtml(v)}</span></div>`;
      })
      .join('');

    const matched = keyword ? rows.filter(([k, v]) => `${k} ${v}`.toLowerCase().includes(keyword)).length : rows.length;
    sections.push(
      `<details class="rep-group" open><summary><span class="rep-title">${escapeHtml(title)}</span><span class="rep-count">${matched}/${rows.length}</span></summary><div class="rep-rows">${body}</div></details>`,
    );
  }

  dom.report.innerHTML = sections.join('') || '<p class="hint">暂无数据</p>';
  dom.reportMeta.textContent = keyword
    ? `筛选「${dom.reportFilter.value.trim()}」：${shown} / ${total} 项`
    : `共 ${total} 项字段，采集结果全部保留在本页，未上报`;
}

function currentEnvPayload() {
  return {
    clientId,
    sessionId,
    env: {
      ...env,
      granted: { ...granted },
      meta: {
        clientId,
        sessionId,
        url: location.href,
        protocol: location.protocol,
        secureContext: window.isSecureContext,
        reportedAt: new Date().toISOString(),
        screenHint: `${window.screen?.width ?? '?'}x${window.screen?.height ?? '?'} @${window.devicePixelRatio ?? '?'}x`,
      },
    },
  };
}

function fnv1a(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// ---------------- 具体采集项 ----------------

function detectEngine(ua) {
  if (/Edg\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser/.test(ua)) return 'Samsung Internet';
  if (/Firefox\/|FxiOS/.test(ua)) return 'Firefox';
  if (/CriOS/.test(ua)) return 'Chrome iOS';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return '未知';
}

function collectUa() {
  const nav = navigator;
  return {
    userAgent: nav.userAgent,
    appName: nav.appName,
    appVersion: nav.appVersion,
    platform: nav.platform,
    vendor: nav.vendor,
    product: nav.product,
    productSub: nav.productSub,
    buildID: nav.buildID,
    oscpu: nav.oscpu,
    language: nav.language,
    languages: [...(nav.languages || [])],
    hardwareConcurrency: nav.hardwareConcurrency ?? null,
    deviceMemory: nav.deviceMemory ?? null,
    maxTouchPoints: nav.maxTouchPoints ?? null,
    cookieEnabled: nav.cookieEnabled,
    doNotTrack: nav.doNotTrack,
    webdriver: nav.webdriver ?? false,
    pdfViewerEnabled: nav.pdfViewerEnabled ?? null,
    standalone: nav.standalone ?? null,
    secureContext: window.isSecureContext,
    uaData: nav.userAgentData
      ? {
          brands: nav.userAgentData.brands,
          mobile: nav.userAgentData.mobile,
          platform: nav.userAgentData.platform,
          platformVersion: nav.userAgentData.platformVersion,
          architecture: nav.userAgentData.architecture,
          bitness: nav.userAgentData.bitness,
          model: nav.userAgentData.model,
          wow64: nav.userAgentData.wow64,
        }
      : null,
    engine: detectEngine(nav.userAgent),
    isWebView: /; wv\)/.test(nav.userAgent),
  };
}

function collectDisplay() {
  const media = (query) => {
    try {
      return window.matchMedia(query).matches;
    } catch {
      return null;
    }
  };
  const screen = window.screen || {};
  return {
    width: screen.width ?? null,
    height: screen.height ?? null,
    availWidth: screen.availWidth ?? null,
    availHeight: screen.availHeight ?? null,
    colorDepth: screen.colorDepth ?? null,
    pixelDepth: screen.pixelDepth ?? null,
    devicePixelRatio: window.devicePixelRatio ?? null,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    orientation: screen.orientation?.type ?? null,
    orientationAngle: screen.orientation?.angle ?? null,
    isExtended: screen.isExtended ?? null,
    visualViewport: window.visualViewport
      ? {
          width: window.visualViewport.width,
          height: window.visualViewport.height,
          scale: window.visualViewport.scale,
        }
      : null,
    media: {
      hover: media('(hover: hover)'),
      pointer: media('(pointer: fine)'),
      coarsePointer: media('(any-pointer: coarse)'),
      colorScheme: media('(prefers-color-scheme: dark)') ? 'dark' : 'light',
      reducedMotion: media('(prefers-reduced-motion: reduce)'),
      forcedColors: media('(forced-colors: active)'),
      monochrome: media('(monochrome)'),
      srgb: media('(color-gamut: srgb)'),
      p3: media('(color-gamut: p3)'),
      hdr: media('(dynamic-range: high)'),
    },
  };
}

function collectGraphics() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
  const result = {
    webgl: null,
    webgl2: false,
    webgpu: null,
    webxr: false,
    canvas2d: false,
    extensions: [],
    extensionCount: 0,
  };
  try {
    result.canvas2d = !!canvas.getContext('2d');
  } catch {
    result.canvas2d = false;
  }
  if (gl) {
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    result.webgl = {
      vendor: gl.getParameter(gl.VENDOR),
      renderer: gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      shadingLanguage: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxViewport: gl.getParameter(gl.MAX_VIEWPORT_DIMS),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxVertexAttribs: gl.getParameter(gl.MAX_VERTEX_ATTRIBS),
      maxTextureUnits: gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS),
      aliasedLineWidth: gl.getParameter(gl.ALIASED_LINE_WIDTH_RANGE),
      aliasedPointSize: gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE),
      depthBits: gl.getParameter(gl.DEPTH_BITS),
      stencilBits: gl.getParameter(gl.STENCIL_BITS),
      antialias: gl.getContextAttributes()?.antialias ?? null,
      unmaskedVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
      unmaskedRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    };
    const exts = gl.getSupportedExtensions() || [];
    result.extensions = exts;
    result.extensionCount = exts.length;
  }
  try {
    result.webgl2 = !!document.createElement('canvas').getContext('webgl2');
  } catch {
    result.webgl2 = false;
  }
  result.webxr = 'xr' in navigator;
  return result;
}

async function collectGpu() {
  if (!navigator.gpu) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
    return {
      vendor: info?.vendor ?? null,
      architecture: info?.architecture ?? null,
      device: info?.device ?? null,
      description: info?.description ?? null,
      features: [...adapter.features].slice(0, 40),
    };
  } catch (err) {
    return { error: err.message };
  }
}

function collectNetwork() {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  return {
    effectiveType: conn?.effectiveType ?? null,
    type: conn?.type ?? null,
    downlink: conn?.downlink ?? null,
    downlinkMax: conn?.downlinkMax ?? null,
    rtt: conn?.rtt ?? null,
    saveData: conn?.saveData ?? null,
    online: navigator.onLine,
    timezone: resolved.timeZone ?? null,
    locale: resolved.locale ?? null,
    dateFormat: resolved.dateFormat ?? null,
    hour12: resolved.hour12 ?? null,
    timeZoneName: resolved.timeZoneName ?? null,
  };
}

async function collectPower() {
  if (!navigator.getBattery) return { supported: false };
  const battery = await navigator.getBattery();
  return {
    supported: true,
    level: battery.level,
    charging: battery.charging,
    chargingTime: battery.chargingTime,
    dischargingTime: battery.dischargingTime,
  };
}

async function collectStorage() {
  if (!navigator.storage?.estimate) return { supported: false };
  const estimate = await navigator.storage.estimate();
  let persisted = null;
  try {
    persisted = await navigator.storage.persisted();
  } catch {
    persisted = null;
  }
  let localBytes = null;
  try {
    localBytes = 0;
    for (const key of Object.keys(localStorage)) {
      localBytes += (localStorage.getItem(key) || '').length + key.length;
    }
  } catch {
    localBytes = null;
  }
  return {
    supported: true,
    quota: estimate.quota ?? null,
    usage: estimate.usage ?? null,
    usageDetails: estimate.usageDetails ?? null,
    persisted,
    localStorageBytes: localBytes,
  };
}

const MIME_TYPES = [
  'video/mp4',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=h264',
  'video/webm',
  'video/webm;codecs=vp8',
  'video/webm;codecs=vp9',
  'video/webm;codecs=av01.0.05M.08',
  'video/x-matroska;codecs=avc1',
  'video/3gpp',
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/webm;codecs=vorbis',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/mpeg',
  'audio/aac',
  'audio/wav',
  'audio/flac',
];

async function collectMedia() {
  const result = {
    mediaRecorder: {},
    mediaSource: {},
    canPlay: {},
    devices: [],
    devicesError: '',
    audio: null,
    constraints: null,
    supportedMimeTypes: [],
  };

  for (const type of MIME_TYPES) {
    result.mediaRecorder[type] = typeof MediaRecorder !== 'undefined' ? MediaRecorder.isTypeSupported(type) : false;
    result.mediaSource[type] = typeof MediaSource !== 'undefined' ? MediaSource.isTypeSupported(type) : false;
  }
  result.supportedMimeTypes = MIME_TYPES.filter((t) => result.mediaRecorder[t]);

  try {
    const video = document.createElement('video');
    for (const type of MIME_TYPES) result.canPlay[type] = video.canPlayType(type);
  } catch {
    /* canPlayType 不可用时忽略 */
  }

  if (navigator.mediaDevices?.enumerateDevices) {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      result.devices = devices.map((d) => ({
        kind: d.kind,
        deviceId: d.deviceId,
        groupId: d.groupId,
        label: d.label,
      }));
    } catch (err) {
      result.devicesError = err.message;
    }
  }
  if (navigator.mediaDevices?.getSupportedConstraints) {
    try {
      result.constraints = navigator.mediaDevices.getSupportedConstraints();
    } catch {
      result.constraints = null;
    }
  }

  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (AudioCtor) {
    try {
      const ctx = new AudioCtor();
      result.audio = {
        sampleRate: ctx.sampleRate,
        maxChannelCount: ctx.destination?.maxChannelCount ?? null,
        channelCount: ctx.destination?.channelCount ?? null,
        baseLatency: ctx.baseLatency ?? null,
        outputLatency: ctx.outputLatency ?? null,
      };
      await ctx.close();
    } catch (err) {
      result.audio = { error: err.message };
    }
  }
  return result;
}

const PERMISSION_NAMES = [
  'geolocation',
  'camera',
  'microphone',
  'notifications',
  'midi',
  'bluetooth',
  'usb',
  'serial',
  'background-sync',
  'persistent-storage',
  'display-capture',
  'clipboard-read',
  'clipboard-write',
  'accelerometer',
  'gyroscope',
  'magnetometer',
  'ambient-light-sensor',
  'screen-wake-lock',
  'payment-handler',
  'window-management',
];

async function collectPermissions() {
  if (!navigator.permissions?.query) return { supported: false };
  const result = {};
  await Promise.all(
    PERMISSION_NAMES.map(async (name) => {
      try {
        const status = await navigator.permissions.query({ name });
        result[name] = status.state;
      } catch {
        result[name] = 'unsupported';
      }
    }),
  );
  result.notificationPermission = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
  result.supported = true;
  return result;
}

async function collectSensors() {
  const result = { supported: {}, orientation: null, motion: null };
  result.supported.deviceOrientation = 'DeviceOrientationEvent' in window;
  result.supported.deviceMotion = 'DeviceMotionEvent' in window;
  result.supported.devicePressure = 'DevicePressureEvent' in window;
  result.supported.vibration = 'vibrate' in navigator;

  if (result.supported.deviceOrientation) {
    result.orientation = await new Promise((resolve) => {
      const handler = (event) => {
        if (event.alpha === null && event.beta === null && event.gamma === null) return;
        clearTimeout(timer);
        window.removeEventListener('deviceorientation', handler);
        resolve({ alpha: event.alpha, beta: event.beta, gamma: event.gamma, absolute: event.absolute });
      };
      const timer = setTimeout(() => {
        window.removeEventListener('deviceorientation', handler);
        resolve(null);
      }, 900);
      window.addEventListener('deviceorientation', handler);
    });
  }
  if (result.supported.deviceMotion) {
    result.motion = await new Promise((resolve) => {
      const handler = (event) => {
        const acc = event.accelerationIncludingGravity;
        if (!acc || (acc.x === null && acc.y === null && acc.z === null)) return;
        clearTimeout(timer);
        window.removeEventListener('devicemotion', handler);
        resolve({ x: acc.x, y: acc.y, z: acc.z, interval: event.interval });
      };
      const timer = setTimeout(() => {
        window.removeEventListener('devicemotion', handler);
        resolve(null);
      }, 900);
      window.addEventListener('devicemotion', handler);
    });
  }
  return result;
}

const API_DETECTORS = {
  设备姿态: () => 'DeviceOrientationEvent' in window,
  运动传感器: () => 'DeviceMotionEvent' in window,
  压力传感器: () => 'DevicePressureEvent' in window,
  震动: () => 'vibrate' in navigator,
  游戏手柄: () => 'GamepadEvent' in window || 'getGamepads' in navigator,
  语音合成: () => 'speechSynthesis' in window,
  语音识别: () => 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window,
  NFC: () => 'NDEFReader' in window,
  蓝牙: () => 'bluetooth' in navigator,
  USB: () => 'usb' in navigator,
  串口: () => 'serial' in navigator,
  HID: () => 'hid' in navigator,
  MIDI: () => 'requestMIDIAccess' in navigator,
  摄像头麦克风: () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
  媒体录制: () => 'MediaRecorder' in window,
  媒体源: () => 'MediaSource' in window,
  图像采集: () => 'ImageCapture' in window,
  媒体能力查询: () => 'mediaCapabilities' in navigator,
  音频上下文: () => 'AudioContext' in window || 'webkitAudioContext' in window,
  离屏画布: () => 'OffscreenCanvas' in window,
  画中画: () => 'documentPictureInPicture' in window,
  WebRTC: () => 'RTCPeerConnection' in window,
  WebGL: () => {
    try {
      return !!document.createElement('canvas').getContext('webgl');
    } catch {
      return false;
    }
  },
  WebGL2: () => {
    try {
      return !!document.createElement('canvas').getContext('webgl2');
    } catch {
      return false;
    }
  },
  WebGPU: () => 'gpu' in navigator,
  WebXR: () => 'xr' in navigator,
  索引数据库: () => 'indexedDB' in window,
  本地存储: () => {
    try {
      return 'localStorage' in window;
    } catch {
      return false;
    }
  },
  会话存储: () => 'sessionStorage' in window,
  Cache: () => 'caches' in window,
  ServiceWorker: () => 'serviceWorker' in navigator,
  后台同步: () => 'serviceWorker' in navigator && 'SyncManager' in window,
  存储配额: () => !!(navigator.storage && navigator.storage.estimate),
  共享内存: () => typeof SharedArrayBuffer !== 'undefined' && window.crossOriginIsolated,
  文件系统访问: () => 'showOpenFilePicker' in window,
  私有文件系统: () => !!(navigator.storage && navigator.storage.getDirectory),
  Fetch: () => 'fetch' in window,
  WebSocket: () => 'WebSocket' in window,
  WebTransport: () => 'WebTransport' in window,
  EventSource: () => 'EventSource' in window,
  网络信息: () => 'connection' in navigator,
  DNS: () => 'dns' in window,
  WebAuthn: () => 'PublicKeyCredential' in window,
  凭据管理: () => 'credentials' in navigator,
  支付请求: () => 'PaymentRequest' in window,
  加密子tle: () => !!(window.crypto && window.crypto.subtle),
  可信类型: () => 'trustedTypes' in window,
  剪贴板: () => 'clipboard' in window,
  分享: () => 'share' in navigator,
  触摸事件: () => 'ontouchstart' in window || navigator.maxTouchPoints > 0,
  指针事件: () => 'PointerEvent' in window,
  键盘事件: () => 'KeyboardEvent' in window,
  全屏: () => 'Element' in window && 'requestFullscreen' in Element.prototype,
  屏幕唤醒: () => 'wakeLock' in navigator,
  屏幕方向: () => 'screen' in window && 'orientation' in screen,
  视觉视口: () => 'visualViewport' in window,
  弹出框: () => 'popover' in HTMLElement.prototype,
  对话框: () => 'HTMLDialogElement' in window,
  可调整窗口: () => 'resizable' in document.documentElement.style,
  视图过渡: () => 'startViewTransition' in document,
  推送通知: () => 'PushManager' in window,
  电池接口: () => 'getBattery' in navigator,
  屏幕捕获: () => !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia),
  打印: () => 'print' in window,
};

function collectApis() {
  const result = {};
  for (const [name, detector] of Object.entries(API_DETECTORS)) {
    try {
      result[name] = Boolean(detector());
    } catch {
      result[name] = false;
    }
  }
  result.安全上下文 = window.isSecureContext;
  return result;
}

async function collectFingerprints() {
  const result = {};
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 280;
    canvas.height = 60;
    const ctx = canvas.getContext('2d');
    ctx.textBaseline = 'top';
    ctx.font = '14px "Arial"';
    ctx.fillStyle = '#f60';
    ctx.fillRect(10, 5, 120, 30);
    ctx.fillStyle = '#069';
    ctx.fillText('Cwm fjordbank glyphs vext quiz \u{1F600}', 2, 20);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = 'rgba(102,204,0,0.7)';
    ctx.beginPath();
    ctx.arc(60, 30, 22, 0, Math.PI * 2);
    ctx.fill();
    result.canvas = fnv1a(canvas.toDataURL());
  } catch (err) {
    result.canvas = `error: ${err.message}`;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const parts = [
        gl.getParameter(gl.VENDOR),
        gl.getParameter(gl.RENDERER),
        gl.getParameter(gl.VERSION),
        gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
        gl.getParameter(gl.MAX_TEXTURE_SIZE),
        dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '',
      ].join('|');
      result.webgl = fnv1a(parts);
    }
  } catch (err) {
    result.webgl = `error: ${err.message}`;
  }
  try {
    const OfflineCtor = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (OfflineCtor) {
      const ctx = new OfflineCtor(1, 5000, 44100);
      const osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 10000;
      const comp = ctx.createDynamicsCompressor();
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);
      const buffer = await ctx.startRendering();
      const data = buffer.getChannelData(0);
      let sum = 0;
      for (let i = 4500; i < 5000; i++) sum += Math.abs(data[i]);
      result.audio = fnv1a(sum.toFixed(12));
    }
  } catch (err) {
    result.audio = `error: ${err.message}`;
  }
  return result;
}

function collectTiming() {
  const nav = performance.getEntriesByType('navigation')[0];
  const result = {
    now: Math.round(performance.now()),
    timeOrigin: Math.round(performance.timeOrigin),
    heap: performance.memory
      ? {
          used: performance.memory.usedJSHeapSize,
          total: performance.memory.totalJSHeapSize,
          limit: performance.memory.jsHeapSizeLimit,
        }
      : null,
    resources: performance.getEntriesByType('resource').length,
  };
  if (nav) {
    result.navigation = {
      dns: Math.round(nav.domainLookupEnd - nav.domainLookupStart),
      tcp: Math.round(nav.connectEnd - nav.connectStart),
      tls: nav.secureConnectionStart ? Math.round(nav.connectEnd - nav.secureConnectionStart) : 0,
      ttfb: Math.round(nav.responseStart - nav.requestStart),
      download: Math.round(nav.responseEnd - nav.responseStart),
      domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
      load: Math.round(nav.loadEventEnd),
      transferSize: nav.transferSize,
      encodedBodySize: nav.encodedBodySize,
      protocol: nav.nextHopProtocol,
      type: nav.type,
    };
  }
  return result;
}

// ---------------- 采集流程 ----------------

async function runCollection() {
  const started = performance.now();
  dom.statusLine.textContent = '采集中…';
  dom.statusLine.className = 'status-line';
  dom.statusHint.textContent = '';

  await probe('ua', collectUa, 3000);
  await probe('display', collectDisplay, 3000);
  await probe('graphics', collectGraphics, 5000);
  await probe('network', collectNetwork, 3000);
  await probe('power', collectPower, 4000);
  await probe('storage', collectStorage, 5000);
  await probe('media', collectMedia, 8000);
  await probe('permissions', collectPermissions, 6000);
  await probe('sensors', collectSensors, 4000);
  await probe('apis', collectApis, 3000);
  await probe('fingerprints', collectFingerprints, 9000);
  await probe('timing', collectTiming, 3000);

  const gpu = await collectGpu();
  if (gpu) {
    env.graphics = { ...(env.graphics || {}), webgpu: gpu };
    setProbe('graphics', 'ok', '含 WebGPU');
  }

  const elapsed = Math.round(performance.now() - started);
  dom.statFields.textContent = countFields(env);
  dom.statProbes.textContent = `${PROBES.length}/${PROBES.length}`;
  dom.statTime.textContent = `${elapsed}ms`;
  renderReport();
  dom.statusLine.textContent = '采集完成，结果已显示在下方';
  dom.statusLine.className = 'status-line ok';
}

async function report() {
  if (!reportEnabled) return false;
  const payload = currentEnvPayload();
  try {
    const res = await fetch(apiUrl('/api/report'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    dom.statusLine.textContent = '已上报到服务器';
    dom.statusLine.className = 'status-line ok';
    dom.statusHint.textContent = `设备标识 ${data.id}`;
    dom.liveDot.classList.add('live');
    return true;
  } catch (err) {
    dom.statusLine.textContent = '上报失败';
    dom.statusLine.className = 'status-line warn';
    dom.statusHint.textContent = `${err.message}（请确认手机与服务器在同一局域网${API_BASE ? `，并已连接 ${API_BASE}` : ''}）`;
    return false;
  }
}

async function fullRun() {
  dom.btnRecollect.disabled = true;
  await runCollection();
  await report();
  dom.btnRecollect.disabled = false;
}

/**
 * 页面停留期间刷新易变字段（网络、电量、存储、时序），不重复跑重量级探针。
 */
async function refreshLive() {
  if (document.visibilityState !== 'visible') return;
  await probe('network', collectNetwork, 3000);
  await probe('power', collectPower, 4000);
  await probe('storage', collectStorage, 5000);
  await probe('timing', collectTiming, 3000);
  renderReport();
  if (reportEnabled) await report();
}

function renderGranted() {
  dom.grantedKv.innerHTML = '';
  const entries = Object.entries(granted).filter(([, v]) => v !== undefined && v !== null);
  if (!entries.length) return;
  for (const [key, value] of entries) {
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    dd.textContent = String(value);
    dom.grantedKv.append(dt, dd);
  }
}

async function requestGeolocation() {
  if (!navigator.geolocation) {
    granted.定位 = '当前浏览器不支持';
    renderGranted();
    return;
  }
  dom.btnGeo.disabled = true;
  try {
    const pos = await new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 12000,
      });
    });
    granted.定位 = `${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)} ±${Math.round(pos.coords.accuracy)}m`;
    granted.海拔 = `${pos.coords.altitude ?? '?'}m`;
  } catch (err) {
    granted.定位 = `未授权（${err.message}）`;
  }
  dom.btnGeo.disabled = false;
  renderGranted();
  renderReport();
  await report();
}

async function requestCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    granted.摄像头 = '当前浏览器不支持';
    renderGranted();
    return;
  }
  dom.btnCam.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    granted.摄像头 = track?.label || '已授权';
    granted.分辨率 = settings.width ? `${settings.width}x${settings.height}` : '未知';
    granted.帧率 = settings.frameRate ?? '未知';
    stream.getTracks().forEach((t) => t.stop());
  } catch (err) {
    granted.摄像头 = `未授权（${err.name}）`;
  }
  dom.btnCam.disabled = false;
  renderGranted();
  renderReport();
  await report();
}

async function requestNotification() {
  if (typeof Notification === 'undefined') {
    granted.通知 = '当前浏览器不支持';
    renderGranted();
    return;
  }
  dom.btnNotify.disabled = true;
  try {
    granted.通知 = await Notification.requestPermission();
  } catch (err) {
    granted.通知 = `失败（${err.message}）`;
  }
  dom.btnNotify.disabled = false;
  renderGranted();
  renderReport();
  await report();
}

buildProbeList();
dom.btnRecollect.addEventListener('click', fullRun);
dom.btnGeo.addEventListener('click', requestGeolocation);
dom.btnCam.addEventListener('click', requestCamera);
dom.btnNotify.addEventListener('click', requestNotification);
dom.reportFilter.addEventListener('input', renderReport);
dom.btnCopyJson.addEventListener('click', async () => {
  const text = JSON.stringify(currentEnvPayload(), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    dom.btnCopyJson.textContent = '已复制';
  } catch {
    dom.btnCopyJson.textContent = '复制失败';
  }
  setTimeout(() => {
    dom.btnCopyJson.textContent = '复制 JSON';
  }, 1500);
});
dom.chkReport.checked = reportEnabled;
dom.chkReport.addEventListener('change', () => {
  reportEnabled = dom.chkReport.checked;
  localStorage.setItem('ldp.reportEnabled', reportEnabled ? '1' : '0');
  if (reportEnabled) {
    report();
  } else {
    dom.liveDot.classList.remove('live');
    dom.statusHint.textContent = '已停止上报，结果只保留在本页';
  }
});
if (!CAN_REPORT) {
  dom.chkReport.closest('.switch').hidden = true;
  dom.reportHint.textContent =
    '当前页面独立运行，没有连接任何服务器，结果只显示在本页。' +
    '如需回传到局域网服务器，可在地址后加 ?api=https://<电脑IP>:8443 打开本页。';
}

dom.footNote.textContent = `会话 ${sessionId} · 设备 ${clientId} · 采集结果默认只显示在本页，不上传`;
dom.serverLabel.textContent = API_BASE ? `${location.host} → ${API_BASE}` : location.host;

// 只有部署在本机服务上时才去问服务器要证书信息；静态托管（Pages 等）直接跳过。
if (CAN_REPORT) loadServerInfo();
fullRun();

setInterval(() => {
  refreshLive();
}, 30000);

// 安全上下文（HTTPS）下可安装到桌面，离线也能再次打开。
if (window.isSecureContext && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('sw.js', import.meta.url).pathname).catch(() => {});
}

window.addEventListener('pagehide', () => {
  if (reportEnabled) {
    navigator.sendBeacon?.(apiUrl('/api/report'), JSON.stringify(currentEnvPayload()));
  }
});

/**
 * 非安全上下文（HTTP）时提示安装本地 CA 证书并切换到 HTTPS。
 */
async function loadServerInfo() {
  try {
    const res = await fetch(apiUrl('/api/state'));
    if (!res.ok) return;
    const server = (await res.json()).server || {};
    if (server.caDownloadUrl) dom.btnCa.href = server.caDownloadUrl;
    if (server.httpsCollectorUrl) dom.btnHttps.href = server.httpsCollectorUrl;
    else dom.btnHttps.hidden = true;
    if (!window.isSecureContext) dom.secureNotice.hidden = false;
  } catch {
    /* 拿不到服务器信息就保持默认 */
  }
}
