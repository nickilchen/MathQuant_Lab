import { describe, expect, it } from 'vitest';
import type { Bar } from '../src/data/types';
import {
  analyzeWaves,
  detectPivots,
  DEFAULT_WAVE_CONFIG,
  WAVE_RISKS,
  type WaveConfig
} from '../src/math/waves';

/** 由折线顶点线性插值生成日 K（顶点即局部极值），每段 perSeg 根 */
function makeBars(prices: number[], perSeg = 8): Bar[] {
  const bars: Bar[] = [];
  let day = 1;
  const push = (p: number) => {
    bars.push({
      date: `2024-01-${String(day).padStart(3, '0')}`,
      open: p, high: p, low: p, close: p,
      volume: 1000, amount: 1000 * p
    });
    day++;
  };
  for (let i = 0; i < prices.length - 1; i++) {
    const a = prices[i];
    const b = prices[i + 1];
    for (let k = 0; k < perSeg; k++) push(a + (b - a) * k / perSeg);
  }
  push(prices[prices.length - 1]);
  return bars;
}

/** 上升三段：低点 100→110→120 上移，高点 130→145→160 上移，末尾回落到 150 */
const UP_POINTS = [100, 130, 110, 145, 120, 160, 150];
/** 下降三段：高点 160→145→130 下移，低点 130→110→100 下移，末尾反弹到 115 */
const DOWN_POINTS = [160, 130, 145, 110, 130, 100, 115];
/** 震荡：低点 100→110→100（忽高忽低），高点 130→140 上移，方向矛盾 */
const RANGE_POINTS = [100, 130, 110, 140, 100, 135];

const cfg = (over: Partial<WaveConfig> = {}): WaveConfig => ({ ...DEFAULT_WAVE_CONFIG, ...over });

describe('detectPivots（ZigZag 摆动点）', () => {
  it('上升走势：高低点交替出现，且各摆动点是真实极值', () => {
    const pv = detectPivots(makeBars(UP_POINTS), 3);
    expect(pv.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < pv.length; i++) {
      expect(pv[i].type).not.toBe(pv[i - 1].type);
      expect(pv[i].idx).toBeGreaterThan(pv[i - 1].idx);
    }
    // 低点依次为 100 / 110 / 120
    const lows = pv.filter((p) => p.type === 'low').map((p) => Math.round(p.price));
    expect(lows.slice(0, 3)).toEqual([100, 110, 120]);
  });

  it('下降走势：高点依次降低（160/145/130）', () => {
    const pv = detectPivots(makeBars(DOWN_POINTS), 3);
    const highs = pv.filter((p) => p.type === 'high').map((p) => Math.round(p.price));
    expect(highs.slice(0, 3)).toEqual([160, 145, 130]);
  });

  it('数据过少返回空', () => {
    expect(detectPivots(makeBars([100, 101, 102], 1), 3)).toEqual([]);
  });
});

describe('analyzeWaves（结构判定）', () => {
  it('上升结构：低点上移 + 高点上移', () => {
    const r = analyzeWaves(makeBars(UP_POINTS), cfg())!;
    expect(r).not.toBeNull();
    expect(r.structure).toBe('上升');
    expect(r.lowTrend).toBe('上移');
    expect(r.highTrend).toBe('上移');
    expect(r.lows.length).toBeGreaterThanOrEqual(2);
    expect(r.highs.length).toBeGreaterThanOrEqual(2);
  });

  it('下降结构：高点下移 + 低点下移', () => {
    const r = analyzeWaves(makeBars(DOWN_POINTS), cfg())!;
    expect(r).not.toBeNull();
    expect(r.structure).toBe('下降');
    expect(r.highTrend).toBe('下移');
    expect(r.lowTrend).toBe('下移');
  });

  it('震荡结构：低点与高点移动方向矛盾', () => {
    const r = analyzeWaves(makeBars(RANGE_POINTS), cfg())!;
    expect(r).not.toBeNull();
    expect(r.structure).toBe('震荡');
    expect(r.verdict).toBe('震荡勿追');
  });

  it('日 K 不足 40 根返回 null', () => {
    expect(analyzeWaves(makeBars(UP_POINTS, 2), cfg())).toBeNull();
  });

  it('回看窗口过短、识别不出足够摆动点时返回 null', () => {
    // lookback=20 只覆盖约 3 根插值点，摆动点不足
    expect(analyzeWaves(makeBars(UP_POINTS, 8), cfg({ lookback: 20 }))).toBeNull();
  });
});

describe('进场 / 加仓 / 离场点', () => {
  it('上升结构：全部标注为「进场加仓」，且区间/止损/目标关系正确', () => {
    const r = analyzeWaves(makeBars(UP_POINTS), cfg())!;
    expect(r.entries.length).toBeGreaterThanOrEqual(1);
    for (const e of r.entries) {
      expect(e.kind).toBe('进场加仓');
      expect(e.zoneLow).toBeLessThan(e.pivot.price);
      expect(e.zoneHigh).toBeGreaterThan(e.pivot.price);
      expect(e.stop).toBeLessThan(e.pivot.price);   // 多头止损在下方
      expect(e.target).toBeGreaterThan(e.pivot.price); // 目标在前高
      expect(e.note).toContain('不破前低');
    }
  });

  it('下降结构：全部标注为「减仓离场」，止损在上方、目标在下方，并写明多头不进场', () => {
    const r = analyzeWaves(makeBars(DOWN_POINTS), cfg())!;
    expect(r.entries.length).toBeGreaterThanOrEqual(1);
    for (const e of r.entries) {
      expect(e.kind).toBe('减仓离场');
      expect(e.stop).toBeGreaterThan(e.pivot.price); // 空头失效位在上方
      expect(e.target).toBeLessThan(e.pivot.price);  // 目标在下方低点
      expect(e.note).toContain('多头此处不进场');
    }
    expect(r.verdict).toBe('空头观望');
  });

  it('现价远离进场区时不给出「可进场加仓」判定', () => {
    const r = analyzeWaves(makeBars(UP_POINTS), cfg())!;
    expect(r.verdict).not.toBe('可进场加仓');
    expect(r.entries.every((e) => !e.active)).toBe(true);
  });

  it('现价正好回踩到低点附近时，该档标记为 active 且判定为可进场', () => {
    // 第三个上移低点 120 之后小幅反弹到 123（走够 1.5% 阈值以确认该拐点），现价停在 120 附近
    const r = analyzeWaves(
      makeBars([100, 130, 110, 145, 120, 123], 12),
      cfg({ pivotPct: 1.5, zonePct: 2 })
    )!;
    expect(r.structure).toBe('上升');
    expect(r.close).toBe(123);
    expect(r.entries.some((e) => e.active)).toBe(true);
    expect(r.verdict).toBe('可进场加仓');
  });
});

describe('可解释性与风险', () => {
  it('lines / facts / notes 均非空，可直接展示', () => {
    const r = analyzeWaves(makeBars(UP_POINTS), cfg())!;
    expect(r.lines.length).toBeGreaterThan(3);
    expect(r.facts.length).toBeGreaterThanOrEqual(5);
    expect(r.notes.length).toBeGreaterThan(2);
    expect(r.lines.some((l) => l.includes('低点') && l.includes('上移'))).toBe(true);
  });

  it('五条风险始终完整展示（含重绘、不预测、震荡两头被打）', () => {
    const r = analyzeWaves(makeBars(UP_POINTS), cfg())!;
    expect(r.warnings).toEqual(WAVE_RISKS);
    expect(r.warnings.length).toBe(5);
    expect(r.warnings.join('')).toContain('重绘');
    expect(r.warnings.join('')).toContain('两头被打');
  });
});
