/**
 * 三段波浪结构辨识 · 进场加仓点标注
 *
 * 图的意思（用户手绘）：
 *   · 上升波浪：低点上移（Higher Low）+ 高点上移（Higher High）。
 *     进场加仓点应落在「回踩不破前低」的每一次回调低点——结构逐级抬高，回踩即机会。
 *   · 下降波浪：高点下移（Lower High）+ 低点下移（Lower Low）。
 *     此时不做多；反弹的高点是减仓/离场点（或做空点），越反弹越高点越低。
 *
 * 方法：ZigZag 摆动点识别——按「反转百分比阈值」确认交替出现的摆动高/低点，
 *       取最近若干个低点与高点，判定它们是逐级上移、逐级下移还是混乱（震荡）；
 *       在结构成立的摆动点上标注进场区间、失效位（止损）与目标位。
 *
 * 这是「事后识别结构 + 计划点位」的工具，不是预测工具：摆动点需等价格反向走够阈值才确认，
 * 最后一个点可能被后续行情推翻（重绘）。纯函数，不碰 DOM / 网络 / localStorage，可单测。
 */
import type { Bar } from '../data/types';

export type PivotType = 'high' | 'low';
export type Structure = '上升' | '下降' | '震荡' | '数据不足';
export type TrendWord = '上移' | '下移' | '混合';

/** 一个摆动点（ZigZag 拐点） */
export interface Pivot {
  idx: number;
  date: string;
  price: number;
  type: PivotType;
}

/** 一段波浪（相邻两个摆动点之间） */
export interface WaveLeg {
  from: Pivot;
  to: Pivot;
  direction: 'up' | 'down';
  changePct: number;
}

/** 进场 / 加仓 / 离场点 */
export interface EntryPoint {
  pivot: Pivot;
  /** 上升结构=进场加仓（回调低点）；下降结构=减仓离场（反弹高点） */
  kind: '进场加仓' | '减仓离场';
  zoneLow: number;
  zoneHigh: number;
  /** 失效位：多头跌破、空头突破即结构破坏 */
  stop: number;
  target: number;
  note: string;
  /** 现价是否处于该点位附近 */
  active: boolean;
}

export interface WaveConfig {
  /** 回看交易日 */
  lookback: number;
  /** ZigZag 反转阈值（%），越小越敏感、越大越滞后 */
  pivotPct: number;
  /** 进场区间容差（±%） */
  zonePct: number;
  /** 止损缓冲（%） */
  stopPct: number;
}

export const DEFAULT_WAVE_CONFIG: WaveConfig = {
  lookback: 180,
  pivotPct: 3,
  zonePct: 1.5,
  stopPct: 2
};

export interface WaveFact {
  label: string;
  value: string;
  tone: 'up' | 'down' | 'flat';
}

export interface WaveResult {
  pivots: Pivot[];
  legs: WaveLeg[];
  structure: Structure;
  lowTrend: TrendWord;
  highTrend: TrendWord;
  lows: Pivot[];
  highs: Pivot[];
  entries: EntryPoint[];
  close: number;
  verdict: string;
  verdictNote: string;
  facts: WaveFact[];
  lines: string[];
  warnings: string[];
  notes: string[];
}

const r2 = (v: number): number => Math.round(v * 100) / 100;
const num = (v: number): boolean => Number.isFinite(v) && v > 0;

/**
 * ZigZag：按反转百分比阈值确认交替出现的摆动高/低点。
 * 用 high/low 极值判断反转；同类型连续拐点只保留更极端者，并保证下标递增。
 */
export function detectPivots(bars: Bar[], pivotPct: number): Pivot[] {
  if (bars.length < 10) return [];
  const th = Math.max(pivotPct, 0.5) / 100;
  const raw: Pivot[] = [];
  let hiIdx = 0;
  let loIdx = 0;
  let hiPx = bars[0].high;
  let loPx = bars[0].low;
  // dir: 0=方向未定, 1=上升(追踪高点), -1=下降(追踪低点)
  let dir: 0 | 1 | -1 = 0;

  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    if (h > hiPx) { hiPx = h; hiIdx = i; }
    if (l < loPx) { loPx = l; loIdx = i; }

    if (dir === 0) {
      if (h >= loPx * (1 + th)) {
        raw.push({ idx: loIdx, date: bars[loIdx].date, price: loPx, type: 'low' });
        dir = 1; hiPx = h; hiIdx = i;
      } else if (l <= hiPx * (1 - th)) {
        raw.push({ idx: hiIdx, date: bars[hiIdx].date, price: hiPx, type: 'high' });
        dir = -1; loPx = l; loIdx = i;
      }
    } else if (dir === 1) {
      if (l <= hiPx * (1 - th)) {
        raw.push({ idx: hiIdx, date: bars[hiIdx].date, price: hiPx, type: 'high' });
        dir = -1; loPx = l; loIdx = i;
      }
    } else {
      if (h >= loPx * (1 + th)) {
        raw.push({ idx: loIdx, date: bars[loIdx].date, price: loPx, type: 'low' });
        dir = 1; hiPx = h; hiIdx = i;
      }
    }
  }

  // 交替化：连续同类型只保留更极端者，并保证下标递增
  const out: Pivot[] = [];
  for (const p of raw) {
    if (out.length === 0) { out.push(p); continue; }
    const last = out[out.length - 1];
    if (p.type === last.type) {
      if ((p.type === 'high' && p.price > last.price) || (p.type === 'low' && p.price < last.price)) {
        out[out.length - 1] = p;
      }
    } else if (p.idx > last.idx) {
      out.push(p);
    }
  }
  return out;
}

/** 判定一组摆动点是逐级上移、逐级下移还是混乱 */
function trendOf(arr: Pivot[]): TrendWord {
  if (arr.length < 2) return '混合';
  let up = true;
  let down = true;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i].price <= arr[i - 1].price) up = false;
    if (arr[i].price >= arr[i - 1].price) down = false;
  }
  return up ? '上移' : down ? '下移' : '混合';
}

/** 五条固定风险文案（始终显示——它们是策略的前置条件，不是可选项） */
export const WAVE_RISKS: string[] = [
  '波浪是事后识别：摆动点要等价格反向走够阈值才确认，当下最后一个点可能被后续行情推翻（重绘）。',
  '「低点上移 + 高点上移」只描述过去结构，不保证未来延续；任何进场点都必须先设失效位止损。',
  '下降结构里「高点下移 + 低点下移」意味着多头每次抄底都可能套在半山腰，不做多就是最好的风控。',
  '震荡市中低点/高点反复被扫，按支撑阻力加仓容易「两头被打」，此时应空仓等结构明朗。',
  'ZigZag 阈值越小摆动点越密（噪音多）、越大越疏（滞后重）；换标的或换周期都要重新校准。'
];

/**
 * 三段波浪结构分析。数据不足或摆动点太少返回 null，调用方负责提示，绝不用模拟数据冒充。
 */
export function analyzeWaves(bars: Bar[], cfg: WaveConfig = DEFAULT_WAVE_CONFIG): WaveResult | null {
  if (bars.length < 40) return null;
  const close = bars[bars.length - 1].close;
  if (!num(close)) return null;

  const seg = bars.slice(-Math.min(cfg.lookback, bars.length));
  const offset = bars.length - seg.length;
  const pivots = detectPivots(seg, cfg.pivotPct).map((p) => ({
    ...p,
    idx: p.idx + offset,
    date: bars[p.idx + offset].date
  }));
  if (pivots.length < 4) return null;

  const lows = pivots.filter((p) => p.type === 'low').slice(-3);
  const highs = pivots.filter((p) => p.type === 'high').slice(-3);
  const lowTrend = trendOf(lows);
  const highTrend = trendOf(highs);

  let structure: Structure;
  if (lows.length < 2 || highs.length < 2) {
    structure = '数据不足';
  } else if (lowTrend === '上移' && highTrend === '上移') {
    structure = '上升';
  } else if (lowTrend === '下移' && highTrend === '下移') {
    structure = '下降';
  } else {
    structure = '震荡';
  }

  // 最近三段波浪腿（最多取最近 7 个拐点 → 6 段）
  const recent = pivots.slice(-7);
  const legs: WaveLeg[] = [];
  for (let i = 1; i < recent.length; i++) {
    const a = recent[i - 1];
    const b = recent[i];
    legs.push({
      from: a,
      to: b,
      direction: b.price > a.price ? 'up' : 'down',
      changePct: a.price > 0 ? r2((b.price / a.price - 1) * 100) : 0
    });
  }

  const z = Math.max(cfg.zonePct, 0.1) / 100;
  const s = Math.max(cfg.stopPct, 0.1) / 100;
  const entries: EntryPoint[] = [];

  if (structure === '上升') {
    // 每个「回踩不破前低」的上移低点都是进场/加仓点；越靠后越有效
    for (let k = 1; k < lows.length; k++) {
      const p = lows[k];
      const prevLow = lows[k - 1].price;
      const nextHigh = highs.find((h) => h.idx > p.idx)?.price ?? highs[highs.length - 1].price;
      const zoneLow = r2(p.price * (1 - z));
      const zoneHigh = r2(p.price * (1 + z));
      const stop = r2(Math.min(prevLow, p.price) * (1 - s));
      const target = r2(nextHigh > p.price ? nextHigh : p.price * (1 + 0.1));
      const active = close >= zoneLow * (1 - z) && close <= zoneHigh * (1 + z);
      entries.push({
        pivot: p,
        kind: '进场加仓',
        zoneLow,
        zoneHigh,
        stop,
        target,
        note: `回踩 ${p.price.toFixed(2)}（${p.date.slice(5)}）不破前低 ${prevLow.toFixed(2)} 时分批进/加；失效位 ${stop.toFixed(2)}，目标前高 ${target.toFixed(2)}。`,
        active
      });
    }
  } else if (structure === '下降') {
    // 高点下移：反弹高点只作减仓/离场点；明确标注多头不进场
    for (let k = 1; k < highs.length; k++) {
      const p = highs[k];
      const prevHigh = highs[k - 1].price;
      const nextLow = lows.find((l) => l.idx > p.idx)?.price ?? lows[lows.length - 1].price;
      const zoneLow = r2(p.price * (1 - z));
      const zoneHigh = r2(p.price * (1 + z));
      const stop = r2(Math.max(prevHigh, p.price) * (1 + s));
      const target = r2(nextLow < p.price ? nextLow : p.price * (1 - 0.1));
      const active = close >= zoneLow * (1 - z) && close <= zoneHigh * (1 + z);
      entries.push({
        pivot: p,
        kind: '减仓离场',
        zoneLow,
        zoneHigh,
        stop,
        target,
        note: `反弹到 ${p.price.toFixed(2)}（${p.date.slice(5)}）不过前高 ${prevHigh.toFixed(2)} 时减仓/离场；空头失效位 ${stop.toFixed(2)}，下看 ${target.toFixed(2)}。多头此处不进场。`,
        active
      });
    }
  }

  const lastHigh = highs[highs.length - 1];
  const activeEntry = entries.find((e) => e.active);

  let verdict: string;
  let verdictNote: string;
  if (structure === '数据不足') {
    verdict = '数据不足';
    verdictNote = '辨识出的摆动点太少，凑不出「低点/高点逐级移动」的三段结构。请调大回看周期或调小反转阈值。';
  } else if (structure === '上升') {
    if (activeEntry) {
      verdict = '可进场加仓';
      verdictNote = `现价 ${close.toFixed(2)} 落在回踩低点 ${activeEntry.pivot.price.toFixed(2)} 的进场区（${activeEntry.zoneLow}—${activeEntry.zoneHigh}）。执行前提：失效位止损单已设好。`;
    } else if (lastHigh && close > lastHigh.price) {
      verdict = '突破跟进';
      verdictNote = `现价已站上最近高点 ${lastHigh.price.toFixed(2)}，低点高点上移结构延续。可等回踩确认再进，不追高。`;
    } else {
      verdict = '等待回踩';
      verdictNote = `低点上移、高点上移的上升结构成立。现价 ${close.toFixed(2)} 不在进场区，等回踩到上表低点附近再分批加。`;
    }
  } else if (structure === '下降') {
    verdict = '空头观望';
    verdictNote = `高点下移、低点下移的下降结构成立。多头不进场；反弹到上表高点只作减仓/离场，做空也必须在失效位上方带止损。`;
  } else {
    verdict = '震荡勿追';
    verdictNote = '低点与高点的移动方向不一致（一边上移一边下移），属震荡结构，三段波浪不成立，不宜按趋势加仓。';
  }

  const facts: WaveFact[] = [
    { label: '波浪结构', value: structure, tone: structure === '上升' ? 'up' : structure === '下降' ? 'down' : 'flat' },
    { label: '低点序列', value: lows.length ? lows.map((p) => p.price.toFixed(2)).join(' → ') + '（' + lowTrend + '）' : '—', tone: lowTrend === '上移' ? 'up' : lowTrend === '下移' ? 'down' : 'flat' },
    { label: '高点序列', value: highs.length ? highs.map((p) => p.price.toFixed(2)).join(' → ') + '（' + highTrend + '）' : '—', tone: highTrend === '上移' ? 'up' : highTrend === '下移' ? 'down' : 'flat' },
    { label: '摆动点 / 波浪段', value: pivots.length + ' 个 / ' + legs.length + ' 段', tone: 'flat' },
    { label: '现价', value: close.toFixed(2), tone: 'flat' },
    {
      label: structure === '下降' ? '最近离场点' : '最近进场点',
      value: entries.length ? entries[entries.length - 1].kind + ' ' + entries[entries.length - 1].pivot.price.toFixed(2) : '—',
      tone: structure === '上升' ? 'up' : structure === '下降' ? 'down' : 'flat'
    }
  ];

  const lines = [
    `识别：在最近 ${Math.min(cfg.lookback, bars.length)} 根日 K 内用 ZigZag（反转阈值 ${cfg.pivotPct}%）找出 ${pivots.length} 个摆动点，其中低点 ${lows.length} 个、高点 ${highs.length} 个。`,
    `结构：低点 ${lows.map((p) => p.price.toFixed(2)).join('→') || '—'}（${lowTrend}），高点 ${highs.map((p) => p.price.toFixed(2)).join('→') || '—'}（${highTrend}）→ 判定「${structure}」。`,
    ...legs.slice(-6).map((l, i) => `第 ${i + 1} 段：${l.from.date.slice(5)} ${l.from.price.toFixed(2)} → ${l.to.date.slice(5)} ${l.to.price.toFixed(2)}（${l.direction === 'up' ? '上升' : '下降'} ${l.changePct > 0 ? '+' : ''}${l.changePct}%）`),
    structure === '上升'
      ? `进场加仓：在「回踩不破前低」的上移低点附近分批进/加；现价 ${close.toFixed(2)} ${activeEntry ? '正处于进场区' : '不在进场区'}。所有点位必须配失效位止损，破位整体离场。`
      : structure === '下降'
        ? '进场规则：下降结构中多头不进场；反弹高点只作减仓/离场点，做空也必须在失效位上方带止损。'
        : '震荡结构中低点与高点方向矛盾，三段波浪不成立，不给出趋势进场点。'
  ];

  const notes = [
    `ZigZag 反转阈值 ${cfg.pivotPct}%，进场区容差 ±${cfg.zonePct}%，止损缓冲 ${cfg.stopPct}%。`,
    '上升结构的进场加仓点 = 回踩不破前低的摆动低点；下降结构的高点只作减仓/离场，不作多头进场。',
    '本页只标注「结构 + 点位 + 失效位」，不预测涨跌、不保证成交；挂单价是计划价。'
  ];

  return {
    pivots, legs, structure, lowTrend, highTrend, lows, highs, entries, close,
    verdict, verdictNote, facts, lines, warnings: [...WAVE_RISKS], notes
  };
}
