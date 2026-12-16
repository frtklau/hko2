/* ============================================================
   香島天氣站 · HK Weather Nexus
   數據源：data.gov.hk（一閃通數據庫）· 香港天文台開放數據 API
   官方 API：https://data.weather.gov.hk/weatherAPI/opendata/weather.php
   （無需 API Key，支援 CORS；官方文件：HKO_Open_Data_API_Documentation.pdf）
   若數據庫無法連接，會自動切換至內建示範資料（畫面會顯示「示範資料」標籤）
   ============================================================ */

'use strict';

/* ---------- 設定：天文台開放數據端點 ---------- */
const HKO_API = 'https://data.weather.gov.hk/weatherAPI';
const ENDPOINTS = {
  current:  [`${HKO_API}/opendata/weather.php?dataType=rhrread&lang=tc`],   // 目前天氣報告
  forecast: [`${HKO_API}/opendata/weather.php?dataType=fnd&lang=tc`],       // 九天天氣預報
  flw:      [`${HKO_API}/opendata/weather.php?dataType=flw&lang=tc`],       // 本地天氣預測
  warnings: [`${HKO_API}/opendata/weather.php?dataType=warningInfo&lang=tc`], // 天氣警告
  tips:     [`${HKO_API}/opendata/weather.php?dataType=swt&lang=tc`],       // 特殊天氣提示
  windCsv:  [`${HKO_API}/hko_data/regional-weather/latest_10min_wind.csv`], // 最新十分鐘平均風（京士柏）
  pressCsv: [`${HKO_API}/hko_data/regional-weather/latest_1min_pressure.csv`], // 平均海平面氣壓（天文台）
  visCsv:   [`${HKO_API}/opendata/opendata.php?dataType=LTMV&lang=tc&rformat=csv`], // 十分鐘平均能見度
};
const REFRESH_MS = 10 * 60 * 1000; // 每 10 分鐘自動更新
const FETCH_TIMEOUT = 9000;

/* ---------- 小工具 ---------- */
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function hkNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Hong_Kong' }));
}
function fmtTime(d) {
  return d.toLocaleTimeString('zh-HK', { timeZone: 'Asia/Hong_Kong', hour12: false });
}
function fmtDateCN(d) {
  const week = ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][d.getDay()];
  return `${d.getFullYear()}年${d.getMonth()+1}月${d.getDate()}日 ${week}`;
}
function fmtHkoTime(s) {
  // "2026-12-15T10:02:00+08:00" → "10:02"
  const m = String(s || '').match(/T(\d{2}:\d{2})/);
  return m ? m[1] : null;
}

/* ---------- 官方天氣圖標代碼（來源：hko.gov.hk/textonly/v2/explain/wxicon.htm） ---------- */
const ICON_MAP = {
  50: { key: 'sunny',   zh: '陽光充沛' },
  51: { key: 'sunny',   zh: '間有陽光' },
  52: { key: 'partly',  zh: '短暫陽光' },
  53: { key: 'partly',  zh: '陽光間有驟雨' },
  54: { key: 'rain',    zh: '陽光有驟雨' },
  60: { key: 'cloudy',  zh: '多雲' },
  61: { key: 'cloudy',  zh: '密雲' },
  62: { key: 'rain',    zh: '微雨' },
  63: { key: 'rain',    zh: '有雨' },
  64: { key: 'rain',    zh: '大雨' },
  65: { key: 'thunder', zh: '雷暴' },
  70: { key: 'night',   zh: '天色良好' },
  71: { key: 'night',   zh: '天色良好' },
  72: { key: 'night',   zh: '天色良好' },
  73: { key: 'night',   zh: '天色良好' },
  74: { key: 'night',   zh: '天色良好' },
  75: { key: 'night',   zh: '天色良好' },
  76: { key: 'cloudy',  zh: '主要多雲' },
  77: { key: 'partly',  zh: '主要良好' },
  80: { key: 'windy',   zh: '大風' },
  81: { key: 'sunny',   zh: '乾燥' },
  82: { key: 'cloudy',  zh: '潮濕' },
  83: { key: 'fog',     zh: '霧' },
  84: { key: 'fog',     zh: '薄霧' },
  85: { key: 'fog',     zh: '煙霞' },
  90: { key: 'hot',     zh: '熱' },
  91: { key: 'warm',    zh: '暖' },
  92: { key: 'cool',    zh: '涼' },
  93: { key: 'cold',    zh: '冷' },
};

/* 文字描述 → 狀況（用於 80-93 等溫度/特別状况代碼的輔助判斷） */
const COND_MAP = [
  { re: /thunder|雷雨|雷暴/i,                  key: 'thunder', zh: '雷雨' },
  { re: /rain|shower|drizzle|驟雨|雨/i,         key: 'rain',    zh: '有雨' },
  { re: /fog|mist|haze|霧|薄霧|煙霞/i,          key: 'fog',     zh: '有霧' },
  { re: /sunny|clear|hot\s*sun|晴朗|天晴|陽光/i, key: 'sunny',   zh: '晴朗' },
  { re: /partly|局部|短暫陽光/i,                key: 'partly',  zh: '局部多雲' },
  { re: /cloud|多雲|密雲|陰/i,                  key: 'cloudy',  zh: '多雲' },
  { re: /cold|cool|寒冷|清涼|涼/i,              key: 'cold',    zh: '清涼' },
];
function describeWeather(text) {
  const s = String(text || '');
  for (const c of COND_MAP) if (c.re.test(s)) return c;
  return { key: 'cloudy', zh: s || '一般' };
}

/* 由官方圖標代碼（可選配文字）決定狀況 */
function condFromCode(code, text) {
  const c = Number(code);
  const m = ICON_MAP[c];
  if (m && c < 80) return m;
  if (m && c >= 80 && c <= 85) return m;               // 大風/乾燥/潮濕/霧/薄霧/煙霞
  if (c >= 90) {                                        // 熱/暖/涼/冷 → 按文字細分
    const t = describeWeather(text);
    if (t.key !== 'cloudy') return { ...t, zh: m ? `${t.zh}（${m.zh}）` : t.zh };
    return m || { key: 'cloudy', zh: '多雲' };
  }
  return m || describeWeather(text);
}

/* 狀況 → 背景主題 class 與圖標 */
const COND_CLASS = {
  sunny: 'sunny', hot: 'sunny', dry: 'sunny', partly: 'cloudy', warm: 'cloudy',
  cloudy: 'cloudy', humid: 'cloudy', windy: 'cloudy', night: 'cloudy',
  rain: 'rain', thunder: 'thunder', fog: 'fog', cold: 'cold', cool: 'cold',
};
function heroIcon(condKey, isDay) {
  switch (condKey) {
    case 'sunny':  return isDay ? '#ic-sun' : '#ic-moon';
    case 'partly': return isDay ? '#ic-cloud-sun' : '#ic-moon';
    case 'rain':   return '#ic-rain';
    case 'thunder':return '#ic-thunder';
    case 'fog':    return '#ic-fog';
    case 'cold':   return '#ic-fog';
    case 'windy':  return '#ic-wind';
    case 'night':  return '#ic-moon';
    default:       return '#ic-cloud';
  }
}

/* ---------- 天氣警告代碼（官方） ---------- */
const WARN_ZH = {
  WFIRE: '火險警告', WFIREY: '黃色火險警告', WFIRER: '紅色火險警告',
  WFROST: '霜冻警告', WHOT: '酷熱天氣警告', WCOLD: '寒冷天氣警告',
  WMSGNL: '強風特報', WTCPRE8: '熱帶氣旋特別警告',
  WRAIN: '暴雨警告', WRAINA: '黃色暴雨警告', WRAINR: '紅色暴雨警告', WRAINB: '黑色暴雨警告',
  WFNTSA: '新界北區水浸特別報告', WL: '山泥傾瀉警告',
  WTCSGNL: '熱帶氣旋警告', WTMW: '海嘯警告', WTS: '雷暴警告',
};
const WARN_SUB = {
  TC1: '一號', TC3: '三號', TC8NE: '八號東北', TC8SE: '八號東南',
  TC8SW: '八號西南', TC8NW: '八號西北', TC9: '九號', TC10: '十號',
  CANCEL: '取消所有信號',
};
function warnName(code, subtype) {
  const base = WARN_ZH[code] || code || '天氣警告';
  const sub = WARN_SUB[subtype] || subtype;
  return sub ? `${base}（${sub}）` : base;
}

/* ---------- 風向（英文羅盤 → 中文） ---------- */
function windDirCN(dir) {
  if (!dir) return '--';
  const s = String(dir).trim().replace(/\s+/g, '');
  const full = { North:'N', NorthEast:'NE', East:'E', SouthEast:'SE', South:'S', SouthWest:'SW', West:'W', NorthWest:'NW' };
  const m = { N:'北', NNE:'北偏東', NE:'東北', ENE:'東北偏東', E:'東', ESE:'東偏南', SE:'東南', SSE:'南偏東',
              S:'南', SSW:'南偏西', SW:'西南', WSW:'西南偏西', W:'西', WNW:'西北偏西', NW:'西北', NNW:'西北偏北' };
  const key = full[s] || s.toUpperCase();
  return (m[key] || s) + '風';
}
function uvLevelCN(uv, desc) {
  if (desc) return desc;
  if (uv == null) return '--';
  if (uv < 3)  return '低';
  if (uv < 6)  return '中等';
  if (uv < 8)  return '高';
  if (uv < 11) return '甚高';
  return '極高';
}
function comfortCN(temp, hum) {
  if (temp == null) return '--';
  if (temp >= 33) return '炎熱，請補充水分';
  if (temp >= 29) return (hum > 80 ? '炎熱潮濕' : '炎熱');
  if (temp >= 25) return (hum > 80 ? '暖而潮濕' : '温暖');
  if (temp >= 18) return '清涼舒适';
  if (temp >= 12) return '涼';
  return '寒冷，請保暖';
}

/* ---------- 示範資料（無法連接數據庫時使用；內容為天文台格式之模拟数据） ---------- */
function demoData() {
  const now = hkNow();
  const mk = (off, condText, low, high, hum, icon, windText, psr) => {
    const d = new Date(now); d.setDate(d.getDate() + off);
    return {
      date: `${d.getMonth()+1}/${d.getDate()}`,
      week: ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][d.getDay()],
      condText, low, high, hum, icon, windText, psr,
    };
  };
  return {
    cur: {
      temperature: 20, humidity: 72, windSpd: 19, windDir: 'NE', gust: 30,
      pressure: 1023.2, visibility: 24, uv: 2, uvDesc: '低',
      iconCode: 52, updated: fmtTime(new Date()),
    },
    days: [
      mk(0, '短暫時間有陽光。吹和緩至清勁東至東北風。', 19, 22, 75, 52, '東至東北風4至5級', '低'),
      mk(1, '大致多雲，有一兩陣雨。晚上清涼。',           17, 21, 80, 62, '東北風4至5級', '中'),
      mk(2, '大致多雲，有一兩陣雨。早上清涼。',           16, 20, 82, 62, '東北風3至4級', '中'),
      mk(3, '大致多雲。早晚有一兩陣雨。',                 18, 22, 85, 60, '東風3級', '中'),
      mk(4, '氣溫顯著下降。多雲，有幾陣雨，雨勢有時較為頻密。', 13, 20, 85, 92, '北風5級', '高'),
      mk(5, '早上寒冷及部分時間多雲。日間大致天晴及乾燥。', 11, 16, 65, 93, '北風4至5級', '低'),
      mk(6, '大致多雲。早上寒冷，日間部分時間天色明朗及乾燥。', 12, 17, 65, 93, '北風3至4級', '低'),
      mk(7, '大致多雲。日間部分時間天色明朗。早上相當清涼。', 14, 18, 75, 52, '東北風3級', '低'),
      mk(8, '大致多雲。日間部分時間天色明朗。',           16, 20, 75, 52, '東風3級', '低'),
    ],
    flw: {
      forecastPeriod: '本港地區今日天氣預測',
      forecastDesc: '短暫時間有陽光。吹和緩至清勁東至東北風，離岸及高地間中吹強風。',
      outlook: '未來一兩日早晚清涼，有一兩陣雨。星期五大致多雲及較為潮濕。星期六氣溫顯著下降及有幾陣雨。',
      generalSituation: '一股清勁至強風程度的東北季候風正影響廣東沿岸。',
    },
    warnings: [],
    tips: [],
  };
}

/* ---------- 數據抓取 ---------- */
async function fetchWithTimeout(url, asText) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { 'Accept': '*/*' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return asText ? await res.text() : await res.json();
  } finally { clearTimeout(t); }
}

/* 依序嘗試：本地代理（仅 localhost）→ 直接連接（API 已開放 CORS） */
async function tryFetch(urls, asText) {
  // 只有在本地伺服器（localhost）上才經 /proxy 代理；
  // 部署到 GitHub Pages 等靜態主機時，直接連接官方 API（已開放 CORS）
  const useProxy = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const tryUrl = async (u) => {
    const r = await fetchWithTimeout(u, asText);
    if (r != null && (asText ? r.length : Object.keys(r).length)) return r;
    throw new Error('empty');
  };
  for (const u of urls) {
    // 經本地伺服器代理優先（網絡較穩定），失敗再試直接連接
    if (useProxy) {
      try { return await tryUrl('/proxy?url=' + encodeURIComponent(u)); } catch (e) { /* 略過 */ }
    }
    try { return await tryUrl(u); } catch (e) { /* 試下一個 */ }
  }
  throw new Error('無法連接');
}

/* ---------- 正規化：目前天氣（rhrread） ---------- */
function normalizeCurrent(j, windCsv, pressCsv, visCsv) {
  // rhrread 的回傳值可能是 {data:[...]} 或直接是陣列
  const asArr = (x) => Array.isArray(x) ? x : (x && Array.isArray(x.data) ? x.data : null);
  const pick = (arr, names) => {
    if (!arr) return null;
    for (const n of names) { const f = arr.find(x => x && x.place === n); if (f) return f; }
    return arr[0] || null;
  };
  const temp = pick(asArr(j.temperature), ['香港天文台', '京士柏']);
  const humArr = asArr(j.humidity);
  const hum  = humArr ? (humArr.find(h => h.place && h.place.includes('天文台')) || humArr[0]) : null;
  const uvArr = asArr(j.uvindex);
  const uv   = uvArr ? uvArr[0] : null;
  const icons = Array.isArray(j.icon) ? j.icon : (j.icon ? [j.icon] : []);

  let wind = null;
  if (windCsv) {
    const row = windCsv.split(/\r?\n/).find(l => l.includes("King's Park"));
    if (row) {
      const c = row.split(',');
      wind = { dir: c[2], spd: parseFloat(c[3]), gust: parseFloat(c[4]) };
    }
  }
  let pressure = null;
  if (pressCsv) {
    const row = pressCsv.split(/\r?\n/).find(l => l.includes('HK Observatory') || l.includes('天文台'));
    if (row) pressure = parseFloat(row.split(',').pop());
  }
  let visibility = null;
  if (visCsv) {
    const row = visCsv.replace(/\uFEFF/g, '').split(/\r?\n/).find(l => l.includes('中環'));
    if (row) visibility = parseFloat(row.split(',')[2].replace(/[^0-9.]/g, ''));
  }

  const cond = condFromCode(icons[0], j.generalSituation);
  return {
    temperature: temp ? +temp.value : null,
    humidity: hum ? +hum.value : null,
    windSpd: wind ? wind.spd : null,
    windDir: wind ? wind.dir : null,
    gust: wind ? wind.gust : null,
    pressure,
    visibility,
    uv: uv ? +uv.value : null,
    uvDesc: uv ? uv.desc : null,
    iconCode: icons[0] ?? null,
    condKey: cond.key,
    condZh: cond.zh,
    updated: fmtHkoTime(j.updateTime) || null,
  };
}

/* ---------- 正規化：九日預報（fnd） ---------- */
function normalizeForecast(j) {
  const arr = Array.isArray(j.weatherForecast) ? j.weatherForecast : null;
  if (!arr || !arr.length) return null;
  return arr.slice(0, 9).map(d => {
    const ds = String(d.forecastDate || '');
    let dateStr = '';
    const m = ds.match(/(\d{4})(\d{2})(\d{2})/);
    if (m) dateStr = `${+m[2]}/${+m[3]}`;
    return {
      date: dateStr || '--',
      week: d.week || '',
      condText: d.forecastWeather || '',
      low:  d.forecastMintemp ? +d.forecastMintemp.value : null,
      high: d.forecastMaxtemp ? +d.forecastMaxtemp.value : null,
      hum:  d.forecastMaxrh ? Math.round(((+d.forecastMaxrh.value) + (+d.forecastMinrh?.value || 0)) / 2) : null,
      icon: d.ForecastIcon ?? null,
      windText: d.forecastWind || '',
      psr: d.PSR || '',
    };
  });
}

/* ---------- 正規化：本地預測（flw）／警告／提示 ---------- */
function normalizeFlw(j) {
  return {
    forecastPeriod: j.forecastPeriod || '',
    forecastDesc: j.forecastDesc || '',
    outlook: j.outlook || '',
    generalSituation: j.generalSituation || '',
    updated: fmtHkoTime(j.updateTime),
  };
}
function normalizeWarnings(j) {
  const list = Array.isArray(j) ? j : (Array.isArray(j.details) ? j.details : []);
  return list.map(w => ({
    code: w.warningStatementCode || '',
    name: warnName(w.warningStatementCode, w.subtype),
    text: Array.isArray(w.contents) ? w.contents.join(' ') : (w.contents || ''),
  })).filter(w => w.text);
}
function normalizeTips(j) {
  const list = Array.isArray(j.swt) ? j.swt : [];
  return list.map(t => ({ text: t.desc || '', updated: fmtHkoTime(t.updateTime) })).filter(t => t.text);
}

/* ---------- 渲染：時鐘 / 時段主題 ---------- */
function renderClock() {
  const n = hkNow();
  $('clock').textContent = fmtTime(n);
  $('dateLine').textContent = fmtDateCN(n);
  const h = n.getHours();
  const phase = (h >= 5 && h < 8) ? 'dawn' : (h >= 8 && h < 17) ? 'day' : (h >= 17 && h < 20) ? 'dusk' : 'night';
  document.body.classList.remove('phase-dawn','phase-day','phase-dusk','phase-night');
  document.body.classList.add('phase-' + phase);
  if (phase === 'night') {
    document.body.style.setProperty('--mc-skin', '#5e94ac');
    document.body.style.setProperty('--mc-deep', '#41708a');
  } else {
    document.body.style.removeProperty('--mc-skin');
    document.body.style.removeProperty('--mc-deep');
  }
  return { phase, isDay: phase === 'day' || phase === 'dawn' };
}

function applyCondition(condKey) {
  document.body.classList.remove('cond-sunny','cond-cloudy','cond-rain','cond-thunder','cond-fog','cond-cold');
  const cls = COND_CLASS[condKey] || 'cloudy';
  document.body.classList.add('cond-' + cls);
  fxSetMode(condKey === 'night' ? 'cloudy' : condKey);
}


/* ---------- 天氣背景漸層：天氣決定色相、時段決定亮度 ---------- */
const GRADIENTS = {
  sunny:   ['#e08214', '#2f6fb5'], // 暖琥珀 → 天空藍
  cloudy:  ['#262a31', '#474d58'], // 深灰（預設・多雲／陰天）
  hot:     ['#e05a3a', '#e08a1e'], // 珊瑚 → 橙（≥33°C）
  cold:    ['#7fb2d9', '#b8d4e8'], // 冰藍 → 白（≤12°C）
  fog:     ['#37474f', '#6d8f8a'], // 炭灰 → 霧青
  rain:    ['#0d2a5e', '#4a41a8'], // 深藍 → 紫罗兰
  thunder: ['#16131f', '#6d35c9'], // 炭灰 → 電光紫
};
const PHASE_LIGHT = { day: 1, dawn: 0.85, dusk: 0.8, night: 0.3 }; // 時段亮度
const GRAD_BASE = [5, 7, 15]; // 夜間暗色基調 #05070f

const hexToRgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const mixRgb = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgbCss = (c) => 'rgb(' + c[0] + ',' + c[1] + ',' + c[2] + ')';

/* 優先次序：雷暴 > 雨 > 熱(≥33) > 凍(≤12) > 霧 > 晴 > 多雲（預設） */
function gradKeyFor(temp, condKey) {
  if (condKey === 'thunder') return 'thunder';
  if (condKey === 'rain') return 'rain';
  if (temp != null && temp >= 33) return 'hot';
  if (temp != null && temp <= 12) return 'cold';
  if (condKey === 'fog') return 'fog';
  if (condKey === 'sunny' || condKey === 'hot') return 'sunny';
  if (condKey === 'cold' || condKey === 'cool') return 'cold';
  return 'cloudy';
}

function applyWeatherGradient(temp, condKey, phase) {
  const pair = GRADIENTS[gradKeyFor(temp, condKey)];
  const light = PHASE_LIGHT[phase] != null ? PHASE_LIGHT[phase] : 1;
  const topC = mixRgb(hexToRgb(pair[0]), GRAD_BASE, 1 - light);
  const botC = mixRgb(hexToRgb(pair[1]), GRAD_BASE, 1 - light);
  document.body.style.setProperty('--grad-a', rgbCss(topC));
  document.body.style.setProperty('--grad-b', rgbCss(botC));
}

/* ---------- 吉祥物 Happy：pose 與漸層共用同一優先次序 ---------- */
function mascotPose(temp, condKey, phase) {
  const gk = gradKeyFor(temp, condKey);
  if (gk === 'sunny') return phase === 'night' ? '#mc-night' : '#mc-sunny';
  return '#mc-' + gk;
}

/* ---------- 漂浮版 Happy：英雄卡卷出畫面時出現，定期換位置避免遮挡文字 ---------- */
function initFloatHappy() {
  const fh = $('floatHappy');
  if (typeof IntersectionObserver !== 'undefined') {
    const io = new IntersectionObserver((entries) => {
      fh.classList.toggle('show', !entries[0].isIntersecting);
    }, { threshold: 0 });
    io.observe($('heroCard'));
  } else {
    fh.classList.add('show');
  }
  /* 右下區三個錨點，每 9 秒換一個，不會長期遮挡同一块文字 */
  const SPOTS = [[20, 20], [20, 112], [104, 20]];
  let si = 0;
  setInterval(() => {
    si = (si + 1) % SPOTS.length;
    fh.style.right = SPOTS[si][0] + 'px';
    fh.style.bottom = 'calc(' + SPOTS[si][1] + 'px + env(safe-area-inset-bottom, 0px))';
  }, 9000);
}

/* ---------- 渲染：英雄卡 + 數據格 ---------- */
function renderCurrent(cur, today, isDay, phase) {
  const cond = { key: cur.condKey, zh: cur.condZh };
  applyCondition(cond.key);
  applyWeatherGradient(cur.temperature, cond.key, phase);
  const pose = mascotPose(cur.temperature, cond.key, phase);
  $('mascotUse').setAttribute('href', pose);
  $('floatHappyUse').setAttribute('href', pose);
  $('heroIconUse').setAttribute('href', heroIcon(cond.key, isDay));
  $('tempNow').textContent = cur.temperature != null ? Math.round(cur.temperature) : '--';
  $('condText').textContent = cond.zh || '--';
  $('feelsLike').textContent = `體感 ${cur.temperature != null ? Math.round(cur.temperature - (cur.humidity > 80 && cur.temperature > 27 ? 1 : 0)) : '--'}°C`;
  if (today) $('tempRange').textContent = `今日 ${today.low != null ? today.low : '--'}° / ${today.high != null ? today.high : '--'}°C`;

  const set = (id, v) => { $(id).textContent = v != null && v !== '' ? v : '--'; };
  set('vHumidity', cur.humidity);
  $('mHumidity').style.width = clamp(cur.humidity ?? 0, 0, 100) + '%';
  set('vWind', cur.windSpd);
  $('vWindDir').textContent = cur.windSpd != null
    ? `${windDirCN(cur.windDir)}${cur.gust ? ` · 陣速 ${cur.gust} km/h` : ''}（京士柏）`
    : '--';
  set('vPressure', cur.pressure);
  $('vPressureTrend').textContent = cur.pressure != null
    ? (cur.pressure >= 1013 ? '氣壓偏高 · 天氣較穩定' : '氣壓偏低 · 可能有雨') + '（天文台）'
    : '--';
  set('vVis', cur.visibility);
  set('vUV', cur.uv);
  $('vUVLevel').textContent = uvLevelCN(cur.uv, cur.uvDesc);
  const dew = cur.dew != null ? cur.dew
    : (cur.temperature != null && cur.humidity != null ? +(cur.temperature - (100 - cur.humidity) / 5).toFixed(1) : null);
  set('vDew', dew);
  $('vComfort').textContent = comfortCN(cur.temperature, cur.humidity);
}

/* ---------- 渲染：今日預測橫幅 + 特別提示 ---------- */
function renderFlw(flw) {
  const strip = $('todayStrip');
  if (!flw || !flw.forecastDesc) { strip.hidden = true; return; }
  strip.hidden = false;
  $('tsPeriod').textContent = flw.forecastPeriod || '今日天氣預測';
  $('tsDesc').textContent = flw.forecastDesc;
  $('tsOutlook').textContent = flw.outlook ? ` outlook：${flw.outlook}` : '';
}
function renderTips(tips) {
  const bar = $('tipsBar');
  if (tips && tips.length) {
    bar.hidden = false;
    $('tipsText').textContent = tips[0].text + (tips[0].updated ? `（更新於 ${tips[0].updated}）` : '');
  } else {
    bar.hidden = true;
  }
}

/* ---------- 渲染：九日預報 ---------- */
function renderForecast9(days) {
  const box = $('forecast9');
  box.innerHTML = '';
  if (!days || !days.length) return;
  const allLo = Math.min(...days.map(d => d.low ?? 99));
  const allHi = Math.max(...days.map(d => d.high ?? -99));
  const span = Math.max(1, allHi - allLo);
  days.forEach((d, i) => {
    const cond = condFromCode(d.icon, d.condText);
    const icon = heroIcon(cond.key, true);
    const left = d.low != null ? ((d.low - allLo) / span * 100) : 0;
    const w = (d.low != null && d.high != null) ? ((d.high - d.low) / span * 100) : 100;
    const card = document.createElement('div');
    card.className = 'fcard glass' + (i === 0 ? ' today' : '');
    card.title = `${d.condText}${d.windText ? '\n風：' + d.windText : ''}${d.psr ? '\n顯著降雨機會：' + d.psr : ''}`;
    card.innerHTML = `
      <div class="day">${i === 0 ? '今天' : i === 1 ? '明天' : d.week}</div>
      <div class="date">${d.date}</div>
      <svg class="ic"><use href="${icon}"/></svg>
      <div class="fcond">${cond.zh}</div>
      <div class="fsub">${d.psr ? 'Rain ' + d.psr : ''}</div>
      <div class="frange"><span class="lo">${d.low != null ? d.low : '--'}°</span> → <span class="hi">${d.high != null ? d.high : '--'}°</span></div>
      <div class="rangebar"><i style="left:${left}%;width:${w}%"></i></div>`;
    box.appendChild(card);
  });
}

/* ---------- 渲染：SVG 圖表 ---------- */
function buildTempChart(days) {
  // 根據今日預報高低溫推算 24 小時溫度曲線（正弦日夜模型）
  const today = days[0]; if (!today) return '';
  const lo = today.low ?? 18, hi = today.high ?? 24;
  const pts = [];
  for (let h = 0; h <= 24; h += 2) {
    const t = lo + (hi - lo) * (0.5 - 0.5 * Math.cos((h - 4) / 24 * 2 * Math.PI)) * 0.9 + (hi - lo) * 0.05;
    pts.push([h, t]);
  }
  const W = 560, H = 200, P = 34;
  const x = h => P + (h / 24) * (W - 2 * P);
  const y = t => H - P - ((t - (lo - 2)) / ((hi + 2) - (lo - 2))) * (H - 2 * P);
  let path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
  const area = path + ` L${x(24)},${H - P} L${x(0)},${H - P} Z`;
  let grid = '', labels = '';
  for (let h = 0; h <= 24; h += 6) {
    grid += `<line class="grid-line" x1="${x(h)}" y1="${P - 8}" x2="${x(h)}" y2="${H - P}"/>`;
    labels += `<text class="axis-txt" x="${x(h)}" y="${H - P + 16}" text-anchor="middle">${h}時</text>`;
  }
  for (let g = 0; g <= 4; g++) {
    const t = (lo - 2) + ((hi + 2) - (lo - 2)) * g / 4;
    const yy = y(t);
    grid += `<line class="grid-line" x1="${P}" y1="${yy}" x2="${W - P}" y2="${yy}"/>`;
    labels += `<text class="axis-txt" x="${P - 6}" y="${yy + 3}" text-anchor="end">${t.toFixed(0)}°</text>`;
  }
  const dots = pts.filter(p => p[0] % 4 === 0).map(p =>
    `<circle cx="${x(p[0])}" cy="${y(p[1])}" r="3" fill="var(--accent)"/>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="tg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="var(--accent)" stop-opacity=".35"/>
      <stop offset="1" stop-color="var(--accent)" stop-opacity="0"/>
    </linearGradient></defs>
    ${grid}${labels}
    <path d="${area}" fill="url(#tg)"/>
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="2.5" style="filter:drop-shadow(0 0 6px var(--accent))"/>
    ${dots}
  </svg>
  <p class="chart-note">＊曲線按今日預報最高／最低溫推算，實測以天文台報告為準</p>`;
}

function buildHumChart(days) {
  const W = 560, H = 200, P = 34;
  const n = days.length; if (!n) return '';
  const bw = (W - 2 * P) / n * 0.55;
  const step = (W - 2 * P) / n;
  let bars = '', grid = '', labels = '';
  for (let g = 0; g <= 4; g++) {
    const v = g * 25, yy = H - P - (v / 100) * (H - 2 * P);
    grid += `<line class="grid-line" x1="${P}" y1="${yy}" x2="${W - P}" y2="${yy}"/>`;
    labels += `<text class="axis-txt" x="${P - 6}" y="${yy + 3}" text-anchor="end">${v}%</text>`;
  }
  days.forEach((d, i) => {
    const h = clamp(d.hum ?? 60, 0, 100) / 100 * (H - 2 * P);
    const xx = P + i * step + (step - bw) / 2;
    bars += `<rect x="${xx}" y="${H - P - h}" width="${bw}" height="${h}" rx="3"
      fill="var(--accent2)" opacity=".85" style="filter:drop-shadow(0 0 5px var(--accent2))"/>
      <text class="axis-txt" x="${xx + bw/2}" y="${H - P + 16}" text-anchor="middle">${d.week ? d.week.replace('星期','週') : (i+1)}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}">${grid}${labels}${bars}</svg>
  <p class="chart-note">＊九日預報最高／最低相對濕度之中間值</p>`;
}

/* ---------- 渲染：警告橫幅 ---------- */
function renderWarnings(warnings) {
  const bar = $('alertBar');
  if (warnings && warnings.length) {
    bar.hidden = false;
    $('alertTitle').textContent = '⚠ ' + warnings[0].name;
    $('alertText').textContent = warnings[0].text;
  } else {
    bar.hidden = true;
  }
}

/* ---------- 背景粒子系統（配合天氣與時段） ---------- */
const fxCanvas = $('fx');
const fxCtx = fxCanvas.getContext('2d');
let fxMode = 'cloudy';
let fxParts = [];
function fxSetMode(key) { fxMode = key; fxInit(); }
function fxInit() {
  const w = fxCanvas.width = innerWidth, h = fxCanvas.height = innerHeight;
  fxParts = [];
  const N = fxMode === 'rain' || fxMode === 'thunder' ? 130 : fxMode === 'sunny' ? 45 : 70;
  for (let i = 0; i < N; i++) {
    fxParts.push({
      x: Math.random() * w, y: Math.random() * h,
      s: fxMode === 'rain' || fxMode === 'thunder' ? 6 + Math.random() * 9 : 0.6 + Math.random() * 2,
      v: fxMode === 'rain' || fxMode === 'thunder' ? 7 + Math.random() * 9 : 0.15 + Math.random() * 0.5,
      o: 0.15 + Math.random() * 0.5, ph: Math.random() * Math.PI * 2,
    });
  }
}
function fxLoop(t) {
  const w = fxCanvas.width, h = fxCanvas.height;
  fxCtx.clearRect(0, 0, w, h);
  const acc = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#4dd8ff';
  for (const p of fxParts) {
    if (fxMode === 'rain' || fxMode === 'thunder') {
      p.y += p.v * 2.2; p.x += p.v * 0.35;
      if (p.y > h) { p.y = -20; p.x = Math.random() * w; }
      fxCtx.strokeStyle = acc; fxCtx.globalAlpha = p.o * 0.6; fxCtx.lineWidth = 1.4;
      fxCtx.beginPath(); fxCtx.moveTo(p.x, p.y); fxCtx.lineTo(p.x - p.v * 0.35, p.y - p.s * 2.2); fxCtx.stroke();
    } else if (fxMode === 'sunny') {
      p.y -= p.v; p.x += Math.sin(t / 2400 + p.ph) * 0.2;
      if (p.y < -10) { p.y = h + 10; p.x = Math.random() * w; }
      fxCtx.fillStyle = acc; fxCtx.globalAlpha = p.o * (0.5 + 0.5 * Math.sin(t / 900 + p.ph));
      fxCtx.beginPath(); fxCtx.arc(p.x, p.y, p.s, 0, 7); fxCtx.fill();
    } else if (fxMode === 'fog' || fxMode === 'cloudy') {
      p.x += p.v; if (p.x > w + 60) p.x = -60;
      fxCtx.fillStyle = '#9fb6d8'; fxCtx.globalAlpha = p.o * 0.12;
      fxCtx.beginPath(); fxCtx.arc(p.x, p.y + Math.sin(t / 3000 + p.ph) * 14, 24 + p.s * 14, 0, 7); fxCtx.fill();
    } else { // night：星星
      fxCtx.fillStyle = '#cfe6ff';
      fxCtx.globalAlpha = p.o * (0.4 + 0.6 * Math.abs(Math.sin(t / 1200 + p.ph)));
      fxCtx.beginPath(); fxCtx.arc(p.x, p.y, p.s * 0.8, 0, 7); fxCtx.fill();
    }
  }
  fxCtx.globalAlpha = 1;
  requestAnimationFrame(fxLoop);
}
addEventListener('resize', fxInit);

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidden = true, 3500);
}

/* ---------- 主流程 ---------- */
async function loadAll(manual) {
  const btn = $('refreshBtn');
  btn.classList.add('loading'); btn.textContent = '⟳ 載入中…';

  const [curRes, fcRes, flwRes, wnRes, tipRes, windRes, pressRes, visRes] = await Promise.allSettled([
    tryFetch(ENDPOINTS.current),
    tryFetch(ENDPOINTS.forecast),
    tryFetch(ENDPOINTS.flw),
    tryFetch(ENDPOINTS.warnings),
    tryFetch(ENDPOINTS.tips),
    tryFetch(ENDPOINTS.windCsv, true),
    tryFetch(ENDPOINTS.pressCsv, true),
    tryFetch(ENDPOINTS.visCsv, true),
  ]);
  const val = (r, dflt) => (r.status === 'fulfilled' ? r.value : dflt);

  let cur = null, days = null, flw = null;
  try { cur = normalizeCurrent(val(curRes, {}), val(windRes, null), val(pressRes, null), val(visRes, null)); } catch (e) { cur = null; }
  if (cur && cur.temperature == null) cur = null;
  if (fcRes.status === 'fulfilled') { try { days = normalizeForecast(fcRes.value); } catch (e) { days = null; } }
  if (flwRes.status === 'fulfilled') { try { flw = normalizeFlw(flwRes.value); } catch (e) { flw = null; } }
  const warnings = wnRes.status === 'fulfilled' ? normalizeWarnings(wnRes.value) : [];
  const tips = tipRes.status === 'fulfilled' ? normalizeTips(tipRes.value) : [];

  const badge = $('liveBadge');
  if (!cur || !days) {
    const demo = demoData();
    if (!cur) cur = demo.cur;
    if (!days) days = demo.days;
    if (!flw) flw = demo.flw;
    badge.textContent = '示範資料'; badge.className = 'badge badge-demo';
    if (manual) toast('無法連接天文台開放數據，已切換至示範資料');
  } else {
    badge.textContent = '● 即時數據'; badge.className = 'badge badge-live';
    if (manual) toast('數據已更新');
  }

  const { phase, isDay } = renderClock();
  renderCurrent(cur, days[0], isDay, phase);
  renderFlw(flw);
  renderForecast9(days);
  $('chartTemp').innerHTML = buildTempChart(days);
  $('chartHum').innerHTML = buildHumChart(days);
  renderWarnings(warnings);
  renderTips(tips);
  $('updatedLine').textContent = '更新時間：' + (cur.updated || fmtTime(new Date())) + ' HKT（每10分鐘自動更新）';

  btn.classList.remove('loading'); btn.textContent = '⟳ 重新整理';
}

/* ---------- 啟動 ---------- */
$('refreshBtn').addEventListener('click', () => loadAll(true));
renderClock();
initFloatHappy();
fxInit();
requestAnimationFrame(fxLoop);
setInterval(renderClock, 1000);
loadAll(false);
setInterval(() => loadAll(false), REFRESH_MS);
